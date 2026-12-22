// The app on a simulator against a test station with invented data. Its address comes from the
// environment (TEST_RUNNER_KP_STATION=https://…), else the public demo.
import XCTest

final class AppUITests: XCTestCase {
    private let station = ProcessInfo.processInfo.environment["KP_STATION"] ?? "https://demo.kp-front.ch"
    private let app = XCUIApplication()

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

    /// The demo as App Review sees it: in, over the surfaces, the alarm on this phone, an entry, out again.
    func testDemo() {
        app.launch()
        if app.staticTexts["Mit deiner Feuerwehr verbinden"].waitForExistence(timeout: 30) {
            tap("Demo ansehen")
            XCTAssert(app.buttons["Verbinden"].waitForExistence(timeout: 60))
            app.buttons["Verbinden"].tap()
        }
        if tap("Los geht", 40) { sleep(2); tree("setup"); tap("Fertig", 5) }
        sleep(6)
        shot("home"); tree("home")
        tap("Schliessen", 2)
        XCTAssert(tap("Trupps", 20))
        sleep(3)
        shot("trupps"); tree("trupps")
        if tap("Alarmton", 4) || tap("Stumm", 2) || tap("Ton freigeben", 2) || tap("Klingelt hier", 2) {
            sleep(1)
            shot("bell"); tree("bell")
            if tap("Klingelt hier, auch gesperrt", 4) { sleep(2); shot("bell-ask"); allow(); sleep(1); allow(); sleep(2); shot("bell-on") }
        }
        XCUIDevice.shared.press(.home)
        sleep(3)
        shot("home-screen")
        XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton"))
        sleep(2)
        XCUIDevice.shared.press(.home)
        sleep(2)
        shot("lock-screen")
        app.activate()
        sleep(3)
        if tap("Eintrag", 8) {
            sleep(2)
            shot("entry"); tree("entry")
            if tap("Anhang", 4) { sleep(1); shot("entry-attach"); tree("attach") }
        }
    }

    /// The way out of a station and back to the first screen (after `testDemo`, so signed in).
    func testStationChange() {
        app.launch()
        sleep(8)
        tap("Schliessen", 2)
        let menu = app.webViews.firstMatch.buttons.matching(NSPredicate(format: "label CONTAINS 'Einsatzdauer'")).firstMatch
        XCTAssert(menu.waitForExistence(timeout: 10))
        menu.tap()
        sleep(1)
        shot("menu"); tree("menu")
        XCTAssert(tap("Station wechseln", 5))
        sleep(1)
        shot("change")
        XCTAssert(tap("Abmelden und wechseln", 5))
        XCTAssert(app.staticTexts["Mit deiner Feuerwehr verbinden"].waitForExistence(timeout: 30))
        shot("changed")
    }

    /// Taps the first control whose label begins with `label`. (A web button with `aria-pressed` is a
    /// switch for iOS, so the kind is not asked; plain text is left out.)
    @discardableResult private func tap(_ label: String, _ wait: TimeInterval = 10) -> Bool {
        let found = app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ AND elementType != %d AND elementType != %d",
            label, XCUIElement.ElementType.staticText.rawValue, XCUIElement.ElementType.other.rawValue)).firstMatch
        guard found.waitForExistence(timeout: wait) else { return false }
        if found.isHittable { found.tap() } else { found.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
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
