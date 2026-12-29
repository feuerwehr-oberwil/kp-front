// What the phone keeps of the crew alarm: one folder in the app group, one small file per thing. The
// notification extension and the app run at the same time, so each file has one writer: the extension
// writes alarms and receipts, the app everything else. Every write is one atomic replacement; there is
// no lock that a stopped process could leave behind.
//
// The files open after the first unlock and stay out of the backup. The key of the texts and the
// member's session are not here, they are in the keychain (CrewSecrets).
import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

struct CrewBox {
    /// Something for the station that is not there yet.
    struct Waiting: Equatable {
        /// file name, unique; also the name of its background transfer
        var name: String
        var method: String
        var path: String
        var body: Data
        /// when it was made
        var at: Date
    }
    struct Answer: Codable { var alarmId: String, answer: String, at: Date, sent = false }
    struct Status: Codable { var available: Bool, at: Date, sent = false }
    /// `areas`: polygons as in GeoJSON; `inside`: the last sure answer
    struct Area: Codable { var areas: [[[[Double]]]], inside: Bool? }
    /// `signedOut`: a push that still comes makes no tone (Notify). `muted`: the same, by the member's own switch
    struct Setup: Codable { var deviceId: String?, sound: String?, sentToken: String?, sentChecks: [String: Bool]?, signedOut = false, muted: Bool? }
    private struct Receipt: Codable { var alarm_id: String, rev: Int, device_id: String, received_at: String, rang: Bool }

    /// Older than this, nobody waits for it any more.
    static let keepsWaiting: TimeInterval = 24 * 3600
    static let keepsAlarms = 50
    static let answers = ["coming", "not_coming"]

    let folder: URL
    init(_ folder: URL) { self.folder = folder }

    // MARK: Alarms

    func alarm(_ id: String) -> CrewAlarm? { read("alarms/\(Self.name(id)).json") }
    /// Newest first.
    func alarms() -> [CrewAlarm] { names("alarms").compactMap { read("alarms/\($0)") as CrewAlarm? }.sorted { $0.receivedAt > $1.receivedAt } }
    func save(_ alarm: CrewAlarm) {
        write(alarm, "alarms/\(Self.name(alarm.id)).json")
        guard names("alarms").count > Self.keepsAlarms else { return }
        let waits = Set(unsent().map(\.alarmId))
        for old in alarms().dropFirst(Self.keepsAlarms) where !waits.contains(old.id) { remove("alarms/\(Self.name(old.id)).json"); remove("answers/\(Self.name(old.id)).json") }
    }

    /// The body is one receipt in a list, as the station takes it. Its file, for the transfer.
    @discardableResult
    func receipt(_ push: CrewPush, device: String, rang: Bool, now: Date = Date()) -> URL? {
        let name = "receipts/\(UUID().uuidString).json"
        write([Receipt(alarm_id: push.id, rev: push.rev, device_id: device, received_at: CrewTime.text(now), rang: rang)], name)
        let file = folder.appendingPathComponent(name)
        return FileManager.default.fileExists(atPath: file.path) ? file : nil
    }

    // MARK: Answers and status

    func answer(_ id: String) -> Answer? { read("answers/\(Self.name(id)).json") }
    /// The newest press wins, here as at the station. False when the phone could not keep it.
    @discardableResult
    func save(_ answer: Answer) -> Bool {
        if let before = self.answer(answer.alarmId), before.at > answer.at { return true }
        return write(answer, "answers/\(Self.name(answer.alarmId)).json")
    }
    var status: Status? {
        get { read("status.json") }
        nonmutating set { write(newValue, "status.json") }
    }
    var area: Area? {
        get { read("area.json") }
        nonmutating set { write(newValue, "area.json") }
    }
    var setup: Setup {
        get { read("setup.json") ?? Setup() }
        nonmutating set { write(newValue, "setup.json") }
    }

    /// Answers that somebody gave and the station does not have, as long as it still wants them.
    func unsent(now: Date = Date()) -> [Answer] {
        names("answers").compactMap { read("answers/\($0)") as Answer? }.filter { !$0.sent && now.timeIntervalSince($0.at) < Self.keepsWaiting }
    }

    func waiting(now: Date = Date()) -> [Waiting] {
        var out: [Waiting] = []
        for answer in unsent(now: now) {
            guard let path = CrewCall.answer(answer.alarmId) else { continue }
            out.append(Waiting(name: "answers/\(Self.name(answer.alarmId)).json", method: "PUT", path: path, body: Self.json(["answer": answer.answer, "at": CrewTime.text(answer.at)]), at: answer.at))
        }
        if let status, !status.sent {
            // ⚠️ the only thing about a place that ever leaves the phone: in (true) or out (false)
            out.append(Waiting(name: "status.json", method: "PUT", path: "/api/crew/status",
                               body: Self.json(["available": status.available, "source": "location", "at": CrewTime.text(status.at)]), at: status.at))
        }
        for file in names("receipts") {
            guard let body = try? Data(contentsOf: folder.appendingPathComponent("receipts/\(file)")),
                  let at = (try? JSONDecoder().decode([Receipt].self, from: body))?.first.flatMap({ CrewTime.date($0.received_at) }),
                  now.timeIntervalSince(at) < Self.keepsWaiting else { remove("receipts/\(file)"); continue }
            out.append(Waiting(name: "receipts/\(file)", method: "POST", path: "/api/crew/receipts", body: body, at: at))
        }
        return out
    }

    /// The station has it, or will never take it. Something newer under the same name stays.
    func settle(_ name: String, madeAt: Date) {
        if name.hasPrefix("receipts/") { remove(name) }
        else if name == "status.json" {
            guard var now = status, Self.same(now.at, madeAt) else { return }
            now.sent = true
            status = now
        } else if var now = read(name) as Answer?, Self.same(now.at, madeAt) {
            now.sent = true
            write(now, name)
        }
    }
    /// A time goes through text and loses its last digits; two answers are at least a millisecond apart.
    private static func same(_ a: Date, _ b: Date) -> Bool { abs(a.timeIntervalSince(b)) < 0.0005 }

    /// Somebody signs in anew on the same phone: what belonged to the member goes, the device stays.
    func clearPerson() { for part in ["alarms", "answers", "receipts", "out", "status.json", "area.json"] { remove(part) } }

    /// Signed out: everything goes. What stays is that it was on purpose.
    func clear() {
        try? FileManager.default.removeItem(at: folder)
        setup = Setup(signedOut: true)
    }

    // MARK: Files

    /// An alarm's id comes from outside: never part of a path.
    static func name(_ id: String) -> String { SHA256.hash(data: Data(id.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined() }
    private static func json(_ value: [String: Any]) -> Data { (try? JSONSerialization.data(withJSONObject: value, options: .sortedKeys)) ?? Data() }

    private func names(_ part: String) -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: folder.appendingPathComponent(part).path)) ?? []).filter { $0.hasSuffix(".json") }.sorted()
    }
    private func read<T: Decodable>(_ name: String) -> T? {
        (try? Data(contentsOf: folder.appendingPathComponent(name))).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
    }
    @discardableResult
    private func write<T: Encodable>(_ value: T?, _ name: String) -> Bool {
        guard let value else { remove(name); return true }
        let file = folder.appendingPathComponent(name), files = FileManager.default
        #if os(Linux)
        try? files.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        #else
        try? files.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true,
                                   attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var kept = folder
        try? kept.setResourceValues(values)
        #endif
        guard let data = try? JSONEncoder().encode(value) else { return false }
        #if os(iOS)
        return (try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil
        #else
        return (try? data.write(to: file, options: .atomic)) != nil
        #endif
    }
    private func remove(_ name: String) { try? FileManager.default.removeItem(at: folder.appendingPathComponent(name)) }
}

/// Times for the station: ISO 8601 in UTC with milliseconds, so that two presses keep their order.
enum CrewTime {
    private static func reader(_ fraction: Bool) -> ISO8601DateFormatter {
        let reader = ISO8601DateFormatter()
        reader.formatOptions = fraction ? [.withInternetDateTime, .withFractionalSeconds] : [.withInternetDateTime]
        return reader
    }
    static func text(_ date: Date) -> String { reader(true).string(from: date) }
    static func date(_ text: String) -> Date? { reader(true).date(from: text) ?? reader(false).date(from: text) }
}
