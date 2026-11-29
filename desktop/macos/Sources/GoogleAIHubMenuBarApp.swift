import SwiftUI
import AppKit

@main
struct GoogleAIHubMenuBarApp: App {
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
    @State private var setupStatusMessage: String?
    @State private var setupIsError = false
    @State private var isFindingChromeExtension = false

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
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            MacUpdateInstaller.cleanupStaleBackups(nextTo: Bundle.main.bundleURL)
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
                Text("请在 Chrome 扩展「设置 → 桌面共享」中复制扩展 ID，点击下方「绑定 Chrome」完成注册并开启桌面共享。")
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
            Text("先自动查找，再点击「注册本地桥接」。回到 Chrome 扩展的设置，开启「桌面共享」。\n也可以从 Chrome 扩展的「设置 → 桌面共享」复制扩展 ID，粘贴到下方。")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .lineSpacing(3)

            HStack {
                TextField("Chrome 扩展 ID", text: $extensionIdInput)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 11, design: .monospaced))
                Button(isFindingChromeExtension ? "查找中…" : "自动查找") {
                    Task { await findChromeExtension() }
                }
            }
            .disabled(isFindingChromeExtension)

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

                Button("注册本地桥接") {
                    registerNativeHost()
                }
                .buttonStyle(.borderedProminent)
                .disabled(isFindingChromeExtension)
            }

            Spacer()
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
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

    @MainActor
    private func findChromeExtension() async {
        isFindingChromeExtension = true
        defer { isFindingChromeExtension = false }
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let chromeDirectory = appSupport.appendingPathComponent("Google/Chrome", isDirectory: true)
        let candidates = await Task.detached(priority: .userInitiated) {
            ChromeExtensionDiscovery.candidateIDs(in: chromeDirectory)
        }.value

        setupIsError = false
        if candidates.count == 1, let id = candidates.first {
            extensionIdInput = id
            setupStatusMessage = "找到一个 Google AI Hub 扩展。确认后点击「注册本地桥接」。"
        } else if candidates.isEmpty {
            extensionIdInput = ""
            setupStatusMessage = "未找到可识别的 Google AI Hub 扩展。请从你使用的 Chrome 扩展手动复制 ID。"
        } else {
            extensionIdInput = ""
            setupStatusMessage = "找到多个不同的 Google AI Hub 扩展。请从你使用的那一个手动复制 ID。"
        }
    }

    private func registerNativeHost() {
        let trimmed = extensionIdInput.trimmingCharacters(in: .whitespacesAndNewlines)
        let validRegex = try? NSRegularExpression(pattern: "^[a-p]{32}$")
        let range = NSRange(location: 0, length: trimmed.utf16.count)
        guard validRegex?.firstMatch(in: trimmed, range: range) != nil else {
            setupIsError = true
            setupStatusMessage = "扩展 ID 格式无效：需为 32 位小写字母（a-p）"
            return
        }

        let fm = FileManager.default
        let appSupport = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let binDir = appSupport.appendingPathComponent("GoogleAIHub/bin", isDirectory: true)
        let targetHost = binDir.appendingPathComponent("google-ai-hub-host")
        let chromeNmhDir = appSupport.appendingPathComponent("Google/Chrome/NativeMessagingHosts", isDirectory: true)
        let manifestURL = chromeNmhDir.appendingPathComponent("com.kirktools.google_ai_hub.json")

        let bundledHost = Bundle.main.bundleURL
            .appendingPathComponent("Contents/Helpers/google-ai-hub-host")

        do {
            try fm.createDirectory(at: binDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try fm.createDirectory(at: chromeNmhDir, withIntermediateDirectories: true)

            if fm.fileExists(atPath: bundledHost.path) {
                if fm.fileExists(atPath: targetHost.path) {
                    try fm.removeItem(at: targetHost)
                }
                try fm.copyItem(at: bundledHost, to: targetHost)
                try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: targetHost.path)
            } else if !fm.isExecutableFile(atPath: targetHost.path) {
                setupIsError = true
                setupStatusMessage = "未找到内嵌宿主程序，请先运行 bridge/macos/install-macos.sh"
                return
            }

            let manifest: [String: Any] = [
                "name": "com.kirktools.google_ai_hub",
                "description": "Google AI Hub local read-only desktop snapshot bridge",
                "path": targetHost.path,
                "type": "stdio",
                "allowed_origins": ["chrome-extension://\(trimmed)/"]
            ]
            let data = try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys])
            try data.write(to: manifestURL, options: .atomic)
            try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: manifestURL.path)

            setupIsError = false
            setupStatusMessage = "已注册桥接！请回到 Chrome 扩展设置开启「桌面共享」。"
        } catch {
            setupIsError = true
            setupStatusMessage = "注册失败：\(error.localizedDescription)"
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
