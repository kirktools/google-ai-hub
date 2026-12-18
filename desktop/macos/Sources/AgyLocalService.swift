import Foundation
import Darwin

struct AgyLocalConfig: Codable {
    let schemaVersion: Int
    var preferLocalAgyCli: Bool
    var refreshIntervalMinutes: Int

    static let defaultConfig = AgyLocalConfig(
        schemaVersion: 1,
        preferLocalAgyCli: true,
        refreshIntervalMinutes: 30
    )
}

struct AgyUsageCacheRecord: Codable {
    let schemaVersion: Int
    let source: String
    let fetchedAt: Double?
    let lastAttemptAt: Double?
    let lastErrorCode: String?
    let consecutiveFailures: Int?
    let nextRetryAt: Double?
    let platform: SnapshotPlatform?
}

struct AgyActivityEntry: Codable {
    let startedAt: Double?
    let lastEventAt: Double
    let event: String?
}

struct AgyActivityRecord: Codable {
    let schemaVersion: Int
    let updatedAt: Double?
    let activeRuns: [String: AgyActivityEntry]
}

enum AgySyncReason {
    case timer
    case manual
}

struct AgySyncOutcome {
    let ok: Bool
    let skipped: Bool
    let code: String
}

enum AgyLocalService {
    static let defaultRefreshMinutes = 30
    static let manualCooldownSec: TimeInterval = 30
    static let activityTTLSec: TimeInterval = 10 * 60
    static let failureBackoffBaseSec: TimeInterval = 5 * 60
    static let failureBackoffMaxSec: TimeInterval = 4 * 60 * 60
    private static let lockTTLSec: TimeInterval = 45
    private static let execTimeoutSec: TimeInterval = 30

    static func computeFailureBackoffMs(consecutiveFailures: Int) -> Double {
        guard consecutiveFailures > 0 else { return 0 }
        let exponent = min(consecutiveFailures - 1, 16)
        let delaySec = min(failureBackoffBaseSec * pow(2.0, Double(exponent)), failureBackoffMaxSec)
        return delaySec * 1000.0
    }

    static func usageFileURL(in dir: URL) -> URL {
        dir.appendingPathComponent("agy-usage.json", isDirectory: false)
    }

    static func activityFileURL(in dir: URL) -> URL {
        dir.appendingPathComponent("agy-activity.json", isDirectory: false)
    }

    static func configFileURL(in dir: URL) -> URL {
        dir.appendingPathComponent("agy-local-config.json", isDirectory: false)
    }

    private static func lockFileURL(in dir: URL) -> URL {
        dir.appendingPathComponent("agy-usage.lock", isDirectory: false)
    }

    static func readConfig(in dir: URL) -> AgyLocalConfig {
        let url = configFileURL(in: dir)
        guard let data = try? Data(contentsOf: url),
              let decoded = try? JSONDecoder().decode(AgyLocalConfig.self, from: data) else {
            return .defaultConfig
        }
        let clampedInterval = max(5, min(720, decoded.refreshIntervalMinutes))
        return AgyLocalConfig(
            schemaVersion: 1,
            preferLocalAgyCli: decoded.preferLocalAgyCli,
            refreshIntervalMinutes: clampedInterval
        )
    }

    static func writeConfig(_ config: AgyLocalConfig, in dir: URL) {
        let normalized = AgyLocalConfig(
            schemaVersion: 1,
            preferLocalAgyCli: config.preferLocalAgyCli,
            refreshIntervalMinutes: max(5, min(720, config.refreshIntervalMinutes))
        )
        atomicWriteJSON(normalized, to: configFileURL(in: dir), dir: dir)
    }

    static func readCachedUsage(in dir: URL) -> AgyUsageCacheRecord? {
        let url = usageFileURL(in: dir)
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
              let size = attrs[.size] as? NSNumber,
              size.intValue <= 128 * 1024,
              let data = try? Data(contentsOf: url),
              let decoded = try? JSONDecoder().decode(AgyUsageCacheRecord.self, from: data),
              decoded.schemaVersion == 1 else {
            return nil
        }
        return decoded
    }

    static func readActivity(in dir: URL, now: Date = Date()) -> (isRunning: Bool, activeCount: Int) {
        let url = activityFileURL(in: dir)
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
              let size = attrs[.size] as? NSNumber,
              size.intValue <= 64 * 1024,
              let data = try? Data(contentsOf: url),
              let decoded = try? JSONDecoder().decode(AgyActivityRecord.self, from: data),
              decoded.schemaVersion == 1 else {
            return (false, 0)
        }
        let nowMs = now.timeIntervalSince1970 * 1000.0
        let ttlMs = activityTTLSec * 1000.0
        var activeCount = 0
        for entry in decoded.activeRuns.values {
            if entry.lastEventAt > 0 && (nowMs - entry.lastEventAt) <= ttlMs {
                activeCount += 1
            }
        }
        return (activeCount > 0, activeCount)
    }

    /// 仅检查受信任固定绝对路径，避免 PATH 劫持
    static func resolveTrustedAgyBinary() -> String? {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let candidates = [
            "\(home)/.local/bin/agy",
            "/opt/homebrew/bin/agy",
            "/usr/local/bin/agy",
            "\(home)/.antigravity/bin/agy",
            "/Applications/Antigravity.app/Contents/Resources/app/bin/agy",
        ]
        let uid = getuid()
        let fm = FileManager.default

        for candidate in candidates {
            guard fm.isExecutableFile(atPath: candidate) else { continue }
            let resolved = URL(fileURLWithPath: candidate).resolvingSymlinksInPath().path
            var st = stat()
            guard stat(resolved, &st) == 0 else { continue }
            guard (st.st_mode & S_IFMT) == S_IFREG else { continue }
            // 拒绝全局可写文件，并要求属主为当前用户或 root
            guard (st.st_mode & 0o002) == 0 else { continue }
            guard st.st_uid == uid || st.st_uid == 0 else { continue }
            return resolved
        }
        return nil
    }

    private static func isPidAlive(_ pid: Int32) -> Bool {
        guard pid > 0 else { return false }
        if kill(pid, 0) == 0 { return true }
        return errno == EPERM
    }

    private static func acquireLock(in dir: URL) -> Bool {
        ensureDir(dir)
        let path = lockFileURL(in: dir).path
        for _ in 0..<2 {
            let fd = Darwin.open(path, O_CREAT | O_EXCL | O_WRONLY, 0o600)
            if fd >= 0 {
                let payload = "{\"pid\":\(getpid()),\"startedAt\":\(Int64(Date().timeIntervalSince1970 * 1000))}"
                _ = payload.withCString { ptr in
                    Darwin.write(fd, ptr, strlen(ptr))
                }
                Darwin.close(fd)
                return true
            }
            if errno != EEXIST { return false }
            if let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let startedAt = obj["startedAt"] as? Double,
               let pid = obj["pid"] as? Int {
                let ageSec = Date().timeIntervalSince1970 - startedAt / 1000.0
                if ageSec < lockTTLSec && isPidAlive(Int32(pid)) {
                    return false
                }
            }
            unlink(path)
        }
        return false
    }

    private static func releaseLock(in dir: URL) {
        let path = lockFileURL(in: dir).path
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let pid = obj["pid"] as? Int,
              Int32(pid) == getpid() else {
            return
        }
        unlink(path)
    }

    static func computeFailureBackoffMs(
        consecutiveFailures: Int,
        baseMs: Double,
        maxMs: Double = failureBackoffMaxSec * 1000.0
    ) -> Double {
        guard consecutiveFailures > 0 else { return 0 }
        let safeBase = max(0.0, baseMs)
        let safeMax = max(safeBase, maxMs)
        let exponent = min(consecutiveFailures - 1, 16)
        return min(safeBase * pow(2.0, Double(exponent)), safeMax)
    }

    static func syncUsage(in dir: URL, reason: AgySyncReason, force: Bool = false) -> AgySyncOutcome {
        let config = readConfig(in: dir)
        if !config.preferLocalAgyCli && reason != .manual {
            return AgySyncOutcome(ok: false, skipped: true, code: "disabled")
        }

        let cached = readCachedUsage(in: dir)
        let nowMs = Date().timeIntervalSince1970 * 1000.0
        let cooldownMs = (reason == .timer
            ? Double(config.refreshIntervalMinutes) * 60.0
            : manualCooldownSec) * 1000.0

        if !force, let nextRetryAt = cached?.nextRetryAt, nowMs < nextRetryAt {
            return AgySyncOutcome(ok: true, skipped: true, code: "backoff")
        }

        if !force, reason == .timer, let failures = cached?.consecutiveFailures, failures > 0, let lastAttempt = cached?.lastAttemptAt {
            let timerBackoffMs = computeFailureBackoffMs(
                consecutiveFailures: failures,
                baseMs: cooldownMs * 2.0,
                maxMs: failureBackoffMaxSec * 1000.0
            )
            if nowMs < (lastAttempt + timerBackoffMs) {
                return AgySyncOutcome(ok: true, skipped: true, code: "backoff")
            }
        }

        if !force, let lastAttempt = cached?.lastAttemptAt, (nowMs - lastAttempt) < cooldownMs {
            return AgySyncOutcome(ok: true, skipped: true, code: "cooldown")
        }

        guard let agyPath = resolveTrustedAgyBinary() else {
            recordFailure(code: "not_installed", in: dir)
            return AgySyncOutcome(ok: false, skipped: false, code: "not_installed")
        }

        guard acquireLock(in: dir) else {
            return AgySyncOutcome(ok: true, skipped: true, code: "busy")
        }
        defer { releaseLock(in: dir) }

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: agyPath)
        proc.arguments = ["usage", "--json"]
        // 显式关闭 stdin，防止未登录时交互式提示阻塞
        proc.standardInput = FileHandle.nullDevice
        let stdoutPipe = Pipe()
        proc.standardOutput = stdoutPipe
        // 绝不捕获或持久化 stderr，避免泄露本机路径等诊断信息
        proc.standardError = FileHandle.nullDevice

        var timedOut = false
        let timeoutItem = DispatchWorkItem {
            if proc.isRunning {
                timedOut = true
                proc.terminate()
            }
        }

        do {
            try proc.run()
        } catch {
            recordFailure(code: "exec_failed", in: dir)
            return AgySyncOutcome(ok: false, skipped: false, code: "exec_failed")
        }

        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + execTimeoutSec, execute: timeoutItem)
        let stdoutData = stdoutPipe.fileHandleForReading.readDataToEndOfFile()
        proc.waitUntilExit()
        timeoutItem.cancel()

        if timedOut {
            recordFailure(code: "timeout", in: dir)
            return AgySyncOutcome(ok: false, skipped: false, code: "timeout")
        }

        guard proc.terminationStatus == 0,
              let record = parseUsageJSON(stdoutData, fetchedAtMs: Date().timeIntervalSince1970 * 1000.0) else {
            let stdoutText = String(data: stdoutData, encoding: .utf8) ?? ""
            let code: String
            if detectAuthError(in: stdoutText) {
                code = "auth_required"
            } else {
                code = proc.terminationStatus == 0 ? "parse_failed" : "exec_failed"
            }
            recordFailure(code: code, in: dir)
            return AgySyncOutcome(ok: false, skipped: false, code: code)
        }

        atomicWriteJSON(record, to: usageFileURL(in: dir), dir: dir)
        return AgySyncOutcome(ok: true, skipped: false, code: "synced")
    }

    private static func detectAuthError(in text: String) -> Bool {
        guard !text.isEmpty else { return false }
        let lower = text.lowercased()
        let markers = [
            "not signed in",
            "not logged in",
            "please sign in",
            "unauthenticated",
            "unauthorized",
            "login required",
            "authentication required",
            "authentication failed",
            "token expired",
            "reauthenticate",
            "re-authenticate",
        ]
        return markers.contains { lower.contains($0) }
    }

    private static func recordFailure(code: String, in dir: URL) {
        let nowMs = Date().timeIntervalSince1970 * 1000.0
        let existing = readCachedUsage(in: dir)
        let prevFailures = max(0, existing?.consecutiveFailures ?? 0)
        let nextFailures = min(16, prevFailures + 1)
        let nextRetryAt = nowMs + computeFailureBackoffMs(consecutiveFailures: nextFailures)
        let next = AgyUsageCacheRecord(
            schemaVersion: 1,
            source: "agy_cli",
            fetchedAt: existing?.fetchedAt,
            lastAttemptAt: nowMs,
            lastErrorCode: code,
            consecutiveFailures: nextFailures,
            nextRetryAt: nextRetryAt,
            platform: existing?.platform
        )
        atomicWriteJSON(next, to: usageFileURL(in: dir), dir: dir)
    }

    private static func parseISODateMs(_ raw: String?, refMs: Double) -> Double? {
        guard let raw, !raw.isEmpty else { return nil }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var date = formatter.date(from: raw)
        if date == nil {
            formatter.formatOptions = [.withInternetDateTime]
            date = formatter.date(from: raw)
        }
        guard let parsed = date else { return nil }
        let ms = parsed.timeIntervalSince1970 * 1000.0
        // 过滤 1970-01-01 哨兵值与过期时间
        guard ms > 946_684_800_000, ms > refMs else { return nil }
        return ms
    }

    private static func formatDurationZh(_ ms: Double) -> String? {
        guard ms > 0 else { return nil }
        let totalMins = max(1, Int((ms / 60_000.0).rounded()))
        let days = totalMins / (24 * 60)
        let hours = (totalMins % (24 * 60)) / 60
        let mins = totalMins % 60
        var parts: [String] = []
        if days > 0 { parts.append("\(days) 天") }
        if hours > 0 { parts.append("\(hours) 小时") }
        if days == 0 && mins > 0 { parts.append("\(mins) 分") }
        return parts.isEmpty ? "不足 1 分" : parts.joined(separator: " ")
    }

    private static func buildBar(
        bucket: [String: Any],
        key: String,
        label: String,
        windowMs: Double,
        fetchedAtMs: Double
    ) -> (bar: SnapshotBar, resetMs: Double?)? {
        guard let fracNum = bucket["remaining_fraction"] as? NSNumber else { return nil }
        let clampedFrac = max(0.0, min(1.0, fracNum.doubleValue))
        let remainingPercent = Int((clampedFrac * 100.0).rounded())
        let usedPercent = max(0, min(100, 100 - remainingPercent))
        let resetMs = parseISODateMs(bucket["reset_time"] as? String, refMs: fetchedAtMs)

        var expectedRemaining: Double? = nil
        var paceDelta: Double? = nil
        if let resetMs {
            let remWindow = max(0.0, min(windowMs, resetMs - fetchedAtMs))
            let expected = (remWindow / windowMs) * 100.0
            let actualExact = clampedFrac * 100.0
            expectedRemaining = (expected * 10.0).rounded() / 10.0
            paceDelta = ((actualExact - expected) * 10.0).rounded() / 10.0
        }

        let bar = SnapshotBar(
            key: key,
            label: label,
            usedPercent: usedPercent,
            remainingPercent: remainingPercent,
            expectedRemainingPercent: expectedRemaining,
            paceDeltaPercent: paceDelta
        )
        return (bar, resetMs)
    }

    /// 仅按白名单解析 agy usage --json 输出
    private static func parseUsageJSON(_ data: Data, fetchedAtMs: Double) -> AgyUsageCacheRecord? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              (root["status"] as? String) == "SUCCESS",
              let command = root["command"] as? [String: Any],
              let cmdData = command["data"] as? [String: Any],
              let rawGroups = cmdData["groups"] as? [[String: Any]] else {
            return nil
        }

        var groups: [SnapshotQuotaGroup] = []
        var gemini5hRem: Int?
        var geminiWeeklyRem: Int?
        var claude5hRem: Int?
        var claudeWeeklyRem: Int?

        let fiveHourMs = 5.0 * 3600.0 * 1000.0
        let weeklyMs = 7.0 * 24.0 * 3600.0 * 1000.0

        for rawGroup in rawGroups {
            let rawName = (rawGroup["name"] as? String) ?? ""
            let lower = rawName.lowercased()
            let isGemini = lower.contains("gemini")
            let isThirdParty = lower.contains("claude") || lower.contains("gpt")
            let title = isGemini ? "Gemini 模型" : (isThirdParty ? "Claude / GPT 模型" : (rawName.isEmpty ? "其他模型" : rawName))
            let prefix = isGemini ? "gemini" : (isThirdParty ? "claude" : "other")
            let buckets = (rawGroup["buckets"] as? [[String: Any]]) ?? []

            let bucket5h = buckets.first {
                ($0["window"] as? String) == "5h" ||
                (($0["id"] as? String)?.lowercased().contains("5h") ?? false)
            }
            let bucketWeekly = buckets.first {
                ($0["window"] as? String) == "weekly" ||
                (($0["id"] as? String)?.lowercased().contains("weekly") ?? false)
            }

            var bars: [SnapshotBar] = []
            var resetParts: [String] = []

            if let b5 = bucket5h,
               let built = buildBar(bucket: b5, key: "\(prefix)_5h", label: "5 小时窗口", windowMs: fiveHourMs, fetchedAtMs: fetchedAtMs) {
                bars.append(built.bar)
                if isGemini { gemini5hRem = built.bar.remainingPercent }
                if isThirdParty { claude5hRem = built.bar.remainingPercent }
                if let r = built.resetMs, let dur = formatDurationZh(r - fetchedAtMs) {
                    resetParts.append("5h 重置：\(dur)后")
                }
            }

            if let bw = bucketWeekly,
               let built = buildBar(bucket: bw, key: "\(prefix)_weekly", label: "每周限额", windowMs: weeklyMs, fetchedAtMs: fetchedAtMs) {
                bars.append(built.bar)
                if isGemini { geminiWeeklyRem = built.bar.remainingPercent }
                if isThirdParty { claudeWeeklyRem = built.bar.remainingPercent }
                if let r = built.resetMs, let dur = formatDurationZh(r - fetchedAtMs) {
                    resetParts.append("每周重置：\(dur)后")
                }
            }

            if !bars.isEmpty {
                groups.append(SnapshotQuotaGroup(
                    title: title,
                    bars: bars,
                    resetText: resetParts.isEmpty ? nil : resetParts.joined(separator: " · ")
                ))
            }
        }

        guard !groups.isEmpty else { return nil }

        var summaryParts: [String] = []
        if let g5 = gemini5hRem { summaryParts.append("Gemini 5h 剩 \(g5)%") }
        if let gw = geminiWeeklyRem { summaryParts.append("每周剩 \(gw)%") }
        if summaryParts.isEmpty {
            if let c5 = claude5hRem { summaryParts.append("Claude/GPT 5h 剩 \(c5)%") }
            if let cw = claudeWeeklyRem { summaryParts.append("每周剩 \(cw)%") }
        }

        let platform = SnapshotPlatform(
            id: "antigravity",
            title: "Google Antigravity",
            status: "synced",
            isCached: false,
            lastSuccessAt: fetchedAtMs,
            lastAttemptAt: fetchedAtMs,
            summaryText: summaryParts.isEmpty ? "来自本机 agy CLI 实时额度" : summaryParts.joined(separator: " · "),
            groups: groups,
            source: "agy_cli",
            sourceLabel: "本机 agy CLI"
        )

        return AgyUsageCacheRecord(
            schemaVersion: 1,
            source: "agy_cli",
            fetchedAt: fetchedAtMs,
            lastAttemptAt: fetchedAtMs,
            lastErrorCode: nil,
            consecutiveFailures: 0,
            nextRetryAt: nil,
            platform: platform
        )
    }

    private static func ensureDir(_ dir: URL) {
        let fm = FileManager.default
        if !fm.fileExists(atPath: dir.path) {
            try? fm.createDirectory(
                at: dir,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
        }
    }

    private static func atomicWriteJSON<T: Encodable>(_ value: T, to url: URL, dir: URL) {
        ensureDir(dir)
        guard let data = try? JSONEncoder().encode(value) else { return }
        let tmpURL = dir.appendingPathComponent(".\(url.lastPathComponent).tmp.\(getpid()).\(Int64(Date().timeIntervalSince1970 * 1000))")
        do {
            try data.write(to: tmpURL, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tmpURL.path)
            _ = Darwin.rename(tmpURL.path, url.path)
        } catch {
            try? FileManager.default.removeItem(at: tmpURL)
        }
    }
}
