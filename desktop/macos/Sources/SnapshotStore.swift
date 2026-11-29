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

struct SnapshotPlatform: Decodable, Identifiable {
    let id: String
    let title: String
    let status: String
    let isCached: Bool
    let lastSuccessAt: Double?
    let lastAttemptAt: Double?
    let summaryText: String
    let groups: [SnapshotQuotaGroup]
}

struct SnapshotQuotaGroup: Decodable {
    let title: String
    let bars: [SnapshotBar]
    let resetText: String?
}

struct SnapshotBar: Decodable {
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

    let snapshotDirURL: URL
    let snapshotFileURL: URL

    private var dirFD: Int32 = -1
    private var dirSource: DispatchSourceFileSystemObject?
    private var debounceWorkItem: DispatchWorkItem?
    private let watchQueue = DispatchQueue(label: "com.kirktools.google-ai-hub.snapshot-watch")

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
        reloadNow()
        startWatchingParentDirectory()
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
                self?.reloadNow()
            }
        }
        debounceWorkItem = item
        watchQueue.asyncAfter(deadline: .now() + 0.15, execute: item)
    }

    func reloadNow() {
        let fm = FileManager.default
        guard fm.fileExists(atPath: snapshotFileURL.path) else {
            loadState = .missing
            lastReloadedAt = Date()
            return
        }

        do {
            let data = try Data(contentsOf: snapshotFileURL)
            let decoded = try JSONDecoder().decode(DesktopSnapshot.self, from: data)
            guard decoded.schemaVersion == 1 else {
                loadState = .corrupted("不支持的快照协议版本 v\(decoded.schemaVersion)，请更新菜单栏应用")
                lastReloadedAt = Date()
                return
            }
            loadState = .loaded(decoded)
            lastReloadedAt = Date()
        } catch {
            loadState = .corrupted("快照文件读取或解析失败，请在 Chrome 扩展中重新同步")
            lastReloadedAt = Date()
        }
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
