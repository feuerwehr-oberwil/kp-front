// What the phone keeps of the crew alarm: one folder in the app group, one small file per thing. The
// notification extension and the app run at the same time, so each file has one writer: the extension
// writes alarms and receipts, the app everything else. Every write is one atomic replacement; there is
// no lock that a stopped process could leave behind.
//
// What belongs to a member lies in a folder of its sign-in (`of/…`, one device id each). Work of an older sign-in
// that is still under way writes there, where nobody looks any more.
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
        /// the sign-in it belongs to
        var member: String
        /// which press it is: the station's word about an older one settles nothing
        var count = 0
        var method: String
        var path: String
        var body: Data
        /// when it was made
        var at: Date

        /// names its transfer, so that the end of it finds the way back
        var mark: String { "\(member)|\(count)|\(name)" }
        /// `mark` is a transfer of an earlier press, which must not reach the station behind the newer one.
        static func stale(_ mark: String?, _ items: [Waiting]) -> Bool {
            guard let mark, let press = mark.lastIndex(of: "|") else { return false }
            return items.contains { mark[mark.index(after: press)...] == $0.name && $0.mark != mark }
        }
    }
    /// `refused`: the station will never take it. `exact`: `at` is the station's time, not only the phone's.
    /// `after`: the last exact time of an earlier press
    struct Answer: Codable { var alarmId: String, answer: String, at: Date, exact = false, after: Date?, count = 0, sent = false, refused = false }
    struct Status: Codable { var available: Bool, at: Date, count = 0, sent = false }
    /// `areas`: polygons as in GeoJSON; `inside`: the last sure answer
    struct Area: Codable { var areas: [[[[Double]]]], inside: Bool? }
    /// `signedOut`: a push that still comes makes no tone (Notify). `muted`: the same, by the member's own switch
    /// `token`: the last good push token, also while Apple or Google give none. `told`: what the station has taken.
    /// `tries`: how often it did not get through since.
    /// ⚠️ `told` is written only by `tells` and `told`.
    struct Setup: Codable { var deviceId: String?, sound: String?, token: String?, told: Told?, tries: Int?, signedOut = false, muted: Bool? }
    /// What the station knows of this phone.
    struct Told: Codable, Equatable {
        var token: String?
        var muted: Bool
        var checks: [String: Bool]
    }
    private struct Receipt: Codable { var alarm_id: String, rev: Int, device_id: String, received_at: String, rang: Bool }

    /// Older than this, nobody waits for it any more.
    static let keepsWaiting: TimeInterval = 24 * 3600
    static let keepsAlarms = 50
    static let answers = ["coming", "not_coming"]

    let folder: URL
    /// The sign-in whose things this box holds; nil = the one that runs, whichever it is.
    private let owner: String?
    init(_ folder: URL, member: String? = nil) { (self.folder, owner) = (folder, member) }

    var member: String { owner ?? setup.deviceId ?? "" }
    /// For work that can outlast the sign-in: it stays with the one that runs now.
    var mine: CrewBox { CrewBox(folder, member: member) }
    /// A member signed in on this phone, and it is still the one of this box. Without one nothing of the crew's part runs.
    var active: Bool { let now = setup; return now.deviceId != nil && !now.signedOut && (owner ?? now.deviceId) == now.deviceId }
    var home: URL { folder.appendingPathComponent(place(""), isDirectory: true) }
    private func place(_ name: String) -> String { "of/\(Self.name(member))/\(name)" }

    // MARK: Alarms

    func alarm(_ id: String) -> CrewAlarm? { read(place("alarms/\(Self.name(id)).json")) }
    /// Newest first.
    func alarms() -> [CrewAlarm] { names("alarms").compactMap { read(place("alarms/\($0)")) as CrewAlarm? }.sorted { $0.receivedAt > $1.receivedAt } }
    func save(_ alarm: CrewAlarm) {
        write(alarm, place("alarms/\(Self.name(alarm.id)).json"))
        guard names("alarms").count > Self.keepsAlarms else { return }
        let waits = Set(unsent().map(\.alarmId))
        for old in alarms().dropFirst(Self.keepsAlarms) where !waits.contains(old.id) { remove(place("alarms/\(Self.name(old.id)).json")); remove(place("answers/\(Self.name(old.id)).json")) }
    }

    /// The body is one receipt in a list, as the station takes it. Its file, for the transfer.
    @discardableResult
    func receipt(_ push: CrewPush, rang: Bool, now: Date = Date()) -> URL? {
        let name = place("receipts/\(UUID().uuidString).json")
        write([Receipt(alarm_id: push.id, rev: push.rev, device_id: member, received_at: CrewTime.text(now), rang: rang)], name)
        let file = folder.appendingPathComponent(name)
        return FileManager.default.fileExists(atPath: file.path) ? file : nil
    }

    // MARK: Answers and status

    func answer(_ id: String) -> Answer? { read(place("answers/\(Self.name(id)).json")) }
    /// The last press wins. ⚠️ The station goes by the time, so a press gets the station's, and never looks older than the
    /// one before it. False when the phone could not keep it.
    @discardableResult
    func answer(_ alarm: String, _ answer: String, at: Date, clock: CrewClock?) -> Bool {
        let before = self.answer(alarm), exact = clock?.time(at), floor = before.flatMap { $0.exact ? $0.at : $0.after }
        return write(Answer(alarmId: alarm, answer: answer, at: Self.after(exact == nil ? before?.at : floor, exact ?? at), exact: exact != nil, after: floor,
                            count: (before?.count ?? 0) + 1), place("answers/\(Self.name(alarm)).json"))
    }
    /// Presses from before the station's time was known get it now.
    func correct(_ clock: CrewClock?) {
        for var answer in unsent() where !answer.exact {
            guard let at = clock?.time(answer.at) else { return }
            // a new count: what iOS still holds of this press has the wrong time
            (answer.at, answer.exact, answer.count) = (Self.after(answer.after, at), true, answer.count + 1)
            write(answer, place("answers/\(Self.name(answer.alarmId)).json"))
        }
    }
    var status: Status? { read(place("status.json")) }
    func say(_ available: Bool, at: Date) {
        let before = status
        write(Status(available: available, at: Self.after(before?.at, at), count: (before?.count ?? 0) + 1), place("status.json"))
    }
    private static func after(_ before: Date?, _ at: Date) -> Date { before.map { max(at, $0.addingTimeInterval(0.001)) } ?? at }

    var area: Area? {
        get { read(place("area.json")) }
        nonmutating set { write(newValue, place("area.json")) }
    }
    var setup: Setup {
        get { read("setup.json") ?? Setup() }
        nonmutating set { write(newValue, "setup.json") }
    }
    var clock: CrewClock? {
        get { read("clock.json") }
        nonmutating set { write(newValue, "clock.json") }
    }

    /// Answers that somebody gave and the station does not have, as long as it still wants them.
    func unsent(now: Date = Date()) -> [Answer] {
        names("answers").compactMap { read(place("answers/\($0)")) as Answer? }.filter { !$0.sent && !$0.refused && now.timeIntervalSince($0.at) < Self.keepsWaiting }
    }

    func waiting(now: Date = Date()) -> [Waiting] {
        var out: [Waiting] = []
        for answer in unsent(now: now) {
            guard let path = CrewCall.answer(answer.alarmId) else { continue }
            out.append(Waiting(name: "answers/\(Self.name(answer.alarmId)).json", member: member, count: answer.count, method: "PUT", path: path, body: Self.json(["answer": answer.answer, "at": CrewTime.text(answer.at)]), at: answer.at))
        }
        if let status, !status.sent {
            // ⚠️ the only thing about a place that ever leaves the phone: in (true) or out (false)
            out.append(Waiting(name: "status.json", member: member, count: status.count, method: "PUT", path: "/api/crew/status",
                               body: Self.json(["available": status.available, "source": "location", "at": CrewTime.text(status.at)]), at: status.at))
        }
        for file in names("receipts") {
            guard let body = try? Data(contentsOf: home.appendingPathComponent("receipts/\(file)")),
                  let at = (try? JSONDecoder().decode([Receipt].self, from: body))?.first.flatMap({ CrewTime.date($0.received_at) }),
                  now.timeIntervalSince(at) < Self.keepsWaiting else { remove(place("receipts/\(file)")); continue }
            out.append(Waiting(name: "receipts/\(file)", member: member, method: "POST", path: "/api/crew/receipts", body: body, at: at))
        }
        return out
    }

    /// The station has it, or (`refused`) will never take it. `holds`: the answer the station has now, which counts. A
    /// newer press under the same name stays.
    func settle(_ name: String, count: Int, refused: Bool = false, holds: String? = nil) {
        if name.hasPrefix("receipts/") { remove(place(name)) }
        else if name == "status.json" {
            guard var now = status, now.count == count else { return }
            now.sent = true
            write(now, place(name))
        } else if var now = read(place(name)) as Answer?, now.count == count {
            if refused { now.refused = true } else { now.sent = true; now.answer = holds ?? now.answer }
            write(now, place(name))
        }
    }

    /// The phone starts to tell the station about itself: what the station said before counts no more, also when this
    /// call reaches it and its answer gets lost.
    func tells() { var now = setup; now.told = nil; setup = now }
    /// The station confirmed it.
    func told(_ what: Told) { var now = setup; now.told = what; setup = now }
    /// Whether the station knows the phone as it is now, and can ring it.
    func registered(_ now: Told) -> Bool { now.token != nil && setup.told == now }

    /// A new sign-in, also of the same person: nothing of the one before stays.
    func begin(_ device: String, sound: String?) {
        remove("of")
        remove("clock.json")
        setup = Setup(deviceId: device, sound: sound)
    }

    /// Signed out: everything goes. What stays is that it was on purpose.
    func clear() {
        try? FileManager.default.removeItem(at: folder)
        setup = Setup(signedOut: true)
    }

    /// What late work of an older sign-in left behind.
    func tidy() {
        let own = active ? Self.name(member) : ""
        for old in (try? FileManager.default.contentsOfDirectory(atPath: folder.appendingPathComponent("of").path)) ?? [] where old != own { remove("of/\(old)") }
    }

    // MARK: Files

    /// An alarm's id comes from outside: never part of a path.
    static func name(_ id: String) -> String { SHA256.hash(data: Data(id.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined() }
    private static func json(_ value: [String: Any]) -> Data { (try? JSONSerialization.data(withJSONObject: value, options: .sortedKeys)) ?? Data() }

    private func names(_ part: String) -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: home.appendingPathComponent(part).path)) ?? []).filter { $0.hasSuffix(".json") }.sorted()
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
