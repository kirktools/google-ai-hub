import Foundation
import Darwin

// Google AI Hub — macOS 原生 Chrome Native Messaging Host（零 Node/nvm 依赖）
// 支持四个指令：ping / write_snapshot / clear_snapshot / read_agy_usage

struct IncomingMessage: Decodable {
    let action: String
    let publisherId: String?
    let forceTakeover: Bool?
    let snapshot: SnapshotPayload?
}

struct SnapshotPayload: Codable {
    let schemaVersion: Int
    let publisherId: String
    let exportedAt: Double
    let plan: PlanInfo
    let progressBarMode: String
    let showUsagePace: Bool?
    let cardOrder: [String]
    let platforms: [String: PlatformInfo]
}

struct PlanInfo: Codable {
    let id: String
    let name: String
    let source: String
    let resetDay: Int?
    let daysUntilReset: Int?
}

struct PlatformInfo: Codable {
    let id: String
    let title: String
    let status: String
    let isCached: Bool
    let lastSuccessAt: Double?
    let lastAttemptAt: Double?
    let summaryText: String
    let groups: [QuotaGroup]
}

struct QuotaGroup: Codable {
    let title: String
    let bars: [BarEntry]
    let resetText: String?
}

struct BarEntry: Codable {
    let key: String
    let label: String
    let usedPercent: Int
    let remainingPercent: Int
    let expectedRemainingPercent: Double?
    let paceDeltaPercent: Double?
}

struct AgyPlatformInfo: Codable {
    let id: String
    let title: String
    let status: String
    let isCached: Bool
    let lastSuccessAt: Double?
    let lastAttemptAt: Double?
    let summaryText: String
    let groups: [QuotaGroup]
    let source: String?
    let sourceLabel: String?
}

struct AgyUsageCachePayload: Codable {
    let schemaVersion: Int
    let source: String
    let fetchedAt: Double?
    let lastAttemptAt: Double?
    let lastErrorCode: String?
    let platform: AgyPlatformInfo?
}

private let maxAgyUsageBytes = 128 * 1024

struct ExistingHeader: Decodable {
    let publisherId: String?
}

func snapshotDirURL() -> URL {
    let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
    return appSupport.appendingPathComponent("GoogleAIHub", isDirectory: true)
}

func snapshotFileURL() -> URL {
    return snapshotDirURL().appendingPathComponent("snapshot.json", isDirectory: false)
}

func agyUsageFileURL(relativeTo snapshotURL: URL) -> URL {
    return snapshotURL.deletingLastPathComponent().appendingPathComponent("agy-usage.json", isDirectory: false)
}

func readWhitelistedAgyUsage(from url: URL) -> [String: Any]? {
    let fm = FileManager.default
    guard fm.fileExists(atPath: url.path),
          let attrs = try? fm.attributesOfItem(atPath: url.path),
          (attrs[.type] as? FileAttributeType) == .typeRegular,
          let size = attrs[.size] as? NSNumber,
          size.intValue > 0,
          size.intValue <= maxAgyUsageBytes,
          let data = try? Data(contentsOf: url),
          let decoded = try? JSONDecoder().decode(AgyUsageCachePayload.self, from: data),
          decoded.schemaVersion == 1,
          let reencoded = try? JSONEncoder().encode(decoded),
          let dict = try? JSONSerialization.jsonObject(with: reencoded) as? [String: Any] else {
        return nil
    }
    return dict
}

func readExact(_ count: Int) -> Data? {
    var buffer = Data(count: count)
    var offset = 0
    while offset < count {
        let n = buffer.withUnsafeMutableBytes { rawBuf -> Int in
            guard let base = rawBuf.baseAddress else { return -1 }
            return Darwin.read(STDIN_FILENO, base.advanced(by: offset), count - offset)
        }
        if n <= 0 {
            return nil
        }
        offset += n
    }
    return buffer
}

func readNativeMessage() -> Data? {
    guard let header = readExact(4) else { return nil }
    let length = header.withUnsafeBytes { $0.load(as: UInt32.self).littleEndian }
    if length == 0 || length > 2 * 1024 * 1024 {
        return nil
    }
    return readExact(Int(length))
}

func writeNativeResponse(_ dict: [String: Any]) {
    guard let payload = try? JSONSerialization.data(withJSONObject: dict, options: []) else {
        return
    }
    var len = UInt32(payload.count).littleEndian
    let header = Data(bytes: &len, count: 4)
    let full = header + payload
    full.withUnsafeBytes { rawBuf in
        guard let base = rawBuf.baseAddress else { return }
        var written = 0
        while written < full.count {
            let n = Darwin.write(STDOUT_FILENO, base.advanced(by: written), full.count - written)
            if n <= 0 { break }
            written += n
        }
    }
}

func ensurePrivateDir(_ url: URL) throws {
    let fm = FileManager.default
    if !fm.fileExists(atPath: url.path) {
        try fm.createDirectory(at: url, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    } else {
        try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: url.path)
    }
}

func readExistingPublisherId(_ fileURL: URL) -> String? {
    guard let data = try? Data(contentsOf: fileURL),
          let header = try? JSONDecoder().decode(ExistingHeader.self, from: data),
          let pid = header.publisherId, !pid.isEmpty else {
        return nil
    }
    return pid
}

func atomicWriteSnapshot(_ data: Data, to targetURL: URL) throws {
    let dirURL = targetURL.deletingLastPathComponent()
    try ensurePrivateDir(dirURL)

    let tmpURL = dirURL.appendingPathComponent("snapshot.json.tmp.\(ProcessInfo.processInfo.processIdentifier)")
    let fd = Darwin.open(tmpURL.path, O_WRONLY | O_CREAT | O_TRUNC, S_IRUSR | S_IWUSR)
    guard fd >= 0 else {
        throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }

    var writeError: Int32 = 0
    data.withUnsafeBytes { rawBuf in
        guard let base = rawBuf.baseAddress else { return }
        var written = 0
        while written < data.count {
            let n = Darwin.write(fd, base.advanced(by: written), data.count - written)
            if n < 0 {
                writeError = errno
                break
            }
            written += n
        }
    }

    if writeError == 0 {
        _ = Darwin.fsync(fd)
    }
    Darwin.close(fd)

    if writeError != 0 {
        _ = Darwin.unlink(tmpURL.path)
        throw NSError(domain: NSPOSIXErrorDomain, code: Int(writeError))
    }

    if Darwin.rename(tmpURL.path, targetURL.path) != 0 {
        let err = errno
        _ = Darwin.unlink(tmpURL.path)
        throw NSError(domain: NSPOSIXErrorDomain, code: Int(err))
    }
}

func handleMessage(_ rawData: Data, fileURL: URL = snapshotFileURL()) -> [String: Any] {
    guard let msg = try? JSONDecoder().decode(IncomingMessage.self, from: rawData) else {
        return ["ok": false, "code": "INVALID_JSON", "error": "无法解析宿主消息"]
    }

    switch msg.action {
    case "ping":
        return [
            "ok": true,
            "protocolVersion": 1,
            "snapshotPath": fileURL.path
        ]

    case "read_agy_usage":
        let usageURL = agyUsageFileURL(relativeTo: fileURL)
        guard FileManager.default.fileExists(atPath: usageURL.path) else {
            return ["ok": true, "available": false]
        }
        guard let usageDict = readWhitelistedAgyUsage(from: usageURL) else {
            return ["ok": true, "available": false, "code": "INVALID_CACHE"]
        }
        return [
            "ok": true,
            "available": true,
            "usage": usageDict
        ]

    case "clear_snapshot":
        let fm = FileManager.default
        if fm.fileExists(atPath: fileURL.path) {
            // 若指定了 publisherId，仅当匹配时才删除，避免非发布配置误删当前活跃快照
            if let reqPid = msg.publisherId, !reqPid.isEmpty,
               let existingPid = readExistingPublisherId(fileURL),
               existingPid != reqPid {
                return ["ok": true, "skipped": true]
            }
            try? fm.removeItem(at: fileURL)
        }
        return ["ok": true]

    case "write_snapshot":
        guard let snapshot = msg.snapshot else {
            return ["ok": false, "code": "MISSING_SNAPSHOT", "error": "缺少快照数据"]
        }
        guard snapshot.schemaVersion == 1, !snapshot.publisherId.isEmpty else {
            return ["ok": false, "code": "INVALID_SCHEMA", "error": "快照协议版本或 publisherId 无效"]
        }

        let forceTakeover = msg.forceTakeover ?? false
        if !forceTakeover,
           let existingPid = readExistingPublisherId(fileURL),
           existingPid != snapshot.publisherId {
            return [
                "ok": false,
                "code": "CONFLICT_OTHER_PROFILE",
                "error": "检测到另一 Chrome 配置文件正在发布快照"
            ]
        }

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let encoded = try? encoder.encode(snapshot) else {
            return ["ok": false, "code": "ENCODE_FAILED", "error": "快照序列化失败"]
        }

        do {
            try atomicWriteSnapshot(encoded, to: fileURL)
            return [
                "ok": true,
                "exportedAt": snapshot.exportedAt,
                "snapshotPath": fileURL.path
            ]
        } catch {
            return ["ok": false, "code": "WRITE_FAILED", "error": error.localizedDescription]
        }

    default:
        return ["ok": false, "code": "UNKNOWN_ACTION", "error": "不支持的宿主指令"]
    }
}
