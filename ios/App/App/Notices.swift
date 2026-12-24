// The open Wiedervorlagen of the Einsatz as notifications of the iPhone (web: lib/native/useNotices).
// They come on time with the app closed and without a network. The web sends all of them every time
// one changes; in the open app its own line and tone say it, and iOS shows nothing.
import Capacitor
import UserNotifications

@objc(Notices)
class Notices: CAPPlugin, CAPBridgedPlugin {
    let identifier = "Notices"
    let jsName = "Notices"
    let pluginMethods: [CAPPluginMethod] = ["allow", "set"].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }
    private static let mark = "due."
    /// one picture after the other; both on the main thread only
    private static var last: Task<Void, Never>?
    private static var wanted: [Item] = []
    private struct Item { var id: String, at: Date, title: String, text: String }

    /// Asks once; only a tap that sets a time may call it.
    @objc func allow(_ call: CAPPluginCall) {
        Task {
            let allowed = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
            // what was set before the answer
            if allowed { DispatchQueue.main.async { Self.plan(Self.wanted) } }
            call.resolve(["allowed": allowed])
        }
    }

    /// `items`: id, at (ms), title, text – every open one, also after its time: what iOS already showed
    /// stays in its list until the web no longer names it.
    @objc func set(_ call: CAPPluginCall) {
        let account = KpProxy.shared.account
        let items = (call.getArray("items") ?? []).compactMap { $0 as? JSObject }.compactMap { item -> Item? in
            guard let id = item["id"] as? String, let ms = (item["at"] as? NSNumber)?.doubleValue else { return nil }
            return Item(id: Self.mark + id, at: Date(timeIntervalSince1970: ms / 1000), title: item["title"] as? String ?? "", text: item["text"] as? String ?? "")
        }
        DispatchQueue.main.async {
            // The page is still there for a moment after the sign-out. One that comes from here on clears
            // after this, and `plan` keeps that order.
            if let account, account == KpProxy.shared.account { Self.plan(items) }
            call.resolve()
        }
    }

    /// Signed out, or the app leaves its station: none is left, on the lock screen either.
    static func clear() { DispatchQueue.main.async { plan([]) } }

    private static func plan(_ items: [Item]) {
        wanted = items
        let before = last
        last = Task {
            await before?.value
            let center = UNUserNotificationCenter.current()
            let old = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(mark) }
            center.removePendingNotificationRequests(withIdentifiers: old)
            // iOS keeps 64 of one app, the next ones first
            for item in items.filter({ $0.at.timeIntervalSinceNow > 1 }).sorted(by: { $0.at < $1.at }).prefix(60) {
                let content = UNMutableNotificationContent()
                content.title = item.title
                content.body = item.text
                content.sound = .default
                try? await center.add(UNNotificationRequest(identifier: item.id, content: content,
                                                            trigger: UNTimeIntervalNotificationTrigger(timeInterval: max(1, item.at.timeIntervalSinceNow), repeats: false)))
            }
            let kept = Set(items.map(\.id))
            let gone = await center.deliveredNotifications().map(\.request.identifier).filter { $0.hasPrefix(mark) && !kept.contains($0) }
            center.removeDeliveredNotifications(withIdentifiers: gone)
        }
    }
}
