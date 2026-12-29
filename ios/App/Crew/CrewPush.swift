// One push of the crew alarm: what stands in it, and whether it rings. Compiled into the app, the
// notification extension (Notify) and the Linux tests (CrewCheck).
//
// The rule behind all of it: in doubt it rings. A key that is missing, a text that cannot be read and
// a file that is locked never make an alarm quiet.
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

    func old(_ now: Date = Date()) -> Bool { ts.map { now.timeIntervalSince1970 - $0 > Self.fresh } ?? false }

    /// Whether this push makes the alarm's tone. `known` = what this phone holds of the same alarm; `muted` = the
    /// member switched the alarms on this phone off.
    func rings(_ known: CrewAlarm?, muted: Bool = false, now: Date = Date()) -> Bool {
        guard !muted, !old(now) else { return false }
        // it came late: the alarm is over by a newer word
        if let known, known.kind == .standdown, known.rev > rev { return false }
        switch kind {
        // the same push twice is one ring; a newer «alarm» for an incident that rang already is a second call
        case .alarm, .test: return !(known?.rang ?? false && rev <= known?.rev ?? 0)
        // it can overtake its alarm, or stand for one that never came
        case .update: return !(known?.rang ?? false)
        case .standdown, .message: return false
        }
    }
}

/// An alarm as this phone received it.
struct CrewAlarm: Codable, Equatable {
    var id: String
    var rev: Int
    var kind: CrewPush.Kind
    var text: CrewPush.Text
    var receivedAt: Date
    var rang: Bool

    /// With one more push: the highest `rev` has the words, and a tone that sounded stays one.
    static func after(_ push: CrewPush, _ text: CrewPush.Text?, rang: Bool, known: CrewAlarm?, now: Date = Date()) -> CrewAlarm {
        // an update is the same alarm, with better words; a test stays a test
        let kind = push.kind == .update ? known?.kind ?? .alarm : push.kind
        guard var alarm = known else { return CrewAlarm(id: push.id, rev: push.rev, kind: kind, text: text ?? .init(), receivedAt: now, rang: rang) }
        alarm.rang = alarm.rang || rang
        if push.rev >= alarm.rev {
            alarm.rev = push.rev
            alarm.kind = kind
            if let text { alarm.text = text }
        } else if let text, alarm.text == .init() { alarm.text = text }
        return alarm
    }
}
