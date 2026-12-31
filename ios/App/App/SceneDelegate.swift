import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = AppController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        openTrupp(connectionOptions.urlContexts)
        if let tap = connectionOptions.notificationResponse {
            Unsent.tapped(tap)
            CrewNotices.shared.tapped(tap)
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
        openTrupp(URLContexts)
    }

    /// A tap on the lock screen's clock (TruppActivity.link).
    private func openTrupp(_ urls: Set<UIOpenURLContext>) {
        if let url = urls.first(where: { $0.url.host == "trupp" })?.url { TruppWatch.opened(url.lastPathComponent) }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
