import Darwin
import Foundation

if CommandLine.arguments.count == 2 {
    let command = CommandLine.arguments[1]
    if command == "--binding-status" || command == "--configure-binding" {
        let response: [String: Any] = MainActor.assumeIsolated {
            do {
                if command == "--configure-binding" {
                    let executable = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL
                    try ChromeBridgeSetup.configure(bundledHost: executable)
                }
                return try ChromeBridgeSetup.status()
            } catch {
                return ["state": "error", "message": error.localizedDescription]
            }
        }
        if let data = try? JSONSerialization.data(withJSONObject: response) {
            print(String(decoding: data, as: UTF8.self))
        }
        exit(0)
    }
}

while let rawData = readNativeMessage() {
    let response = handleMessage(rawData)
    writeNativeResponse(response)
}
