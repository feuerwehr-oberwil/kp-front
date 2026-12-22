// Where the share extension leaves things for the app: one folder both can reach (app group).
// Compiled into both. One share = one folder «<milliseconds>-<random>» with its files, and what
// was written to it in «note.txt».
import Foundation

enum ShareBox {
    static let note = "note.txt"
    private static let group: String = {
        var id = Bundle.main.bundleIdentifier ?? ""
        // the extension's ID is the app's plus one part
        if Bundle.main.bundlePath.hasSuffix(".appex") { id = id.split(separator: ".").dropLast().joined(separator: ".") }
        return "group.\(id)"
    }()
    static var folder: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.appendingPathComponent("Inbox", isDirectory: true)
    }

    /// The Einsatz the app has open; the share sheet names it. Written by the app (Inbox.expect).
    static var incident: String? {
        get { UserDefaults(suiteName: group)?.string(forKey: "incident") }
        set { UserDefaults(suiteName: group)?.set(newValue, forKey: "incident") }
    }

    /// All files of one share, or none: the app never sees half of it.
    static func save(_ files: [(data: Data, name: String)], note text: String) throws {
        guard let folder else { throw CocoaError(.fileNoSuchFile) }
        let id = "\(Int(Date().timeIntervalSince1970 * 1000))-\(Int.random(in: 1000...9999))"
        let half = folder.appendingPathComponent(".\(id)", isDirectory: true)
        try FileManager.default.createDirectory(at: half, withIntermediateDirectories: true)
        for (index, file) in files.enumerated() {
            try file.data.write(to: half.appendingPathComponent("\(index)_" + file.name.replacingOccurrences(of: "/", with: "-")))
        }
        if !text.isEmpty { try Data(text.utf8).write(to: half.appendingPathComponent(note)) }
        try FileManager.default.moveItem(at: half, to: folder.appendingPathComponent(id, isDirectory: true))
    }
}
