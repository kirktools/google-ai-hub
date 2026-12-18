import Foundation
import Combine
import Darwin

struct DesktopSnapshot: Decodable {
    let schemaVersion: Int
    let publisherId: String
    let exportedAt: Double
    let plan: SnapshotPlan
    let progressBarMode: String
    let showUsagePace: Bool?
    let cardOrder: [String]
    let platforms: [String: SnapshotPlatform]
}

struct SnapshotPlan: Decodable {
    let id: String
    let name: String
    let source: String
    let resetDay: Int?
    let daysUntilReset: Int?
}

struct SnapshotPlatform: Codable, Identifiable {
    let id: String
    let title: String
    let status: String
    let isCached: Bool
    let lastSuccessAt: Double?
    let lastAttemptAt: Double?
    let summaryText: String
    let groups: [SnapshotQuotaGroup]
    var source: String? = nil
    var sourceLabel: String? = nil
}

struct SnapshotQuotaGroup: Codable {
    let title: String
    let bars: [SnapshotBar]
    let resetText: String?
}

struct SnapshotBar: Codable {
    let key: String
    let label: String
    let usedPercent: Int
    let remainingPercent: Int
    let expectedRemainingPercent: Double?
    let paceDeltaPercent: Double?
}

enum SnapshotLoadState {
    case missing
    case corrupted(String)
    case loaded(DesktopSnapshot)
}

final class SnapshotStore: ObservableObject {
    @Published var loadState: SnapshotLoadState = .missing
    @Published var lastReloadedAt: Date?
    @Published var preferLocalAgyCli: Bool = true
    @Published var refreshIntervalMinutes: Int = AgyLocalService.defaultRefreshMinutes
    @Published var agyAvailable: Bool = false
    @Published var isAgySyncing: Bool = false
    @Published var agyLastErrorCode: String? = nil
    @Published var agyLastFetchedAt: Double? = nil
    @Published var hasChromeSnapshot: Bool = false
    @Published var antigravitySource: String = "none"
    @Published var isAgyRunning: Bool = false
    @Published var agyActiveCount: Int = 0

    let snapshotDirURL: URL
    let snapshotFileURL: URL

    private struct FileFingerprint: Equatable {
        let modifiedAt: TimeInterval
        let size: UInt64
    }

    private var dirFD: Int32 = -1
    private var dirSource: DispatchSourceFileSystemObject?
    private var debounceWorkItem: DispatchWorkItem?
    private var periodicTimer: Timer?
    private var lastSnapshotFP: FileFingerprint?
    private var lastUsageFP: FileFingerprint?
    private var lastConfigFP: FileFingerprint?
    private var lastActivityFP: FileFingerprint?
    private let watchQueue = DispatchQueue(label: "com.kirktools.google-ai-hub.snapshot-watch")
    private let agyQueue = DispatchQueue(label: "com.kirktools.google-ai-hub.agy-sync", qos: .utility)

    init() {
        if let customPath = ProcessInfo.processInfo.environment["GOOGLE_AI_HUB_SNAPSHOT_PATH"],
           !customPath.isEmpty {
            let fileURL = URL(fileURLWithPath: customPath)
            self.snapshotFileURL = fileURL
            self.snapshotDirURL = fileURL.deletingLastPathComponent()
        } else {
            let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
            let dir = appSupport.appendingPathComponent("GoogleAIHub", isDirectory: true)
            self.snapshotDirURL = dir
            self.snapshotFileURL = dir.appendingPathComponent("snapshot.json", isDirectory: false)
        }

        ensureDirExists()
        syncBundledNativeHostIfInstalled()
        reloadNow(refreshBinaryCheck: true)
        startWatchingParentDirectory()
        startPeriodicScheduler()
    }

    /// 若用户之前已注册过本地桥接宿主，App 升级启动时自动将包内新版宿主原子同步过去
    private func syncBundledNativeHostIfInstalled() {
        let fm = FileManager.default
        let bundledHost = Bundle.main.bundleURL
            .appendingPathComponent("Contents/Helpers/google-ai-hub-host")
        let targetHost = snapshotDirURL
            .appendingPathComponent("bin/google-ai-hub-host")
        guard fm.isExecutableFile(atPath: bundledHost.path),
              fm.fileExists(atPath: targetHost.path),
              let bundledData = try? Data(contentsOf: bundledHost) else {
            return
        }
        if let existingData = try? Data(contentsOf: targetHost), existingData == bundledData {
            return
        }
        let tmpURL = targetHost.deletingLastPathComponent()
            .appendingPathComponent("google-ai-hub-host.tmp.\(ProcessInfo.processInfo.processIdentifier)")
        do {
            try bundledData.write(to: tmpURL, options: .atomic)
            try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: tmpURL.path)
            _ = Darwin.rename(tmpURL.path, targetHost.path)
        } catch {
            try? fm.removeItem(at: tmpURL)
        }
    }

    deinit {
        stopWatching()
        periodicTimer?.invalidate()
    }

    private func ensureDirExists() {
        let fm = FileManager.default
        if !fm.fileExists(atPath: snapshotDirURL.path) {
            try? fm.createDirectory(
                at: snapshotDirURL,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
        }
    }

    /// 监听父目录（而非文件本身），确保原子 rename 替换 inode 时也能稳定收到通知
    private func startWatchingParentDirectory() {
        stopWatching()
        ensureDirExists()

        let fd = Darwin.open(snapshotDirURL.path, O_EVTONLY)
        guard fd >= 0 else { return }
        dirFD = fd

        let source = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: fd,
            eventMask: [.write, .rename, .delete, .extend, .attrib],
            queue: watchQueue
        )

        source.setEventHandler { [weak self] in
            self?.scheduleDebouncedReload()
        }

        source.setCancelHandler { [weak self] in
            if let fd = self?.dirFD, fd >= 0 {
                Darwin.close(fd)
                self?.dirFD = -1
            }
        }

        dirSource = source
        source.resume()
    }

    private func stopWatching() {
        debounceWorkItem?.cancel()
        debounceWorkItem = nil
        dirSource?.cancel()
        dirSource = nil
    }

    private func scheduleDebouncedReload() {
        debounceWorkItem?.cancel()
        let item = DispatchWorkItem { [weak self] in
            DispatchQueue.main.async {
                self?.reloadIfChanged()
            }
        }
        debounceWorkItem = item
        watchQueue.asyncAfter(deadline: .now() + 0.25, execute: item)
    }

    private func startPeriodicScheduler() {
        periodicTimer?.invalidate()
        // 启动 2 秒后检查是否需要首次/过期刷新
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [weak self] in
            self?.triggerTimerSyncIfDue()
        }
        let timer = Timer.scheduledTimer(withTimeInterval: 60.0, repeats: true) { [weak self] _ in
            self?.refreshActivityStateOnly()
            self?.triggerTimerSyncIfDue()
        }
        timer.tolerance = 10.0
        periodicTimer = timer
    }

    private func triggerTimerSyncIfDue() {
        let config = AgyLocalService.readConfig(in: snapshotDirURL)
        guard config.preferLocalAgyCli else { return }
        let cached = AgyLocalService.readCachedUsage(in: snapshotDirURL)
        let nowMs = Date().timeIntervalSince1970 * 1000.0
        if let nextRetryAt = cached?.nextRetryAt, nowMs < nextRetryAt {
            return
        }
        let intervalMs = Double(config.refreshIntervalMinutes) * 60.0 * 1000.0
        if let failures = cached?.consecutiveFailures, failures > 0, let lastAttempt = cached?.lastAttemptAt {
            let timerBackoffMs = AgyLocalService.computeFailureBackoffMs(
                consecutiveFailures: failures,
                baseMs: intervalMs * 2.0,
                maxMs: AgyLocalService.failureBackoffMaxSec * 1000.0
            )
            if nowMs < (lastAttempt + timerBackoffMs) {
                return
            }
        }
        if let lastAttempt = cached?.lastAttemptAt, (nowMs - lastAttempt) < intervalMs {
            return
        }
        refreshAgyUsageNow(reason: .timer, force: false)
    }

    func setPreferLocalAgyCli(_ enabled: Bool) {
        var config = AgyLocalService.readConfig(in: snapshotDirURL)
        config.preferLocalAgyCli = enabled
        AgyLocalService.writeConfig(config, in: snapshotDirURL)
        reloadNow()
        if enabled {
            triggerTimerSyncIfDue()
        }
    }

    func refreshAgyUsageNow(reason: AgySyncReason = .manual, force: Bool = true) {
        guard !isAgySyncing else { return }
        isAgySyncing = true
        let dir = snapshotDirURL
        agyQueue.async { [weak self] in
            let outcome = AgyLocalService.syncUsage(in: dir, reason: reason, force: force)
            DispatchQueue.main.async {
                guard let self else { return }
                self.isAgySyncing = false
                if !outcome.ok && !outcome.skipped {
                    self.agyLastErrorCode = outcome.code
                }
                self.reloadNow()
            }
        }
    }

    private func refreshActivityStateOnly() {
        lastActivityFP = fileFingerprint(at: AgyLocalService.activityFileURL(in: snapshotDirURL))
        let activity = AgyLocalService.readActivity(in: snapshotDirURL)
        updateRunningState(isRunning: activity.isRunning, activeCount: activity.activeCount)
    }

    private func updateRunningState(isRunning: Bool, activeCount: Int) {
        if self.agyActiveCount != activeCount {
            self.agyActiveCount = activeCount
        }
        if self.isAgyRunning != isRunning {
            self.isAgyRunning = isRunning
        }
    }

    private func fileFingerprint(at url: URL) -> FileFingerprint? {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
              let mod = attrs[.modificationDate] as? Date,
              let size = attrs[.size] as? NSNumber else {
            return nil
        }
        return FileFingerprint(modifiedAt: mod.timeIntervalSince1970, size: size.uint64Value)
    }

    /// 增量检查目录中 4 个目标文件的修改时间/大小：
    /// 若只有 agy-activity.json 变化，仅轻量更新运行态；若都未变化（如临时文件写入）直接跳过。
    func reloadIfChanged() {
        let snapFP = fileFingerprint(at: snapshotFileURL)
        let usageFP = fileFingerprint(at: AgyLocalService.usageFileURL(in: snapshotDirURL))
        let configFP = fileFingerprint(at: AgyLocalService.configFileURL(in: snapshotDirURL))
        let activityFP = fileFingerprint(at: AgyLocalService.activityFileURL(in: snapshotDirURL))

        let coreChanged = (snapFP != lastSnapshotFP)
            || (usageFP != lastUsageFP)
            || (configFP != lastConfigFP)

        if coreChanged {
            reloadNow(refreshBinaryCheck: false)
            return
        }

        if activityFP != lastActivityFP {
            refreshActivityStateOnly()
        }
    }

    func reloadNow(refreshBinaryCheck: Bool = false) {
        let fm = FileManager.default
        lastSnapshotFP = fileFingerprint(at: snapshotFileURL)
        lastUsageFP = fileFingerprint(at: AgyLocalService.usageFileURL(in: snapshotDirURL))
        lastConfigFP = fileFingerprint(at: AgyLocalService.configFileURL(in: snapshotDirURL))
        lastActivityFP = fileFingerprint(at: AgyLocalService.activityFileURL(in: snapshotDirURL))

        let config = AgyLocalService.readConfig(in: snapshotDirURL)
        let agyRecord = AgyLocalService.readCachedUsage(in: snapshotDirURL)
        let activity = AgyLocalService.readActivity(in: snapshotDirURL)

        if preferLocalAgyCli != config.preferLocalAgyCli {
            preferLocalAgyCli = config.preferLocalAgyCli
        }
        if refreshIntervalMinutes != config.refreshIntervalMinutes {
            refreshIntervalMinutes = config.refreshIntervalMinutes
        }
        if refreshBinaryCheck {
            let available = AgyLocalService.resolveTrustedAgyBinary() != nil
            if agyAvailable != available {
                agyAvailable = available
            }
        }
        if agyLastFetchedAt != agyRecord?.fetchedAt {
            agyLastFetchedAt = agyRecord?.fetchedAt
        }
        if agyLastErrorCode != agyRecord?.lastErrorCode {
            agyLastErrorCode = agyRecord?.lastErrorCode
        }
        updateRunningState(isRunning: activity.isRunning, activeCount: activity.activeCount)

        var chromeSnapshot: DesktopSnapshot? = nil
        var chromeCorruptedMessage: String? = nil

        if fm.fileExists(atPath: snapshotFileURL.path) {
            do {
                let data = try Data(contentsOf: snapshotFileURL)
                let decoded = try JSONDecoder().decode(DesktopSnapshot.self, from: data)
                if decoded.schemaVersion == 1 {
                    chromeSnapshot = decoded
                } else {
                    chromeCorruptedMessage = "不支持的快照协议版本 v\(decoded.schemaVersion)，请更新菜单栏应用"
                }
            } catch {
                chromeCorruptedMessage = "快照文件读取或解析失败，请在 Chrome 扩展中重新同步"
            }
        }

        let nextHasChrome = chromeSnapshot != nil
        if hasChromeSnapshot != nextHasChrome {
            hasChromeSnapshot = nextHasChrome
        }
        let agyPlatform = config.preferLocalAgyCli ? agyRecord?.platform : nil

        if let chrome = chromeSnapshot {
            var platforms = chrome.platforms
            var sourceKind = platforms["antigravity"] != nil ? "chrome" : "none"

            if var existingAg = platforms["antigravity"], existingAg.sourceLabel == nil {
                existingAg.source = "chrome"
                existingAg.sourceLabel = "Chrome 快照"
                platforms["antigravity"] = existingAg
            }

            if var localAg = agyPlatform {
                let isStaleErr = (agyRecord?.lastErrorCode != nil)
                let chromeAg = platforms["antigravity"]
                let chromeSyncedFresh = chromeAg != nil
                    && chromeAg?.status == "synced"
                    && (chromeAg?.lastSuccessAt ?? 0) > (agyRecord?.fetchedAt ?? 0)
                let shouldFallbackToChrome = chromeAg != nil
                    && (agyRecord?.lastErrorCode == "not_installed" || (isStaleErr && chromeSyncedFresh))

                if shouldFallbackToChrome, var fallbackAg = chromeAg {
                    fallbackAg.source = "chrome_fallback"
                    fallbackAg.sourceLabel = "Chrome 快照（agy 兜底）"
                    platforms["antigravity"] = fallbackAg
                    sourceKind = "chrome_fallback"
                } else {
                    localAg = SnapshotPlatform(
                        id: localAg.id,
                        title: localAg.title,
                        status: localAg.status,
                        isCached: isStaleErr,
                        lastSuccessAt: localAg.lastSuccessAt,
                        lastAttemptAt: localAg.lastAttemptAt,
                        summaryText: localAg.summaryText,
                        groups: localAg.groups,
                        source: "agy_cli",
                        sourceLabel: isStaleErr ? "本机 agy CLI（缓存）" : "本机 agy CLI"
                    )
                    platforms["antigravity"] = localAg
                    sourceKind = "agy_cli"
                }
            } else if config.preferLocalAgyCli, var fallbackAg = platforms["antigravity"] {
                fallbackAg.source = "chrome_fallback"
                fallbackAg.sourceLabel = "Chrome 快照（agy 兜底）"
                platforms["antigravity"] = fallbackAg
                sourceKind = "chrome_fallback"
            }

            var order = chrome.cardOrder
            if platforms["antigravity"] != nil && !order.contains("antigravity") {
                order.insert("antigravity", at: 0)
            }

            let merged = DesktopSnapshot(
                schemaVersion: chrome.schemaVersion,
                publisherId: chrome.publisherId,
                exportedAt: chrome.exportedAt,
                plan: chrome.plan,
                progressBarMode: chrome.progressBarMode,
                showUsagePace: chrome.showUsagePace,
                cardOrder: order,
                platforms: platforms
            )
            antigravitySource = sourceKind
            loadState = .loaded(merged)
            lastReloadedAt = Date()
            return
        }

        if let localAg = agyPlatform {
            let synthetic = DesktopSnapshot(
                schemaVersion: 1,
                publisherId: "local-agy-cli",
                exportedAt: agyRecord?.fetchedAt ?? (Date().timeIntervalSince1970 * 1000.0),
                plan: SnapshotPlan(id: "unknown", name: "仅本机 Antigravity", source: "agy_cli", resetDay: nil, daysUntilReset: nil),
                progressBarMode: "remaining",
                showUsagePace: true,
                cardOrder: ["antigravity"],
                platforms: ["antigravity": localAg]
            )
            antigravitySource = "agy_cli"
            loadState = .loaded(synthetic)
            lastReloadedAt = Date()
            return
        }

        antigravitySource = "none"
        if let errMsg = chromeCorruptedMessage {
            loadState = .corrupted(errMsg)
        } else {
            loadState = .missing
        }
        lastReloadedAt = Date()
    }

    /// 返回菜单栏双长条显示所需的百分比（上：5 小时窗口，下：每周限额）
    var menuBarDualBars: (topPercent: Int, bottomPercent: Int, topWarn: Bool, bottomWarn: Bool, isRemaining: Bool)? {
        guard case .loaded(let snap) = loadState else { return nil }
        let isRemaining = snap.progressBarMode != "used"

        // 优先取 Antigravity 的 5h + 每周双条；若无则回退 Gemini Apps
        let target = snap.platforms["antigravity"] ?? snap.platforms["gemini"]
        guard let bars = target?.groups.first?.bars, !bars.isEmpty else { return nil }

        let first = bars[0]
        let second = bars.count > 1 ? bars[1] : bars[0]
        let topVal = isRemaining ? first.remainingPercent : first.usedPercent
        let bottomVal = isRemaining ? second.remainingPercent : second.usedPercent
        return (
            topPercent: topVal,
            bottomPercent: bottomVal,
            topWarn: first.usedPercent >= 85,
            bottomWarn: second.usedPercent >= 85,
            isRemaining: isRemaining
        )
    }

    var menuBarLabel: String {
        guard let dual = menuBarDualBars else {
            return "AI Hub"
        }
        return "\(dual.topPercent)%"
    }

    static func formatRelativeTime(_ timestampMs: Double?) -> String {
        guard let ts = timestampMs, ts > 0 else { return "尚未同步" }
        let diffSec = max(0, Int(Date().timeIntervalSince1970 - ts / 1000.0))
        if diffSec < 60 { return "刚刚" }
        let mins = diffSec / 60
        if mins < 60 { return "\(mins) 分钟前" }
        let hours = mins / 60
        if hours < 24 { return "\(hours) 小时前" }
        let days = hours / 24
        return "\(days) 天前"
    }
}
