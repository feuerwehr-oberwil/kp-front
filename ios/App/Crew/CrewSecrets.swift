// What the notification extension and the phone's own calls need with the page closed: the key of the
// alarm texts and the member's session. In the keychain of the app group, readable after the first
// unlock, on this phone only (no backup, no iCloud). KpProxy stays the one that gets and ends the
// session; this is its copy, and it goes with the sign-out.
import Foundation
import Security

/// What one sign-in can do: open its texts and speak for its member. `member` = its device id.
struct CrewSecret: Codable { var member: String, key: Data, pass: CrewPass }

enum CrewSecrets {
    /// Of this sign-in only: work of an older one finds nothing.
    static func of(_ member: String?) -> CrewSecret? {
        read("member").flatMap { try? JSONDecoder().decode(CrewSecret.self, from: $0) }.flatMap { $0.member == member ? $0 : nil }
    }
    static func set(_ secret: CrewSecret?) { write("member", secret.flatMap { try? JSONEncoder().encode($0) }) }
    /// The member's cookie as KpProxy keeps it.
    static var session: Data? {
        get { read("session") }
        set { write("session", newValue) }
    }
    /// 32 random bytes; nil when the system has none, and then there is no key rather than a weak one.
    static func newKey() -> Data? {
        var bytes = [UInt8](repeating: 0, count: 32)
        return SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess ? Data(bytes) : nil
    }

    private static func item(_ name: String) -> [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: "crew", kSecAttrAccount: name, kSecAttrAccessGroup: AppGroup.id, kSecUseDataProtectionKeychain: true]
    }
    private static func read(_ name: String) -> Data? {
        var found: CFTypeRef?
        let asked = item(name).merging([kSecReturnData: true]) { $1 }
        return SecItemCopyMatching(asked as CFDictionary, &found) == errSecSuccess ? found as? Data : nil
    }
    private static func write(_ name: String, _ value: Data?) {
        guard let value else { SecItemDelete(item(name) as CFDictionary); return }
        let what: [CFString: Any] = [kSecValueData: value, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        if SecItemUpdate(item(name) as CFDictionary, what as CFDictionary) == errSecItemNotFound { SecItemAdd(item(name).merging(what) { $1 } as CFDictionary, nil) }
    }
}

extension CrewBox {
    /// The box that the app and the extension share.
    static let shared = CrewBox((AppGroup.folder ?? FileManager.default.temporaryDirectory).appendingPathComponent("Crew", isDirectory: true))
}

extension CrewAlarm {
    /// The buttons «Ich komme» and «Ich komme nicht» (App/CrewNotices).
    static let category = "crew.alarm"
    static let sound = "pager"
    /// in a notice's `userInfo`: the sign-in it was shown for
    static let member = "member"
}

extension CrewCall {
    /// Transfers of iOS itself: they go on while the app is asleep or closed. ⚠️ iOS follows a redirect in
    /// them without asking; everything else calls with `CrewSender.straight`.
    static func transfers(_ id: String) -> URLSessionConfiguration {
        let setup = URLSessionConfiguration.background(withIdentifier: id)
        setup.sharedContainerIdentifier = AppGroup.id
        setup.httpCookieStorage = nil
        setup.httpShouldSetCookies = false
        setup.urlCache = nil
        setup.isDiscretionary = false
        setup.sessionSendsLaunchEvents = true
        setup.timeoutIntervalForResource = CrewBox.keepsWaiting
        return setup
    }
    /// One transfer. Its description finds the file again when it ends.
    static func transfer(_ item: CrewBox.Waiting, _ file: URL, in session: URLSession, _ pass: CrewPass) -> URLSessionUploadTask? {
        guard var ask = request(pass, item.method, item.path) else { return nil }
        ask.timeoutInterval = 60
        let task = session.uploadTask(with: ask, fromFile: file)
        task.taskDescription = mark(item)
        return task
    }
    static func mark(_ item: CrewBox.Waiting) -> String { "\(item.member)|\(item.count)|\(item.name)" }
    static let receiptTransfers = "\(AppGroup.id).crew.receipt."
}
