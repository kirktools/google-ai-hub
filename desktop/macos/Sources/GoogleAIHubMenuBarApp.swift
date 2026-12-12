import SwiftUI
import AppKit
import Combine
import QuartzCore

enum L10n {
    static let isEnglish: Bool = {
        let lang = (Locale.preferredLanguages.first ?? Locale.current.identifier).lowercased()
        return !lang.hasPrefix("zh")
    }()

    static func t(_ zh: String, _ en: String) -> String {
        isEnglish ? en : zh
    }
}

@main
struct GoogleAIHubMenuBarApp: App {
    @NSApplicationDelegateAdaptor(ChromeBindingDelegate.self) private var chromeBinding

    var body: some Scene {
        Settings {
            EmptyView()
        }
    }
}

/// 原生 AppKit 菜单栏控制器：
/// 1. 直接使用 NSStatusBarButton.image（不添加自定义 subview、不挂载 60fps CABasicAnimation），
///    避免在多显示器环境下触发 AppKit NSStatusItemReplicant 60fps 软件截屏（_redrawReplicantSnapshot）。
/// 2. NSPopover 关闭时释放 contentViewController，杜绝隐藏面板中的 SwiftUI 动画残留占用 CPU。
@MainActor
final class StatusBarController: NSObject, NSPopoverDelegate {
    private let store = SnapshotStore()
    private let updates = UpdateStore()
    private let launchAtLogin = LaunchAtLoginStore()
    private let statusItem: NSStatusItem
    private let popover: NSPopover
    private var cancellables: Set<AnyCancellable> = []

    private static let breatheLevelCount = 4
    private static let breatheLevels: [CGFloat] = (0..<breatheLevelCount).map { idx in
        let t = Double(idx) / Double(breatheLevelCount - 1)
        let ease = (1.0 - cos(t * .pi)) * 0.5
        return CGFloat(0.28 + ease * 0.72)
    }
    /// 往返 6 步柔和呼吸（3 -> 2 -> 1 -> 0 -> 1 -> 2），0.28s/步 ≈ 3.6 FPS，约 1.68 秒一个周期
    private static let breatheSequence: [Int] = Array((0..<breatheLevelCount).reversed()) + Array(1..<(breatheLevelCount - 1))

    private var pulseTimer: Timer?
    private var pulseStep: Int = 0
    private var currentDual: (top: Int, bottom: Int)?
    private var lastBaseKey: BaseKey?

    private struct BaseKey: Equatable {
        let topPercent: Int?
        let bottomPercent: Int?
        let isRunning: Bool
    }

    override init() {
        self.statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        self.popover = NSPopover()
        super.init()

        popover.behavior = .transient
        popover.animates = true
        popover.contentSize = NSSize(width: 372, height: 500)
        popover.delegate = self

        if let button = statusItem.button {
            button.imagePosition = .imageLeading
            button.target = self
            button.action = #selector(togglePopover(_:))
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }

        store.$loadState
            .combineLatest(store.$isAgyRunning)
            .receive(on: RunLoop.main)
            .sink { [weak self] _, _ in
                self?.syncMenuBarPresentation()
            }
            .store(in: &cancellables)

        syncMenuBarPresentation()
    }

    deinit {
        pulseTimer?.invalidate()
    }

    @objc private func togglePopover(_ sender: AnyObject?) {
        guard let button = statusItem.button else { return }
        if popover.isShown {
            popover.performClose(sender)
        } else {
            store.reloadIfChanged()
            launchAtLogin.refresh()
            if popover.contentViewController == nil {
                popover.contentViewController = NSHostingController(
                    rootView: MenuBarContentView(store: store, updates: updates, launchAtLogin: launchAtLogin)
                )
            }
            popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
            popover.contentViewController?.view.window?.makeKey()
        }
    }

    func popoverDidClose(_ notification: Notification) {
        // 面板关闭后立即释放 SwiftUI 视图树，确保后台零动画/零渲染占用
        popover.contentViewController = nil
    }

    private func updatePulseTimer(isRunning: Bool, hasDual: Bool) {
        if isRunning && hasDual {
            guard pulseTimer == nil else { return }
            pulseStep = 0
            // 仅切换预光栅化的 button.image（不改 title / accessibilityLabel），模仿 RunCat 轻量化切帧
            let t = Timer.scheduledTimer(withTimeInterval: 0.28, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self, let dual = self.currentDual, let button = self.statusItem.button else { return }
                    self.pulseStep = (self.pulseStep + 1) % Self.breatheSequence.count
                    let levelIdx = Self.breatheSequence[self.pulseStep]
                    button.image = MenuBarBitmapCache.shared.image(
                        topPercent: dual.top,
                        bottomPercent: dual.bottom,
                        isRunning: true,
                        levelIndex: levelIdx,
                        alpha: Self.breatheLevels[levelIdx]
                    )
                }
            }
            t.tolerance = 0.06
            pulseTimer = t
        } else {
            pulseTimer?.invalidate()
            pulseTimer = nil
            pulseStep = 0
        }
    }

    private func syncMenuBarPresentation() {
        guard let button = statusItem.button else { return }
        let dual = store.menuBarDualBars
        let isRunning = store.isAgyRunning

        currentDual = dual.map { ($0.topPercent, $0.bottomPercent) }
        updatePulseTimer(isRunning: isRunning, hasDual: dual != nil)

        let baseKey = BaseKey(
            topPercent: dual?.topPercent,
            bottomPercent: dual?.bottomPercent,
            isRunning: isRunning
        )
        guard baseKey != lastBaseKey else { return }
        lastBaseKey = baseKey

        button.setAccessibilityLabel(
            isRunning
                ? L10n.t("Google AI Hub 用量（AGY 运行中）", "Google AI Hub Usage (AGY Running)")
                : L10n.t("Google AI Hub 用量", "Google AI Hub Usage")
        )

        if let dual {
            if !button.title.isEmpty {
                button.title = ""
            }
            let levelIdx = isRunning ? Self.breatheSequence[pulseStep] : (Self.breatheLevelCount - 1)
            button.image = MenuBarBitmapCache.shared.image(
                topPercent: dual.topPercent,
                bottomPercent: dual.bottomPercent,
                isRunning: isRunning,
                levelIndex: levelIdx,
                alpha: isRunning ? Self.breatheLevels[levelIdx] : 1.0
            )
        } else {
            let icon = NSImage(systemSymbolName: "sparkles", accessibilityDescription: nil)
            icon?.isTemplate = true
            button.image = icon
            button.title = isRunning ? " AI Hub·" : " AI Hub"
        }
    }
}

/// 缓存 2x Retina 模板位图（8 档平滑呼吸帧），切帧时零 BezierPath 与 CoreText 重绘
private final class MenuBarBitmapCache {
    static let shared = MenuBarBitmapCache()

    private struct Key: Hashable {
        let topPercent: Int
        let bottomPercent: Int
        let isRunning: Bool
        let levelIndex: Int
    }

    private var cache: [Key: NSImage] = [:]

    func image(topPercent: Int, bottomPercent: Int, isRunning: Bool, levelIndex: Int, alpha: CGFloat) -> NSImage {
        let clampedTop = max(0, min(100, topPercent))
        let clampedBottom = max(0, min(100, bottomPercent))
        let key = Key(
            topPercent: clampedTop,
            bottomPercent: clampedBottom,
            isRunning: isRunning,
            levelIndex: isRunning ? levelIndex : -1
        )
        if let hit = cache[key] {
            return hit
        }
        if cache.count >= 24 {
            cache.removeAll(keepingCapacity: true)
        }
        let img = renderDualBarMenuIcon(
            topPercent: clampedTop,
            bottomPercent: clampedBottom,
            isRunning: isRunning,
            breatheAlpha: isRunning ? alpha : 1.0
        )
        cache[key] = img
        return img
    }
}

private enum AppIconCache {
    static let image: NSImage? = {
        guard let iconURL = Bundle.main.url(forResource: "AppIcon", withExtension: "icns") else {
            return nil
        }
        return NSImage(contentsOf: iconURL)
    }()
}

/// 面板内绿点呼吸指示器：使用 SwiftUI/CoreAnimation 原生动画，面板关闭时随 contentViewController 一并释放
private struct BreathingDotView: View {
    let size: CGFloat
    @State private var dimmed = false

    var body: some View {
        Circle()
            .fill(Color.green)
            .frame(width: size, height: size)
            .opacity(dimmed ? 0.30 : 1.0)
            .onAppear {
                withAnimation(.easeInOut(duration: 1.0).repeatForever(autoreverses: true)) {
                    dimmed = true
                }
            }
    }
}

/// 在 macOS 菜单栏绘制 2x Retina 原生模板位图（自动适配浅色纯黑 / 深色纯白）：
/// 左侧 4 角星 Logo + 中间上下双进度条（上 5h / 下每周）+ 右侧紧凑双行百分比
private func renderDualBarMenuIcon(
    topPercent: Int,
    bottomPercent: Int,
    isRunning: Bool,
    breatheAlpha: CGFloat
) -> NSImage {
    let topText = "\(max(0, min(100, topPercent)))%"
    let bottomText = "\(max(0, min(100, bottomPercent)))%"

    let width: CGFloat = 76
    let height: CGFloat = 18
    let scale: CGFloat = max(2.0, NSScreen.main?.backingScaleFactor ?? 2.0)
    let pixelW = Int((width * scale).rounded())
    let pixelH = Int((height * scale).rounded())

    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: pixelW,
        pixelsHigh: pixelH,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .calibratedRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else {
        return NSImage(size: NSSize(width: width, height: height))
    }
    rep.size = NSSize(width: width, height: height)

    NSGraphicsContext.saveGraphicsState()
    if let ctx = NSGraphicsContext(bitmapImageRep: rep) {
        NSGraphicsContext.current = ctx
        ctx.imageInterpolation = .high

        let solid = NSColor.black
        let track = NSColor.black.withAlphaComponent(0.28)
        let starColor = isRunning ? NSColor.black.withAlphaComponent(max(0.28, min(1.0, breatheAlpha))) : solid

        // 1. 左侧四芒星 Logo（居中 12x12；AGY 运行中时微闪提示）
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
        starColor.setFill()
        star.fill()

        if isRunning {
            let dotR: CGFloat = 1.45 + 0.55 * max(0.0, min(1.0, (breatheAlpha - 0.28) / 0.72))
            let dotRect = NSRect(x: cx + 4.4 - dotR, y: cy + 4.6 - dotR, width: dotR * 2, height: dotR * 2)
            starColor.setFill()
            NSBezierPath(ovalIn: dotRect).fill()
        }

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
    }
    NSGraphicsContext.restoreGraphicsState()

    let image = NSImage(size: NSSize(width: width, height: height))
    image.addRepresentation(rep)
    image.isTemplate = true
    return image
}

struct MenuBarContentView: View {
    @ObservedObject var store: SnapshotStore
    @ObservedObject var updates: UpdateStore
    @ObservedObject var launchAtLogin: LaunchAtLoginStore
    @State private var showUpdates = false
    @State private var showBridgeSetup = false
    @State private var showSettings = false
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
            } else if showSettings {
                settingsView
            } else {
                contentBodyView
            }

            Divider()
            footerView
        }
        .frame(width: 372, height: 500)
        .onAppear {
            // 每次展开菜单栏面板时按需补读一次，兜底任何文件系统事件遗漏
            store.reloadIfChanged()
            launchAtLogin.refresh()
        }
        .task {
            await updates.check()
        }
    }

    private var settingsView: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(L10n.t("偏好设置", "Preferences"))
                .font(.system(size: 13, weight: .semibold))

            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .center, spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L10n.t("开机自启动", "Launch at Login"))
                            .font(.system(size: 12, weight: .medium))
                        Text(
                            L10n.t(
                                "登录 macOS 时自动在菜单栏启动 Google AI Hub。",
                                "Automatically start Google AI Hub in the menu bar when you sign in."
                            )
                        )
                            .font(.system(size: 10.5))
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 8)
                    Toggle(
                        L10n.t("开机自启动", "Launch at Login"),
                        isOn: Binding(
                            get: { launchAtLogin.isEnabled },
                            set: { launchAtLogin.setEnabled($0) }
                        )
                    )
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.small)
                }

                if launchAtLogin.requiresApproval {
                    Text(
                        L10n.t(
                            "需要系统授权：请在「系统设置 → 通用 → 登录项」中允许 Google AI Hub。",
                            "Approval required: allow Google AI Hub in System Settings → General → Login Items."
                        )
                    )
                        .font(.system(size: 10.5))
                        .foregroundStyle(.orange)
                        .fixedSize(horizontal: false, vertical: true)

                    Button(L10n.t("打开登录项设置", "Open Login Items Settings")) {
                        launchAtLogin.openSystemSettings()
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
                } else if let error = launchAtLogin.errorMessage {
                    Text(error)
                        .font(.system(size: 10.5))
                        .foregroundStyle(.red)
                        .fixedSize(horizontal: false, vertical: true)
                }

                if !launchAtLogin.requiresApproval {
                    Button(L10n.t("在系统设置中管理登录项", "Manage in System Settings")) {
                        launchAtLogin.openSystemSettings()
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 10.5))
                    .foregroundStyle(Color.accentColor)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(NSColor.controlBackgroundColor))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(Color.primary.opacity(0.08), lineWidth: 0.75)
            )
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .center, spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L10n.t("优先本机 agy CLI", "Prefer local agy CLI"))
                            .font(.system(size: 12, weight: .medium))
                        Text(
                            L10n.t(
                                "每 \(store.refreshIntervalMinutes) 分钟或对话结束时通过本机 agy 同步 Antigravity 额度。",
                                "Sync Antigravity quota via local agy every \(store.refreshIntervalMinutes)m or on Stop hook."
                            )
                        )
                            .font(.system(size: 10.5))
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 8)
                    Toggle(
                        L10n.t("优先本机 agy CLI", "Prefer local agy CLI"),
                        isOn: Binding(
                            get: { store.preferLocalAgyCli },
                            set: { store.setPreferLocalAgyCli($0) }
                        )
                    )
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.small)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(NSColor.controlBackgroundColor))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(Color.primary.opacity(0.08), lineWidth: 0.75)
            )
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

            Button(L10n.t("返回看板", "Dashboard")) {
                showSettings = false
            }
            .buttonStyle(.bordered)

            Spacer()
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .onAppear {
            launchAtLogin.refresh()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            launchAtLogin.refresh()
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
            if let nsIcon = AppIconCache.image {
                Image(nsImage: nsIcon)
                    .resizable()
                    .interpolation(.high)
                    .frame(width: 28, height: 28)
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            } else {
                Image(systemName: "sparkles")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 28, height: 28)
                    .background(
                        LinearGradient(
                            colors: [Color.blue, Color.indigo, Color.purple],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            }

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text("Google AI Hub")
                        .font(.system(size: 13.5, weight: .semibold))
                    if case .loaded(let snap) = store.loadState {
                        Text(snap.plan.name)
                            .font(.system(size: 10, weight: .semibold))
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(Color.accentColor.opacity(0.14))
                            .foregroundStyle(Color.accentColor)
                            .clipShape(Capsule())
                    }
                    if store.isAgyRunning {
                        HStack(spacing: 4) {
                            BreathingDotView(size: 6)
                            Text(
                                store.agyActiveCount > 1
                                    ? L10n.t("AGY 运行中(\(store.agyActiveCount))", "AGY Active (\(store.agyActiveCount))")
                                    : L10n.t("AGY 运行中", "AGY Active")
                            )
                                .font(.system(size: 9.5, weight: .semibold))
                        }
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color.green.opacity(0.14))
                        .foregroundStyle(.green)
                        .clipShape(Capsule())
                    }
                }
                if case .loaded(let snap) = store.loadState {
                    let subText: String = {
                        let rel = SnapshotStore.formatRelativeTime(snap.exportedAt)
                        if !store.hasChromeSnapshot && store.antigravitySource == "agy_cli" {
                            return L10n.t("本机 agy 更新：\(rel)", "Local agy: \(rel)")
                        }
                        if store.antigravitySource == "agy_cli" {
                            return L10n.t("Chrome 快照：\(rel) · AGY 本机 CLI", "Chrome: \(rel) · AGY local CLI")
                        }
                        return L10n.t("快照更新：\(rel)", "Snapshot: \(rel)")
                    }()
                    Text(subText)
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                } else {
                    Text(
                        store.preferLocalAgyCli
                            ? L10n.t("本机 agy CLI / 本地快照", "Local agy CLI / Snapshot")
                            : L10n.t("本地只读快照", "Local read-only snapshot")
                    )
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                }
            }

            Spacer()

            HStack(spacing: 8) {
                Button {
                    store.reloadNow(refreshBinaryCheck: true)
                    if store.preferLocalAgyCli && store.agyAvailable {
                        store.refreshAgyUsageNow(reason: .manual, force: true)
                    }
                } label: {
                    if store.isAgySyncing {
                        ProgressView()
                            .controlSize(.mini)
                            .frame(width: 14, height: 14)
                    } else {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 12, weight: .medium))
                    }
                }
                .buttonStyle(.borderless)
                .disabled(store.isAgySyncing)
                .help(
                    store.preferLocalAgyCli
                        ? L10n.t("重新读取快照并刷新本机 agy 额度", "Reload snapshot & refresh local agy")
                        : L10n.t("重新读取本地快照", "Reload local snapshot")
                )

                Button {
                    showUpdates = false
                    showBridgeSetup = false
                    showSettings.toggle()
                    if showSettings {
                        launchAtLogin.refresh()
                    }
                } label: {
                    Image(systemName: showSettings ? "gearshape.fill" : "gearshape")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(showSettings ? Color.accentColor : Color.primary)
                }
                .buttonStyle(.borderless)
                .help(L10n.t("偏好设置（开机自启动等）", "Preferences (Launch at Login, etc.)"))
            }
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
                Text(L10n.t("尚未检测到本地共享快照", "No local shared snapshot found"))
                    .font(.system(size: 13, weight: .semibold))
                Text(
                    L10n.t(
                        "Chrome 应用商店正式版已默认自动绑定：直接打开 Chrome 扩展的「设置 → 桌面共享」开启开关即可。若使用本地解压版，可点击下方「绑定 Chrome 扩展」。",
                        "Official Chrome Web Store extension is bound automatically: just enable Settings → Desktop Sharing in Chrome. For unpacked builds, click \"Bind Chrome Extension\" below."
                    )
                )
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
                if let hint = localAgyHintText {
                    Text(hint)
                        .font(.system(size: 10.5))
                        .foregroundStyle(.orange)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)
                }
                HStack(spacing: 8) {
                    if store.preferLocalAgyCli && store.agyAvailable {
                        Button(store.isAgySyncing ? L10n.t("同步中…", "Syncing…") : L10n.t("先同步本机 agy", "Sync local agy")) {
                            store.refreshAgyUsageNow(reason: .manual, force: true)
                        }
                        .buttonStyle(.bordered)
                        .disabled(store.isAgySyncing)
                    }
                    Button(L10n.t("绑定 Chrome 扩展", "Bind Chrome Extension")) {
                        showBridgeSetup = true
                    }
                    .buttonStyle(.borderedProminent)
                }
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
                    localAgyBarView
                    ForEach(snapshot.cardOrder, id: \.self) { id in
                        if let platform = snapshot.platforms[id] {
                            PlatformCardView(
                                platform: platform,
                                isRemainingMode: snapshot.progressBarMode != "used",
                                showUsagePace: snapshot.showUsagePace ?? true,
                                isAgyRunning: id == "antigravity" && store.isAgyRunning
                            )
                        }
                    }
                }
                .padding(12)
            }
        }
    }

    @ViewBuilder
    private var localAgyBarView: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 8) {
                Toggle(isOn: Binding(
                    get: { store.preferLocalAgyCli },
                    set: { store.setPreferLocalAgyCli($0) }
                )) {
                    Text(
                        L10n.t(
                            "优先本机 agy CLI（\(store.refreshIntervalMinutes) 分钟 / Stop 钩子）",
                            "Prefer local agy CLI (\(store.refreshIntervalMinutes)m / Stop hook)"
                        )
                    )
                        .font(.system(size: 10.5))
                }
                .toggleStyle(.checkbox)

                Spacer()

                if store.preferLocalAgyCli && store.agyAvailable {
                    Button(store.isAgySyncing ? L10n.t("同步中…", "Syncing…") : L10n.t("同步 agy", "Sync agy")) {
                        store.refreshAgyUsageNow(reason: .manual, force: true)
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(Color.accentColor)
                    .disabled(store.isAgySyncing)
                }
            }

            if let hint = localAgyHintText {
                Text(hint)
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 8)
        .background(Color(NSColor.controlBackgroundColor).opacity(0.72))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Color.primary.opacity(0.07), lineWidth: 0.75)
        )
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private var localAgyHintText: String? {
        guard store.preferLocalAgyCli else { return nil }
        if !store.agyAvailable {
            return "未检测到受信任路径下的本机 agy CLI，已自动使用 Chrome 快照兜底。"
        }
        if store.antigravitySource == "agy_cli" {
            if !store.hasChromeSnapshot {
                return "当前仅展示本机 Antigravity 额度；绑定 Chrome 扩展可同步其余 6 个平台。"
            }
            return "Antigravity 卡片优先取自本机 agy CLI；若与 Chrome 登录账号不同请留意区分。"
        }
        if store.antigravitySource == "chrome_fallback" {
            let reason: String
            switch store.agyLastErrorCode {
            case "not_installed": reason = "未检测到本机 agy CLI"
            case "auth_required": reason = "本机 agy 未登录或登录已过期（请先运行 agy 登录）"
            case "timeout": reason = "本机 agy 查询超时"
            case "exec_failed": reason = "本机 agy 查询失败（请确认已登录）"
            case "parse_failed": reason = "本机 agy 输出暂不可解析"
            default: reason = "本机 agy 尚未完成首次同步"
            }
            return "\(reason)，当前显示 Chrome 快照兜底。"
        }
        if !store.hasChromeSnapshot, let err = store.agyLastErrorCode {
            switch err {
            case "auth_required":
                return "本机 agy 未登录或登录已过期，请先运行 agy 登录，或绑定 Chrome 扩展。"
            case "timeout":
                return "本机 agy 查询超时，请稍后重试或绑定 Chrome 扩展。"
            case "exec_failed":
                return "本机 agy 查询失败，请确认已登录 agy 或绑定 Chrome 扩展。"
            default:
                return nil
            }
        }
        return nil
    }

    @ViewBuilder
    private var bridgeSetupView: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("绑定 Chrome 扩展")
                .font(.system(size: 13, weight: .semibold))

            if let id = registeredChromeExtensionID {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Text(L10n.t("已注册扩展 ID", "Registered Extension ID"))
                            .font(.system(size: 11, weight: .semibold))
                        Text(
                            ChromeBridgeBinding.isOfficialStoreID(id)
                                ? L10n.t("Chrome 应用商店正式版", "Chrome Web Store")
                                : L10n.t("自定义 / 本地解压版", "Custom / Unpacked")
                        )
                            .font(.system(size: 10, weight: .medium))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(
                                ChromeBridgeBinding.isOfficialStoreID(id)
                                    ? Color.green.opacity(0.14)
                                    : Color.secondary.opacity(0.14)
                            )
                            .foregroundStyle(ChromeBridgeBinding.isOfficialStoreID(id) ? Color.green : Color.secondary)
                            .clipShape(Capsule())
                    }
                    Text(id)
                        .font(.system(size: 11, design: .monospaced))
                        .textSelection(.enabled)
                    if ChromeBridgeBinding.isOfficialStoreID(id) {
                        Text(
                            L10n.t(
                                "已绑定 Chrome 应用商店正式版（仅限 Google Chrome）。回到 Chrome 扩展的「设置 → 桌面共享」开启开关即可同步快照。",
                                "Bound to the official Chrome Web Store extension (Google Chrome only). Enable Settings → Desktop Sharing in Chrome to sync snapshots."
                            )
                        )
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                            .lineSpacing(3)
                            .padding(.top, 2)
                    } else {
                        Button(L10n.t("切换为 Chrome 应用商店正式版", "Switch to Chrome Web Store Build")) {
                            registerOfficialStoreHost(replacing: id)
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .padding(.top, 4)
                    }
                }
            } else {
                Text(
                    L10n.t(
                        "推荐使用 Chrome 应用商店正式版（仅限 Google Chrome），点击下方按钮一键绑定，无需复制扩展 ID。",
                        "Recommended: one-click bind the official Chrome Web Store extension (Google Chrome only), no Extension ID copy needed."
                    )
                )
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineSpacing(3)

                Button(L10n.t("一键绑定 Chrome 应用商店版", "Bind Chrome Web Store Build")) {
                    registerOfficialStoreHost(replacing: nil)
                }
                .buttonStyle(.borderedProminent)

                Divider()
                    .padding(.vertical, 2)

                Text(
                    L10n.t(
                        "开发者 / 本地解压版可输入自定义扩展 ID，或在扩展「桌面共享」点「绑定到 Mac」：",
                        "Developers / unpacked builds: enter a custom Extension ID or click \"Bind to Mac\" in the extension:"
                    )
                )
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineSpacing(3)
                TextField(L10n.t("输入要注册的自定义 Chrome 扩展 ID", "Enter custom Chrome Extension ID"), text: $extensionIdInput)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 11, design: .monospaced))
            }

            if let msg = setupStatusMessage {
                Text(msg)
                    .font(.system(size: 11))
                    .foregroundStyle(setupIsError ? .red : .green)
            }

            HStack {
                Button(L10n.t("返回看板", "Dashboard")) {
                    showBridgeSetup = false
                }
                .buttonStyle(.bordered)

                Spacer()

                if let id = registeredChromeExtensionID {
                    Button(L10n.t("移除绑定", "Remove Binding"), role: .destructive) {
                        extensionIDToRemove = id
                        showRemoveBindingConfirmation = true
                    }
                    .buttonStyle(.bordered)
                } else {
                    Button(L10n.t("注册自定义 ID", "Register Custom ID")) {
                        registerNativeHost()
                    }
                    .buttonStyle(.bordered)
                    .disabled(extensionIdInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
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
            Button(showBridgeSetup ? L10n.t("看板", "Dashboard") : L10n.t("绑定 Chrome", "Bind Chrome")) {
                showUpdates = false
                showSettings = false
                showBridgeSetup.toggle()
            }
            .buttonStyle(.borderless)
            .font(.system(size: 11))

            Button(L10n.t("快照目录", "Snapshots")) {
                NSWorkspace.shared.open(store.snapshotDirURL)
            }
            .buttonStyle(.borderless)
            .font(.system(size: 11))

            Button(
                showUpdates
                    ? L10n.t("返回看板", "Dashboard")
                    : updates.shouldNotify
                        ? L10n.t("发现新版本", "Update Available")
                        : L10n.t("检查更新", "Updates")
            ) {
                showUpdates.toggle()
                showBridgeSetup = false
                showSettings = false
                if showUpdates && !updates.shouldNotify {
                    Task { await updates.check(force: true) }
                }
            }
            .buttonStyle(.borderless)
            .font(.system(size: 11))

            Spacer()

            Button(L10n.t("退出", "Quit")) {
                NSApplication.shared.terminate(nil)
            }
            .buttonStyle(.borderless)
            .font(.system(size: 11))
            .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
    }

    private func registerOfficialStoreHost(replacing previousID: String?) {
        do {
            try ChromeBridgeBinding.register(ChromeBridgeBinding.officialStoreExtensionID, replacing: previousID)
            setupIsError = false
            setupStatusMessage = L10n.t(
                "已绑定 Chrome 应用商店正式版。回到 Chrome 扩展开启「桌面共享」，已开启时点击「发布快照」。",
                "Bound to the official Chrome Web Store extension. Enable Desktop Sharing in Chrome, or click \"Publish Snapshot\"."
            )
        } catch {
            setupIsError = true
            setupStatusMessage = L10n.t("绑定失败：\(error.localizedDescription)", "Binding failed: \(error.localizedDescription)")
        }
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
    var isAgyRunning: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 6) {
                Text(platform.title)
                    .font(.system(size: 12, weight: .semibold))
                if isAgyRunning {
                    HStack(spacing: 3) {
                        BreathingDotView(size: 5.5)
                        Text(L10n.t("消耗中", "Active"))
                            .font(.system(size: 9.5, weight: .medium))
                    }
                    .padding(.horizontal, 5)
                    .padding(.vertical, 1.5)
                    .background(Color.green.opacity(0.14))
                    .foregroundStyle(.green)
                    .clipShape(Capsule())
                }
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
                                .foregroundStyle(Color.accentColor)
                        }
                    }
                }
            }

            HStack {
                Text(
                    platform.isCached
                        ? L10n.t(
                            "上次成功：\(SnapshotStore.formatRelativeTime(platform.lastSuccessAt))（缓存）",
                            "Last synced: \(SnapshotStore.formatRelativeTime(platform.lastSuccessAt)) (cached)"
                        )
                        : L10n.t(
                            "更新：\(SnapshotStore.formatRelativeTime(platform.lastSuccessAt))",
                            "Updated: \(SnapshotStore.formatRelativeTime(platform.lastSuccessAt))"
                        )
                )
                .font(.system(size: 10))
                .foregroundStyle(.secondary)
                Spacer()
                if let sourceLabel = platform.sourceLabel, !sourceLabel.isEmpty {
                    Text(sourceLabel)
                        .font(.system(size: 9.5))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .overlay(
                            Capsule()
                                .stroke(Color.primary.opacity(0.12), lineWidth: 0.8)
                        )
                }
            }
        }
        .padding(12)
        .background(Color(NSColor.controlBackgroundColor))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(Color.primary.opacity(0.08), lineWidth: 0.75)
        )
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    @ViewBuilder
    private var statusBadge: some View {
        let (text, color): (String, Color) = {
            if platform.isCached { return (L10n.t("刷新失败 · 缓存", "Failed · Cached"), .orange) }
            switch platform.status {
            case "synced": return (L10n.t("已同步", "Synced"), .green)
            case "unauthenticated": return (L10n.t("未登录", "Signed out"), .red)
            case "fallback": return (L10n.t("刷新失败", "Failed"), .orange)
            default: return (L10n.t("待同步", "Pending"), .gray)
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
                ? Color(red: 0.94, green: 0.65, blue: 0.08)
                : (isRemainingMode
                    ? Color(red: 0.08, green: 0.73, blue: 0.52)
                    : Color.accentColor)

        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                Text(bar.label + (L10n.isEnglish ? (isRemainingMode ? " left" : " used") : (isRemainingMode ? "剩余" : "已用")))
                    .font(.system(size: 10.5))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Spacer()
                HStack(spacing: 8) {
                    if hasPace {
                        Text(
                            String(
                                format: "%.1f%% %@",
                                abs(paceDelta),
                                isOverdraft ? L10n.t("透支", "ahead") : L10n.t("预留", "reserve")
                            )
                        )
                            .font(.system(size: 10, weight: .medium))
                            .monospacedDigit()
                            .foregroundStyle(isOverdraft ? .orange : Color(red: 0.08, green: 0.73, blue: 0.52))
                    }
                    Text(
                        L10n.isEnglish
                            ? (isRemainingMode
                                ? "\(bar.remainingPercent)% left · \(bar.usedPercent)% used"
                                : "\(bar.usedPercent)% used · \(bar.remainingPercent)% left")
                            : (isRemainingMode
                                ? "剩 \(bar.remainingPercent)% · 已用 \(bar.usedPercent)%"
                                : "已用 \(bar.usedPercent)% · 剩 \(bar.remainingPercent)%")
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
                        .animation(.spring(response: 0.38, dampingFraction: 1.0), value: displayPercent)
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
