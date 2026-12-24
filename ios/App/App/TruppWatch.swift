// The Atemschutz-Überwachung outside the app (web: lib/native/features · TruppWatch): one system
// alarm per Trupp that would be überfällig, and the running clock on the lock screen. The web sends
// the whole picture every time it changes; the alarms ring from here even when the app is asleep.
import ActivityKit
import AlarmKit
import AppIntents
import Capacitor
import SwiftUI

@objc(TruppWatch)
class TruppWatch: CAPPlugin, CAPBridgedPlugin {
    let identifier = "TruppWatch"
    let jsName = "TruppWatch"
    let pluginMethods: [CAPPluginMethod] = ["allow", "set"].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }
    private static weak var current: TruppWatch?
    /// one picture after the other: two overlapping ones could each set the same alarm
    private var last: Task<Void, Never>?

    override func load() {
        Self.current = self
        // «Öffnen» can start the app before this plugin exists
        Self.tellOpened()
    }

    @objc func allow(_ call: CAPPluginCall) {
        Task {
            var alarm = "old", status = "old"
            if #available(iOS 26.1, *) {
                do { alarm = try await AlarmManager.shared.requestAuthorization() == .authorized ? "ok" : "denied" }
                catch {
                    // iOS could not ask: no refusal, so the settings page is no help
                    NSLog("KP alarm permission: %@", String(describing: error))
                    alarm = "failed"
                }
            }
            if #available(iOS 16.2, *) { status = ActivityAuthorizationInfo().areActivitiesEnabled ? "ok" : "denied" }
            call.resolve(["alarm": alarm, "status": status])
        }
    }

    @objc func set(_ call: CAPPluginCall) {
        let alarms = (call.getArray("alarms") ?? []).compactMap { $0 as? JSObject }.compactMap(Due.init)
        let status = call.getObject("status")
        let lost = call.getObject("lost")?["title"] as? String
        let before = last
        last = Task {
            await before?.value
            if #available(iOS 26.1, *) { await Self.schedule(alarms, lost: lost) }
            var clock: Error?
            if #available(iOS 16.2, *) { do { try await Self.show(status) } catch { clock = error } }
            if #available(iOS 26.1, *), !alarms.isEmpty, AlarmManager.shared.authorizationState != .authorized { return call.reject("Alarm not allowed", "denied") }
            if let clock {
                NSLog("KP clock: %@", String(describing: clock))
                var off = false
                if #available(iOS 16.2, *) { off = !ActivityAuthorizationInfo().areActivitiesEnabled }
                return call.reject("No clock: \(clock)", off ? "clock" : "failed")
            }
            call.resolve()
        }
    }

    /// The app leaves its station: no alarm, no clock.
    static func clear() {
        UserDefaults.standard.removeObject(forKey: "watch.opened")
        Task {
            if #available(iOS 26.1, *) { await schedule([]); cancelLost() }
            if #available(iOS 16.2, *) { try? await show(nil) }
        }
    }

    // MARK: Alarms

    /// An alarm as the web wants it.
    fileprivate struct Due: Codable, Equatable {
        var trupp: String
        var at: Date
        var title: String
        init?(_ said: JSObject) {
            guard let trupp = said["trupp"] as? String, let at = (said["at"] as? NSNumber)?.doubleValue, let title = said["title"] as? String else { return nil }
            self.trupp = trupp
            self.at = Date(timeIntervalSince1970: at / 1000)
            self.title = title
        }
    }
    /// …and as iOS has it: the alarm's ID, for the Trupp behind «Öffnen» too.
    fileprivate struct Scheduled: Codable {
        fileprivate var id: UUID
        fileprivate var due: Due
        private static let key = "watch.alarms"
        fileprivate static var all: [Scheduled] {
            get { UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode([Scheduled].self, from: $0) } ?? [] }
            set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: key) }
        }
        fileprivate static func trupp(of id: String) -> String? { all.first { $0.id.uuidString == id }?.due.trupp }
    }

    /// `lost`: the station refused this phone's sign-in, so its alarms go (owner, 23.12.2026: the phone must
    /// say so). Said only where at least one was planned. An empty picture that follows leaves it alone.
    @available(iOS 26.1, *)
    private static func schedule(_ wanted: [Due], lost: String? = nil) async {
        let had = !Scheduled.all.isEmpty
        if !wanted.isEmpty { cancelLost() }
        var kept: [Scheduled] = []
        for alarm in Scheduled.all {
            if wanted.contains(alarm.due) { kept.append(alarm) }
            else { try? AlarmManager.shared.cancel(id: alarm.id); try? AlarmManager.shared.stop(id: alarm.id) }
        }
        Scheduled.all = kept
        guard AlarmManager.shared.authorizationState == .authorized else { return }
        if had, wanted.isEmpty, let lost {
            cancelLost()
            let id = UUID()
            UserDefaults.standard.set(id.uuidString, forKey: lostKey)
            // a moment ahead: iOS takes no alarm in the past
            do { try await ring(id, at: Date().addingTimeInterval(2), title: lost) }
            catch { UserDefaults.standard.removeObject(forKey: lostKey) }
        }
        for due in wanted where due.at > Date() && !kept.contains(where: { $0.due == due }) {
            let id = UUID()
            // noted first: the tap on «Öffnen» must find its Trupp
            Scheduled.all += [Scheduled(id: id, due: due)]
            do { try await ring(id, at: due.at, title: due.title) } catch { Scheduled.all.removeAll { $0.id == id } }
        }
    }

    @available(iOS 26.1, *)
    private static func ring(_ id: UUID, at: Date, title: String) async throws {
        let open = AlarmButton(text: "Öffnen", textColor: .white, systemImageName: "arrow.up.forward.app")
        let alert = AlarmPresentation.Alert(title: LocalizedStringResource(stringLiteral: title),
                                            secondaryButton: open, secondaryButtonBehavior: .custom)
        let attributes = AlarmAttributes<TruppAlarmData>(presentation: AlarmPresentation(alert: alert), metadata: TruppAlarmData(), tintColor: .red)
        _ = try await AlarmManager.shared.schedule(id: id, configuration: .alarm(
            schedule: .fixed(at), attributes: attributes,
            stopIntent: StopAlarmIntent(alarmID: id.uuidString), secondaryIntent: OpenTruppIntent(alarmID: id.uuidString)))
    }

    private static let lostKey = "watch.lost"
    @available(iOS 26.1, *)
    private static func cancelLost() {
        guard let id = UserDefaults.standard.string(forKey: lostKey).flatMap(UUID.init) else { return }
        UserDefaults.standard.removeObject(forKey: lostKey)
        try? AlarmManager.shared.cancel(id: id); try? AlarmManager.shared.stop(id: id)
    }

    // MARK: The clock on the lock screen

    @available(iOS 16.2, *)
    private static func show(_ said: JSObject?) async throws {
        let running = Activity<TruppActivity>.activities
        func date(_ name: String) -> Date { Date(timeIntervalSince1970: ((said?[name] as? NSNumber)?.doubleValue ?? 0) / 1000) }
        guard let said, let trupp = said["trupp"] as? String else {
            for activity in running { await activity.end(nil, dismissalPolicy: .immediate) }
            return
        }
        let state = TruppActivity.ContentState(trupp: trupp, name: said["name"] as? String ?? "", contact: date("contact"), due: date("due"),
                                               others: (said["others"] as? NSNumber)?.intValue ?? 0)
        let incident = TruppActivity(incident: said["incident"] as? String ?? "", started: date("started"))
        // iOS takes a clock that starts out of date without an error, and shows it nowhere (AppUITests · testClock)
        let content = ActivityContent(state: state, staleDate: state.due > Date() ? state.due : nil)
        var shown = false
        for activity in running {
            if !shown, activity.attributes.incident == incident.incident, activity.activityState == .active || activity.activityState == .stale {
                shown = true
                if activity.content.state != state { await activity.update(content) }
            } else { await activity.end(nil, dismissalPolicy: .immediate) }
        }
        if !shown { _ = try Activity.request(attributes: incident, content: content) }
    }

    // MARK: Back into the app

    /// The Trupp somebody wants to see, kept until the web listens.
    static func opened(_ trupp: String) {
        UserDefaults.standard.set(trupp, forKey: "watch.opened")
        tellOpened()
    }
    fileprivate static func opened(alarm id: String) { if let trupp = Scheduled.trupp(of: id) { opened(trupp) } }
    private static func tellOpened() {
        DispatchQueue.main.async {
            guard let plugin = current, let trupp = UserDefaults.standard.string(forKey: "watch.opened") else { return }
            UserDefaults.standard.removeObject(forKey: "watch.opened")
            plugin.notifyListeners("open", data: ["trupp": trupp], retainUntilConsumed: true)
        }
    }
}

@available(iOS 26.1, *)
struct TruppAlarmData: AlarmMetadata {}

/// «Stopp» ends the sound. It never logs a Kontakt (owner pick 22.12.2026).
@available(iOS 26.1, *)
struct StopAlarmIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Stopp"
    static var isDiscoverable = false
    @Parameter(title: "Alarm") var alarmID: String
    init() { alarmID = "" }
    init(alarmID: String) { self.alarmID = alarmID }
    func perform() async throws -> some IntentResult {
        if let id = UUID(uuidString: alarmID) { try? AlarmManager.shared.stop(id: id) }
        return .result()
    }
}

/// «Öffnen» ends the sound, brings the app to the front and shows the Trupp.
@available(iOS 26.1, *)
struct OpenTruppIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Öffnen"
    static var isDiscoverable = false
    static var openAppWhenRun = true
    @Parameter(title: "Alarm") var alarmID: String
    init() { alarmID = "" }
    init(alarmID: String) { self.alarmID = alarmID }
    func perform() async throws -> some IntentResult {
        TruppWatch.opened(alarm: alarmID)
        if let id = UUID(uuidString: alarmID) { try? AlarmManager.shared.stop(id: id) }
        return .result()
    }
}
