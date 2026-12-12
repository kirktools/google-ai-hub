import Combine
import Foundation
import ServiceManagement
import os

@MainActor
final class LaunchAtLoginStore: ObservableObject {
    private static let logger = Logger(subsystem: "com.kirktools.google-ai-hub", category: "LaunchAtLogin")

    @Published private(set) var status: SMAppService.Status = .notRegistered
    @Published var errorMessage: String?

    var isEnabled: Bool {
        status == .enabled
    }

    var requiresApproval: Bool {
        status == .requiresApproval
    }

    var isTranslocated: Bool {
        Bundle.main.bundleURL.resolvingSymlinksInPath().path.contains("/AppTranslocation/")
    }

    init() {
        refresh()
    }

    func refresh() {
        let current = SMAppService.mainApp.status
        if current != status {
            status = current
        }
        if current == .enabled {
            errorMessage = nil
        }
    }

    func setEnabled(_ enabled: Bool) {
        errorMessage = nil

        if enabled && isTranslocated {
            errorMessage = L10n.t(
                "请先将「Google AI Hub」拖入「应用程序」目录后再开启开机自启动。",
                "Move Google AI Hub to the Applications folder before enabling Launch at Login."
            )
            refresh()
            return
        }

        do {
            if enabled {
                try SMAppService.mainApp.register()
            } else {
                try SMAppService.mainApp.unregister()
            }
        } catch {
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

        refresh()
    }

    func openSystemSettings() {
        SMAppService.openSystemSettingsLoginItems()
    }
}
