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
        XCTAssert(app.staticTexts["Station gefunden"].waitForNonExistence(timeout: 30))
        sleep(6)
        shot("login")
    }

    private func shot(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }
}
