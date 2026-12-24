// Work that is still only on this iPhone when the app is left (web: lib/native/useUnsentNotice). A
// closed app cannot send, so iOS says it. The page calls `set` only while the app is left, every two
// seconds until nothing is unsent; when iOS stops the page, the last word stands.
import Capacitor
import UIKit
import UserNotifications

@objc(Unsent)
class Unsent: CAPPlugin, CAPBridgedPlugin, NotificationHandlerProtocol {
    let identifier = "Unsent"
    let jsName = "Unsent"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise)]
    private static let id = "unsent"
    /// Back within a minute (a call, a look at the map): no notice.
    private static let quiet: TimeInterval = 60
    /// the extra time iOS gives a page that still sends, about 30 s; on the main thread only
    private static var task = UIBackgroundTaskIdentifier.invalid
    /// when the app was left; on the main thread only
    private static var left = Date()
    /// the last word of the page; on the main thread only
    private static var asked = 0

    override func load() {
        bridge?.notificationRouter.localNotificationHandler = self
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in Self.left = Date() }
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in Self.clear() }
    }

    /// `count`, `sending`, `incident`, `notice` (title, text).
    @objc func set(_ call: CAPPluginCall) {
        let count = call.getInt("count") ?? 0
        let sending = call.getBool("sending") ?? false
        let incident = call.getString("incident")
        let notice = call.getObject("notice")
        let account = KpProxy.shared.account
        DispatchQueue.main.async {
            call.resolve()
            // in front, or somebody else signed in meanwhile
            guard count > 0, let account, account == KpProxy.shared.account, UIApplication.shared.applicationState != .active,
                  let title = notice?["title"] as? String else { return Self.clear() }
            if sending { Self.hold() } else { Self.release() }
            let wait = Self.left.addingTimeInterval(Self.quiet).timeIntervalSinceNow
            guard wait > 0 else { return }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = notice?["text"] as? String ?? ""
            content.threadIdentifier = Self.id
            if let incident { content.userInfo = ["incident": incident] }
            let center = UNUserNotificationCenter.current()
            // Nobody has been asked about notices yet: iOS then shows this one in its list only, without a
            // question. The question stays with the Wiedervorlagen (Notices · allow).
            Self.asked += 1
            let mine = Self.asked
            center.requestAuthorization(options: [.alert, .provisional]) { _, _ in
                DispatchQueue.main.async {
                    guard mine == Self.asked else { return } // a newer number, or nothing left to say
                    // the same id replaces the one that waits
                    center.add(UNNotificationRequest(identifier: Self.id, content: content, trigger: UNTimeIntervalNotificationTrigger(timeInterval: max(1, wait), repeats: false)))
                }
            }
        }
    }

    /// Nothing is unsent, somebody signed out, or the app is in front again.
    static func clear() {
        DispatchQueue.main.async {
            asked += 1
            release()
            UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [id])
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [id])
        }
    }

    private static func hold() {
        guard task == .invalid else { return }
        task = UIApplication.shared.beginBackgroundTask(withName: id) { release() }
    }

    private static func release() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }

    // MARK: taps. All local notices of the app come through here (AppController · bridge); in front none shows.

    func willPresent(notification: UNNotification) -> UNNotificationPresentationOptions { [] }

    func didReceive(response: UNNotificationResponse) {
        guard response.notification.request.identifier == Self.id, response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let incident = response.notification.request.content.userInfo["incident"] as? String else { return }
        notifyListeners("open", data: ["incident": incident], retainUntilConsumed: true)
    }
}
