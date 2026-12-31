// This phone's push token. Nothing of Google runs before `start`, and only a member of the crew who
// signed in on this phone starts it (App/CrewPhone). Info.plist switches off what Firebase does by itself.
//
// The sender addresses phones by token (FCM HTTP v1 · `token`). Firebase calls that way deprecated and
// offers its installation ID instead; both sides have to change together.
import FirebaseCore
import FirebaseMessaging
import Foundation

@MainActor
public final class KpPush: NSObject, MessagingDelegate {
    public static let shared = KpPush()
    /// A build without the station's Firebase file gets no push (docs/native-app.md · Push).
    public static var configured: Bool { Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil }

    private var started = false
    private var known: String?
    /// The token changed while the app runs.
    public var onToken: () -> Void = {}

    public func start() {
        guard Self.configured, !started else { return }
        started = true
        FirebaseApp.configure()
        Messaging.messaging().delegate = self
    }

    /// Apple's half of the address (AppDelegate).
    public func apple(_ token: Data) { if started { Messaging.messaging().apnsToken = token } }

    public func token() async -> String? {
        guard started else { return nil }
        let token = try? await Messaging.messaging().token()
        if let token { known = token }
        return token
    }

    /// The old token rings nobody any more. Also where this run of the app never needed it.
    public func forget() async {
        start()
        guard started else { return }
        known = nil
        try? await Messaging.messaging().deleteToken()
    }

    nonisolated public func messaging(_ messaging: Messaging, didReceiveRegistrationToken token: String?) {
        Task { @MainActor in
            guard let token, let known, token != known else { return }
            self.known = token
            onToken()
        }
    }
}
