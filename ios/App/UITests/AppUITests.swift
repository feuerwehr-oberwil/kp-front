// The app on a simulator against a test station with invented data. Its address comes from the
// environment (TEST_RUNNER_KP_STATION=https://…), else the public demo.
import CoreLocation
import XCTest

final class AppUITests: XCTestCase {
    private let station = ProcessInfo.processInfo.environment["KP_STATION"] ?? "https://demo.kp-front.ch"
    private let app = XCUIApplication()
    /// the app whose web page `tap` works on
    private lazy var page = app

    override func setUp() { continueAfterFailure = false }

    func testFirstStart() {
        app.launch()
        XCTAssert(app.staticTexts["Mit deiner Feuerwehr verbinden"].waitForExistence(timeout: 60))
        shot("first-start")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Adresse eingeben'")).firstMatch.tap()
        let field = app.textFields.firstMatch
        XCTAssert(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText(station)
        shot("address")
        app.buttons["Weiter"].tap()
        XCTAssert(app.staticTexts["Station gefunden"].waitForExistence(timeout: 30))
        shot("station-found")
        app.buttons["Verbinden"].tap()
        sleep(12)
        XCTAssertFalse(app.staticTexts["Station gefunden"].exists)
        shot("login")
    }

    /// Into the demo's Einsatz: by the first screen where the app has no station yet, by its button in
    /// the top bar where the demo was reset since the last start (it then greets again, and no Einsatz is open).
    private func enter() {
        app.launch()
        // one of the two first screens, however long a slow machine takes
        let door = app.staticTexts["Mit deiner Feuerwehr verbinden"]
        for _ in 0..<60 where !door.exists && !button("Trupps").exists && !button("Los geht").exists { sleep(1) }
        let first = door.exists
        if first {
            tap("Demo ansehen")
            XCTAssert(app.buttons["Verbinden"].waitForExistence(timeout: 60))
            app.buttons["Verbinden"].tap()
        }
        if tap("Los geht", first ? 40 : 15) { sleep(2); tree("setup"); tap("Fertig", 5) }
        if !button("Trupps").waitForExistence(timeout: 20) {
            let running = app.webViews.firstMatch.buttons.matching(NSPredicate(format: "label CONTAINS 'Zimmerbrand'")).firstMatch
            XCTAssert(running.waitForExistence(timeout: 40))
            running.tap()
        }
        XCTAssert(button("Trupps").waitForExistence(timeout: 40))
    }

    /// The demo as App Review sees it: in, over the surfaces, a line on the map, a new entry.
    func testDemo() {
        enter()
        sleep(6)
        shot("home"); tree("home")
        tap("Schliessen", 2)
        sleep(1)
        shot("map")
        if tap("Hinzufügen", 5) { sleep(1); shot("map-add"); tree("map-add") }
        if tap("Linie", 3) {
            sleep(1)
            let map = app.webViews.firstMatch
            map.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.45)).press(forDuration: 0.1, thenDragTo: map.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.55)))
            sleep(2)
            shot("map-line"); tree("map-line")
        }
        tap("Abbrechen", 1)
        // the drawn line opens its own sheet, over the bar at the foot
        tap("Schliessen", 2)
        sleep(1)
        // the demo is one for all visitors: nothing of this stays there
        tap("Rückgängig: Karte", 3)
        for surface in ["Checkliste", "Rapport", "Trupps"] {
            XCTAssert(tap(surface, 20))
            sleep(3)
            XCTAssert(isOpen(surface), "\(surface) is not the open one")
            shot(surface.lowercased())
        }
        tree("trupps")
        if tap("Eintrag", 8) {
            sleep(2)
            shot("entry"); tree("entry")
            XCTAssert(tapMenu("Anhang"))
            sleep(1)
            shot("entry-attach"); tree("attach")
        }
    }

    /// The review notes in the demo, sentence by sentence, as far as a simulator can go. One run answers for all of
    /// them («tree-checks»); the pictures show both directions of the screen. Nothing is written into the demo.
    func testReviewNotes() {
        let started = Date()
        enter()
        continueAfterFailure = true
        var said = ["yes  in the demo after \(Int(Date().timeIntervalSince(started))) s"]
        func check(_ name: String, _ ok: Bool) { said.append("\(ok ? "yes" : "NO ")  \(name)"); shot("rn-" + name); XCTAssert(ok, name) }
        let web = app.webViews.firstMatch, board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        sleep(6)
        // a Trupp that is due comes first in the row
        check("row-klingelt-nicht", web.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'klingelt nicht für die Trupps' OR label CONTAINS 'Atemschutz überfällig'")).firstMatch.exists)
        tree("home")
        tap("Schliessen", 2)
        for (name, way) in [("portrait", UIDeviceOrientation.portrait), ("landscape", .landscapeLeft)] {
            XCUIDevice.shared.orientation = way
            sleep(3)
            for surface in ["Karte", "Trupps", "Checkliste", "Rapport"] { check(name + "-" + surface.lowercased(), tap(surface, 15) && isOpen(surface)) }
        }
        XCUIDevice.shared.orientation = .portrait
        sleep(3)

        // the question for the microphone, in the language of the device (the menu still moves at first: a tap by
        // place would hit «Foto aufnehmen»)
        let language = ProcessInfo.processInfo.environment["KP_LANGUAGE"] ?? "en"
        let words = ["de": "Mit dem Mikrofon", "en": "With the microphone", "fr": "Avec le micro", "it": "Con il microfono"][language] ?? "?"
        if tap("Eintrag", 10), tapMenu("Anhang", 6), tapAny("Aufnehmen", 4) {
            let asks = board.alerts.firstMatch.waitForExistence(timeout: 8)
            check("microphone-question-" + language, asks && board.alerts.firstMatch.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch.exists)
            tree("question", board)
            allow(); sleep(3)
            check("voice-note", tap("Aufnahme stoppen", 8))
            tap("Verwerfen", 2); tap("Schliessen", 2); sleep(1); tap("Schliessen", 1); tap("Verwerfen", 1); tap("Löschen", 1)
        } else { check("microphone-question-" + language, false) }
        sleep(1)

        // the menu behind the address
        func menu(_ row: String) -> Bool {
            guard tapHead() else { return false }
            if !button(row).waitForExistence(timeout: 2) || !button(row).isHittable {
                web.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7)).press(forDuration: 0.05, thenDragTo: web.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)))
                sleep(1)
            }
            return tapAny(row, 3)
        }
        check("menu", tapHead()); tree("menu")
        check("report", menu("Inhalt melden") && web.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS '@feuerwehr-oberwil.ch'")).firstMatch.waitForExistence(timeout: 5))
        app.activate(); sleep(1)
        check("licenses", menu("Lizenzen") && web.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Apache'")).firstMatch.waitForExistence(timeout: 10))
        tap("Schliessen", 3); sleep(1)
        check("privacy", menu("Datenschutz") && { sleep(8); return true }())
        app.activate(); sleep(2)
        check("station-change", menu("Station wechseln") && button("Abmelden und wechseln").waitForExistence(timeout: 5))
        tap("Abbrechen", 3)
        for _ in 0..<2 { tap("Schliessen", 1) }

        // the running clock on the lock screen, by itself
        tap("Trupps", 5); sleep(4)
        XCUIDevice.shared.press(.home); sleep(2)
        XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton")); sleep(2)
        XCUIDevice.shared.press(.home); sleep(3)
        check("lock-screen-clock", board.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Trupp '")).firstMatch.exists)
        tree("lock-screen", board)
        let text = XCTAttachment(string: said.joined(separator: "\n"))
        text.name = "tree-checks"
        text.lifetime = .keepAlways
        add(text)
    }

    /// Pictures for the store, from the demo's invented Einsatz.
    func testStore() throws {
        // a station with the demo's invented data and without its yellow band
        if ProcessInfo.processInfo.environment["KP_STATION"] == nil { enter() } else { try enterStation(as: "Führungsunterstützung", pin: "000000", own: "Zimmerbrand") }
        XCTAssert(tap("Ebenen", 40))
        sleep(1)
        XCTAssert(tapMenu("Satellit", 5))   // a radio button: no button for iOS either
        tap("Schliessen", 3)
        sleep(1)
        tap("Schliessen", 2)
        sleep(6)
        shot("store-map")
        XCTAssert(tap("Trupps", 10))
        sleep(2)
        shot("store-trupps"); tree("store-trupps")
        if !tap("Modul 2/3", 1) {   // an iPad has the plans in the rail
            tap("Pläne", 10)
            XCTAssert(tapMenu("Modul 2/3"))
        }
        sleep(5); shot("store-plan")
        for surface in ["Checkliste", "Rapport", "Verlauf"] {
            XCTAssert(tap(surface, 10))
            sleep(3)
            shot("store-" + surface.lowercased())
        }
        guard UIDevice.current.userInterfaceIdiom == .pad else { return }
        tap("Schliessen", 3)   // the Verlauf lies over the rail
        XCUIDevice.shared.orientation = .landscapeLeft
        for surface in ["Karte", "Trupps", "Rapport"] {
            XCTAssert(tap(surface, 10))
            sleep(4)
            shot("store-wide-" + surface.lowercased())
        }
        XCUIDevice.shared.orientation = .portrait
    }

    /// The bell on the Trupps board: this phone rings, and the clock runs on the lock screen.
    func testBell() {
        enter()
        XCTAssert(tap("Trupps", 40))
        sleep(3)
        XCTAssert(tapMenu("Alarmton") || tapMenu("Ton") || tapMenu("Klingelt"))
        sleep(1)
        shot("bell")
        XCTAssert(tap("Klingelt hier", 4))
        sleep(2)
        shot("bell-ask")
        allow(); sleep(2); allow(); sleep(2)
        shot("bell-on"); tree("bell-on")
        XCUIDevice.shared.press(.home)
        sleep(3)
        shot("home-screen"); tree("home-screen", XCUIApplication(bundleIdentifier: "com.apple.springboard"))
        // whatever the state of the demo's Trupps: the most urgent one has its clock
        XCTAssert(XCUIApplication(bundleIdentifier: "com.apple.springboard").staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Trupp '")).firstMatch.exists, "no clock")
        XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton"))
        sleep(2)
        XCUIDevice.shared.press(.home)
        sleep(2)
        shot("lock-screen"); tree("lock-screen", XCUIApplication(bundleIdentifier: "com.apple.springboard"))
    }

    /// The clock on the home and the lock screen, set as the page sets it: for a Trupp with a fresh Kontakt, for one
    /// that is long overdue (as the first one, and after another), and for one that becomes due while it runs.
    func testClock() {
        var wrong: [String] = []
        func look(_ name: String, _ ago: Int, after nothing: Bool, wait: UInt32 = 0) {
            app.launchEnvironment["KP_PROBE"] = """
            const set = (status) => Capacitor.Plugins.TruppWatch.set({ alarms: [], status }).then(() => 'ok', (e) => e.message), contact = Date.now() - \(ago) * 1000
            // only an app with a station shows a clock
            await fetch('/__kp/station', { method: 'POST', body: JSON.stringify({ url: '\(station)', take: true }) })
            const none = \(nothing) ? await set(null) : ''
            return none + ' ' + await set({ trupp: '\(name)', name: '\(name) · Muster', incident: 'Übung', started: contact, contact, due: contact + 300000, others: 1 })
            """
            app.launch()
            let said = app.staticTexts["probe"]
            XCTAssert(said.waitForExistence(timeout: 60))
            let answer = said.label
            XCUIDevice.shared.press(.home)
            sleep(3 + wait)
            let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            func seen() -> Bool { board.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch.waitForExistence(timeout: 5) }
            // an iPad has no Dynamic Island: nothing on its home screen
            if UIDevice.current.userInterfaceIdiom == .phone, !seen() { wrong.append("\(name): not on the home screen (\(answer))") }
            shot("clock-\(name)-home")
            // a slow machine draws the card late, and the screen goes dark meanwhile: woken up to six times
            let started = Date()
            var there = false
            for _ in 0..<6 where !there {
                XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton"))
                sleep(2)
                XCUIDevice.shared.press(.home)
                sleep(2)
                there = seen()
                if !there { shot("clock-\(name)-lock-late") }
            }
            if !there { wrong.append("\(name): not on the lock screen (\(answer))"); tree("clock-\(name)", board) }
            shot("clock-\(name)-lock-\(Int(Date().timeIntervalSince(started)))s")
            // iOS asks once, on the lock screen, whether the clocks may stay
            if board.buttons["Allow"].exists { board.buttons["Allow"].tap(); sleep(1) }
        }
        look("Frisch", 60, after: true)
        look("Danach", 36 * 60, after: false)
        look("Alt", 36 * 60, after: true)
        look("Bald", 280, after: true, wait: 200)
        XCTAssertEqual(wrong, [])
    }

    /// The keyboard goes first (lib/overlays/fieldFirst): the first ✕ puts it away, the second closes the sheet.
    func testEntryClose() {
        enter()
        tap("Schliessen", 3)
        XCTAssert(tap("Eintrag", 20))
        let title = app.staticTexts["Neuer Eintrag"]
        XCTAssert(title.waitForExistence(timeout: 5))
        // the sheet opens it itself; a tap into the field would bring iOS's edit menu over the ✕
        XCTAssert(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        sleep(1)
        shot("entry-keyboard")
        XCTAssert(tap("Schliessen", 3))
        sleep(2)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        XCTAssert(title.exists)
        XCTAssert(tap("Schliessen", 3))
        sleep(2)
        shot("entry-closed")
        XCTAssertFalse(title.exists)
    }

    /// The same entry sheet in Safari: the web app of the demo, as it is live.
    @available(iOS 16.4, *)
    func testKeyboardInSafari() {
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCUIDevice.shared.system.open(URL(string: station)!)
        page = safari
        if tap("Los geht", 60) { sleep(2); tap("Fertig", 5) }
        sleep(4)
        tap("Schliessen", 2)
        XCTAssert(tap("Eintrag", 20))
        sleep(3)
        shot("safari-entry")
    }

    // MARK: A test station (TEST_RUNNER_KP_STATION with TEST_RUNNER_KP_PIN), in the tester's own Übung

    /// Into «Prüfung iPhone-App» with the test login.
    private func enterStation(as person: String = "Prüfung (Agent)", pin: String? = ProcessInfo.processInfo.environment["KP_PIN"], own: String = "Prüfung iPhone-App") throws {
        guard let pin, !pin.isEmpty else { throw XCTSkip("needs a test station") }
        app.launch()
        if app.staticTexts["Mit deiner Feuerwehr verbinden"].waitForExistence(timeout: 15) {
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Adresse eingeben'")).firstMatch.tap()
            let field = app.textFields.firstMatch
            XCTAssert(field.waitForExistence(timeout: 10))
            field.tap()
            field.typeText(station)
            app.buttons["Weiter"].tap()
            XCTAssert(app.buttons["Verbinden"].waitForExistence(timeout: 30))
            app.buttons["Verbinden"].tap()
        }
        let who = app.webViews.firstMatch.buttons.matching(NSPredicate(format: "label CONTAINS %@", person)).firstMatch
        if who.waitForExistence(timeout: 20) {
            who.tap()
            sleep(1)
            for digit in pin { app.webViews.firstMatch.buttons[String(digit)].tap() }
            tap("Anmelden", 2)
            // the map asks for the position; an unanswered question would be refused by the next tap
            if XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch.waitForExistence(timeout: 8) { sleep(2); allow() }   // iOS takes no tap at once
            sleep(2)
        }
        // what a phone is asked at its first start
        for later in ["Später", "Los geht"] { tap(later, 3) }
        if tap("Fertig", 10) { tap("Zurück", 4) }   // «Fertig» leads to «Offline & Abgleich»
        sleep(2)
        shot("station"); tree("station")
        if head.waitForExistence(timeout: 20), !head.label.contains(own) {
            head.tap()
            sleep(1)
            let row = app.webViews.firstMatch.buttons.matching(NSPredicate(format: "label CONTAINS %@", own)).firstMatch
            XCTAssert(row.waitForExistence(timeout: 10))
            row.tap()
            sleep(4)
        }
        tap("Fertig", 2)
        tap("Schliessen", 3)
        sleep(1)
        shot("own")
    }

    /// «Standort teilen» with the app open; a locked phone reports nothing and goes on once the app is back.
    /// The proof is at the station: a report every 20 s, none in between.
    @available(iOS 16.4, *)
    func testPosition() throws {
        try enterStation()
        func stand(_ step: Double) { XCUIDevice.shared.location = XCUILocation(location: CLLocation(coordinate: CLLocationCoordinate2D(latitude: 47.5137 + step * 0.0004, longitude: 7.5553), altitude: 300, horizontalAccuracy: 8, verticalAccuracy: 8, timestamp: Date())) }
        stand(0)
        tap("Karte", 5)
        XCTAssert(tapMenu("Ansichten", 10))
        sleep(1)
        tree("views")
        XCTAssert(tapAny("Standort teilen", 5))
        sleep(1)
        shot("position-ask")
        XCTAssert(tap("Standort teilen", 5))   // the yes of the question has the same words
        sleep(2)
        shot("position-who"); tree("position-who")
        app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Amrein' AND elementType != %d", XCUIElement.ElementType.staticText.rawValue)).firstMatch.tap()
        sleep(2)
        shot("position-permission")
        allow()
        sleep(8)
        for step in 1...3 { stand(Double(step)); sleep(8) }
        shot("position-on")
        XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton"))
        for step in 4...6 { stand(Double(step)); sleep(10) }
        XCUIDevice.shared.press(.home)
        sleep(2)
        app.activate()
        for step in 7...8 { stand(Double(step)); sleep(8) }
        shot("position-back"); tree("position-back")
    }

    /// A Wiedervorlage in ten minutes comes as a notification of the phone, with the app in the background.
    func testReminder() throws {
        try enterStation()
        XCTAssert(tap("Eintrag", 20))
        sleep(2)
        let text = app.webViews.firstMatch.textViews.firstMatch
        XCTAssert(text.waitForExistence(timeout: 5))
        text.typeText("Prüfung Wiedervorlage")
        shot("reminder-text"); tree("reminder-text")
        XCTAssert(tapMenu("Pendenz") || tap("Pendenz", 3) || tap("Keine Pendenz", 2))
        sleep(1)
        shot("reminder-menu"); tree("reminder-menu")
        XCTAssert(tap("10 min", 4))
        sleep(1)
        XCTAssert(tap("Eintragen", 3) || tap("Erfassen", 3))
        sleep(2)
        shot("reminder-ask")
        allow()
        sleep(2)
        shot("reminder-set")
        XCUIDevice.shared.press(.home)
        let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let notice = board.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Prüfung Wiedervorlage'")).firstMatch
        XCTAssert(notice.waitForExistence(timeout: 640), "no notification")
        shot("reminder-came")
    }

    /// What only a phone shows: voice note, picture from the library, own position, PDF and link to the share
    /// sheet, sign-out. One run answers for all of them; «tree-checks» holds the answers.
    @available(iOS 16.4, *)
    func testFunctions() throws {
        try enterStation()
        continueAfterFailure = true
        var said: [String] = []
        func check(_ name: String, _ ok: Bool) { said.append("\(ok ? "yes" : "NO ")  \(name)"); shot("fn-" + name); XCTAssert(ok, name) }
        let web = app.webViews.firstMatch
        /// iOS's share sheet, closed again
        func shared() -> Bool {
            let sheet = app.otherElements["ActivityListView"]
            guard sheet.waitForExistence(timeout: 40) else { return false }
            sleep(1)
            shot("share-sheet"); tree("share-sheet")
            let close = app.buttons.matching(NSPredicate(format: "label IN {'Close', 'Schliessen', 'Schließen'} OR identifier == 'header.closeButton'")).firstMatch
            if close.exists { close.tap() } else { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap() }
            sleep(2)
            return true
        }

        // a voice note, heard again
        if tap("Eintrag", 10), tapMenu("Anhang", 6), tapAny("Aufnehmen", 4) {
            sleep(2); allow(); sleep(1); allow()
            let stop = tap("Aufnahme stoppen", 8)
            if !stop { tree("voice") }
            sleep(2)
            check("voice-note", stop && button("Abspielen").waitForExistence(timeout: 6))
            // a picture from the library
            if tapMenu("Anhang", 4), tapAny("Datei anhängen", 4) {
                sleep(2)
                shot("pick"); tree("pick")
                for word in ["Photo Library", "Fotomediathek"] where app.buttons[word].exists { app.buttons[word].tap() }
                sleep(4)
                shot("library"); tree("library")
                app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo' OR label BEGINSWITH 'Foto'")).firstMatch.tap()
                sleep(1)
                for word in ["Add", "Hinzufügen", "Done", "Fertig"] where app.buttons[word].exists { app.buttons[word].tap(); break }
                sleep(3)
                check("picture-from-library", button("Foto entfernen").exists || button("Foto verwerfen").exists || button("Bild verwerfen").exists)
                tree("picked")
            }
            if let field = Optional(web.textViews.firstMatch), field.exists { field.tap(); field.typeText("Prüfung Sprachnotiz und Bild") }
            tap("Schliessen", 1)   // the keyboard goes first
            check("entry-filed", tap("Erfassen", 4))
            sleep(3)
        } else { check("voice-note", false) }

        // the own position on the map
        XCUIDevice.shared.location = XCUILocation(location: CLLocation(latitude: 47.5137, longitude: 7.5553))
        tap("Karte", 5); sleep(1)
        if tapMenu("Ansichten", 5) { sleep(1); tree("views"); tapAny("Mein Standort", 4); sleep(2); allow(); sleep(4) }
        // the blue dot has no name for iOS: the picture shows it, and a failure would say so in a message
        check("own-position", !web.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Standort gesperrt' OR label CONTAINS 'Standort nicht'")).firstMatch.exists)
        tap("Schliessen", 2)

        // the Rapport as PDF
        tap("Rapport", 10)
        if !button("Einsatzrapport (PDF)").waitForExistence(timeout: 5) {   // it opened on «Anwesenheit»: once more for the list
            tap("Rapport", 2); sleep(1); tree("rapport-list")
            let rows = web.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Rapport'")).allElementsBoundByIndex
            rows.max { $0.frame.width < $1.frame.width }?.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            sleep(2)
        }
        let asked = tapAny("Einsatzrapport (PDF)", 6)
        sleep(2)
        if web.staticTexts["Angaben fehlen noch"].exists { web.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Einsatzrapport (PDF)'")).allElementsBoundByIndex.last?.tap() }
        check("report-pdf", asked && shared())
        // the Einsatz as a link
        if tapHead() { check("link", tapAny("Einsatz teilen", 5) && { sleep(2); tree("share"); _ = tap("Link erstellen", 6); sleep(3); shot("share-made"); tree("share-made"); return tap("Senden", 6) }() && shared()) }
        for _ in 0..<2 { tap("Schliessen", 2) }

        // sign-out: the login comes back, and no notification is left
        if tapHead() {
            web.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7)).press(forDuration: 0.05, thenDragTo: web.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)))
            sleep(1)
            let out = tapAny("Abmelden", 5)
            sleep(1)
            shot("sign-out-ask")
            tap("Abmelden", 2)
            check("sign-out", out && web.buttons.matching(NSPredicate(format: "label CONTAINS 'Prüfung (Agent)'")).firstMatch.waitForExistence(timeout: 20))
        }
        let text = XCTAttachment(string: said.joined(separator: "\n"))
        text.name = "tree-checks"
        text.lifetime = .keepAlways
        add(text)
    }

    /// The Einsatz in the top bar. A phone's button says «…, Einsatzdauer 0:50»; an iPad has «Einsatzdauer: 0:50» as a clock beside it.
    private var head: XCUIElement {
        app.webViews.firstMatch.buttons.matching(NSPredicate(format: "label CONTAINS 'Zimmerbrand' OR label CONTAINS 'Einsatzdauer '")).firstMatch
    }

    /// It opens the menu. After a sheet from the menu it is open again by itself.
    private func tapHead() -> Bool {
        if button("Alle Einsätze").exists { return true }
        guard head.waitForExistence(timeout: 8) else { return false }
        head.tap()
        sleep(1)
        return true
    }

    /// Two shares wait: the one for this account opens in «Neuer Eintrag» with its file, the other one stays hidden.
    func testShared() {
        enter()
        // the shared item opens its entry over the running Einsatz, so it comes with a second start
        app.launchEnvironment["KP_SHARE"] = "1"
        app.launch()
        let web = app.webViews.firstMatch
        let words = web.textViews.matching(NSPredicate(format: "value CONTAINS 'Geteilt für dich'")).firstMatch
        XCTAssert(words.waitForExistence(timeout: 60))
        sleep(2)
        shot("shared"); tree("shared")
        XCTAssert(web.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Probe.pdf'")).firstMatch.exists, "the file did not come along")
        XCTAssertFalse(web.descendants(matching: .any).matching(NSPredicate(format: "value CONTAINS 'jemand anderen'")).firstMatch.exists)
        // the demo is one for all visitors: nothing of this is written there
        tap("Schliessen", 3); sleep(1); tap("Schliessen", 2)
        tap("Löschen", 3)
    }

    /// What the web part of the app finds in iOS's web view: the ground for the parity table. And what it must not
    /// reach: a «READ» in the answer is a file of the app that the page could read.
    func testProbe() {
        app.launchEnvironment["KP_PROBE"] = """
        const has = (o, k) => { try { return typeof o?.[k] } catch (e) { return String(e) } }
        const tried = async (f) => { try { return await f() } catch (e) { return (e.name ?? 'Error') + ': ' + e.message } }
        const files = await tried(async () => {
          const F = Capacitor.Plugins.Filesystem, own = { path: 'downloads/probe/a.txt', directory: 'CACHE' }
          const { uri } = await F.writeFile({ ...own, recursive: true, data: btoa('hal') })
          await F.appendFile({ ...own, data: btoa('lo') })
          const text = atob((await F.readFile({ ...own, offset: 1, length: 3 })).data), { size } = await F.stat(own)
          const home = decodeURI(new URL(uri).pathname).split('/Library/')[0], session = '/Library/Application Support/Station/station.sqlite'
          const page = (path) => tried(async () => { const res = await fetch('/_capacitor_file_' + encodeURI(path)); return res.ok ? 'READ' : res.status })
          const plugin = (directory, path) => tried(async () => { await F.readFile({ directory, path }); return 'READ' })
          const soon = (f) => Promise.race([tried(async () => { await f(); return 'READ' }), new Promise((r) => setTimeout(r, 2000, 'no answer'))])
          return { text, size, root: await soon(() => Capacitor.Plugins.WebView.setServerBasePath({ path: home })),
            sheet: await soon(() => Capacitor.Plugins.Share.share({ files: ['file://' + encodeURI(home + session)] })), page: await page(home + session), up: await page(home + '/tmp/Capture/../..' + session), download: await page(home + '/Library/Caches/' + own.path),
            library: await plugin('LIBRARY', 'Application Support/Station/station.sqlite'), cache: await plugin('CACHE', 'downloads/../../Application Support/Station/station.sqlite'), path: await plugin(undefined, 'file://' + encodeURI(home + session)) }
        })
        return JSON.stringify({ files,
          agent: navigator.userAgent, secure: isSecureContext, origin: location.origin, languages: navigator.languages,
          share: has(navigator, 'share'), shareFile: await tried(() => navigator.canShare({ files: [new File(['x'], 'x.pdf', { type: 'application/pdf' })] })),
          clipboard: has(navigator.clipboard, 'writeText'), wakeLock: has(navigator, 'wakeLock'), wake: await tried(async () => { const w = await navigator.wakeLock.request('screen'); await w.release(); return 'ok' }),
          geolocation: has(navigator, 'geolocation'), microphone: has(navigator.mediaDevices, 'getUserMedia'), recorder: has(window, 'MediaRecorder'),
          mp4: await tried(() => MediaRecorder.isTypeSupported('audio/mp4')), notification: has(window, 'Notification'), push: has(window, 'PushManager'),
          serviceWorker: has(navigator, 'serviceWorker'), caches: has(window, 'caches'), database: has(window, 'indexedDB'),
          storage: await tried(async () => { const e = await navigator.storage.estimate(); return Math.round(e.quota / 1e6) + ' MB, persisted ' + await navigator.storage.persisted() }),
          persist: await tried(() => navigator.storage.persist()), badge: has(navigator, 'setAppBadge'), channel: has(window, 'BroadcastChannel'), locks: has(navigator, 'locks'),
          subtle: has(crypto, 'subtle'), uuid: has(crypto, 'randomUUID'), webgl2: !!document.createElement('canvas').getContext('webgl2'), offscreen: has(window, 'OffscreenCanvas'),
          barcode: has(window, 'BarcodeDetector'), orientation: has(window, 'DeviceOrientationEvent'), pointer: matchMedia('(pointer: coarse)').matches,
          inset: getComputedStyle(document.documentElement).getPropertyValue('--safe-top') || 'n/a', audio: has(window, 'AudioContext'), print: has(window, 'print'),
          reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, zone: Intl.DateTimeFormat().resolvedOptions().timeZone })
        """
        app.launch()
        let said = app.staticTexts["probe"]
        XCTAssert(said.waitForExistence(timeout: 60))
        let text = XCTAttachment(string: said.label)
        text.name = "tree-probe"
        text.lifetime = .keepAlways
        add(text)
        XCTAssert(said.label.contains(#""text":"all","size":5"#), "the page's own file")
        XCTAssert(said.label.contains("No file to share"), "the share sheet takes a file of the app")
        XCTAssertFalse(said.label.contains("READ"), "the page reads a file of the app")
    }

    /// The way out of a station and back to the first screen.
    func testStationChange() {
        enter()
        sleep(8)
        tap("Schliessen", 2)
        XCTAssert(head.waitForExistence(timeout: 10))
        head.tap()
        sleep(1)
        shot("menu"); tree("menu")
        app.webViews.firstMatch.swipeUp()
        sleep(1)
        shot("menu-foot")
        XCTAssert(tap("Station wechseln", 5))
        sleep(1)
        shot("change")
        XCTAssert(tap("Abmelden und wechseln", 5))
        XCTAssert(app.staticTexts["Mit deiner Feuerwehr verbinden"].waitForExistence(timeout: 30))
        shot("changed")
    }

    /// The first control whose label begins with `label`. (A web button with `aria-pressed` is a
    /// switch for iOS, so the kind is not asked; plain text is left out.)
    private func button(_ label: String) -> XCUIElement {
        page.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ AND elementType != %d AND elementType != %d",
            label, XCUIElement.ElementType.staticText.rawValue, XCUIElement.ElementType.other.rawValue)).firstMatch
    }

    /// Taps it, if it comes in time.
    @discardableResult private func tap(_ label: String, _ wait: TimeInterval = 10) -> Bool {
        let found = button(label)
        guard found.waitForExistence(timeout: wait) else { return false }
        // by its place: on a slow machine the page's tree is gone for a moment between the look and the tap,
        // and a menu still moves when the keyboard goes: the place counts once it stands
        var last = CGRect.null
        for _ in 0..<12 {
            if let place = try? found.snapshot().frame, !place.isEmpty {
                guard place == last else { last = place; usleep(400_000); continue }
                app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: place.midX, dy: place.midY)).tap()
                return true
            }
            sleep(2)
        }
        return false
    }

    /// The surface is the one that shows; a slow machine needs a moment, and one more for the picture.
    private func isOpen(_ surface: String) -> Bool {
        let open = app.webViews.firstMatch.switches.matching(NSPredicate(format: "label BEGINSWITH %@ AND value == '1'", surface)).firstMatch
        guard open.waitForExistence(timeout: 10) else { return false }
        sleep(2)
        return true
    }

    /// A button that opens a menu is no button for iOS but a group with a name.
    private func tapMenu(_ label: String, _ wait: TimeInterval = 4) -> Bool {
        let found = page.webViews.firstMatch.otherElements.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
        guard found.waitForExistence(timeout: wait) else { return false }
        found.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        return true
    }

    /// Taps the row of a menu, which is a button, a switch or a group for iOS, depending on what it does.
    @discardableResult private func tapAny(_ label: String, _ wait: TimeInterval = 4) -> Bool {
        tap(label, wait) || tapMenu(label, 1)
    }

    /// iOS asks for a permission.
    private func allow() {
        let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for word in ["Allow", "Erlauben", "Autoriser", "Consenti", "Always Allow", "Immer erlauben", "Allow While Using App", "OK"] where system.buttons[word].exists { return system.buttons[word].tap() }
    }

    /// What the accessibility tree says, to write the next step of a test from.
    private func tree(_ name: String, _ of: XCUIApplication? = nil) {
        let text = XCTAttachment(string: (of ?? app).debugDescription)
        text.name = "tree-" + name
        text.lifetime = .keepAlways
        add(text)
    }

    private func shot(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }
}
