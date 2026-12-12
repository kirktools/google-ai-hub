import Combine
import Foundation
import ServiceManagement
import os

@MainActor
final class LaunchAtLoginStore: ObservableObject {
    private static let logger = Logger(subsystem: "com.kirktools.google-ai-hub", category: "LaunchAtLogin")

    @Published private(set) var status: SMAppService.Status = .notRegistered
    @Published private(set) var errorMessage: String?

    var isEnabled: Bool {
        status == .enabled
    }

    var requiresApproval: Bool {
        status == .requiresApproval
    }

    /// 拦截 App Translocation 临时路径或只读挂载卷（如直接从 DMG 运行），避免注册失效路径
    var isUnsupportedLocation: Bool {
        let bundleURL = Bundle.main.bundleURL.resolvingSymlinksInPath()
        let path = bundleURL.path
        if path.contains("/AppTranslocation/") {
            return true
        }
        if path.hasPrefix("/Volumes/") {
            let parentPath = bundleURL.deletingLastPathComponent().path
            return !FileManager.default.isWritableFile(atPath: parentPath)
        }
        return false
    }

    init() {
        refresh()
    }

    func refresh(clearError: Bool = false) {
        let current = SMAppService.mainApp.status
        let statusChanged = current != status
        if statusChanged {
            status = current
        }
        if clearError || statusChanged {
            errorMessage = nil
        }
    }

    func setEnabled(_ enabled: Bool) {
        errorMessage = nil

        if enabled && isUnsupportedLocation {
            status = SMAppService.mainApp.status
            errorMessage = L10n.t(
                "请先将「Google AI Hub」拖入「应用程序」目录后再开启开机自启动。",
                "Move Google AI Hub to the Applications folder before enabling Launch at Login."
            )
            return
        }

        do {
            if enabled {
                try SMAppService.mainApp.register()
            } else {
                try SMAppService.mainApp.unregister()
            }
            refresh(clearError: true)
        } catch {
            let current = SMAppService.mainApp.status
            status = current
            // 系统设置中曾手动禁用时，register() 可能抛错并将状态置为 .requiresApproval，此时由橙色授权引导接管，不额外展示红字报错
            if enabled && current == .requiresApproval {
                errorMessage = nil
                return
            }
            Self.logger.error("Failed to \(enabled ? "enable" : "disable", privacy: .public) launch at login: \(error.localizedDescription, privacy: .public)")
            errorMessage = enabled
                ? L10n.t(
                    "开启开机自启动失败：\(error.localizedDescription)",
                    "Failed to enable Launch at Login: \(error.localizedDescription)"
                )
                : L10n.t(
                    "关闭开机自启动失败：\(error.localizedDescription)",
                    "Failed to disable Launch at Login: \(error.localizedDescription)"
                )
        }
    }

    func openSystemSettings() {
        SMAppService.openSystemSettingsLoginItems()
    }
}
