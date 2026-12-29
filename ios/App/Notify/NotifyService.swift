// Every push of the crew alarm passes here before iOS shows it, also with the app closed: the text is
// opened with the phone's key, and the alarm gets its tone, its buttons and its words.
//
// ⚠️ Nothing here may make an alarm quiet by mistake. The tone comes first, before anything that can wait or
// fail; only then the phone looks for a reason to be quiet. If this extension crashes, iOS shows the push itself,
// a visible alarm with a tone.
import UserNotifications

final class NotifyService: UNNotificationServiceExtension {
    /// The build has Apple's permission for critical alerts (project.pbxproj · KP_ALARM).
    private static let critical = Bundle.main.object(forInfoDictionaryKey: "KPAlarm") as? String == "-critical"
    private let lock = NSLock()
    private var done: ((UNNotificationContent) -> Void)?
    private var best = UNMutableNotificationContent()
    /// the sign-in this push is shown for
    private var box: CrewBox?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
        done = handler
        best = request.content.mutableCopy() as? UNMutableNotificationContent ?? best
        guard let push = CrewPush(request.content.userInfo) else { return finish() }
        if push.kind == .standdown { quiet() } else if push.kind != .message { tone(CrewAlarm.sound) }

        let shared = CrewBox.shared, setup = shared.setup, muted = setup.muted ?? false
        guard !setup.signedOut else { signedOut(); return finish() }
        // iOS cannot drop a push: it goes to the list without a tone
        if muted { quiet() }
        let box = shared.mine, secret = CrewSecrets.of(setup.deviceId)
        if setup.deviceId != nil { self.box = box }
        change {
            $0.threadIdentifier = push.id
            $0.userInfo[CrewAlarm.member] = box.member
        }
        guard let text = push.open(secret?.key) else {
            // nobody can vouch for a word of it, not even for its kind: it rings and changes nothing that is kept
            if !muted { tone(setup.sound) }
            change { $0.body = "App öffnen für die Angaben."; $0.categoryIdentifier = CrewAlarm.category }
            return finish()
        }

        let words = push.words(text)
        change { $0.title = words.title; $0.body = words.body }
        guard push.kind != .message else { return finish() }
        let known = box.alarm(push.id), rings = push.rings(known, muted: muted, now: shared.clock?.now())
        if rings { tone(setup.sound) } else { quiet() }
        if CrewAlarm.tells(push, rang: rings, known: known), let secret { report(push, rings, box, secret.pass) }
        box.save(.after(push, text, rang: rings, known: known))
        if push.kind != .standdown { change { $0.categoryIdentifier = CrewAlarm.category } }
        clear(push) {
            guard Self.critical, rings else { return self.finish() }
            UNUserNotificationCenter.current().getNotificationSettings { now in
                if now.criticalAlertSetting != .enabled { self.tone(setup.sound, critical: false) }
                self.finish()
            }
        }
    }

    override func serviceExtensionTimeWillExpire() { finish() }

    /// The first call shows it; the second finds nobody waiting.
    private func finish() {
        // signed out or in anew while this ran: the text belongs to nobody here any more
        if let box, !box.active, CrewBox.shared.setup.signedOut || CrewBox.shared.active { signedOut() }
        lock.lock()
        let (show, content) = (done, best)
        done = nil
        lock.unlock()
        show?(content)
    }

    private func change(_ how: (UNMutableNotificationContent) -> Void) {
        lock.lock()
        how(best)
        lock.unlock()
    }
    private func tone(_ sound: String?, critical: Bool = NotifyService.critical) {
        let name = UNNotificationSoundName("\(sound ?? CrewAlarm.sound).wav")
        change {
            $0.sound = critical ? .criticalSoundNamed(name, withAudioVolume: 1) : UNNotificationSound(named: name)
            $0.interruptionLevel = critical ? .critical : .timeSensitive
        }
    }
    private func quiet() {
        change { $0.sound = nil; $0.interruptionLevel = .passive }
    }
    private func signedOut() {
        quiet()
        change {
            $0.title = "Dieses iPhone ist abgemeldet"
            $0.body = "Es klingelt nicht mehr. Melde dich neu an, wenn du Alarme willst."
            $0.categoryIdentifier = ""
        }
    }

    /// The end of an alarm takes its notices away, and with them a tone that still sounds. An update only
    /// takes older updates: the alarm may be sounding.
    private func clear(_ push: CrewPush, then: @escaping () -> Void) {
        guard push.kind == .standdown || push.kind == .update else { return then() }
        let center = UNUserNotificationCenter.current()
        center.getDeliveredNotifications { shown in
            let gone = shown.filter {
                guard let old = CrewPush($0.request.content.userInfo), old.id == push.id, old.rev < push.rev else { return false }
                return push.kind == .standdown || old.kind == .update
            }
            center.removeDeliveredNotifications(withIdentifiers: gone.map(\.request.identifier))
            then()
        }
    }

    /// Handed to iOS and not waited for. The app looks after what the station did not take (CrewSender).
    private func report(_ push: CrewPush, _ rings: Bool, _ box: CrewBox, _ pass: CrewPass) {
        let now = Date()
        guard let file = box.receipt(push, rang: rings, now: now) else { return }
        let session = URLSession(configuration: CrewCall.transfers(CrewCall.receiptTransfers + UUID().uuidString))
        let item = CrewBox.Waiting(name: "receipts/\(file.lastPathComponent)", member: box.member, method: "POST", path: "/api/crew/receipts", body: Data(), at: now)
        CrewCall.transfer(item, file, in: session, pass)?.resume()
        session.finishTasksAndInvalidate()
    }
}
