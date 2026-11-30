import SwiftUI
import AppKit

@main
struct GoogleAIHubMenuBarApp: App {
    @NSApplicationDelegateAdaptor(ChromeBindingDelegate.self) private var chromeBinding
    @StateObject private var store = SnapshotStore()
    @StateObject private var updates = UpdateStore()

    var body: some Scene {
        MenuBarExtra {
            MenuBarContentView(store: store, updates: updates)
        } label: {
            if let dual = store.menuBarDualBars {
                Image(nsImage: renderDualBarMenuIcon(
                    topPercent: dual.topPercent,
                    bottomPercent: dual.bottomPercent,
                    topWarn: dual.topWarn,
                    bottomWarn: dual.bottomWarn,
                    isRemaining: dual.isRemaining
                ))
                .accessibilityLabel("Google AI Hub 用量")
            } else {
                HStack(spacing: 4) {
                    Image(systemName: "sparkles")
                    Text("AI Hub")
                }
            }
        }
        .menuBarExtraStyle(.window)
    }
}

/// 在 macOS 菜单栏绘制原生模板图标（自动适配浅色纯黑 / 深色纯白）：
/// 左侧 4 角星 Logo + 中间上下双进度条（上 5h / 下每周）+ 右侧紧凑双行百分比
private func renderDualBarMenuIcon(
    topPercent: Int,
    bottomPercent: Int,
    topWarn: Bool,
    bottomWarn: Bool,
    isRemaining: Bool
) -> NSImage {
    _ = (topWarn, bottomWarn, isRemaining)
    let topText = "\(max(0, min(100, topPercent)))%"
    let bottomText = "\(max(0, min(100, bottomPercent)))%"

    let width: CGFloat = 76
    let height: CGFloat = 18
    let image = NSImage(size: NSSize(width: width, height: height), flipped: false) { _ in
        let solid = NSColor.black
        let track = NSColor.black.withAlphaComponent(0.28)

        // 1. 左侧四芒星 Logo（居中 12x12）
        let cx: CGFloat = 6.5
        let cy: CGFloat = 9.0
        let rOuter: CGFloat = 5.8
        let rInner: CGFloat = 1.7
        let star = NSBezierPath()
        star.move(to: NSPoint(x: cx, y: cy + rOuter))
        star.curve(
            to: NSPoint(x: cx + rOuter, y: cy),
            controlPoint1: NSPoint(x: cx + rInner, y: cy + rInner),
            controlPoint2: NSPoint(x: cx + rInner, y: cy + rInner)
        )
        star.curve(
            to: NSPoint(x: cx, y: cy - rOuter),
            controlPoint1: NSPoint(x: cx + rInner, y: cy - rInner),
            controlPoint2: NSPoint(x: cx + rInner, y: cy - rInner)
        )
        star.curve(
            to: NSPoint(x: cx - rOuter, y: cy),
            controlPoint1: NSPoint(x: cx - rInner, y: cy - rInner),
            controlPoint2: NSPoint(x: cx - rInner, y: cy - rInner)
        )
        star.curve(
            to: NSPoint(x: cx, y: cy + rOuter),
            controlPoint1: NSPoint(x: cx - rInner, y: cy + rInner),
            controlPoint2: NSPoint(x: cx - rInner, y: cy + rInner)
        )
        star.close()
        solid.setFill()
        star.fill()

        // 2. 中间上下两条水平胶囊进度条（上：5h，下：每周）
        let barX: CGFloat = 15.5
        let barW: CGFloat = 31.0
        let barH: CGFloat = 3.6
        let radius: CGFloat = barH / 2
        let topRect = NSRect(x: barX, y: 11.2, width: barW, height: barH)
        let bottomRect = NSRect(x: barX, y: 3.2, width: barW, height: barH)

        func drawBar(_ rect: NSRect, percent: Int) {
            track.setFill()
            NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).fill()

            let clamped = max(0, min(100, percent))
            guard clamped > 0 else { return }
            let fillW = max(barH, rect.width * CGFloat(clamped) / 100.0)
            let fillRect = NSRect(x: rect.minX, y: rect.minY, width: fillW, height: rect.height)
            solid.setFill()
            NSBezierPath(roundedRect: fillRect, xRadius: radius, yRadius: radius).fill()
        }

        drawBar(topRect, percent: topPercent)
        drawBar(bottomRect, percent: bottomPercent)

        // 3. 右侧紧凑双行百分比（仿系统监控样式，与条形对齐）
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .right
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedDigitSystemFont(ofSize: 8.5, weight: .semibold),
            .foregroundColor: solid,
            .paragraphStyle: paragraph
        ]
        let textX: CGFloat = 48.0
        let textW: CGFloat = 27.0
        NSString(string: topText).draw(
            in: NSRect(x: textX, y: 8.6, width: textW, height: 10.0),
            withAttributes: attrs
        )
        NSString(string: bottomText).draw(
            in: NSRect(x: textX, y: 0.4, width: textW, height: 10.0),
            withAttributes: attrs
        )

        return true
    }
    // 设为模板图像：深色/彩色菜单栏自动纯白、浅色菜单栏自动纯黑，清晰度和系统图标一致
    image.isTemplate = true
    return image
}

struct MenuBarContentView: View {
    @ObservedObject var store: SnapshotStore
    @ObservedObject var updates: UpdateStore
    @State private var showUpdates = false
    @State private var showBridgeSetup = false
    @State private var extensionIdInput = ""
    @State private var registeredChromeExtensionID: String?
    @State private var extensionIDToRemove: String?
    @State private var showRemoveBindingConfirmation = false
    @State private var setupStatusMessage: String?
    @State private var setupIsError = false

    var body: some View {
        VStack(spacing: 0) {
            headerView
            Divider()

            if showUpdates {
                updateView
            } else if showBridgeSetup {
                bridgeSetupView
            } else {
                contentBodyView
            }

            Divider()
            footerView
        }
        .frame(width: 372, height: 500)
        .onAppear {
            // 每次展开菜单栏面板时强制补读一次，兜底任何文件系统事件遗漏
            store.reloadNow()
        }
        .task {
            await updates.check()
        }
    }

    private var updateView: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("应用更新").font(.headline)
            Text("当前版本 v\(updates.currentVersion)").foregroundStyle(.secondary)

            if updates.isChecking {
                ProgressView("正在检查更新…").controlSize(.small)
            } else if let message = updates.message {
                Text(message).foregroundStyle(.secondary)
            }

            if let release = updates.availableRelease {
                Text("发现新版本 v\(release.version)").font(.subheadline.bold())
                Text("安装后，macOS 可能要求确认打开新版。").foregroundStyle(.secondary)
                HStack {
                    Button(updates.isInstalling ? "正在更新…" : "下载并更新") {
                        Task { await updates.install() }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(updates.isInstalling || updates.isChecking)
                    if let url = URL(string: release.releaseUrl) { Link("更新说明", destination: url) }
                }
                Button("暂不提醒此版本") {
                    updates.dismiss()
                    showUpdates = false
                }
                .disabled(updates.isInstalling)
            }

            Button("检查更新") { Task { await updates.check(force: true) } }
                .disabled(updates.isChecking || updates.isInstalling)
            Spacer()
        }
        .font(.system(size: 12))
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    @ViewBuilder
    private var headerView: some View {
        HStack(alignment: .center, spacing: 8) {
            if let iconURL = Bundle.main.url(forResource: "AppIcon", withExtension: "icns"),
               let nsIcon = NSImage(contentsOf: iconURL) {
                Image(nsImage: nsIcon)
                    .resizable()
                    .interpolation(.high)
                    .frame(width: 26, height: 26)
                    .clipShape(RoundedRectangle(cornerRadius: 7))
            } else {
                Image(systemName: "sparkles")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 26, height: 26)
                    .background(
                        LinearGradient(
                            colors: [Color.blue, Color.indigo, Color.purple],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 7))
            }

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text("Google AI Hub")
                        .font(.system(size: 13, weight: .semibold))
                    if case .loaded(let snap) = store.loadState {
                        Text(snap.plan.name)
                            .font(.system(size: 10, weight: .semibold))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.indigo.opacity(0.14))
                            .foregroundStyle(.indigo)
                            .clipShape(Capsule())
                    }
                }
                if case .loaded(let snap) = store.loadState {
                    Text("快照更新：\(SnapshotStore.formatRelativeTime(snap.exportedAt))")
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                } else {
                    Text("本地只读快照")
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                }
            }

            Spacer()

            Button {
                store.reloadNow()
            } label: {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 12, weight: .medium))
            }
            .buttonStyle(.borderless)
            .help("重新读取本地快照")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    @ViewBuilder
    private var contentBodyView: some View {
        switch store.loadState {
        case .missing:
            VStack(spacing: 12) {
                Spacer()
                Image(systemName: "tray")
                    .font(.system(size: 28))
                    .foregroundStyle(.secondary)
                Text("尚未检测到本地共享快照")
                    .font(.system(size: 13, weight: .semibold))
                Text("在 Chrome 扩展的「桌面共享」里点「绑定到 Mac」，在 App 确认后回到 Chrome 开启共享。共享已开启时，点击「发布快照」。")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
                Button("绑定 Chrome 扩展") {
                    showBridgeSetup = true
                }
                .buttonStyle(.borderedProminent)
                Spacer()
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

        case .corrupted(let reason):
            VStack(spacing: 10) {
                Spacer()
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 26))
                    .foregroundStyle(.orange)
                Text("快照不可读")
                    .font(.system(size: 13, weight: .semibold))
                Text(reason)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
                Button("重新读取") {
                    store.reloadNow()
                }
                .buttonStyle(.bordered)
                Spacer()
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

        case .loaded(let snapshot):
            ScrollView {
                LazyVStack(spacing: 10) {
                    ForEach(snapshot.cardOrder, id: \.self) { id in
                        if let platform = snapshot.platforms[id] {
                            PlatformCardView(
                                platform: platform,
                                isRemainingMode: snapshot.progressBarMode != "used",
                                showUsagePace: snapshot.showUsagePace ?? true
                            )
                        }
                    }
                }
                .padding(12)
            }
        }
    }

    @ViewBuilder
    private var bridgeSetupView: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("绑定 Chrome 扩展")
                .font(.system(size: 13, weight: .semibold))

            if let id = registeredChromeExtensionID {
                VStack(alignment: .leading, spacing: 3) {
                    Text("已注册扩展 ID")
                        .font(.system(size: 11, weight: .semibold))
                    Text(id)
                        .font(.system(size: 11, design: .monospaced))
                        .textSelection(.enabled)
                }
            } else {
                Text("从 Chrome 扩展打开「设置与备份 → 桌面共享 → 绑定到 Mac」，在 App 确认即完成注册。旧版扩展可复制 ID，在这里手动注册。")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineSpacing(3)
                TextField("输入要注册的 Chrome 扩展 ID", text: $extensionIdInput)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 11, design: .monospaced))
            }

            if let msg = setupStatusMessage {
                Text(msg)
                    .font(.system(size: 11))
                    .foregroundStyle(setupIsError ? .red : .green)
            }

            HStack {
                Button("返回看板") {
                    showBridgeSetup = false
                }
                .buttonStyle(.bordered)

                Spacer()

                if let id = registeredChromeExtensionID {
                    Button("移除绑定", role: .destructive) {
                        extensionIDToRemove = id
                        showRemoveBindingConfirmation = true
                    }
                    .buttonStyle(.bordered)
                } else {
                    Button("注册本地桥接") {
                        registerNativeHost()
                    }
                    .buttonStyle(.borderedProminent)
                }
            }

            Spacer()
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onAppear {
            registeredChromeExtensionID = ChromeBridgeBinding.registeredID()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            registeredChromeExtensionID = ChromeBridgeBinding.registeredID()
        }
        .onReceive(NotificationCenter.default.publisher(for: ChromeBridgeBinding.didChange)) { _ in
            registeredChromeExtensionID = ChromeBridgeBinding.registeredID()
            extensionIdInput = ""
            setupStatusMessage = nil
        }
        .alert("移除 Chrome 绑定？", isPresented: $showRemoveBindingConfirmation, presenting: extensionIDToRemove) { id in
            Button("取消", role: .cancel) {}
            Button("移除绑定", role: .destructive) { removeNativeHostBinding(id) }
        } message: { _ in
            Text("移除后 Chrome 无法继续发布快照。macOS 和 AGY 仍可查看上次保存的用量。")
        }
    }

    @ViewBuilder
    private var footerView: some View {
        HStack(spacing: 10) {
            Button(showBridgeSetup ? "看板" : "绑定 Chrome") {
                showUpdates = false
                showBridgeSetup.toggle()
            }
            .buttonStyle(.borderless)
            .font(.system(size: 11))

            Button("快照目录") {
                NSWorkspace.shared.open(store.snapshotDirURL)
            }
            .buttonStyle(.borderless)
            .font(.system(size: 11))

            Button(showUpdates ? "返回看板" : updates.shouldNotify ? "发现新版本" : "检查更新") {
                showUpdates.toggle()
                showBridgeSetup = false
                if showUpdates && !updates.shouldNotify {
                    Task { await updates.check(force: true) }
                }
            }
            .buttonStyle(.borderless)
            .font(.system(size: 11))

            Spacer()

            Button("退出") {
                NSApplication.shared.terminate(nil)
            }
            .buttonStyle(.borderless)
            .font(.system(size: 11))
            .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
    }

    private func registerNativeHost() {
        let id = extensionIdInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard ChromeBridgeBinding.isValidID(id) else {
            setupIsError = true
            setupStatusMessage = "扩展 ID 格式无效：需为 32 位小写字母（a-p）"
            return
        }
        do {
            try ChromeBridgeBinding.register(id, replacing: nil)
            setupIsError = false
            setupStatusMessage = "已注册桥接。回到 Chrome 扩展开启「桌面共享」，已开启时可以直接发布快照。"
        } catch {
            setupIsError = true
            setupStatusMessage = "注册失败：\(error.localizedDescription)"
        }
    }

    private func removeNativeHostBinding(_ id: String) {
        do {
            try ChromeBridgeBinding.remove(id)
            setupIsError = false
            setupStatusMessage = "已移除 Chrome 绑定。"
        } catch {
            registeredChromeExtensionID = ChromeBridgeBinding.registeredID()
            setupIsError = true
            setupStatusMessage = "移除失败：\(error.localizedDescription)"
        }
    }
}

struct PlatformCardView: View {
    let platform: SnapshotPlatform
    let isRemainingMode: Bool
    let showUsagePace: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack {
                Text(platform.title)
                    .font(.system(size: 12, weight: .semibold))
                Spacer()
                statusBadge
            }

            if platform.groups.isEmpty {
                Text(platform.summaryText)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
            } else {
                ForEach(Array(platform.groups.enumerated()), id: \.offset) { idx, group in
                    VStack(alignment: .leading, spacing: 5) {
                        if platform.groups.count > 1 {
                            if idx > 0 { Divider() }
                            Text(group.title)
                                .font(.system(size: 11, weight: .medium))
                        }
                        ForEach(group.bars, id: \.key) { bar in
                            QuotaBarView(
                                bar: bar,
                                isRemainingMode: isRemainingMode,
                                showUsagePace: showUsagePace
                            )
                        }
                        if let reset = group.resetText, !reset.isEmpty {
                            Text(reset)
                                .font(.system(size: 10, weight: .medium))
                                .foregroundStyle(.indigo)
                        }
                    }
                }
            }

            HStack {
                Text(
                    platform.isCached
                        ? "上次成功：\(SnapshotStore.formatRelativeTime(platform.lastSuccessAt))（缓存）"
                        : "更新：\(SnapshotStore.formatRelativeTime(platform.lastSuccessAt))"
                )
                .font(.system(size: 10))
                .foregroundStyle(.secondary)
                Spacer()
            }
        }
        .padding(10)
        .background(Color(NSColor.controlBackgroundColor))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(Color.primary.opacity(0.08), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }

    @ViewBuilder
    private var statusBadge: some View {
        let (text, color): (String, Color) = {
            if platform.isCached { return ("刷新失败 · 缓存", .orange) }
            switch platform.status {
            case "synced": return ("已同步", .green)
            case "unauthenticated": return ("未登录", .red)
            case "fallback": return ("刷新失败", .orange)
            default: return ("待同步", .gray)
            }
        }()

        Text(text)
            .font(.system(size: 9.5, weight: .medium))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(color.opacity(0.14))
            .foregroundStyle(color)
            .clipShape(Capsule())
    }
}

struct QuotaBarView: View {
    let bar: SnapshotBar
    let isRemainingMode: Bool
    let showUsagePace: Bool

    var body: some View {
        let displayPercent = isRemainingMode ? bar.remainingPercent : bar.usedPercent
        let hasPace = showUsagePace && bar.paceDeltaPercent != nil && bar.expectedRemainingPercent != nil
        let paceDelta = bar.paceDeltaPercent ?? 0
        let isOverdraft = hasPace && paceDelta < 0
        let tickPercent: Double? = hasPace
            ? (isRemainingMode ? bar.expectedRemainingPercent! : (100.0 - bar.expectedRemainingPercent!))
            : nil

        let barColor: Color = bar.usedPercent >= 85
            ? Color(red: 0.94, green: 0.30, blue: 0.38)
            : isOverdraft
                ? Color(red: 0.92, green: 0.68, blue: 0.12)
                : (isRemainingMode
                    ? Color(red: 0.10, green: 0.72, blue: 0.56)
                    : Color(red: 0.38, green: 0.42, blue: 0.95))

        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 4) {
                Text(bar.label + (isRemainingMode ? "剩余" : "已用"))
                    .font(.system(size: 10.5))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Spacer()
                HStack(spacing: 8) {
                    if hasPace {
                        Text(String(format: "%.1f%% %@", abs(paceDelta), isOverdraft ? "透支" : "预留"))
                            .font(.system(size: 10, weight: .medium))
                            .monospacedDigit()
                            .foregroundStyle(isOverdraft ? .orange : .secondary)
                    }
                    Text(
                        isRemainingMode
                            ? "剩 \(bar.remainingPercent)% · 已用 \(bar.usedPercent)%"
                            : "已用 \(bar.usedPercent)% · 剩 \(bar.remainingPercent)%"
                    )
                    .font(.system(size: 10.5, weight: .semibold))
                    .monospacedDigit()
                }
            }

            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(Color.primary.opacity(0.08))
                    Capsule()
                        .fill(barColor)
                        .frame(
                            width: max(
                                displayPercent > 0 ? 4 : 0,
                                geo.size.width * CGFloat(displayPercent) / 100.0
                            )
                        )
                    if let tick = tickPercent, tick > 1, tick < 99 {
                        Rectangle()
                            .fill(Color.primary.opacity(0.75))
                            .frame(width: 1.5, height: 8)
                            .offset(x: geo.size.width * CGFloat(tick) / 100.0 - 0.75)
                    }
                }
            }
            .frame(height: 6)
        }
    }
}
