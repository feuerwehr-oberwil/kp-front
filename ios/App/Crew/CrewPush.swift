// One push of the crew alarm: what stands in it, and whether it rings. Compiled into the app, the
// notification extension (Notify) and the Linux tests (CrewCheck).
//
// The rule behind all of it: in doubt it rings. A key that is missing, a text that cannot be read and
// a file that is locked never make an alarm quiet, and a push that nobody can vouch for changes nothing the
// phone keeps.
import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// The readable part of the push: `{v, id, rev, k, ts, n, c}`.
struct CrewPush {
    enum Kind: String, Codable { case alarm, update, standdown, test, message }
    /// The encrypted part. Google and Apple only pass it on.
    struct Text: Codable, Equatable {
        var title = "", address = "", text = "", group = ""
        var lat: Double?, lng: Double?

        init(title: String = "", address: String = "", text: String = "", group: String = "", lat: Double? = nil, lng: Double? = nil) {
            (self.title, self.address, self.text, self.group, self.lat, self.lng) = (title, address, text, group, lat, lng)
        }
        /// A field the sender leaves out must not cost the rest.
        init(from decoder: Decoder) throws {
            let said = try decoder.container(keyedBy: CodingKeys.self)
            func word(_ key: CodingKeys) -> String { (try? said.decodeIfPresent(String.self, forKey: key)) ?? "" }
            (title, address, text, group) = (word(.title), word(.address), word(.text), word(.group))
            lat = (try? said.decodeIfPresent(Double.self, forKey: .lat)) ?? nil
            lng = (try? said.decodeIfPresent(Double.self, forKey: .lng)) ?? nil
        }
    }

    /// Older than this a push shows, but does not sound.
    static let fresh: TimeInterval = 600

    let id: String
    let rev: Int
    let kind: Kind
    let ts: Double?
    private let mark: String, nonce: String, sealed: String

    /// Nil = not a push of the crew alarm.
    init?(_ data: [AnyHashable: Any]) {
        func word(_ key: String) -> String? { (data[key] as? String) ?? (data[key] as? NSNumber)?.stringValue }
        guard word("v") != nil, let id = word("id"), !id.isEmpty, let kind = word("k") else { return nil }
        self.id = id
        rev = word("rev").flatMap { Int($0) } ?? 0
        // a kind this version does not know is an alarm rather than nothing
        self.kind = Kind(rawValue: kind) ?? .alarm
        ts = word("ts").flatMap { Double($0) }
        nonce = word("n") ?? ""
        sealed = word("c") ?? ""
        mark = [id, word("rev") ?? "", kind, word("ts") ?? ""].joined(separator: "|")
    }

    /// Nil when the key does not fit or a byte was changed.
    func open(_ key: Data?) -> Text? {
        guard let key, key.count == 32, let nonce = Data(base64Encoded: nonce), let sealed = Data(base64Encoded: sealed), nonce.count == 12,
              let box = try? AES.GCM.SealedBox(combined: nonce + sealed),
              let plain = try? AES.GCM.open(box, using: SymmetricKey(data: key), authenticating: Data(mark.utf8)) else { return nil }
        return try? JSONDecoder().decode(Text.self, from: plain)
    }

    /// `now` = the station's time (CrewClock). Not known, or no time in the push: never old.
    func old(_ now: Date?) -> Bool { ts.flatMap { ts in now.map { $0.timeIntervalSince1970 - ts > Self.fresh } } ?? false }

    /// Whether this push makes the alarm's tone. Only for one that `open` could read: one that nobody can vouch for
    /// always rings (NotifyService). `known` = what this phone holds of the same alarm; `muted` = the member switched
    /// the alarms on this phone off.
    func rings(_ known: CrewAlarm?, muted: Bool = false, now: Date?) -> Bool {
        guard !muted, !old(now) else { return false }
        // it came late: the alarm is over by a newer word
        if let known, known.kind == .standdown, known.rev > rev { return false }
        switch kind {
        // the same push twice is one ring; a newer «alarm» than the one that rang is a second call, also behind an
        // update that was faster
        case .alarm, .test: return rev > known?.rangRev ?? -1
        // it can overtake its alarm, or stand for one that never came
        case .update: return !(known?.rang ?? false)
        case .standdown, .message: return false
        }
    }

    /// The words on the lock screen. ⚠️ Of an alarm only its type and address: `text` is for the opened app.
    func words(_ text: Text) -> (title: String, body: String) {
        switch kind {
        case .alarm: (text.title, text.address)
        case .test: ("Testalarm: \(text.title)", text.address)
        case .update: ("Neue Angaben: \(text.title)", text.address)
        case .standdown: ("Nicht mehr einrücken", [text.title, text.address].filter { !$0.isEmpty }.joined(separator: "\n"))
        case .message: (text.title, text.text)
        }
    }
}

/// An alarm as this phone received it.
struct CrewAlarm: Codable, Equatable {
    var id: String
    /// the newest one whose words this phone took
    var rev: Int
    var kind: CrewPush.Kind
    var text: CrewPush.Text
    var receivedAt: Date
    /// the newest one whose tone went to iOS
    var rangRev: Int?
    var rang: Bool { rangRev != nil }
    /// the revisions the station has a receipt for
    var told: [Int] = []

    /// One receipt per revision; a second one only when it rang after all.
    static func tells(_ push: CrewPush, rang: Bool, known: CrewAlarm?) -> Bool { rang || !(known?.told.contains(push.rev) ?? false) }

    /// With one more push: the highest `rev` has the words.
    static func after(_ push: CrewPush, _ text: CrewPush.Text, known: CrewAlarm?, now: Date = Date()) -> CrewAlarm {
        // an update is the same alarm, with better words; a test stays a test
        let kind = push.kind == .update ? known?.kind ?? .alarm : push.kind
        guard var alarm = known else { return CrewAlarm(id: push.id, rev: push.rev, kind: kind, text: text, receivedAt: now) }
        if push.rev >= alarm.rev {
            alarm.rev = push.rev
            alarm.kind = kind
            alarm.text = text
        }
        return alarm
    }

    /// iOS has the notice of this push.
    mutating func shown(_ push: CrewPush, rang: Bool) {
        if rang { rangRev = max(push.rev, rangRev ?? push.rev) }
        if !told.contains(push.rev) { told.append(push.rev) }
    }

    /// Whether a new push takes the notice of an older one away, and with it a tone that still sounds: the end takes
    /// all, an update takes older updates but not the one that rang.
    func replaces(_ old: CrewPush, by push: CrewPush) -> Bool {
        guard old.id == push.id, old.rev < push.rev else { return false }
        return push.kind == .standdown || (push.kind == .update && old.kind == .update && old.rev != rangRev)
    }
}

/// How far the phone's clock is from the station's, from the `Date` of its last answer. The phone's own clock can be
/// wrong, and a fresh alarm must not count as old because of it.
struct CrewClock: Codable {
    private var ahead: Double, start: Double

    init(station: Date, phone: Date = Date(), running: Double = CrewClock.running) {
        ahead = station.timeIntervalSince(phone)
        start = phone.timeIntervalSince1970 - running
    }
    /// The station's time. Nil after a restart of the phone or a change of its clock, until the station answers again.
    func now(phone: Date = Date(), running: Double = CrewClock.running) -> Date? {
        abs(phone.timeIntervalSince1970 - running - start) < 30 ? phone.addingTimeInterval(ahead) : nil
    }
    /// A time of the phone's clock as the station would say it, never later than now. Nil like `now`.
    func time(_ at: Date, phone: Date = Date(), running: Double = CrewClock.running) -> Date? {
        now(phone: phone, running: running).map { min(at.addingTimeInterval(ahead), $0) }
    }
    /// Seconds since the phone started; on iOS also while it sleeps.
    fileprivate static var running: Double {
        var time = timespec()
        clock_gettime(CLOCK_MONOTONIC, &time)
        return Double(time.tv_sec) + Double(time.tv_nsec) / 1e9
    }

    /// The `Date` line of an answer.
    static func date(_ line: String?) -> Date? {
        let reader = DateFormatter()
        reader.locale = Locale(identifier: "en_US_POSIX")
        reader.timeZone = TimeZone(secondsFromGMT: 0)
        reader.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        return line.flatMap(reader.date)
    }
}
