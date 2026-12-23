// The app on a simulator against a test station with invented data. Its address comes from the
// environment (TEST_RUNNER_KP_STATION=https://…), else the public demo.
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
        let first = app.staticTexts["Mit deiner Feuerwehr verbinden"].waitForExistence(timeout: 15)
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
            let open = app.webViews.firstMatch.switches.matching(NSPredicate(format: "label BEGINSWITH %@ AND value == '1'", surface)).firstMatch
            XCTAssert(open.exists, "\(surface) is not the open one")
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

    /// Pictures for the store, from the demo's invented Einsatz.
    func testStore() {
        enter()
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
        tap("Pläne", 10)
        XCTAssert(tapMenu("Modul 2/3"))
        sleep(5); shot("store-plan")
        for surface in ["Checkliste", "Rapport", "Verlauf"] {
            XCTAssert(tap(surface, 10))
            sleep(3)
            shot("store-" + surface.lowercased())
        }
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
        shot("home-screen")
        XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton"))
        sleep(2)
        XCUIDevice.shared.press(.home)
        sleep(2)
        shot("lock-screen")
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

    /// The way out of a station and back to the first screen.
    func testStationChange() {
        enter()
        sleep(8)
        tap("Schliessen", 2)
        let menu = app.webViews.firstMatch.buttons.matching(NSPredicate(format: "label CONTAINS 'Einsatzdauer'")).firstMatch
        XCTAssert(menu.waitForExistence(timeout: 10))
        menu.tap()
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
        if found.isHittable { found.tap() } else { found.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
        return true
    }

    /// A button that opens a menu is no button for iOS but a group with a name.
    private func tapMenu(_ label: String, _ wait: TimeInterval = 4) -> Bool {
        let found = page.webViews.firstMatch.otherElements.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
        guard found.waitForExistence(timeout: wait) else { return false }
        found.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        return true
    }

    /// iOS asks for a permission.
    private func allow() {
        let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for word in ["Allow", "Erlauben", "Always Allow", "Immer erlauben", "Allow While Using App", "OK"] where system.buttons[word].exists { return system.buttons[word].tap() }
    }

    /// What the accessibility tree says, to write the next step of a test from.
    private func tree(_ name: String) {
        let text = XCTAttachment(string: app.debugDescription)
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
