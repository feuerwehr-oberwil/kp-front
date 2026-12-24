// «Mit Face ID öffnen» (web: components/panels/AppLockRow): a cover over the app until its person is
// there. Off unless chosen. It only hides the app: the station's sign-in stays as it is, and the
// alarm of the Überwachung rings and stops without it.
import Capacitor
import LocalAuthentication
import UIKit

@objc(AppLock)
class AppLock: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AppLock"
    let jsName = "AppLock"
    let pluginMethods: [CAPPluginMethod] = ["state", "set"].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }
    /// What the system's question and the cover's button say, in the station's language; nil = off.
    private static var words: [String]? {
        get { UserDefaults.standard.stringArray(forKey: "lock.words") }
        set { UserDefaults.standard.set(newValue, forKey: "lock.words") }
    }
    private static var cover: UIWindow?
    private static var left: Date?
    /// a look at another app does not lock
    private static let pause: TimeInterval = 60

    override func load() {
        let centre = NotificationCenter.default
        centre.addObserver(self, selector: #selector(leave), name: UIApplication.didEnterBackgroundNotification, object: nil)
        centre.addObserver(self, selector: #selector(back), name: UIApplication.willEnterForegroundNotification, object: nil)
        DispatchQueue.main.async { if Self.words != nil { Self.hide(); Self.ask() } }
    }
    /// The app switcher shows the cover too.
    @objc private func leave() {
        guard Self.words != nil else { return }
        if Self.cover == nil { Self.left = Date() }
        Self.hide()
    }
    @objc private func back() {
        guard Self.words != nil else { return }
        if let left = Self.left, Date().timeIntervalSince(left) < Self.pause { return Self.show() }
        Self.ask()
    }

    /// `can`: the phone has Face ID, Touch ID or at least a code. `kind`: face, touch or code.
    @objc func state(_ call: CAPPluginCall) {
        let context = LAContext()
        let can = context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
        // the kind is known only after a question for the face or finger itself
        let own = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        let kind = !own ? "code" : context.biometryType == .faceID ? "face" : "touch"
        call.resolve(["can": can, "on": Self.words != nil, "kind": kind])
    }
    /// `on` with `reason` and `button`: asks once, so nobody locks an app they cannot open.
    @objc func set(_ call: CAPPluginCall) {
        guard call.getBool("on") == true else {
            Self.words = nil
            return call.resolve(["on": false])
        }
        let words = [call.getString("reason") ?? "KP Front", call.getString("button") ?? "OK"]
        LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: words[0]) { ok, _ in
            if ok { Self.words = words }
            call.resolve(["on": ok])
        }
    }
    /// The app leaves its station.
    static func clear() { words = nil }

    private static func ask() {
        let context = LAContext()
        // a phone that lost its code since then would lock its person out
        guard let words, context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return show() }
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: words[0]) { ok, _ in
            if ok { DispatchQueue.main.async { show() } }
        }
    }
    private static func show() {
        cover?.isHidden = true
        cover = nil
        left = nil
    }
    private static func hide() {
        guard cover == nil, let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
        let page = UIViewController()
        page.view.backgroundColor = UIColor(named: "Boot") ?? .systemBackground
        let button = UIButton(configuration: .gray(), primaryAction: UIAction(title: words?.last ?? "") { _ in ask() })
        button.translatesAutoresizingMaskIntoConstraints = false
        page.view.addSubview(button)
        NSLayoutConstraint.activate([
            button.centerXAnchor.constraint(equalTo: page.view.centerXAnchor),
            button.centerYAnchor.constraint(equalTo: page.view.centerYAnchor),
            button.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
        ])
        let window = UIWindow(windowScene: scene)
        window.windowLevel = .alert + 1
        window.rootViewController = page
        window.isHidden = false
        cover = window
    }
}
