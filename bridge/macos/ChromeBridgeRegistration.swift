import Darwin
import Foundation

enum ChromeBridgeBinding {
    static let hostName = "com.kirktools.google_ai_hub"
    static let officialStoreExtensionID = "pcikojpobkohmeahagbdimhofmcddbbg"
    private static let chromeDirectory = "Google/Chrome"
    private static let hostDirectory = "GoogleAIHub/bin"
    private static let hostFilename = "google-ai-hub-host"
    private static let optOutFilename = ".chrome-binding-optout"

    private struct HostManifest: Decodable {
        let name: String
        let type: String
        let path: String
        let allowed_origins: [String]
    }

    static func isValidID(_ value: String) -> Bool {
        value.utf8.count == 32 && value.utf8.allSatisfy { (97...112).contains($0) }
    }

    static func isOfficialStoreID(_ value: String?) -> Bool {
        value == officialStoreExtensionID
    }

    static func registeredID(in chromeDirectory: URL, hostURL: URL) -> String? {
        let url = registrationURL(in: chromeDirectory)
        guard let info = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
              info.isRegularFile == true, let size = info.fileSize, size <= 16 * 1024,
              let data = try? Data(contentsOf: url), data.count <= 16 * 1024,
              let manifest = try? JSONDecoder().decode(HostManifest.self, from: data),
              manifest.name == hostName, manifest.type == "stdio", manifest.path == hostURL.path,
              manifest.allowed_origins.count == 1, let origin = manifest.allowed_origins.first,
              origin.hasPrefix("chrome-extension://"), origin.hasSuffix("/") else { return nil }
        let id = String(origin.dropFirst("chrome-extension://".count).dropLast())
        return isValidID(id) ? id : nil
    }

    static func applicationSupport() throws -> URL {
        try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
    }

    static func registeredID(appSupport: URL) -> String? {
        registeredID(
            in: appSupport.appendingPathComponent(chromeDirectory),
            hostURL: hostURL(in: appSupport)
        )
    }

    static func registeredID() -> String? {
        guard let support = try? applicationSupport() else { return nil }
        return registeredID(appSupport: support)
    }

    static func hasInstalledHost(in appSupport: URL) -> Bool {
        let host = hostURL(in: appSupport)
        guard let info = try? host.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey]),
              info.isRegularFile == true, info.isSymbolicLink == false else { return false }
        return FileManager.default.isExecutableFile(atPath: host.path)
    }

    private static func hostURL(in appSupport: URL) -> URL {
        appSupport.appendingPathComponent(hostDirectory).appendingPathComponent(hostFilename)
    }

    private static func registrationURL(in chromeDirectory: URL) -> URL {
        chromeDirectory.appendingPathComponent("NativeMessagingHosts/\(hostName).json")
    }

    private static func withBindingLock(in binDir: URL, operation: () throws -> Void) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: binDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let lockURL = binDir.appendingPathComponent(".chrome-binding.lock")
        let fd = Darwin.open(lockURL.path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW | O_EXLOCK, 0o600)
        guard fd >= 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
        defer { Darwin.close(fd) }
        try operation()
    }

    private static func writeBindingLocked(
        _ id: String, appSupport: URL, bundledHost: URL
    ) throws {
        let fm = FileManager.default
        let binDir = appSupport.appendingPathComponent(hostDirectory, isDirectory: true)
        let host = binDir.appendingPathComponent(hostFilename)
        let registration = registrationURL(in: appSupport.appendingPathComponent(chromeDirectory))
        let registrationDir = registration.deletingLastPathComponent()

        let hasHost = hasInstalledHost(in: appSupport)
        try fm.createDirectory(at: registrationDir, withIntermediateDirectories: true)

        if !hasHost {
            guard fm.isExecutableFile(atPath: bundledHost.path) else {
                throw CocoaError(.fileNoSuchFile, userInfo: [NSLocalizedDescriptionKey: "未找到随应用提供的桥接程序，请重新安装。"])
            }
            let staged = binDir.appendingPathComponent(".bridge-\(UUID().uuidString)")
            defer { try? fm.removeItem(at: staged) }
            try fm.copyItem(at: bundledHost, to: staged)
            try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: staged.path)
            guard Darwin.rename(staged.path, host.path) == 0 else {
                throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
            }
        }

        let manifest: [String: Any] = [
            "name": hostName,
            "description": "Google AI Hub local read-only desktop snapshot bridge",
            "path": host.path,
            "type": "stdio",
            "allowed_origins": ["chrome-extension://\(id)/"]
        ]
        let data = try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys])
        let staged = registrationDir.appendingPathComponent(".\(hostName)-\(UUID().uuidString)")
        defer { try? fm.removeItem(at: staged) }
        try data.write(to: staged, options: .withoutOverwriting)
        try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: staged.path)
        guard Darwin.rename(staged.path, registration.path) == 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }
        try? fm.removeItem(at: binDir.appendingPathComponent(optOutFilename))
    }

    static func register(
        _ id: String, replacing expectedID: String?, appSupport: URL, bundledHost: URL
    ) throws {
        guard isValidID(id) else {
            throw CocoaError(.fileWriteInvalidFileName)
        }

        let binDir = appSupport.appendingPathComponent(hostDirectory, isDirectory: true)
        try withBindingLock(in: binDir) {
            guard registeredID(appSupport: appSupport) == expectedID else {
                throw CocoaError(.fileWriteUnknown, userInfo: [NSLocalizedDescriptionKey: "绑定已变化，请核对当前扩展 ID 后重试。"])
            }

            if hasInstalledHost(in: appSupport) && expectedID == id {
                try? FileManager.default.removeItem(at: binDir.appendingPathComponent(optOutFilename))
                return
            }
            try writeBindingLocked(id, appSupport: appSupport, bundledHost: bundledHost)
        }
    }

    /// 尚未绑定任何扩展（且用户未主动移除绑定）时自动登记 Chrome 应用商店正式版；
    /// 若已登记商店版但桥接程序缺失则自动修复。已绑定自定义/开发版扩展 ID 时保持原样。
    @discardableResult
    static func ensureOfficialStoreBinding(appSupport: URL, bundledHost: URL) throws -> Bool {
        let binDir = appSupport.appendingPathComponent(hostDirectory, isDirectory: true)
        var changed = false
        try withBindingLock(in: binDir) {
            let optOut = binDir.appendingPathComponent(optOutFilename)
            if FileManager.default.fileExists(atPath: optOut.path) {
                return
            }
            let current = registeredID(appSupport: appSupport)
            if current == nil || (current == officialStoreExtensionID && !hasInstalledHost(in: appSupport)) {
                try writeBindingLocked(officialStoreExtensionID, appSupport: appSupport, bundledHost: bundledHost)
                changed = true
            }
        }
        return changed
    }

    static func remove(_ expectedID: String, appSupport: URL) throws {
        let fm = FileManager.default
        let chrome = appSupport.appendingPathComponent(chromeDirectory)
        let bin = appSupport.appendingPathComponent(hostDirectory, isDirectory: true)
        let host = bin.appendingPathComponent(hostFilename)
        try withBindingLock(in: bin) {
            guard registeredID(in: chrome, hostURL: host) == expectedID else {
                throw CocoaError(.fileWriteUnknown, userInfo: [NSLocalizedDescriptionKey: "绑定已变化，请核对当前扩展 ID 后重试。"])
            }
            // 先在同一把锁内持久化退出自动绑定标记，再删除清单：
            // 若标记写入失败，原清单保持不变，可安全重试；若清单删除失败，标记已落盘，下次启动不会误重绑。
            let optOut = bin.appendingPathComponent(optOutFilename)
            let staged = bin.appendingPathComponent(".optout-\(UUID().uuidString)")
            defer { try? fm.removeItem(at: staged) }
            try Data("1\n".utf8).write(to: staged, options: .withoutOverwriting)
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: staged.path)
            guard Darwin.rename(staged.path, optOut.path) == 0 else {
                throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
            }
            try fm.removeItem(at: registrationURL(in: chrome))
        }
    }

}
