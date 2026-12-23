// Where the share extension leaves things for the app: one folder both can reach (app group).
// Compiled into both. One share = one folder «<milliseconds>-<random>» with its files, and what
// was written to it and the Einsatz it was meant for in «share.json».
import Foundation

enum ShareBox {
    struct Slip: Codable { var note: String?, incident: String? }
    static let slip = "share.json"
    /// The Einsatz the app has open; the share sheet names it. Written by the app (Inbox.expect).
    struct Target: Codable { var id: String, name: String }
    private static let group: String = {
        var id = Bundle.main.bundleIdentifier ?? ""
        // the extension's ID is the app's plus one part
        if Bundle.main.bundlePath.hasSuffix(".appex") { id = id.split(separator: ".").dropLast().joined(separator: ".") }
        return "group.\(id)"
    }()
    static var folder: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.appendingPathComponent("Inbox", isDirectory: true)
    }

    static var target: Target? {
        get { UserDefaults(suiteName: group)?.data(forKey: "target").flatMap { try? JSONDecoder().decode(Target.self, from: $0) } }
        set { UserDefaults(suiteName: group)?.set(newValue.flatMap { try? JSONEncoder().encode($0) }, forKey: "target") }
    }

    /// The app leaves its station: what waits here was meant for it.
    static func clear() {
        target = nil
        if let folder { try? FileManager.default.removeItem(at: folder) }
    }

    /// All files of one share, or none: the app never sees half of it.
    static func save(_ files: [(data: Data, name: String)], note text: String) throws {
        guard let folder else { throw CocoaError(.fileNoSuchFile) }
        let id = "\(Int(Date().timeIntervalSince1970 * 1000))-\(Int.random(in: 1000...9999))"
        let half = folder.appendingPathComponent(".\(id)", isDirectory: true)
        try FileManager.default.createDirectory(at: half, withIntermediateDirectories: true,
                                                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var kept = folder
        try? kept.setResourceValues(values)
        for (index, file) in files.enumerated() {
            try file.data.write(to: half.appendingPathComponent("\(index)_" + file.name.replacingOccurrences(of: "/", with: "-")))
        }
        try JSONEncoder().encode(Slip(note: text.isEmpty ? nil : text, incident: target?.id)).write(to: half.appendingPathComponent(slip))
        try FileManager.default.moveItem(at: half, to: folder.appendingPathComponent(id, isDirectory: true))
    }
}
