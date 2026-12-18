import Foundation
import Combine
import AppKit

struct MacUpdateRelease: Codable {
    let version: String
    let tag: String
    let downloadUrl: String
    let releaseUrl: String
    let sha256: String

    private static let releaseRoot = "https://github.com/kirktools/google-ai-hub/releases"
    private static let versionPattern = #"^(0|[1-9][0-9]{0,8})(\.(0|[1-9][0-9]{0,8})){2}$"#

    var isValid: Bool {
        Self.versionParts(version) != nil &&
            tag == "macos-v\(version)" &&
            downloadUrl == "\(Self.releaseRoot)/download/\(tag)/google-ai-hub-macos.zip" &&
            releaseUrl == "\(Self.releaseRoot)/tag/\(tag)" &&
            sha256.range(of: #"^[a-fA-F0-9]{64}$"#, options: .regularExpression) != nil
    }

    static func versionParts(_ version: String) -> [Int]? {
        guard version.range(of: versionPattern, options: .regularExpression) != nil else { return nil }
        return version.split(separator: ".").compactMap { Int($0) }
    }

    func isNewer(than currentVersion: String) -> Bool {
        guard let current = Self.versionParts(currentVersion),
              let latest = Self.versionParts(version) else { return false }
        return current.lexicographicallyPrecedes(latest)
    }

}

@MainActor
final class UpdateStore: ObservableObject {
    private struct Manifest: Decodable {
        let manifestVersion: Int
        let macos: MacUpdateRelease?
    }

    private struct Cache: Codable {
        let release: MacUpdateRelease?
        let checkedAt: Date
    }

    private enum CheckError: Error { case invalidResponse }

    @Published private(set) var release: MacUpdateRelease?
    @Published private(set) var isChecking = false
    @Published private(set) var isInstalling = false
    @Published private(set) var message: String?
    @Published private(set) var dismissedVersion: String?

    let currentVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""

    private let defaults = UserDefaults.standard
    private let cacheKey = "macosUpdateCacheV1"
    private let dismissedKey = "macosDismissedUpdateVersion"
    private let cacheTTL: TimeInterval = 12 * 60 * 60
    private let failureBackoffBase: TimeInterval = 5 * 60
    private var consecutiveFailures = 0
    private var nextRetryAt: Date?

    var availableRelease: MacUpdateRelease? {
        guard let release, release.isNewer(than: currentVersion) else { return nil }
        return release
    }

    var shouldNotify: Bool {
        availableRelease.map { $0.version != dismissedVersion } ?? false
    }

    init() {
        dismissedVersion = defaults.string(forKey: dismissedKey)
        release = cached()?.release
    }

    func dismiss() {
        guard let version = availableRelease?.version else { return }
        dismissedVersion = version
        defaults.set(version, forKey: dismissedKey)
    }

    func check(force: Bool = false) async {
        guard !isChecking, !isInstalling else { return }
        if !force {
            if let cache = cached(), Date().timeIntervalSince(cache.checkedAt) < cacheTTL {
                release = cache.release
                return
            }
            if let nextRetryAt, Date() < nextRetryAt {
                return
            }
        }

        isChecking = true
        message = nil
        defer { isChecking = false }

        do {
            var url = URLComponents(string: "https://kirktools.github.io/google-ai-hub/versions.json")!
            if force { url.queryItems = [URLQueryItem(name: "t", value: String(Date().timeIntervalSince1970))] }
            let request = URLRequest(url: url.url!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
            let config = URLSessionConfiguration.ephemeral
            config.httpShouldSetCookies = false
            config.timeoutIntervalForResource = 8
            let session = URLSession(configuration: config)
            defer { session.finishTasksAndInvalidate() }
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse,
                  http.statusCode == 200, data.count <= 65_536 else { throw CheckError.invalidResponse }
            let manifest = try JSONDecoder().decode(Manifest.self, from: data)
            guard manifest.manifestVersion == 1, manifest.macos?.isValid != false else {
                throw CheckError.invalidResponse
            }

            consecutiveFailures = 0
            nextRetryAt = nil
            release = manifest.macos
            defaults.set(try JSONEncoder().encode(Cache(release: release, checkedAt: Date())), forKey: cacheKey)
            if availableRelease == nil {
                message = release == nil ? "暂未发布 macOS 版本。" : "当前已是最新版本。"
            } else if force {
                dismissedVersion = nil
                defaults.removeObject(forKey: dismissedKey)
            }
        } catch {
            if !Task.isCancelled {
                consecutiveFailures = min(16, consecutiveFailures + 1)
                let delay = min(failureBackoffBase * pow(2.0, Double(consecutiveFailures - 1)), cacheTTL)
                nextRetryAt = Date().addingTimeInterval(delay)
                message = "检查更新失败，请稍后重试。"
            }
        }
    }

    func install() async {
        guard let release = availableRelease, !isInstalling, !isChecking else { return }
        isInstalling = true
        message = "正在下载并校验更新…"
        defer { isInstalling = false }
        do {
            try await MacUpdateInstaller.install(release, at: Bundle.main.bundleURL)
            NSApplication.shared.terminate(nil)
        } catch {
            message = error.localizedDescription
        }
    }

    private func cached() -> Cache? {
        guard let data = defaults.data(forKey: cacheKey),
              let cache = try? JSONDecoder().decode(Cache.self, from: data),
              cache.release?.isValid != false else { return nil }
        return cache
    }
}
