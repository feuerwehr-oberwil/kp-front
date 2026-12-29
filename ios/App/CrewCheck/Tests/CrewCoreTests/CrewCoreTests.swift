import Foundation
import XCTest
@testable import CrewCore

final class CrewPushTests: XCTestCase {
    /// The sender and the Android app test against the same vector.
    private struct Vector: Decodable { var payload: [String: String] }
    private let vector: Vector = {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("vector.json")
        return try! JSONDecoder().decode(Vector.self, from: Data(contentsOf: file))
    }()
    private var key: Data { Data(0..<32) }
    private let now = Date(timeIntervalSince1970: 1_798_542_010)

    private func push(_ kind: String, rev: Int = 10, ts: Double? = nil) -> CrewPush {
        CrewPush(["v": "1", "id": "a", "rev": String(rev), "k": kind, "ts": String(Int(ts ?? now.timeIntervalSince1970))])!
    }
    private func held(_ kind: CrewPush.Kind = .alarm, rev: Int = 10, rang: Bool = true) -> CrewAlarm {
        CrewAlarm(id: "a", rev: rev, kind: kind, text: .init(title: "Alt"), receivedAt: now, rang: rang)
    }

    func testVector() throws {
        let text = try XCTUnwrap(CrewPush(vector.payload)?.open(key))
        XCTAssertEqual(text, .init(title: "Brand mittel, Teststrasse 37", address: "Musterdorf, Teststrasse 37", text: "Rauch aus Dachstock – Übung", group: "Alarmgruppe 1", lat: 47.5, lng: 7.5))
    }

    /// Every part that stands in the open is signed; a wrong key or a cut text opens nothing.
    func testChangedPushDoesNotOpen() {
        for (name, value) in [("id", "test-0002"), ("rev", "3"), ("k", "standdown"), ("ts", "1798542001"), ("n", "AAECAwQFBgcICQoM"), ("c", "AAAA"), ("c", "?")] {
            var changed = vector.payload
            changed[name] = value
            XCTAssertNil(CrewPush(changed)?.open(key), name)
        }
        XCTAssertNil(CrewPush(vector.payload)?.open(Data(repeating: 1, count: 32)))
        XCTAssertNil(CrewPush(vector.payload)?.open(nil))
    }

    func testOnlyCrewPushes() {
        XCTAssertNil(CrewPush(["url": "/", "title": "Neuer Einsatz"]))
        XCTAssertEqual(CrewPush(["v": "2", "id": "a", "k": "something new"])?.kind, .alarm)
    }

    func testRings() {
        XCTAssertTrue(push("alarm").rings(nil, now: now))
        XCTAssertTrue(push("test").rings(nil, now: now))
        XCTAssertFalse(push("standdown").rings(nil, now: now))
        XCTAssertFalse(push("message").rings(nil, now: now))
        XCTAssertFalse(push("alarm").rings(held(), now: now), "the same push twice")
        XCTAssertTrue(push("alarm", rev: 11).rings(held(), now: now), "called again")
        XCTAssertTrue(push("alarm", rev: 11).rings(held(.standdown), now: now), "called again after the end")
        XCTAssertFalse(push("alarm", rev: 9).rings(held(.standdown, rang: false), now: now), "over before it came")
    }

    func testMutedPhoneIsQuiet() {
        for kind in ["alarm", "test", "update"] { XCTAssertFalse(push(kind).rings(nil, muted: true, now: now), kind) }
        XCTAssertTrue(push("update", rev: 11).rings(held(rang: false), now: now), "on again while the alarm still runs")
    }

    func testUpdateRingsOnlyWhereNothingRang() {
        XCTAssertFalse(push("update", rev: 11).rings(held(), now: now))
        XCTAssertTrue(push("update", rev: 11).rings(nil, now: now))
        XCTAssertTrue(push("update", rev: 11).rings(held(rang: false), now: now), "the alarm was too old to ring")
        XCTAssertFalse(push("alarm", rev: 10).rings(held(rev: 11), now: now), "the update was faster and rang")
    }

    func testOldPushIsQuiet() {
        let sent = now.timeIntervalSince1970
        XCTAssertTrue(push("alarm", ts: sent - 599).rings(nil, now: now))
        XCTAssertFalse(push("alarm", ts: sent - 601).rings(nil, now: now))
        XCTAssertTrue(push("alarm", ts: sent + 3600).rings(nil, now: now), "a phone whose clock is late still rings")
        XCTAssertTrue(CrewPush(["v": "1", "id": "a", "k": "alarm"])!.rings(nil, now: now), "no time, no reason for silence")
    }

    func testNewestRevisionHasTheWords() {
        let first = CrewAlarm.after(push("alarm"), .init(title: "Brand"), rang: true, known: nil, now: now)
        let better = CrewAlarm.after(push("update", rev: 12), .init(title: "Brand gross"), rang: false, known: first, now: now)
        XCTAssertEqual([better.text.title, better.kind.rawValue], ["Brand gross", "alarm"])
        XCTAssertTrue(better.rang)
        XCTAssertEqual(CrewAlarm.after(push("update", rev: 11), .init(title: "Brand klein"), rang: false, known: better, now: now).text.title, "Brand gross")
    }

    /// The station counts one result per revision; only a tone after all is news.
    func testOneReceiptPerRevision() {
        XCTAssertTrue(CrewAlarm.tells(push("alarm"), rang: false, known: nil))
        let quiet = CrewAlarm.after(push("alarm"), .init(), rang: false, known: nil, now: now)
        XCTAssertFalse(CrewAlarm.tells(push("alarm"), rang: false, known: quiet))
        XCTAssertTrue(CrewAlarm.tells(push("alarm"), rang: true, known: quiet))
        XCTAssertTrue(CrewAlarm.tells(push("update", rev: 11), rang: false, known: quiet))
    }

    func testLockScreenHasOnlyTypeAndAddress() {
        let text = CrewPush.Text(title: "Brand", address: "Teststrasse 1", text: "Schlüssel beim Nachbarn", group: "Gruppe 1")
        for kind in ["alarm", "test", "update", "standdown"] {
            let shown = push(kind).words(text)
            XCTAssertTrue(shown.title.contains("Brand") || shown.body.contains("Brand"), kind)
            XCTAssertTrue(shown.body.contains("Teststrasse 1"), kind)
            XCTAssertFalse((shown.title + shown.body).contains("Schlüssel"), kind)
        }
    }

    /// Two hours wrong in either direction: the station's time decides.
    func testWrongPhoneClock() throws {
        let sent = now.timeIntervalSince1970
        for wrong in [-7200.0, 7200] {
            let phone = now.addingTimeInterval(wrong), clock = CrewClock(station: now, phone: phone, running: 500)
            let later = { (s: Double) in clock.now(phone: phone.addingTimeInterval(s), running: 500 + s) }
            XCTAssertTrue(push("alarm", ts: sent).rings(nil, now: later(300)))
            XCTAssertFalse(push("alarm", ts: sent).rings(nil, now: later(700)))
            XCTAssertNil(clock.now(phone: phone.addingTimeInterval(3600), running: 510), "somebody set the clock")
            XCTAssertNil(clock.now(phone: phone.addingTimeInterval(60), running: 20), "the phone started anew")
        }
        XCTAssertTrue(push("alarm", ts: sent - 9999).rings(nil, now: nil), "time not known: it rings")
        XCTAssertEqual(CrewClock.date("Tue, 29 Dec 2026 11:00:10 GMT"), now)
        XCTAssertNil(CrewClock.date("gestern"))
    }
}

final class CrewBoxTests: XCTestCase {
    private let box = CrewBox(FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    override func setUp() { box.begin("phone-0001", sound: nil) }
    private let now = Date(timeIntervalSince1970: 1_798_542_000.125)
    override func tearDown() { try? FileManager.default.removeItem(at: box.folder) }

    func testAnswerWaitsUntilTheStationHasIt() throws {
        XCTAssertTrue(box.answer("../x/1", "coming", at: now))
        let first = try XCTUnwrap(box.waiting(now: now).first)
        XCTAssertEqual([first.method, first.path], ["PUT", "/api/crew/alarms/%2E%2E%2Fx%2F1/answer"])
        XCTAssertEqual(String(decoding: first.body, as: UTF8.self), #"{"answer":"coming","at":"2026-12-29T11:00:00.125Z"}"#)

        // changed while the first one is on its way: the late word about it does not settle the new one
        // …also when the clock went back an hour, and the station still gets a later time
        box.answer("../x/1", "not_coming", at: now.addingTimeInterval(-3600))
        box.settle(first.name, count: first.count)
        let second = try XCTUnwrap(box.waiting(now: now).first)
        XCTAssertEqual(String(decoding: second.body, as: UTF8.self), #"{"answer":"not_coming","at":"2026-12-29T11:00:00.126Z"}"#)
        XCTAssertEqual(box.answer("../x/1")?.sent, false)
        box.settle(second.name, count: second.count)
        XCTAssertEqual(box.answer("../x/1")?.sent, true)
        XCTAssertEqual(box.unsent().count, 0)
        XCTAssertEqual(box.answer("../x/1")?.answer, "not_coming", "the page still shows it")
    }

    func testRefusedAnswerIsNotSentAndNotTriedAgain() throws {
        box.answer("a", "coming", at: now)
        box.settle(try XCTUnwrap(box.waiting(now: now).first).name, count: 1, refused: true)
        XCTAssertTrue(box.waiting(now: now).isEmpty)
        XCTAssertEqual([box.answer("a")?.sent, box.answer("a")?.refused], [false, true])
        box.answer("a", "not_coming", at: now)
        XCTAssertEqual(box.waiting(now: now).count, 1, "a new press is a new try")
    }

    /// Work that began under one sign-in ends there, also when the same person signs in again.
    func testNothingCrossesASignIn() throws {
        let old = box.mine
        old.answer("a", "coming", at: now)
        old.save(CrewAlarm(id: "a", rev: 1, kind: .alarm, text: .init(title: "Brand"), receivedAt: now, rang: true))
        box.begin("phone-0002", sound: "horn")
        XCTAssertFalse(old.active)
        XCTAssertTrue(box.active)
        // the extension and an answer button that were still at work
        old.save(CrewAlarm(id: "b", rev: 1, kind: .alarm, text: .init(title: "Brand"), receivedAt: now, rang: true))
        old.answer("b", "coming", at: now)
        old.receipt(CrewPush(["v": "1", "id": "b", "rev": "1", "k": "alarm"])!, rang: true, now: now)
        XCTAssertTrue(box.alarms().isEmpty && box.waiting(now: now).isEmpty)
        box.tidy()
        XCTAssertFalse(FileManager.default.fileExists(atPath: old.home.path))
        box.answer("c", "coming", at: now)
        box.tidy()
        XCTAssertEqual(box.waiting(now: now).map(\.member), ["phone-0002"])
    }

    func testReceipt() throws {
        let push = CrewPush(["v": "1", "id": "a", "rev": "7", "k": "alarm"])!
        XCTAssertNotNil(box.receipt(push, rang: true, now: now))
        let waiting = try XCTUnwrap(box.waiting(now: now).first)
        XCTAssertEqual(String(decoding: try JSONSerialization.data(withJSONObject: JSONSerialization.jsonObject(with: waiting.body), options: .sortedKeys), as: UTF8.self),
                       #"[{"alarm_id":"a","device_id":"phone-0001","rang":true,"received_at":"2026-12-29T11:00:00.125Z","rev":7}]"#)
        box.settle(waiting.name, count: waiting.count)
        XCTAssertTrue(box.waiting(now: now).isEmpty)
    }

    /// Nothing but in or out may ever go to the station.
    func testStatusHasNoPlace() throws {
        box.area = .init(areas: [[[[7.5, 47.5], [7.6, 47.5], [7.6, 47.6]]]], inside: true)
        box.say(false, at: now)
        XCTAssertEqual(box.waiting(now: now).map { String(decoding: $0.body, as: UTF8.self) }, [#"{"at":"2026-12-29T11:00:00.125Z","available":false,"source":"location"}"#])
    }

    func testOldWorkIsDropped() {
        box.answer("a", "coming", at: now)
        XCTAssertTrue(box.waiting(now: now.addingTimeInterval(CrewBox.keepsWaiting + 1)).isEmpty)
    }

    func testAlarmsHaveALimitAndSignOutTakesAll() {
        for n in 0..<(CrewBox.keepsAlarms + 3) { box.save(CrewAlarm(id: "\(n)", rev: 1, kind: .alarm, text: .init(), receivedAt: now.addingTimeInterval(Double(n)), rang: true)) }
        XCTAssertEqual(box.alarms().count, CrewBox.keepsAlarms)
        XCTAssertNil(box.alarm("0"))
        // an answer that still waits outlives its place in the list
        box.setup.muted = true
        XCTAssertEqual(CrewBox(box.folder).setup.muted, true, "survives a restart")
        box.answer("3", "coming", at: Date())
        box.save(CrewAlarm(id: "new", rev: 1, kind: .alarm, text: .init(), receivedAt: now.addingTimeInterval(1000), rang: true))
        XCTAssertEqual(box.unsent().map(\.alarmId), ["3"])
        box.clear()
        XCTAssertTrue(box.alarms().isEmpty)
        XCTAssertNil(box.setup.muted, "the next member starts with alarms")
        XCTAssertTrue(box.setup.signedOut)
        XCTAssertNil(box.setup.deviceId)
    }
}

final class CrewCallTests: XCTestCase {
    private let pass = CrewPass(station: "https://station.example:8443", cookie: "geheim")

    func testOnlyTheMembersPartOfTheStation() {
        let ask = CrewCall.request(pass, "PUT", "/api/crew/status")
        XCTAssertEqual(ask?.url?.absoluteString, "https://station.example:8443/api/crew/status")
        XCTAssertEqual(ask?.value(forHTTPHeaderField: "Cookie"), "crew_session=geheim")
        for path in ["/api/incidents", "/api/crew/../incidents", "/api/crew/%2e%2e/incidents", "@evil.example/api/crew/", "/api/crew/%5c"] { XCTAssertNil(CrewCall.request(pass, "GET", path), path) }
        XCTAssertNil(CrewCall.request(CrewPass(station: "http://station.example", cookie: "x"), "PUT", "/api/crew/status"))
    }

    func testWhatIsTriedAgain() {
        XCTAssertEqual([200, 204].map(CrewCall.outcome), [.done, .done])
        XCTAssertEqual([nil, 401, 404, 429, 503].map(CrewCall.outcome), Array(repeating: .later, count: 5))
        XCTAssertEqual([302, 400, 409, 422].map(CrewCall.outcome), Array(repeating: .never, count: 4))
        XCTAssertTrue(CrewCall.unknown(Data(#"{"stored":0,"unknown":["a"]}"#.utf8)))
        XCTAssertFalse(CrewCall.unknown(Data(#"{"stored":1,"unknown":[]}"#.utf8)))
    }
}

final class CrewAreaTests: XCTestCase {
    /// an L of 2 × 2 km whose upper right quarter is missing: its circle is far larger than the area
    private let area = CrewArea([[[[7.50, 47.50], [7.5266, 47.50], [7.5266, 47.509], [7.5133, 47.509], [7.5133, 47.518], [7.50, 47.518], [7.50, 47.50]]]])!
    private let village = CrewArea.Point(lat: 47.504, lng: 7.504), gap = CrewArea.Point(lat: 47.515, lng: 7.522)

    func testThePolygonDecidesAndNotTheCircle() {
        XCTAssertGreaterThan(area.depth(village), 250)
        XCTAssertLessThan(area.depth(gap), -500)
        XCTAssertEqual(area.inside(village, accuracy: 20, before: nil), true)
        XCTAssertEqual(area.inside(gap, accuracy: 20, before: true), false)
        // …and the phone's own circle in the gap ends before the area begins
        XCTAssertEqual(area.leash(gap).radius, -area.depth(gap), accuracy: 1)
    }

    func testTheEdgeDoesNotFlicker() {
        func out(_ metres: Double) -> CrewArea.Point { .init(lat: 47.50 - metres / 111_320, lng: 7.51) }
        XCTAssertEqual(area.inside(out(60), accuracy: 20, before: true), true)
        XCTAssertEqual(area.inside(out(60), accuracy: 20, before: false), false)
        XCTAssertEqual(area.inside(out(140), accuracy: 20, before: true), false)
        XCTAssertEqual(area.inside(out(-10), accuracy: 20, before: false), true)
        XCTAssertEqual(area.inside(out(140), accuracy: 900, before: true), true, "too coarse to say")
        XCTAssertNil(area.inside(out(140), accuracy: 900, before: nil))
    }

    func testSecondAreaAndHole() {
        let square = { (lng: Double, lat: Double, size: Double) in [[lng, lat], [lng + size, lat], [lng + size, lat + size], [lng, lat + size]] }
        let two = CrewArea([[square(7.50, 47.50, 0.03), square(7.51, 47.51, 0.01)], [square(7.70, 47.50, 0.01)]])!
        XCTAssertGreaterThan(two.depth(.init(lat: 47.505, lng: 7.705)), 0)
        XCTAssertLessThan(two.depth(.init(lat: 47.515, lng: 7.515)), 0, "the hole")
        XCTAssertEqual(two.fences.count, 2)
        XCTAssertNil(CrewArea([[square(7.50, 47.50, 0.03), []]]), "a hole without points")
    }

    func testNoMoreCirclesThanIosTakes() {
        let many: [[[[Double]]]] = (0..<25).map { n in
            let west = 7 + Double(n) / 100
            return [[[west, 47.5], [west + 0.005, 47.5], [west, 47.505]]]
        }
        XCTAssertEqual(CrewArea(many)?.fences.count, 1)
        XCTAssertNil(CrewArea([]))
        XCTAssertNil(CrewArea([[[[7.5, 47.5], [7.6, 47.5]]]]))
        XCTAssertNil(CrewArea([[[[7.5, 97.5], [7.6, 47.5], [7.6, 47.6]]]]))
    }
}
