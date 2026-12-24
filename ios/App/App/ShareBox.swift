// Where the share extension leaves things for the app: one folder both can reach (app group).
// Compiled into both. One share = one folder «<milliseconds>-<random>» with its files, and what
// was written to it and the Einsatz it was meant for in «share.json».
import Foundation

enum ShareBox {
    /// `account`: who was signed in in the app; nobody else gets it there. None = whoever signs in next.
    /// `box`: the station it was meant for (see `Now`).
    struct Slip: Codable { var note: String?, incident: String?, account: String?, box: String? }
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

    /// Who is signed in in the app. Written by the app (KpProxy · onAccount).
    static var account: String? {
        get { UserDefaults(suiteName: group)?.string(forKey: "account") }
        set { UserDefaults(suiteName: group)?.set(newValue, forKey: "account") }
    }

    /// Another one after every station the app has left.
    private(set) static var box: String? {
        get { UserDefaults(suiteName: group)?.string(forKey: "box") }
        set { UserDefaults(suiteName: group)?.set(newValue, forKey: "box") }
    }

    /// What holds while a share sheet opens. The app may change all of it before «Sichern».
    struct Now { let target = ShareBox.target, account = ShareBox.account, box = ShareBox.box }

    /// The app leaves its station: what waits here was meant for it, and what an open sheet still saves too.
    static func clear() {
        target = nil
        box = UUID().uuidString
        if let folder { try? FileManager.default.removeItem(at: folder) }
    }

    /// All files of one share, or none: the app never sees half of it.
    static func save(_ files: [(data: Data, name: String)], note text: String, _ now: Now) throws {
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
        try JSONEncoder().encode(Slip(note: text.isEmpty ? nil : text, incident: now.target?.id, account: now.account, box: now.box)).write(to: half.appendingPathComponent(slip))
        try FileManager.default.moveItem(at: half, to: folder.appendingPathComponent(id, isDirectory: true))
    }
}
