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
    /// the extra time iOS gives an app that was left, about 30 s: until the page has counted, and while
    /// it still sends; on the main thread only
    private static var task = UIBackgroundTaskIdentifier.invalid
    /// when the app was left; on the main thread only
    private static var left: Date?
    /// the last word of the page; on the main thread only
    private static var asked = 0

    private static weak var current: Unsent?
    /// the tap that was passed on last: iOS can report the one that started the app twice
    private static var told: Date?

    /// TEST VERSION ONLY (feat/ios-lab, never on main): what happened when; the Mac reads it with devicectl.
    static func note(_ text: String) {
        let file = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("unsent.log")
        let line = Data("\(Date().ISO8601Format()) \(text)\n".utf8)
        if let old = try? FileHandle(forWritingTo: file) { _ = try? old.seekToEnd(); try? old.write(contentsOf: line); try? old.close() } else { try? line.write(to: file) }
    }

    override func load() {
        Self.note("start")
        Self.current = self
        bridge?.notificationRouter.localNotificationHandler = self
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                Self.left = Date()
                Self.note("left, account \(KpProxy.shared.account != nil)")
                // signed out, the page has nothing to count and never answers
                if KpProxy.shared.account != nil { Self.hold() }
            }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { Self.left = nil }
            Self.note("in front")
            Self.clear()
        }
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
            Self.note("page says \(count), sending \(sending), state \(UIApplication.shared.applicationState.rawValue)")
            // in front, or somebody else signed in meanwhile
            guard count > 0, let account, account == KpProxy.shared.account, UIApplication.shared.applicationState != .active,
                  let title = notice?["title"] as? String else { return Self.clear() }
            // until iOS has the notice, and longer while the page sends
            Self.hold()
            @MainActor func rest() { if !sending { Self.release() } }
            let wait = (Self.left ?? Date()).addingTimeInterval(Self.quiet).timeIntervalSinceNow
            guard wait > 0 else { Self.note("too late"); return rest() }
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
            center.requestAuthorization(options: [.alert, .provisional]) { allowed, _ in
                Self.note("allowed \(allowed)")
                DispatchQueue.main.async {
                    guard mine == Self.asked else { return } // a newer number, or nothing left to say
                    // the same id replaces the one that waits
                    center.add(UNNotificationRequest(identifier: Self.id, content: content, trigger: UNTimeIntervalNotificationTrigger(timeInterval: max(1, wait), repeats: false))) { error in
                        Self.note("waits \(Int(wait)) s \(error?.localizedDescription ?? "")")
                        DispatchQueue.main.async { if mine == Self.asked { rest() } }
                    }
                }
            }
        }
    }

    /// Nothing is unsent, somebody signed out, or the app is in front again.
    static func clear() {
        DispatchQueue.main.async {
            note("taken back")
            asked += 1
            release()
            UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [id])
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [id])
        }
    }

    @MainActor private static func hold() {
        guard task == .invalid else { return }
        task = UIApplication.shared.beginBackgroundTask(withName: id) { MainActor.assumeIsolated { release() } }
    }

    @MainActor private static func release() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }

    // MARK: taps. All local notices of the app come through here (AppController · bridge); in front none shows.

    func willPresent(notification: UNNotification) -> UNNotificationPresentationOptions { [] }

    func didReceive(response: UNNotificationResponse) { Self.tapped(response) }

    /// Also the tap that started the app (SceneDelegate). Kept until the page listens.
    static func tapped(_ response: UNNotificationResponse) {
        let notification = response.notification
        guard notification.request.identifier == id, response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let incident = notification.request.content.userInfo["incident"] as? String else { return }
        DispatchQueue.main.async {
            guard told != notification.date else { return }
            told = notification.date
            current?.notifyListeners("open", data: ["incident": incident], retainUntilConsumed: true)
        }
    }
}
