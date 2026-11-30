import AppKit
import Darwin
import Foundation

enum ChromeBridgeBinding {
    static let hostName = "com.kirktools.google_ai_hub"
    static let didChange = Notification.Name("GoogleAIHub.chromeBridgeBindingDidChange")
    private static let chromeDirectory = "Google/Chrome"
    private static let hostDirectory = "GoogleAIHub/bin"
    private static let hostFilename = "google-ai-hub-host"

    private struct HostManifest: Decodable {
        let name: String
        let type: String
        let path: String
        let allowed_origins: [String]
    }

    static func isValidID(_ value: String) -> Bool {
        value.utf8.count == 32 && value.utf8.allSatisfy { (97...112).contains($0) }
    }

    static func extensionID(from url: URL) -> String? {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme == "google-ai-hub", parts.host == "bind",
              parts.path.isEmpty, parts.user == nil, parts.password == nil,
              parts.port == nil, parts.fragment == nil,
              let items = parts.queryItems, items.count == 1,
              items[0].name == "extensionId", let id = items[0].value, isValidID(id) else {
            return nil
        }
        return id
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

    static func registeredID() -> String? {
        guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        return registeredID(
            in: support.appendingPathComponent(chromeDirectory),
            hostURL: support.appendingPathComponent(hostDirectory).appendingPathComponent(hostFilename)
        )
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

    static func register(_ id: String, appSupport: URL, bundledHost: URL) throws {
        guard isValidID(id) else {
            throw CocoaError(.fileWriteInvalidFileName)
        }

        let fm = FileManager.default
        let binDir = appSupport.appendingPathComponent(hostDirectory, isDirectory: true)
        let host = binDir.appendingPathComponent(hostFilename)
        let registration = registrationURL(in: appSupport.appendingPathComponent(chromeDirectory))
        let registrationDir = registration.deletingLastPathComponent()
        try withBindingLock(in: binDir) {
            try fm.createDirectory(at: registrationDir, withIntermediateDirectories: true)

            if fm.isExecutableFile(atPath: bundledHost.path) {
                let staged = binDir.appendingPathComponent(".bridge-\(UUID().uuidString)")
                defer { try? fm.removeItem(at: staged) }
                try fm.copyItem(at: bundledHost, to: staged)
                try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: staged.path)
                guard Darwin.rename(staged.path, host.path) == 0 else {
                    throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
                }
            } else if !fm.isExecutableFile(atPath: host.path) {
                throw CocoaError(.fileNoSuchFile, userInfo: [NSLocalizedDescriptionKey: "未找到内嵌桥接程序，请重新安装 macOS App。"])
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
        }
    }

    static func register(_ id: String) throws {
        let appSupport = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let bundledHost = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/google-ai-hub-host")
        try register(id, appSupport: appSupport, bundledHost: bundledHost)
        NotificationCenter.default.post(name: didChange, object: nil)
    }

    static func remove(_ expectedID: String, appSupport: URL) throws {
        let chrome = appSupport.appendingPathComponent(chromeDirectory)
        let bin = appSupport.appendingPathComponent(hostDirectory, isDirectory: true)
        let host = bin.appendingPathComponent(hostFilename)
        try withBindingLock(in: bin) {
            guard registeredID(in: chrome, hostURL: host) == expectedID else {
                throw CocoaError(.fileWriteUnknown, userInfo: [NSLocalizedDescriptionKey: "绑定已变化，请核对当前扩展 ID 后重试。"])
            }
            try FileManager.default.removeItem(at: registrationURL(in: chrome))
        }
    }

    static func remove(_ expectedID: String) throws {
        let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
        try remove(expectedID, appSupport: support)
        NotificationCenter.default.post(name: didChange, object: nil)
    }
}

@MainActor
final class ChromeBindingDelegate: NSObject, NSApplicationDelegate {
    private var isConfirming = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        MacUpdateInstaller.cleanupCompletedUpdate(at: Bundle.main.bundleURL, arguments: CommandLine.arguments)
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        guard urls.count == 1, let url = urls.first,
              let id = ChromeBridgeBinding.extensionID(from: url), !isConfirming else { return }
        isConfirming = true
        DispatchQueue.main.async {
            defer { self.isConfirming = false }
            application.activate(ignoringOtherApps: true)
            let prompt = NSAlert()
            let previousID = ChromeBridgeBinding.registeredID()
            let replacing = previousID.map { $0 != id } ?? false
            prompt.messageText = replacing ? "更换 Google AI Hub 的 Chrome 绑定？" : "绑定 Google AI Hub Chrome 扩展？"
            let bindingDetails = replacing
                ? "当前扩展 ID：\(previousID ?? "")\n新扩展 ID：\(id)\n确认后，原扩展将停止发布快照。"
                : "扩展 ID：\(id)"
            prompt.informativeText = bindingDetails + "\n仅在你刚刚从 Chrome 扩展的「桌面共享」点击了「绑定到 Mac」时确认。"
            let cancel = prompt.addButton(withTitle: "取消")
            cancel.keyEquivalent = "\u{1B}"
            let bind = prompt.addButton(withTitle: replacing ? "确认更换" : "确认绑定")
            bind.keyEquivalent = ""
            guard prompt.runModal() == .alertSecondButtonReturn else { return }

            let result = NSAlert()
            do {
                try ChromeBridgeBinding.register(id)
                result.messageText = "Chrome 绑定已更新"
                result.informativeText = "回到刚才的 Chrome 扩展。首次使用请开启「桌面共享」，已开启时点击「发布快照」。"
            } catch {
                result.alertStyle = .warning
                result.messageText = "注册本地桥接失败"
                result.informativeText = error.localizedDescription
            }
            result.addButton(withTitle: "好")
            result.runModal()
        }
    }
}
