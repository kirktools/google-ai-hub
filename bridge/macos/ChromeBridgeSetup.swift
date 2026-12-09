import AppKit
import Foundation

@MainActor
enum ChromeBridgeSetup {
    static func status() throws -> [String: Any] {
        let support = try ChromeBridgeBinding.applicationSupport()
        let id = ChromeBridgeBinding.registeredID(appSupport: support)
        var status: [String: Any] = [
            "state": id == nil ? "unbound" : ChromeBridgeBinding.hasInstalledHost(in: support) ? "registered" : "repair",
        ]
        if let id {
            status["extensionId"] = id
            status["isOfficialStore"] = ChromeBridgeBinding.isOfficialStoreID(id)
        }
        return status
    }

    static func configure(bundledHost: URL) throws {
        let support = try ChromeBridgeBinding.applicationSupport()
        let previousID = ChromeBridgeBinding.registeredID(appSupport: support)
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        installEditMenu(on: app)
        app.activate(ignoringOtherApps: true)

        let needsRepair = previousID != nil && !ChromeBridgeBinding.hasInstalledHost(in: support)

        if let previousID {
            switch promptExistingBindingAction(previousID: previousID, needsRepair: needsRepair) {
            case .repair:
                try ChromeBridgeBinding.register(
                    previousID,
                    replacing: previousID,
                    appSupport: support,
                    bundledHost: bundledHost
                )
                return
            case .change:
                break
            case .remove:
                try confirmAndRemoveBinding(previousID: previousID, appSupport: support)
                return
            case .cancel:
                return
            }
        }

        let modePrompt = NSAlert()
        modePrompt.messageText = "连接 Google AI Hub Chrome 扩展"
        modePrompt.informativeText =
            "推荐使用 Chrome 应用商店正式版（ID：\(ChromeBridgeBinding.officialStoreExtensionID)），无需复制粘贴即可一键绑定；若使用本地解压/开发版，请选择「自定义扩展 ID」。"
        addCancel(to: modePrompt)
        modePrompt.addButton(withTitle: "一键绑定商店版")
        modePrompt.addButton(withTitle: "自定义扩展 ID")
        switch modePrompt.runModal() {
        case .alertSecondButtonReturn:
            try ChromeBridgeBinding.register(
                ChromeBridgeBinding.officialStoreExtensionID,
                replacing: previousID,
                appSupport: support,
                bundledHost: bundledHost
            )
            return
        case .alertThirdButtonReturn:
            break
        default:
            return
        }

        let entry = NSAlert()
        entry.messageText = "输入自定义 Chrome 扩展 ID"
        entry.informativeText = "在 Chrome 扩展的「设置与备份 → 桌面共享」点「复制扩展 ID」，再点下方的粘贴按钮或按 ⌘V。"
        let input = ChromeExtensionIDInput()
        entry.accessoryView = input.view
        let entryWindow = entry.window
        entryWindow.initialFirstResponder = input.field
        addCancel(to: entry)
        entry.addButton(withTitle: "继续")
        guard runEntry(entry, window: entryWindow, input: input) == .alertSecondButtonReturn else { return }

        input.field.validateEditing()
        let id = input.field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard ChromeBridgeBinding.isValidID(id) else {
            throw CocoaError(.fileWriteInvalidFileName, userInfo: [NSLocalizedDescriptionKey: "扩展 ID 应为 32 位小写字母（a-p）。"])
        }
        let confirmation = NSAlert()
        confirmation.messageText = "确认连接 Chrome 扩展？"
        confirmation.informativeText = previousID.map { "当前扩展 ID：\($0)\n" } ?? ""
        confirmation.informativeText += "要登记的扩展 ID：\(id)\n确认后，AGY 和菜单栏 App 会共用这份绑定。"
        addCancel(to: confirmation)
        confirmation.addButton(withTitle: "确认注册")
        if confirmation.runModal() == .alertSecondButtonReturn {
            try ChromeBridgeBinding.register(id, replacing: previousID, appSupport: support, bundledHost: bundledHost)
        }
    }

    private static func runEntry(
        _ alert: NSAlert, window: NSWindow, input: ChromeExtensionIDInput
    ) -> NSApplication.ModalResponse {
        // 独立桥接没有系统编辑菜单，把快捷键交给 AppKit 的文本编辑器。
        let monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            guard window.isKeyWindow, let editor = input.field.currentEditor() as? NSTextView,
                  window.firstResponder === editor,
                  let key = event.charactersIgnoringModifiers?.lowercased(),
                  performEditShortcut(key, modifiers: event.modifierFlags, in: editor) else { return event }
            return nil
        }
        defer {
            if let monitor { NSEvent.removeMonitor(monitor) }
        }
        return alert.runModal()
    }

    static func performEditShortcut(
        _ key: String, modifiers: NSEvent.ModifierFlags, in editor: NSTextView
    ) -> Bool {
        editor.allowsUndo = true
        switch (modifiers.intersection([.command, .option, .control, .shift]), key) {
        case (.command, "a"): editor.selectAll(nil)
        case (.command, "c"): editor.copy(nil)
        case (.command, "x"): editor.cut(nil)
        case (.command, "v"): editor.paste(nil)
        case (.command, "z"): editor.undoManager?.undo()
        case ([.command, .shift], "z"): editor.undoManager?.redo()
        default: return false
        }
        return true
    }

    private static func installEditMenu(on app: NSApplication) {
        guard app.mainMenu == nil else { return }
        let mainMenu = NSMenu()
        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = editMenu
        mainMenu.addItem(editItem)
        app.mainMenu = mainMenu
    }

    private enum ExistingBindingAction {
        case repair
        case change
        case remove
        case cancel
    }

    private static func promptExistingBindingAction(
        previousID: String, needsRepair: Bool
    ) -> ExistingBindingAction {
        let edition = ChromeBridgeBinding.isOfficialStoreID(previousID) ? "Chrome 应用商店正式版" : "自定义 / 本地解压版"
        let actions = NSAlert()
        let choices: [(title: String, action: ExistingBindingAction)]
        if needsRepair {
            actions.messageText = "修复 Google AI Hub 的 Chrome 绑定"
            actions.informativeText = "当前绑定：\(edition)\n扩展 ID：\(previousID)\n本地桥接程序缺失，可直接沿用当前 ID 修复，或更换为其他扩展。"
            choices = [("修复当前绑定", .repair), ("更换扩展", .change), ("移除绑定", .remove)]
        } else {
            actions.messageText = "管理 Google AI Hub 的 Chrome 绑定"
            actions.informativeText = "当前绑定：\(edition)\n扩展 ID：\(previousID)\n这份绑定由 AGY 和菜单栏 App 共用。"
            choices = [("更换或修复", .change), ("移除绑定", .remove)]
        }
        addCancel(to: actions)
        for choice in choices {
            actions.addButton(withTitle: choice.title)
        }
        let offset = actions.runModal().rawValue - NSApplication.ModalResponse.alertSecondButtonReturn.rawValue
        return choices.indices.contains(offset) ? choices[offset].action : .cancel
    }

    private static func confirmAndRemoveBinding(previousID: String, appSupport: URL) throws {
        let removal = NSAlert()
        removal.alertStyle = .warning
        removal.messageText = "移除两端共用的 Chrome 绑定？"
        removal.informativeText = "扩展 ID：\(previousID)\nChrome 将停止发布快照。AGY 和菜单栏 App 仍可查看上次保存的用量。"
        addCancel(to: removal)
        removal.addButton(withTitle: "确认移除")
        if removal.runModal() == .alertSecondButtonReturn {
            try ChromeBridgeBinding.remove(previousID, appSupport: appSupport)
        }
    }

    private static func addCancel(to alert: NSAlert) {
        let cancel = alert.addButton(withTitle: "取消")
        cancel.keyEquivalent = "\u{1B}"
    }
}

@MainActor
private final class ChromeExtensionIDInput: NSObject, NSTextFieldDelegate {
    let field = NSTextField()
    let view = NSView(frame: NSRect(x: 0, y: 0, width: 320, height: 50))
    private let feedback = NSTextField(labelWithString: "")

    override init() {
        super.init()
        field.frame = NSRect(x: 0, y: 26, width: 320, height: 24)
        field.placeholderString = "Chrome 扩展 ID"
        field.delegate = self
        let paste = NSButton(title: "粘贴扩展 ID", target: self, action: #selector(pasteExtensionID))
        paste.bezelStyle = .rounded
        paste.sizeToFit()
        paste.frame.origin = .zero
        feedback.frame = NSRect(x: paste.frame.maxX + 6, y: 3, width: 206, height: 16)
        feedback.textColor = .secondaryLabelColor
        feedback.font = .systemFont(ofSize: 11)
        view.addSubview(field)
        view.addSubview(paste)
        view.addSubview(feedback)
    }

    func controlTextDidBeginEditing(_ notification: Notification) {
        (field.currentEditor() as? NSTextView)?.allowsUndo = true
    }

    @objc func pasteExtensionID() {
        let id = NSPasteboard.general.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let id, ChromeBridgeBinding.isValidID(id) else {
            feedback.stringValue = "请先从 Chrome 复制扩展 ID"
            return
        }
        field.selectText(nil)
        if let editor = field.currentEditor() as? NSTextView {
            editor.allowsUndo = true
            editor.insertText(id, replacementRange: NSRange(location: 0, length: editor.string.utf16.count))
        } else {
            field.stringValue = id
        }
        feedback.stringValue = "已粘贴"
    }
}
