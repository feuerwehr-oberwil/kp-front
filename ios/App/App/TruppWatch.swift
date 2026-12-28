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
    /// one picture after the other, the empty one of a leave too: two overlapping ones could each set the same alarm
    private static var last: Task<Void, Never>?
    private static let order = NSLock()
    private static func next(_ work: @escaping () async -> Void) {
        order.lock()
        defer { order.unlock() }
        let before = last
        last = Task {
            await before?.value
            await work()
        }
    }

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
        Self.next {
            // a last word of the page after «Station wechseln»
            guard KpProxy.shared.chosen else { return call.resolve() }
            var taken = true, clock: Error?
            if #available(iOS 26.1, *) { taken = await Self.schedule(alarms, lost: lost) }
            if #available(iOS 16.2, *) { do { try await Self.show(status) } catch { clock = error } }
            if #available(iOS 26.1, *), !alarms.isEmpty, AlarmManager.shared.authorizationState != .authorized { return call.reject("Alarm not allowed", "denied") }
            if !taken { return call.reject("iOS did not take every alarm", "failed") }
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
        next {
            if #available(iOS 26.1, *) { _ = await schedule([]); cancelLost() }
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
    /// False when iOS did not take an alarm (it has a limit); the others still count.
    @available(iOS 26.1, *)
    private static func schedule(_ wanted: [Due], lost: String? = nil) async -> Bool {
        let before = Scheduled.all, now = Date()
        if !wanted.isEmpty { cancelLost() }
        var kept: [Scheduled] = []
        for alarm in before {
            let due = wanted.first { $0.trupp == alarm.due.trupp }
            // It rang and its Trupp is still overdue: the same alarm, also when the station's clock moved the
            // time by some seconds or the name changed.
            if due == alarm.due || alarm.due.at <= now && due.map({ $0.at <= now }) == true { kept.append(alarm) }
            else { try? AlarmManager.shared.cancel(id: alarm.id); try? AlarmManager.shared.stop(id: alarm.id) }
        }
        Scheduled.all = kept
        guard AlarmManager.shared.authorizationState == .authorized else { return true }
        if !before.isEmpty, wanted.isEmpty, let lost {
            cancelLost()
            let id = UUID()
            UserDefaults.standard.set(id.uuidString, forKey: lostKey)
            // a moment ahead: iOS takes no alarm in the past
            do { try await ring(id, at: Date().addingTimeInterval(2), title: lost) }
            catch { UserDefaults.standard.removeObject(forKey: lostKey) }
        }
        let late = refused
        refused = []
        for due in wanted where !kept.contains(where: { $0.due.trupp == due.trupp }) {
            // Overdue already: it rings now where an alarm still waited for it (a shorter interval) or iOS had
            // refused one. Otherwise somebody has the app open and sees it (as on Android · planAlarms).
            guard due.at > now || late.contains(due.trupp) || before.contains(where: { $0.due.trupp == due.trupp }) else { continue }
            let id = UUID()
            // noted first: the tap on «Öffnen» must find its Trupp
            Scheduled.all += [Scheduled(id: id, due: due)]
            do { try await ring(id, at: max(due.at, Date().addingTimeInterval(2)), title: due.title) }
            catch {
                NSLog("KP alarm: %@", String(describing: error))
                Scheduled.all.removeAll { $0.id == id }
                refused.insert(due.trupp)
            }
        }
        return refused.isEmpty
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

    /// the Trupps whose alarm iOS did not take: overdue by the next try, they ring at once
    private static var refused: Set<String> = []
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
