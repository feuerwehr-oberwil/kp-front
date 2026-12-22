// The iOS-Labor: one method per native feature under test, called by the web's IosLabScreen.
// Debug builds only (ch.kpfront.lab). The web shows the screen when this plugin answers, so a
// release build, Android and the browser never have it. Winners move into plugins of their own.
#if DEBUG
import ActivityKit
import AlarmKit
import AppIntents
import Capacitor
import LocalAuthentication
import SwiftUI
import UIKit
import WebKit

@objc(IosLab)
class IosLab: CAPPlugin, CAPBridgedPlugin {
    let identifier = "IosLab"
    let jsName = "IosLab"
    let pluginMethods: [CAPPluginMethod] = ["alarm", "alarmLog", "cancelAlarms", "activity", "haptic", "keyboard", "face"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private static weak var current: IosLab?
    private var shrinks = false

    override func load() {
        Self.current = self
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(keyboardMoved), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        center.addObserver(self, selector: #selector(keyboardMoved), name: UIResponder.keyboardWillHideNotification, object: nil)
        if #available(iOS 26.1, *) { watchAlarms() }
        // «Öffnen» can start the app before this plugin exists
        Self.tellOpened()
    }

    // MARK: Systemalarm

    /// `seconds` from now, `title` on the alarm, `trupp` back in the log.
    @objc func alarm(_ call: CAPPluginCall) {
        guard #available(iOS 26.1, *) else { call.reject("AlarmKit needs iOS 26.1", "old"); return }
        let due = Date().addingTimeInterval(call.getDouble("seconds") ?? 60)
        let title = call.getString("title") ?? ""
        let trupp = call.getString("trupp") ?? ""
        Task {
            do {
                guard try await AlarmManager.shared.requestAuthorization() == .authorized else {
                    call.reject("Alarms are not allowed", "denied"); return
                }
                let id = UUID()
                let open = AlarmButton(text: "Öffnen", textColor: .white, systemImageName: "arrow.up.forward.app")
                let alert = AlarmPresentation.Alert(title: LocalizedStringResource(stringLiteral: title),
                                                    secondaryButton: open, secondaryButtonBehavior: .custom)
                let attributes = AlarmAttributes<LabAlarm>(presentation: AlarmPresentation(alert: alert),
                                                           metadata: LabAlarm(), tintColor: .red)
                LabLog.scheduled(id: id.uuidString, due: due, trupp: trupp)
                _ = try await AlarmManager.shared.schedule(id: id, configuration: .alarm(
                    schedule: .fixed(due), attributes: attributes,
                    stopIntent: LabStopIntent(alarmID: id.uuidString), secondaryIntent: LabOpenIntent(alarmID: id.uuidString)))
                call.resolve(["due": due.timeIntervalSince1970 * 1000])
            } catch { call.reject(String(describing: error), "failed") }
        }
    }

    @objc func alarmLog(_ call: CAPPluginCall) {
        call.resolve(["entries": LabLog.entries.map(\.json)])
    }

    @objc func cancelAlarms(_ call: CAPPluginCall) {
        if #available(iOS 26.1, *) {
            for alarm in (try? AlarmManager.shared.alarms) ?? [] { try? AlarmManager.shared.cancel(id: alarm.id) }
        }
        call.resolve()
    }

    /// The exact moment it rings is only visible while the app runs in front. On a locked phone the
    /// tap on «Stopp» or «Öffnen» is the first sign (see the intents below).
    @available(iOS 26.1, *)
    private func watchAlarms() {
        Task { @MainActor in
            for await alarms in AlarmManager.shared.alarmUpdates where UIApplication.shared.applicationState == .active {
                for alarm in alarms where alarm.state == .alerting { LabLog.note(.ring, id: alarm.id.uuidString) }
            }
        }
    }

    /// Hands an «Öffnen» to the web once. Kept until the web listens, so a cold start gets it too.
    fileprivate static func tellOpened() {
        DispatchQueue.main.async {
            guard let plugin = current, let entry = LabLog.takeOpened() else { return }
            plugin.notifyListeners("opened", data: entry.json, retainUntilConsumed: true)
        }
    }

    // MARK: Live-Aktivität

    /// `action`: start (`trupp`, `incident`, `others`, `seconds` until the Kontakt is due) · contact · end
    @objc func activity(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { call.reject("Live Activities need iOS 16.2", "old"); return }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { call.reject("Live Activities are off", "denied"); return }
        Task {
            let now = Date()
            let running = Activity<TruppActivity>.activities
            do {
                if call.getString("action") == "contact" {
                    for item in running {
                        var state = item.content.state
                        state.due = now.addingTimeInterval(state.due.timeIntervalSince(state.contact))
                        state.contact = now
                        await item.update(ActivityContent(state: state, staleDate: state.due))
                    }
                } else {
                    for item in running { await item.end(nil, dismissalPolicy: .immediate) }
                }
                if call.getString("action") == "start" {
                    let state = TruppActivity.ContentState(trupp: call.getString("trupp") ?? "", contact: now,
                        due: now.addingTimeInterval(call.getDouble("seconds") ?? 60), others: call.getInt("others") ?? 0)
                    _ = try Activity.request(attributes: TruppActivity(incident: call.getString("incident") ?? "", started: now),
                                             content: ActivityContent(state: state, staleDate: state.due))
                }
                call.resolve()
            } catch { call.reject(String(describing: error), "failed") }
        }
    }

    // MARK: Bedienung

    @objc func haptic(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            switch call.getString("style") {
            case "light": UIImpactFeedbackGenerator(style: .light).impactOccurred()
            case "medium": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            case "heavy": UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
            case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
            case "warning": UINotificationFeedbackGenerator().notificationOccurred(.warning)
            case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
            default: UISelectionFeedbackGenerator().selectionChanged()
            }
            call.resolve()
        }
    }

    /// Reads the keyboard mode, and sets what the call names. `shrinks`: the web view ends at the
    /// keyboard's top edge, so iOS has nothing to pan. `bar`: the ‹ › bar above the keys.
    /// Holds for the whole app until the next start.
    @objc func keyboard(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let web = self.bridge?.webView as? LabWebView else { call.reject("No web view", "failed"); return }
            if let shrinks = call.getBool("shrinks") {
                self.shrinks = shrinks
                web.scrollView.isScrollEnabled = !shrinks
                if !shrinks, let parent = web.superview { web.frame = parent.bounds }
            }
            if let bar = call.getBool("bar") { web.hidesBar = !bar }
            call.resolve(["shrinks": self.shrinks, "bar": !web.hidesBar])
        }
    }

    @objc private func keyboardMoved(_ note: Notification) {
        guard shrinks, let web = bridge?.webView, let parent = web.superview,
              let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        let keys = note.name == UIResponder.keyboardWillHideNotification ? .null : parent.convert(end, from: nil).intersection(parent.bounds)
        var frame = parent.bounds
        // a floating iPad keyboard does not reach the foot and takes no room
        if !keys.isNull, keys.maxY >= parent.bounds.maxY - 1 { frame.size.height = keys.minY }
        web.frame = frame
        web.scrollView.contentOffset = .zero
    }

    @objc func face(_ call: CAPPluginCall) {
        let context = LAContext()
        var problem: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &problem) else {
            call.reject(problem?.localizedDescription ?? "No biometrics", "denied"); return
        }
        let start = Date()
        context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: call.getString("reason") ?? "KP Front") { ok, _ in
            call.resolve(["ok": ok, "ms": Date().timeIntervalSince(start) * 1000])
        }
    }
}

/// The app's web view, able to leave out the ‹ › bar above the keyboard.
class LabWebView: WKWebView {
    var hidesBar = false
    override var inputAccessoryView: UIView? { hidesBar ? nil : super.inputAccessoryView }
}

// MARK: What happened to an alarm

/// Kept in UserDefaults: «Stopp» and «Öffnen» can run while the web view sleeps or does not exist.
private struct LabLog: Codable {
    enum Kind: String, Codable { case ring, stop, open }
    var id: String
    var kind: Kind?
    var at: Date
    var due: Date
    var trupp: String
    var json: [String: Any] {
        ["kind": kind?.rawValue ?? "", "at": at.timeIntervalSince1970 * 1000, "due": due.timeIntervalSince1970 * 1000, "trupp": trupp]
    }

    private static let store = UserDefaults.standard
    private static func read(_ key: String) -> [LabLog] {
        store.data(forKey: key).flatMap { try? JSONDecoder().decode([LabLog].self, from: $0) } ?? []
    }
    private static func write(_ list: [LabLog], _ key: String) { store.set(try? JSONEncoder().encode(Array(list.suffix(20))), forKey: key) }

    static var entries: [LabLog] { read("lab.log") }
    static func scheduled(id: String, due: Date, trupp: String) {
        write(read("lab.alarms") + [LabLog(id: id, kind: nil, at: Date(), due: due, trupp: trupp)], "lab.alarms")
    }
    static func note(_ kind: Kind, id: String) {
        guard var entry = read("lab.alarms").first(where: { $0.id == id }) else { return }
        guard !entries.contains(where: { $0.id == id && $0.kind == kind }) else { return }
        entry.kind = kind
        entry.at = Date()
        write(entries + [entry], "lab.log")
        if kind == .open { write([entry], "lab.opened") }
    }
    static func takeOpened() -> LabLog? {
        defer { store.removeObject(forKey: "lab.opened") }
        return read("lab.opened").first
    }
}

@available(iOS 26.1, *)
struct LabAlarm: AlarmMetadata {}

/// «Stopp» ends the sound. It never logs a Kontakt (owner pick 3A).
@available(iOS 26.1, *)
struct LabStopIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Stopp"
    static var isDiscoverable = false
    @Parameter(title: "Alarm") var alarmID: String
    init() { alarmID = "" }
    init(alarmID: String) { self.alarmID = alarmID }
    func perform() async throws -> some IntentResult {
        LabLog.note(.stop, id: alarmID)
        if let id = UUID(uuidString: alarmID) { try? AlarmManager.shared.stop(id: id) }
        return .result()
    }
}

/// «Öffnen» ends the sound, brings the app to the front and names the Trupp to the web.
@available(iOS 26.1, *)
struct LabOpenIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Öffnen"
    static var isDiscoverable = false
    static var openAppWhenRun = true
    @Parameter(title: "Alarm") var alarmID: String
    init() { alarmID = "" }
    init(alarmID: String) { self.alarmID = alarmID }
    func perform() async throws -> some IntentResult {
        LabLog.note(.open, id: alarmID)
        if let id = UUID(uuidString: alarmID) { try? AlarmManager.shared.stop(id: id) }
        IosLab.tellOpened()
        return .result()
    }
}
#endif
