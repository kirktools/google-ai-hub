import Foundation

@main
enum BindingScenarios {
    private static let id = String(repeating: "a", count: 32)
    private static let nextID = String(repeating: "b", count: 32)

    static func main() throws {
        let arguments = CommandLine.arguments.dropFirst().map { URL(fileURLWithPath: $0) }
        guard arguments.count == 2 else {
            fatalError("提供 App 和 AGY 发布包内各自的桥接程序路径。")
        }
        try exercise(first: arguments[0], second: arguments[1], scenario: "App → AGY")
        try exercise(first: arguments[1], second: arguments[0], scenario: "AGY → App")
    }

    private static func exercise(first: URL, second: URL, scenario: String) throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent("hub-bindings-\(UUID())")
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: root) }

        let support = root.appendingPathComponent("Library/Application Support")
        let firstCopy = root.appendingPathComponent("first/host")
        let secondCopy = root.appendingPathComponent("second/host")
        for (binary, destination) in [(first, firstCopy), (second, secondCopy)] {
            try fm.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
            try fm.copyItem(at: binary, to: destination)
        }

        let host = support.appendingPathComponent("GoogleAIHub/bin/google-ai-hub-host")
        let manifest = support.appendingPathComponent(
            "Google/Chrome/NativeMessagingHosts/\(ChromeBridgeBinding.hostName).json"
        )
        let snapshot = support.appendingPathComponent("GoogleAIHub/snapshot.json")
        precondition(ChromeBridgeBinding.registeredID(appSupport: support) == nil)

        try ChromeBridgeBinding.register(id, replacing: nil, appSupport: support, bundledHost: firstCopy)
        let identity = try inode(of: host)
        let initialManifest = try Data(contentsOf: manifest)
        let registration = try JSONSerialization.jsonObject(with: initialManifest) as? [String: Any]
        precondition(registration?["path"] as? String == host.path)
        precondition(registration?["allowed_origins"] as? [String] == ["chrome-extension://\(id)/"])

        try writeSnapshot(to: snapshot, exportedAt: 1)
        try verifyReadAgyUsage(snapshotFile: snapshot)
        try ChromeBridgeBinding.register(id, replacing: id, appSupport: support, bundledHost: secondCopy)
        let reusedIdentity = try inode(of: host)
        let reusedManifest = try Data(contentsOf: manifest)
        precondition(reusedIdentity == identity)
        precondition(reusedManifest == initialManifest)

        // 模拟卸载先装的一端，再重装它、卸载后装的一端。
        try fm.removeItem(at: firstCopy.deletingLastPathComponent())
        try ping(host)
        try writeSnapshot(to: snapshot, exportedAt: 2)
        try fm.createDirectory(at: firstCopy.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.copyItem(at: first, to: firstCopy)
        try fm.removeItem(at: secondCopy.deletingLastPathComponent())
        try ping(host)
        try writeSnapshot(to: snapshot, exportedAt: 3)
        precondition(ChromeBridgeBinding.registeredID(appSupport: support) == id)

        try ChromeBridgeBinding.register(nextID, replacing: id, appSupport: support, bundledHost: firstCopy)
        precondition(ChromeBridgeBinding.registeredID(appSupport: support) == nextID)
        let switchedIdentity = try inode(of: host)
        precondition(switchedIdentity == identity)
        do {
            try ChromeBridgeBinding.register(id, replacing: id, appSupport: support, bundledHost: firstCopy)
            fatalError("旧确认窗口不能覆盖新绑定。")
        } catch {}
        do {
            try ChromeBridgeBinding.remove(id, appSupport: support)
            fatalError("旧确认窗口不能删除新绑定。")
        } catch {}

        let savedSnapshot = try Data(contentsOf: snapshot)
        try ChromeBridgeBinding.remove(nextID, appSupport: support)
        precondition(!fm.fileExists(atPath: manifest.path))
        let retainedSnapshot = try Data(contentsOf: snapshot)
        precondition(retainedSnapshot == savedSnapshot)
        try ping(host)
        try ChromeBridgeBinding.register(nextID, replacing: nil, appSupport: support, bundledHost: firstCopy)
        let restoredIdentity = try inode(of: host)
        precondition(restoredIdentity == identity)
        try fm.removeItem(at: host)
        precondition(!ChromeBridgeBinding.hasInstalledHost(in: support))
        try ChromeBridgeBinding.register(nextID, replacing: nextID, appSupport: support, bundledHost: firstCopy)
        try ping(host)

        // 验证官方商店 ID 合法性：已有自定义绑定时不会覆盖。
        precondition(ChromeBridgeBinding.isValidID(ChromeBridgeBinding.officialStoreExtensionID))
        let skippedCustom = try ChromeBridgeBinding.ensureOfficialStoreBinding(appSupport: support, bundledHost: firstCopy)
        precondition(skippedCustom == false)
        precondition(ChromeBridgeBinding.registeredID(appSupport: support) == nextID)

        // 模拟从 AGY / App 路径手动移除绑定：写入共用 opt-out 标记后，启动自动绑定不能强行重绑。
        try ChromeBridgeBinding.remove(nextID, appSupport: support)
        let skippedAfterManualRemove = try ChromeBridgeBinding.ensureOfficialStoreBinding(appSupport: support, bundledHost: firstCopy)
        precondition(skippedAfterManualRemove == false)
        precondition(ChromeBridgeBinding.registeredID(appSupport: support) == nil)

        // 清除 opt-out 模拟首次全新安装：自动绑定官方商店 ID。
        let optOut = support.appendingPathComponent("GoogleAIHub/bin/.chrome-binding-optout")
        try fm.removeItem(at: optOut)
        let autoBound = try ChromeBridgeBinding.ensureOfficialStoreBinding(appSupport: support, bundledHost: firstCopy)
        precondition(autoBound == true)
        precondition(ChromeBridgeBinding.registeredID(appSupport: support) == ChromeBridgeBinding.officialStoreExtensionID)
        precondition(ChromeBridgeBinding.isOfficialStoreID(ChromeBridgeBinding.registeredID(appSupport: support)))

        // 已绑定商店 ID 但 host 被删除时，ensureOfficialStoreBinding 应返回 true 并恢复 host。
        try fm.removeItem(at: host)
        precondition(!ChromeBridgeBinding.hasInstalledHost(in: support))
        let repaired = try ChromeBridgeBinding.ensureOfficialStoreBinding(appSupport: support, bundledHost: firstCopy)
        precondition(repaired == true)
        precondition(ChromeBridgeBinding.hasInstalledHost(in: support))
        try ping(host)

        // 解绑失败与重试保护：
        // 1) opt-out 写入失败时，必须保留原清单且允许恢复权限后重试解绑。
        let binDir = support.appendingPathComponent("GoogleAIHub/bin")
        let hostsDir = manifest.deletingLastPathComponent()
        try fm.setAttributes([.posixPermissions: 0o500], ofItemAtPath: binDir.path)
        do {
            try ChromeBridgeBinding.remove(ChromeBridgeBinding.officialStoreExtensionID, appSupport: support)
            try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: binDir.path)
            fatalError("opt-out 写入失败时 remove 必须报错。")
        } catch {
            try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: binDir.path)
        }
        precondition(fm.fileExists(atPath: manifest.path))
        precondition(!fm.fileExists(atPath: optOut.path))
        precondition(ChromeBridgeBinding.registeredID(appSupport: support) == ChromeBridgeBinding.officialStoreExtensionID)

        // 2) 清单删除失败时，opt-out 必须已持久化，且恢复权限后可安全重试完成解绑。
        try fm.setAttributes([.posixPermissions: 0o500], ofItemAtPath: hostsDir.path)
        do {
            try ChromeBridgeBinding.remove(ChromeBridgeBinding.officialStoreExtensionID, appSupport: support)
            try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: hostsDir.path)
            fatalError("清单删除失败时 remove 必须报错。")
        } catch {
            try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: hostsDir.path)
        }
        precondition(fm.fileExists(atPath: optOut.path))
        precondition(fm.fileExists(atPath: manifest.path))

        // 重试解绑：删除清单并保持 opt-out，下次启动不会自动重绑。
        try ChromeBridgeBinding.remove(ChromeBridgeBinding.officialStoreExtensionID, appSupport: support)
        precondition(!fm.fileExists(atPath: manifest.path))
        precondition(fm.fileExists(atPath: optOut.path))
        let skippedAfterRetry = try ChromeBridgeBinding.ensureOfficialStoreBinding(appSupport: support, bundledHost: firstCopy)
        precondition(skippedAfterRetry == false)
        precondition(ChromeBridgeBinding.registeredID(appSupport: support) == nil)

        print("通过：\(scenario)，含复用、卸载、换绑、过期确认、解绑失败重试保护、修复与商店版自动绑定。")
    }

    private static func inode(of host: URL) throws -> NSNumber? {
        try FileManager.default.attributesOfItem(atPath: host.path)[.systemFileNumber] as? NSNumber
    }

    private static func ping(_ host: URL) throws {
        let process = Process()
        process.executableURL = host
        let input = Pipe()
        let output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        try process.run()
        let body = Data(#"{"action":"ping"}"#.utf8)
        var size = UInt32(body.count).littleEndian
        try input.fileHandleForWriting.write(contentsOf: Data(bytes: &size, count: 4) + body)
        try input.fileHandleForWriting.close()
        let reply = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        let decoded = try JSONSerialization.jsonObject(with: reply.dropFirst(4)) as? [String: Any]
        precondition(process.terminationStatus == 0 && decoded?["ok"] as? Bool == true)
    }

    private static func writeSnapshot(to file: URL, exportedAt: Double) throws {
        let raw = """
            {"action":"write_snapshot","snapshot":{"schemaVersion":1,"publisherId":"fixture",
            "exportedAt":\(exportedAt),"plan":{"id":"pro","name":"Google AI Pro","source":"detected"},
            "progressBarMode":"remaining","cardOrder":[],"platforms":{}}}
            """
        precondition(handleMessage(Data(raw.utf8), fileURL: file)["ok"] as? Bool == true)
        let result = try JSONDecoder().decode(SnapshotPayload.self, from: Data(contentsOf: file))
        precondition(result.exportedAt == exportedAt)
    }

    private static func verifyReadAgyUsage(snapshotFile: URL) throws {
        let usageFile = snapshotFile.deletingLastPathComponent().appendingPathComponent("agy-usage.json")
        let readReq = Data(#"{"action":"read_agy_usage"}"#.utf8)

        // 1) 文件不存在时返回 ok=true, available=false
        try? FileManager.default.removeItem(at: usageFile)
        let missingReply = handleMessage(readReq, fileURL: snapshotFile)
        precondition(missingReply["ok"] as? Bool == true)
        precondition(missingReply["available"] as? Bool == false)

        // 2) 合法缓存按白名单返回
        let validJSON = """
            {"schemaVersion":1,"source":"agy_cli","fetchedAt":1734000000000,"lastAttemptAt":1734000000000,
            "extraSecret":"should-be-stripped",
            "platform":{"id":"antigravity","title":"Google Antigravity","status":"synced","isCached":false,
            "lastSuccessAt":1734000000000,"lastAttemptAt":1734000000000,"summaryText":"Gemini 5h 剩 80%",
            "groups":[{"title":"Gemini 模型","bars":[{"key":"gemini_5h","label":"5 小时窗口","usedPercent":20,"remainingPercent":80}]}],
            "source":"agy_cli","sourceLabel":"本机 agy CLI"}}
            """
        try Data(validJSON.utf8).write(to: usageFile)
        let okReply = handleMessage(readReq, fileURL: snapshotFile)
        precondition(okReply["ok"] as? Bool == true)
        precondition(okReply["available"] as? Bool == true)
        let usageDict = okReply["usage"] as? [String: Any]
        precondition(usageDict?["fetchedAt"] as? Double == 1734000000000)
        precondition(usageDict?["extraSecret"] == nil)

        // 3) 损坏 JSON 返回 available=false, code=INVALID_CACHE
        try Data("{not-json".utf8).write(to: usageFile)
        let badReply = handleMessage(readReq, fileURL: snapshotFile)
        precondition(badReply["ok"] as? Bool == true)
        precondition(badReply["available"] as? Bool == false)
        precondition(badReply["code"] as? String == "INVALID_CACHE")

        // 4) 符号链接必须被拒绝，防止绕过 128KB 大小校验
        let targetFile = snapshotFile.deletingLastPathComponent().appendingPathComponent("real-agy-usage.json")
        try Data(validJSON.utf8).write(to: targetFile)
        try? FileManager.default.removeItem(at: usageFile)
        try FileManager.default.createSymbolicLink(at: usageFile, withDestinationURL: targetFile)
        let symlinkReply = handleMessage(readReq, fileURL: snapshotFile)
        precondition(symlinkReply["ok"] as? Bool == true)
        precondition(symlinkReply["available"] as? Bool == false)
        precondition(symlinkReply["code"] as? String == "INVALID_CACHE")

        try? FileManager.default.removeItem(at: usageFile)
        try? FileManager.default.removeItem(at: targetFile)
    }
}
