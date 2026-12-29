// Taps and buttons of the crew alarm's notices. Capacitor's router stays in charge of everything else
// (Unsent, Notices). iOS wants the delegate before the app has finished to start, because a button on
// the lock screen starts it without a page.
import UserNotifications

final class CrewNotices: NSObject, UNUserNotificationCenterDelegate {
    static let shared = CrewNotices()
    /// Capacitor's own, once the page's bridge exists
    weak var next: UNUserNotificationCenterDelegate?
    /// iOS can report the tap that started the app twice (SceneDelegate, and here)
    private var told: Date?

    /// Only with a member signed in on this phone: without one the notices of the app stay as they are.
    func start() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        // no option: neither unlocks the phone nor opens the app
        let actions = [UNNotificationAction(identifier: "coming", title: "Ich komme"), UNNotificationAction(identifier: "not_coming", title: "Ich komme nicht")]
        center.setNotificationCategories([UNNotificationCategory(identifier: CrewAlarm.category, actions: actions, intentIdentifiers: [],
                                                                 hiddenPreviewsBodyPlaceholder: "Adresse nach dem Entsperren", options: [.hiddenPreviewsShowTitle])])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        guard let push = CrewPush(notification.request.content.userInfo) else {
            if let next, next.userNotificationCenter?(center, willPresent: notification, withCompletionHandler: done) != nil { return }
            return done([])
        }
        if Self.ours(notification) { CrewPhone.arrived(push, tapped: false) }
        // in the open app too: it can lie on the table with another page in front
        done([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        guard let push = CrewPush(response.notification.request.content.userInfo) else {
            if let next, next.userNotificationCenter?(center, didReceive: response, withCompletionHandler: done) != nil { return }
            return done()
        }
        guard CrewBox.answers.contains(response.actionIdentifier) else {
            tapped(response)
            return done()
        }
        let member = response.notification.request.content.userInfo[CrewAlarm.member] as? String ?? ""
        Task { @MainActor in
            await CrewPhone.answer(push.id, response.actionIdentifier, at: Date(), member: member)
            done()
        }
    }

    /// The key of the sign-in that runs now opened it (Notify).
    private static func ours(_ notice: UNNotification) -> Bool {
        let box = CrewBox.shared
        return box.active && notice.request.content.userInfo[CrewAlarm.member] as? String == box.member
    }

    func tapped(_ response: UNNotificationResponse) {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier, let push = CrewPush(response.notification.request.content.userInfo) else { return }
        DispatchQueue.main.async {
            guard self.told != response.notification.date else { return }
            self.told = response.notification.date
            // without the member's mark the tap opens the app and nothing else
            if Self.ours(response.notification) { CrewPhone.arrived(push, tapped: true) }
        }
    }

    /// Takes the notices of an alarm away, and the tone with them.
    static func remove(_ alarm: String) {
        let center = UNUserNotificationCenter.current()
        center.getDeliveredNotifications { shown in
            center.removeDeliveredNotifications(withIdentifiers: shown.filter { CrewPush($0.request.content.userInfo)?.id == alarm }.map(\.request.identifier))
        }
    }
    static func clear() {
        let center = UNUserNotificationCenter.current()
        center.getDeliveredNotifications { shown in
            center.removeDeliveredNotifications(withIdentifiers: shown.filter { CrewPush($0.request.content.userInfo) != nil }.map(\.request.identifier))
        }
    }
}
