import AppKit
import CryptoKit
import Darwin
import Foundation

enum MacUpdateInstaller {
    private static let backupPrefix = ".google-ai-hub-update-"
    private static let cleanupArgument = "--cleanup-update-backup"

    private enum InstallError: LocalizedError {
        case invalidDownload, invalidChecksum, invalidApp, invalidLocation, couldNotLaunch, rollbackFailed(URL)

        var errorDescription: String? {
            switch self {
            case .invalidDownload: return "无法下载完整的更新包，请稍后重试。"
            case .invalidChecksum: return "更新包 SHA-256 校验失败，已取消更新。"
            case .invalidApp: return "更新包内容与当前应用不匹配，已取消更新。"
            case .invalidLocation: return "当前 App 目录不可写。请把 App 移到可写的应用程序目录，重新打开后再更新。"
            case .couldNotLaunch: return "macOS 未能打开新版，已恢复旧版。你也可以从发布页手动下载并按系统提示打开。"
            case .rollbackFailed(let backup): return "新版启动失败，自动恢复未完成。旧版备份位于 \(backup.path)。"
            }
        }
    }

    @MainActor
    static func install(_ release: MacUpdateRelease, at appURL: URL) async throws {
        let location = appURL.resolvingSymlinksInPath()
        let (stagedApp, stagingDir) = try await prepare(release, replacing: location)
        let fm = FileManager.default
        var keepBackup = false
        defer { if !keepBackup { try? fm.removeItem(at: stagingDir) } }

        try swap(stagedApp, with: location)
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = true
        config.allowsRunningApplicationSubstitution = false
        config.arguments = [cleanupArgument, stagingDir.lastPathComponent]
        do {
            let running = try await NSWorkspace.shared.openApplication(at: location, configuration: config)
            guard running.processIdentifier != ProcessInfo.processInfo.processIdentifier else {
                throw InstallError.couldNotLaunch
            }
            keepBackup = true
        } catch {
            do {
                try swap(stagedApp, with: location)
            } catch {
                keepBackup = true
                throw InstallError.rollbackFailed(stagedApp)
            }
            throw InstallError.couldNotLaunch
        }
    }

    nonisolated private static func prepare(
        _ release: MacUpdateRelease,
        replacing appURL: URL
    ) async throws -> (URL, URL) {
        let fm = FileManager.default
        let parent = appURL.deletingLastPathComponent()
        guard appURL.pathExtension == "app", !parent.path.contains("/AppTranslocation/"),
              fm.isWritableFile(atPath: parent.path) else { throw InstallError.invalidLocation }
        guard release.isValid, let downloadURL = URL(string: release.downloadUrl) else {
            throw InstallError.invalidDownload
        }

        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 120
        let session = URLSession(configuration: config)
        defer { session.finishTasksAndInvalidate() }
        let (archive, response) = try await session.download(from: downloadURL)
        defer { try? fm.removeItem(at: archive) }
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let size = try archive.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              size > 0, size <= 32 * 1024 * 1024 else { throw InstallError.invalidDownload }
        guard try checksum(of: archive) == release.sha256.lowercased() else {
            throw InstallError.invalidChecksum
        }
        try validateArchive(archive)

        let stagingDir = parent.appendingPathComponent(backupPrefix + UUID().uuidString, isDirectory: true)
        // 同目录暂存确保交换操作可原子完成，旧应用在启动新版前始终可恢复。
        do {
            try fm.createDirectory(at: stagingDir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        } catch {
            throw InstallError.invalidLocation
        }
        do {
            _ = try run("/usr/bin/ditto", ["-x", "-k", archive.path, stagingDir.path])
            let stagedApp = stagingDir.appendingPathComponent("Google AI Hub.app", isDirectory: true)
            try validateBundle(stagedApp, version: release.version)
            return (stagedApp, stagingDir)
        } catch {
            try? fm.removeItem(at: stagingDir)
            throw error
        }
    }

    /// 只清理更新程序传给新进程的这一个备份，普通启动无需读取 App 所在目录。
    nonisolated static func cleanupCompletedUpdate(at appURL: URL, arguments: [String]) {
        guard arguments.count == 3, arguments[1] == cleanupArgument,
              arguments[2].hasPrefix(backupPrefix),
              let uuid = UUID(uuidString: String(arguments[2].dropFirst(backupPrefix.count))) else { return }
        let backup = appURL.resolvingSymlinksInPath().deletingLastPathComponent()
            .appendingPathComponent(backupPrefix + uuid.uuidString, isDirectory: true)
        try? FileManager.default.removeItem(at: backup)
    }

    static func validateBundle(_ app: URL, version: String) throws {
        let fm = FileManager.default
        guard let bundle = Bundle(url: app),
              bundle.bundleIdentifier == "com.kirktools.google-ai-hub.menubar",
              bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String == version,
              bundle.object(forInfoDictionaryKey: "CFBundleExecutable") as? String == "GoogleAIHubMenuBar",
              fm.isExecutableFile(atPath: app.appendingPathComponent("Contents/MacOS/GoogleAIHubMenuBar").path),
              fm.isExecutableFile(atPath: app.appendingPathComponent("Contents/Helpers/google-ai-hub-host").path)
        else { throw InstallError.invalidApp }
    }

    static func checksum(of archive: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: archive)
        defer { try? handle.close() }
        var hash = SHA256()
        while let chunk = try handle.read(upToCount: 1024 * 1024), !chunk.isEmpty { hash.update(data: chunk) }
        return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }

    static func validateArchive(_ archive: URL) throws {
        let output = try run("/usr/bin/zipinfo", ["-1", archive.path])
        let paths = output.split(separator: "\n", omittingEmptySubsequences: true)
        let metadata = try run("/usr/bin/zipinfo", ["-l", archive.path])
        let entries = metadata.split(separator: "\n").compactMap { line -> [Substring]? in
            let fields = line.split(whereSeparator: \.isWhitespace)
            return fields.first?.count == 10 ? fields : nil
        }
        let sizes = entries.compactMap { fields in fields.count > 3 ? Int(fields[3]) : nil }
        guard paths.count == entries.count, paths.count == sizes.count, (1...256).contains(paths.count),
              sizes.allSatisfy({ (0...64 * 1024 * 1024).contains($0) }),
              sizes.reduce(0, +) <= 64 * 1024 * 1024,
              entries.allSatisfy({ $0[0].first == "-" || $0[0].first == "d" }),
              Set(paths).count == paths.count,
              paths.allSatisfy({ path in
                  path.hasPrefix("Google AI Hub.app/") &&
                      !path.contains("\\") &&
                      !path.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) &&
                      !path.split(separator: "/").contains(where: { $0 == "." || $0 == ".." })
              }) else { throw InstallError.invalidApp }
    }

    static func swap(_ first: URL, with second: URL) throws {
        let result = first.withUnsafeFileSystemRepresentation { a in
            second.withUnsafeFileSystemRepresentation { b in renamex_np(a, b, UInt32(RENAME_SWAP)) }
        }
        guard result == 0 else { throw InstallError.invalidLocation }
    }

    private static func run(_ executable: String, _ arguments: [String]) throws -> String {
        let task = Process()
        let output = Pipe()
        task.executableURL = URL(fileURLWithPath: executable)
        task.arguments = arguments
        task.standardOutput = output
        task.standardError = FileHandle.nullDevice
        try task.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        task.waitUntilExit()
        guard task.terminationStatus == 0, let value = String(data: data, encoding: .utf8) else {
            throw InstallError.invalidApp
        }
        return value
    }
}
