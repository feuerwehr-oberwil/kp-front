// Where the share extension leaves files for the app: one folder both can reach (app group).
// Compiled into both. File names are «<milliseconds>_<name>», so two shares never collide.
import Foundation

enum LabInbox {
    static var folder: URL? {
        var id = Bundle.main.bundleIdentifier ?? ""
        // the extension's ID is the app's plus one part
        if Bundle.main.bundlePath.hasSuffix(".appex") { id = id.split(separator: ".").dropLast().joined(separator: ".") }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.\(id)")?
            .appendingPathComponent("Inbox", isDirectory: true)
    }

    static func save(_ data: Data, name: String) throws {
        guard let folder else { throw CocoaError(.fileNoSuchFile) }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let safe = name.replacingOccurrences(of: "/", with: "-")
        try data.write(to: folder.appendingPathComponent("\(Int(Date().timeIntervalSince1970 * 1000))_\(safe)"), options: .atomic)
    }

    static func name(of file: URL) -> String {
        file.lastPathComponent.split(separator: "_", maxSplits: 1).last.map(String.init) ?? file.lastPathComponent
    }
}
