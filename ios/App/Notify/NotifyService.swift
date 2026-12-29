// Every push of the crew alarm passes here before iOS shows it, also with the app closed: the text is
// opened with the phone's key, and the alarm gets its tone, its buttons and its words.
//
// ⚠️ Nothing here may make an alarm quiet by mistake. The push itself already is a visible alarm with a
// tone. If this extension crashes or runs out of time, iOS shows that one; if only the text cannot be
// opened, it rings with the words of the push.
import UserNotifications

final class NotifyService: UNNotificationServiceExtension {
    private let lock = NSLock()
    private var done: ((UNNotificationContent) -> Void)?
    private var best = UNMutableNotificationContent()

    override func didReceive(_ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
        done = handler
        best = request.content.mutableCopy() as? UNMutableNotificationContent ?? best
        guard let push = CrewPush(request.content.userInfo) else { return finish() }
        let box = CrewBox.shared, setup = box.setup
        guard !setup.signedOut else {
            best.title = "Dieses iPhone ist abgemeldet"
            best.body = "Es klingelt nicht mehr. Melde dich neu an, wenn du Alarme willst."
            quiet()
            return finish()
        }

        let text = push.open(CrewSecrets.key), known = box.alarm(push.id), muted = setup.muted ?? false, rings = push.rings(known, muted: muted)
        // iOS cannot drop a push: it goes to the list without a tone. Also when the time runs out further down
        if muted { quiet() }
        write(push, text)
        if push.kind != .message {
            box.save(.after(push, text, rang: rings, known: known))
            if let device = setup.deviceId { report(push, device, rings, box) }
        }
        guard push.kind != .standdown, push.kind != .message else { return clear(push) { self.finish() } }
        best.categoryIdentifier = CrewAlarm.category
        guard rings else { quiet(); return clear(push) { self.finish() } }
        // until iOS has said what is allowed, the push's own critical sound stands
        UNUserNotificationCenter.current().getNotificationSettings { now in
            let name = UNNotificationSoundName("\(setup.sound ?? CrewAlarm.sound).wav")
            self.lock.lock()
            if now.criticalAlertSetting == .enabled {
                self.best.sound = .criticalSoundNamed(name, withAudioVolume: 1)
                self.best.interruptionLevel = .critical
            } else {
                self.best.sound = UNNotificationSound(named: name)
                self.best.interruptionLevel = .timeSensitive
            }
            self.lock.unlock()
            self.finish()
        }
    }

    override func serviceExtensionTimeWillExpire() { finish() }

    /// The first call shows it; the second finds nobody waiting.
    private func finish() {
        lock.lock()
        let (show, content) = (done, best)
        done = nil
        lock.unlock()
        show?(content)
    }

    private func quiet() {
        best.sound = nil
        best.interruptionLevel = .passive
    }

    private func write(_ push: CrewPush, _ text: CrewPush.Text?) {
        best.threadIdentifier = push.id
        guard let text else {
            if push.kind != .message { best.body = "App öffnen für die Angaben." }
            return
        }
        switch push.kind {
        case .alarm: best.title = text.title
        case .test: best.title = "Testalarm: \(text.title)"
        case .update: best.title = "Neue Angaben: \(text.title)"
        case .standdown: best.title = "Nicht mehr einrücken"
        case .message:
            best.title = text.title
            best.body = text.text
            return
        }
        best.body = push.kind == .standdown ? [text.title, text.address].filter { !$0.isEmpty }.joined(separator: "\n") : text.address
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
    private func report(_ push: CrewPush, _ device: String, _ rings: Bool, _ box: CrewBox) {
        let now = Date()
        guard let file = box.receipt(push, device: device, rang: rings, now: now), let pass = CrewSecrets.pass else { return }
        let session = URLSession(configuration: CrewCall.transfers(CrewCall.receiptTransfers + UUID().uuidString))
        let item = CrewBox.Waiting(name: "receipts/\(file.lastPathComponent)", method: "POST", path: "/api/crew/receipts", body: Data(), at: now)
        CrewCall.transfer(item, file, in: session, pass)?.resume()
        session.finishTasksAndInvalidate()
    }
}
