import Foundation

enum ChromeExtensionDiscovery {
    private struct Preferences: Decodable {
        struct Extensions: Decodable {
            let settings: [String: ExtensionRecord]?
        }
        let extensions: Extensions?
    }

    private struct ExtensionRecord: Decodable {
        let location: Int?
        let path: String?
    }

    private struct Manifest: Decodable {
        struct Action: Decodable {
            let default_popup: String?
        }
        struct Background: Decodable {
            let service_worker: String?
        }
        let name: String
        let short_name: String?
        let manifest_version: Int
        let optional_permissions: [String]?
        let action: Action?
        let background: Background?

        var isGoogleAIHub: Bool {
            name == "Google AI Hub — Google AI 权益与用量看板" &&
            short_name == "Google AI Hub" &&
            manifest_version == 3 &&
            optional_permissions?.contains("nativeMessaging") == true &&
            action?.default_popup == "popup.html" &&
            background?.service_worker == "background.js"
        }
    }

    static func candidateIDs(in chromeDirectory: URL) -> Set<String> {
        let profiles = (try? FileManager.default.contentsOfDirectory(
            at: chromeDirectory, includingPropertiesForKeys: nil, options: .skipsHiddenFiles
        )) ?? []
        var matches: Set<String> = []
        for profile in profiles where profile.lastPathComponent.range(
            of: #"^(Default|Profile [0-9]+)$"#, options: .regularExpression
        ) != nil {
            for filename in ["Preferences", "Secure Preferences"] {
                guard let preferences = decode(Preferences.self, at: profile.appendingPathComponent(filename), maxSize: 32 * 1024 * 1024),
                      let records = preferences.extensions?.settings else { continue }
                for (id, record) in records {
                    // Chrome 在配置里记录解压版的路径，但通常省略内嵌 manifest。
                    guard id.range(of: #"^[a-p]{32}$"#, options: .regularExpression) != nil,
                          record.location == 4, // Chromium 的 kUnpacked
                          let path = record.path, path.hasPrefix("/") else { continue }
                    let manifestURL = URL(fileURLWithPath: path, isDirectory: true).appendingPathComponent("manifest.json")
                    if decode(Manifest.self, at: manifestURL, maxSize: 512 * 1024)?.isGoogleAIHub == true {
                        matches.insert(id)
                    }
                }
            }
        }
        return matches
    }

    private static func decode<T: Decodable>(_ type: T.Type, at url: URL, maxSize: Int) -> T? {
        guard let info = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
              info.isRegularFile == true, let size = info.fileSize, size <= maxSize,
              let data = try? Data(contentsOf: url), data.count <= maxSize else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }
}
