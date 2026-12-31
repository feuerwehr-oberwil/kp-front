// The phone's part for a member of the crew (web: lib/native/crewPhone, server: docs/crew.md): this
// phone rings, takes the answer on the lock screen and watches the member's area, also with the page
// closed. Everything here waits for `register` after a member's sign-in; an operator's phone never asks
// for a permission, starts Google's part or watches a place because of it.
//
// Who does what: Notify (extension) shows and rings, CrewNotices takes the buttons, CrewSender talks to
// the station, CrewFence watches the area, CrewBox and CrewSecrets keep.
import AVFoundation
import Capacitor
import KpPush
import UserNotifications

@objc(CrewPhone)
class CrewPhone: CAPPlugin, CAPBridgedPlugin {
    let identifier = "CrewPhone"
    let jsName = "CrewPhone"
    let pluginMethods: [CAPPluginMethod] = ["state", "register", "ask", "alarms", "answer", "sounds", "playSound", "stopSound", "chooseSound", "setMuted", "setAreas", "stop"]
        .map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }
    private static weak var current: CrewPhone?
    private static let box = CrewBox.shared
    /// The build has Apple's permission for critical alerts (project.pbxproj · KP_ALARM).
    private static let critical = Bundle.main.object(forInfoDictionaryKey: "KPAlarm") as? String == "-critical"

    override func load() {
        Self.current = self
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { Self.inFront() }
        }
    }

    // MARK: The app's life

    /// Before the page exists: a button, an edge or a transfer may have started the app (AppDelegate).
    @MainActor static func launched() {
        #if DEBUG
        // a member of an invented station whose key is the bytes 0 to 31 (AppUITests · testCrewPhone)
        if ProcessInfo.processInfo.environment["KP_CREW"] != nil, !box.active {
            CrewSecrets.set(CrewSecret(member: "ios-simulator", key: Data(0..<32), pass: CrewPass(station: "https://station.invalid", cookie: "x")))
            box.begin("ios-simulator", sound: nil)
            CrewSound.share()
        }
        #endif
        box.tidy()
        guard box.active else { return }
        CrewNotices.shared.start()
        CrewFence.shared.start()
    }

    /// The page's bridge took the notices for itself; it gets back what is not the crew's.
    @MainActor static func bridged(_ router: UNUserNotificationCenterDelegate?) {
        CrewNotices.shared.next = router
        if box.active { CrewNotices.shared.start() }
        KpProxy.shared.onCrew = { DispatchQueue.main.async { MainActor.assumeIsolated { signInChanged() } } }
    }

    /// The member's session began or ended (KpProxy). Goes by the one there is now: the page's `register` can be faster.
    @MainActor private static func signInChanged() {
        guard let pass = KpProxy.shared.crew else { return stop() }
        if box.active { begin(pass) }
    }

    /// Every sign-in, also of the same person, has its own device id and its own key: what still runs for the one before
    /// finds nothing. False when the system gives no key.
    @MainActor @discardableResult
    private static func begin(_ pass: CrewPass) -> Bool {
        if box.active, CrewSecrets.of(box.member)?.pass == pass { return true }
        guard let key = CrewSecrets.newKey() else { return false }
        CrewFence.shared.off(tell: false)
        CrewSender.shared.clear()
        CrewNotices.clear()
        let device = "ios-\(UUID().uuidString.lowercased())"
        box.begin(device, sound: box.setup.sound)
        CrewSecrets.set(CrewSecret(member: device, key: key, pass: pass))
        return true
    }

    @MainActor private static func inFront() {
        guard box.active else { return }
        if let newest = box.alarms().first, seen != "\(newest.id) \(newest.rev)" { arrived(newest.id, newest.rev) }
        CrewFence.shared.look()
        checksMayHaveChanged()
        Task { await CrewSender.shared.flush() }
    }

    /// Somebody may have been in the settings: the station hears it, and the page too.
    @MainActor static func checksMayHaveChanged() {
        Task {
            guard box.active else { return }
            await tellAgain()
            tell("state")
        }
    }

    /// A last word for the page; without one it is kept only where that is asked.
    static func tell(_ event: String, _ data: [String: Any] = [:], keep: Bool = false) {
        DispatchQueue.main.async { current?.notifyListeners(event, data: data, retainUntilConsumed: keep) }
    }

    // MARK: Alarms

    /// the alarm the page heard of last
    private static var seen: String?
    private static func arrived(_ id: String, _ rev: Int, keep: Bool = false) {
        seen = "\(id) \(rev)"
        tell("alarm", ["id": id], keep: keep)
    }
    static func arrived(_ push: CrewPush, tapped: Bool) {
        // a message opens the list; its id is the sender's own
        if push.kind == .message { if tapped { tell("message", ["id": push.id], keep: true) } } else { arrived(push.id, push.rev, keep: tapped) }
    }

    /// From the page and from the lock screen; `member` = the sign-in a notice was shown for. What became of it, nil when
    /// it could not be kept.
    @MainActor @discardableResult
    static func answer(_ alarm: String, _ answer: String, at: Date, member: String? = nil) async -> CrewBox.Answer? {
        let box = member.map { CrewBox(Self.box.folder, member: $0) } ?? Self.box.mine
        guard box.active, box.answer(alarm, answer, at: at, clock: box.clock) else { return nil }
        CrewNotices.remove(alarm)
        tell("answer", ["alarmId": alarm, "answer": answer, "sent": false])
        await CrewSender.shared.flush()
        return box.answer(alarm)
    }

    // MARK: This phone at the station

    @MainActor private static var registering: Task<Void, Never>?

    /// Makes the key once and tells the station about this phone. One after the other.
    @MainActor static func register() async {
        let before = registering
        let task = Task {
            await before?.value
            await tellStation()
        }
        registering = task
        await task.value
    }

    @MainActor private static func tellStation() async {
        guard box.active, let device = box.setup.deviceId, let secret = CrewSecrets.of(device) else { return }
        let token = await pushToken()
        // somebody may have signed out or in meanwhile
        guard box.active, box.setup.deviceId == device else { return }
        // Apple or Google give none for the moment: the last one still rings
        if let token { box.setup.token = token }
        let now = await present(), plist = Bundle.main.infoDictionary ?? [:]
        let body: [String: Any] = [
            "platform": "ios", "push_token": now.token ?? NSNull(), "payload_key": secret.key.base64EncodedString(), "checks": now.checks, "muted": now.muted,
            "app_version": "\(plist["CFBundleShortVersionString"] ?? "")+\(plist["CFBundleVersion"] ?? "")",
        ]
        box.tells()
        let answer = await CrewSender.shared.call(secret.pass, "PUT", "/api/crew/devices/\(device)", (try? JSONSerialization.data(withJSONObject: body)) ?? Data())
        guard box.active, box.setup.deviceId == device else { return }
        let done = CrewCall.outcome(answer?.status, answer?.body ?? Data()) == .done
        if done { box.told(now) }
        // also after a refusal: two phones or two calls can stand in each other's way for a moment (409)
        if !done || (now.token == nil && KpPush.configured) {
            let tries = box.setup.tries ?? 0
            box.setup.tries = tries + 1
            await CrewSender.shared.wakeWhenBack(secret.pass, after: min(15 * pow(2, Double(tries)), 3600))
        } else { box.setup.tries = nil }
        tell("state")
    }

    /// What the station should know of this phone now.
    private static func present() async -> CrewBox.Told {
        let checks = await Self.checks(), setup = box.setup
        return .init(token: setup.token, muted: setup.muted ?? false, checks: checks)
    }

    /// Only where the station does not know the present state yet. After what is under way.
    @MainActor static func tellAgain() async {
        await registering?.value
        let now = await present()
        guard box.active, now.token == nil || box.setup.told != now else { return }
        await register()
    }

    // MARK: The push token. Apple's half first; without it Firebase has none.

    @MainActor private static var apple: Bool?
    @MainActor private static func pushToken() async -> String? {
        guard KpPush.configured else { return nil }
        KpPush.shared.start()
        KpPush.shared.onToken = { Task { @MainActor in await register() } }
        apple = nil
        UIApplication.shared.registerForRemoteNotifications()
        for _ in 0..<50 where apple == nil { try? await Task.sleep(nanoseconds: 200_000_000) }
        return apple == true ? await KpPush.shared.token() : nil
    }
    @MainActor static func apple(_ token: Data?) {
        if let token { KpPush.shared.apple(token) }
        apple = token != nil
    }

    // MARK: Checks

    static func checks() async -> [String: Bool] {
        let now = await UNUserNotificationCenter.current().notificationSettings()
        return [
            // delivered quietly («provisional») or without a banner is not an alarm
            "notifications": now.authorizationStatus == .authorized && now.alertSetting == .enabled && now.soundSetting == .enabled && now.lockScreenSetting == .enabled,
            // only a critical alert sounds with the ring switch on silent
            "loud": now.criticalAlertSetting == .enabled,
            "battery": true,
            "location": await CrewFence.shared.allowed,
        ]
    }

    @MainActor static func openSettings() async {
        if let page = URL(string: UIApplication.openSettingsURLString) { await UIApplication.shared.open(page) }
    }

    @MainActor private static func askNotices() async {
        let center = UNUserNotificationCenter.current(), before = await center.notificationSettings()
        let refused = before.authorizationStatus == .denied || (critical && before.criticalAlertSetting == .disabled)
        // asks only for what was never asked
        _ = try? await center.requestAuthorization(options: critical ? [.alert, .sound, .criticalAlert] : [.alert, .sound])
        let now = await checks()
        if refused || now["notifications"] != true { await openSettings() }
    }

    // MARK: The end

    /// Signed out, or the app leaves its station. What still comes makes no tone (Notify).
    @MainActor static func stop() {
        guard box.active || CrewSecrets.of(box.setup.deviceId) != nil else { return }
        CrewFence.shared.off(tell: false)
        CrewSender.shared.clear()
        CrewNotices.clear()
        CrewSound.stop()
        CrewSecrets.set(nil)
        box.clear()
        UIApplication.shared.unregisterForRemoteNotifications()
        let before = registering
        registering = Task {
            await before?.value
            // a new sign-in waits for this: a late deletion would end its token
            await KpPush.shared.forget()
        }
        tell("state")
    }

    // MARK: What the page calls

    private func answerState(_ call: CAPPluginCall) {
        Task {
            let now = await Self.present(), setup = Self.box.setup, area = Self.box.area
            call.resolve([
                "deviceId": setup.deviceId ?? "", "registered": Self.box.registered(now), "muted": now.muted, "checks": now.checks, "sound": setup.sound ?? CrewAlarm.sound,
                "area": ["on": area != nil, "inside": area?.inside.map { $0 as Any } ?? NSNull()], "waiting": Self.box.unsent().count,
            ])
        }
    }
    @objc func state(_ call: CAPPluginCall) { answerState(call) }

    @MainActor private final class Flag { var up = false }

    /// Also sends what waits: the page calls this before a new sign-in, which drops it. Comes back when both are done,
    /// after 10 seconds at the latest; the rest goes on.
    @objc func register(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let pass = KpProxy.shared.crew else { return call.reject("Not signed in", "denied") }
            guard Self.begin(pass) else { return call.reject("No key", "failed") }
            CrewNotices.shared.start()
            CrewSound.share()
            let done = Flag()
            Task {
                async let told: Void = Self.register()
                await CrewSender.shared.flush()
                await told
                done.up = true
            }
            for _ in 0..<50 where !done.up { try? await Task.sleep(nanoseconds: 200_000_000) }
            call.resolve()
        }
    }

    @objc func ask(_ call: CAPPluginCall) {
        let what = call.getString("what")
        Task { @MainActor in
            switch what {
            case "notifications": await Self.askNotices()
            // without Apple's permission there is nothing to ask for, and the settings have no switch
            case "loud": if Self.critical { await Self.askNotices() }
            case "location": await CrewFence.shared.ask()
            default: break
            }
            Self.checksMayHaveChanged()
            self.answerState(call)
        }
    }

    @objc func alarms(_ call: CAPPluginCall) {
        call.resolve(["alarms": Self.box.alarms().map { alarm in
            var out: [String: Any] = [
                "id": alarm.id, "rev": alarm.rev, "kind": alarm.kind.rawValue, "title": alarm.text.title, "address": alarm.text.address, "text": alarm.text.text,
                "group": alarm.text.group, "received_at": CrewTime.text(alarm.receivedAt), "rang": alarm.rang,
            ]
            out["lat"] = alarm.text.lat.map { $0 as Any } ?? NSNull()
            out["lng"] = alarm.text.lng.map { $0 as Any } ?? NSNull()
            if let answer = Self.box.answer(alarm.id) { out["answer"] = answer.answer; out["refused"] = answer.refused }
            return out
        }])
    }

    @objc func answer(_ call: CAPPluginCall) {
        guard let alarm = call.getString("alarmId"), let answer = call.getString("answer"), CrewBox.answers.contains(answer) else { return call.reject("No answer", "failed") }
        let at = call.getString("at").flatMap(CrewTime.date) ?? Date()
        Task { @MainActor in
            guard let now = await Self.answer(alarm, answer, at: at) else { return call.reject("Not kept", "failed") }
            call.resolve(["answer": now.answer, "sent": now.sent, "refused": now.refused])
        }
    }

    @objc func sounds(_ call: CAPPluginCall) { call.resolve(["sounds": CrewSound.all.map { ["id": $0.id, "name": $0.name] }]) }
    @objc func playSound(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        DispatchQueue.main.async { CrewSound.play(id) ? call.resolve() : call.reject("No such sound", "failed") }
    }
    @objc func stopSound(_ call: CAPPluginCall) {
        DispatchQueue.main.async { CrewSound.stop(); call.resolve() }
    }
    @objc func chooseSound(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), CrewSound.all.contains(where: { $0.id == id }) else { return call.reject("No such sound", "failed") }
        DispatchQueue.main.async {
            Self.box.setup.sound = id
            Self.tell("state")
            call.resolve()
        }
    }

    /// Counts on this phone at once. ⚠️ Switched on again, the phone gets no alarm until the station knows it: so long
    /// `registered` is false, and the app tells it as soon as there is a network.
    @objc func setMuted(_ call: CAPPluginCall) {
        guard let muted = call.getBool("muted") else { return call.reject("No answer", "failed") }
        Task { @MainActor in
            guard Self.box.active else { return call.reject("Not signed in", "denied") }
            Self.box.setup.muted = muted
            // the app may be left right after the tap
            let time = UIApplication.shared.beginBackgroundTask(withName: "crew.mute")
            await Self.register()
            UIApplication.shared.endBackgroundTask(time)
            self.answerState(call)
        }
    }

    @objc func setAreas(_ call: CAPPluginCall) {
        let areas = (call.getObject("areas")?["coordinates"] as? [[[[NSNumber]]]])?.map { $0.map { $0.map { $0.map(\.doubleValue) } } }
        DispatchQueue.main.async {
            guard Self.box.active, call.getObject("areas") == nil || areas.flatMap(CrewArea.init) != nil else { return call.reject("No area", "failed") }
            MainActor.assumeIsolated { CrewFence.shared.set(areas) }
            Self.tell("state")
            call.resolve()
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            MainActor.assumeIsolated { Self.stop() }
            call.resolve()
        }
    }
}

/// The alarm sounds: every `*.wav` of src/assets/crew-sounds (project.pbxproj · «Crew files»). On the main thread.
enum CrewSound {
    private static let names = ["pager": "Pager", "siren": "Sirene", "horn": "Horn", "bell": "Glocke", "buzzer": "Summer"]
    private static var player: AVAudioPlayer?
    private static var files: [URL] { Bundle.main.urls(forResourcesWithExtension: "wav", subdirectory: nil) ?? [] }

    /// The default first.
    static var all: [(id: String, name: String)] {
        let ids = files.map { $0.deletingPathExtension().lastPathComponent }.sorted { $0 == CrewAlarm.sound || $1 == CrewAlarm.sound ? $0 == CrewAlarm.sound && $1 != CrewAlarm.sound : $0 < $1 }
        return ids.map { ($0, names[$0] ?? $0.capitalized) }
    }

    /// Also into the folder of the app group: iOS looks there for the tone of a notice that an extension wrote.
    static func share() {
        guard let folder = AppGroup.folder?.appendingPathComponent("Library/Sounds", isDirectory: true) else { return }
        let old = FileManager.default
        try? old.createDirectory(at: folder, withIntermediateDirectories: true)
        for file in files {
            let copy = folder.appendingPathComponent(file.lastPathComponent)
            guard !old.contentsEqual(atPath: file.path, andPath: copy.path) else { continue }
            try? (try Data(contentsOf: file)).write(to: copy, options: [.atomic, .noFileProtection])
        }
    }

    /// As loud as the media volume is, also with the ring switch on silent.
    static func play(_ id: String) -> Bool {
        stop()
        guard let file = files.first(where: { $0.deletingPathExtension().lastPathComponent == id }), let new = try? AVAudioPlayer(contentsOf: file) else { return false }
        try? AVAudioSession.sharedInstance().setCategory(.playback)
        try? AVAudioSession.sharedInstance().setActive(true)
        player = new
        return new.play()
    }
    static func stop() {
        guard let playing = player else { return }
        player = nil
        playing.stop()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
