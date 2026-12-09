import AppKit
import Foundation

extension ChromeBridgeBinding {
    static let didChange = Notification.Name("GoogleAIHub.chromeBridgeBindingDidChange")
    private static let didManuallyUnbindKey = "GoogleAIHub.didManuallyUnbindChrome"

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

    static func register(_ id: String, replacing previousID: String?) throws {
        let bundledHost = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/google-ai-hub-host")
        try register(id, replacing: previousID, appSupport: applicationSupport(), bundledHost: bundledHost)
        UserDefaults.standard.removeObject(forKey: didManuallyUnbindKey)
        NotificationCenter.default.post(name: didChange, object: nil)
    }

    @discardableResult
    static func ensureOfficialStoreBindingIfAllowed() -> Bool {
        guard !UserDefaults.standard.bool(forKey: didManuallyUnbindKey) else { return false }
        let bundledHost = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/google-ai-hub-host")
        guard let support = try? applicationSupport(),
              let changed = try? ensureOfficialStoreBinding(appSupport: support, bundledHost: bundledHost) else {
            return false
        }
        if changed {
            NotificationCenter.default.post(name: didChange, object: nil)
        }
        return changed
    }

    static func remove(_ expectedID: String) throws {
        try remove(expectedID, appSupport: applicationSupport())
        UserDefaults.standard.set(true, forKey: didManuallyUnbindKey)
        NotificationCenter.default.post(name: didChange, object: nil)
    }
}

@MainActor
final class ChromeBindingDelegate: NSObject, NSApplicationDelegate {
    private var isConfirming = false
    private var statusBarController: StatusBarController?

    func applicationDidFinishLaunching(_ notification: Notification) {
        MacUpdateInstaller.cleanupCompletedUpdate(at: Bundle.main.bundleURL, arguments: CommandLine.arguments)
        ChromeBridgeBinding.ensureOfficialStoreBindingIfAllowed()
        statusBarController = StatusBarController()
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
                try ChromeBridgeBinding.register(id, replacing: previousID)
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
