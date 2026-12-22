// What makes the web app feel at home on iOS, in every build (owner picks 22.12.2026).
import Capacitor
import UIKit
import WebKit

/// The app's web view: no ‹ › bar above the keyboard.
class KpWebView: WKWebView {
    override var inputAccessoryView: UIView? { nil }
}

/// The app's one short buzz, «Leicht» (web: lib/haptics). iOS has no vibration in the browser.
@objc(Feel)
class Feel: CAPPlugin, CAPBridgedPlugin {
    let identifier = "Feel"
    let jsName = "Feel"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "buzz", returnType: CAPPluginReturnPromise)]
    @objc func buzz(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            call.resolve()
        }
    }
}
