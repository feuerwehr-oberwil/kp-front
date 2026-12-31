// The app's one screen: the web code inside the app, with its native parts, and what makes it feel
// at home on iOS (owner picks 22.12.2026).
import Capacitor
import UIKit
import WebKit

class AppController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        for part in [NoHttp(), NoCookies(), NoWebView(), AppFiles(), ShareSheet(), PlanFolder(), AreaNetwork(), Feel(), PhoneSettings(), TruppWatch(), Capture(), Inbox(), Notices(), Unsent(), AppLock()] as [CAPPlugin] {
            bridge?.registerPluginInstance(part)
        }
        KpProxy.shared.onLeave = {
            TruppWatch.clear()
            Notices.clear()
            Unsent.clear()
            AppLock.clear()
            ShareBox.clear()
        }
        // signed out, or somebody else signed in. The alarms of the Trupps are the page's: it says so when they end.
        KpProxy.shared.onAccount = { account in
            Notices.clear()
            Unsent.clear()
            Capture.clear()
            AppFiles.clear()
            ShareBox.target = nil
            ShareBox.account = account
        }
        ShareBox.account = KpProxy.shared.account
        #if DEBUG
        // as if two people had shared something (AppUITests · testShared)
        if ProcessInfo.processInfo.environment["KP_SHARE"] != nil {
            ShareBox.target = nil
            for (words, account) in [("Geteilt für dich", nil), ("Geteilt für jemand anderen", "somebody-else")] {
                ShareBox.account = account
                try? ShareBox.save([(Data("%PDF-1.4".utf8), "Probe.pdf")], note: words, ShareBox.Now())
            }
            ShareBox.account = KpProxy.shared.account
        }
        #endif
        if let webView { SwipeBack.start(on: webView) }
        largeText()
        NotificationCenter.default.addObserver(self, selector: #selector(largeText), name: UIContentSizeCategory.didChangeNotification, object: nil)
        // the start screen's ground, until the page paints its own
        let ground = UIColor(named: "Boot")
        view.backgroundColor = ground
        webView?.backgroundColor = ground
        webView?.scrollView.backgroundColor = ground
    }

    /// The page's text goes with the system's text size, up to 115 %: from there on the words of the bars are cut off.
    /// The web view does nothing by itself for sizes in px. For the page that is there and for each new one, where the
    /// last script wins.
    @objc private func largeText() {
        let size = Int(min(max(UIFontMetrics.default.scaledValue(for: 100), 100), 115))
        let script = "document.documentElement.style.webkitTextSizeAdjust = '\(size)%'"
        webView?.configuration.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        // what the page fitted to its words is fitted again (lib/useHeadFit)
        webView?.evaluateJavaScript(script + "; window.dispatchEvent(new Event('resize'))")
    }

    #if DEBUG
    /// A question of the simulator tests to the page (AppUITests · testProbe); its answer is a text on the screen.
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard let probe = ProcessInfo.processInfo.environment["KP_PROBE"], let webView else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
            webView.callAsyncJavaScript(probe, arguments: [:], in: nil, in: .page) { answer in
                let said = UILabel(frame: CGRect(x: 0, y: 60, width: 200, height: 20))
                said.accessibilityIdentifier = "probe"
                switch answer {
                case .success(let value): said.text = value as? String
                case .failure(let error): said.text = String(describing: error)
                }
                said.accessibilityLabel = said.text
                self.view.addSubview(said)
            }
        }
    }
    #endif

    /// Capacitor's web view with the station's proxy in front of the files. A scheme can only get
    /// its handler once, so this is a new configuration with everything Capacitor set on its own.
    override func webView(with frame: CGRect, configuration given: WKWebViewConfiguration) -> WKWebView {
        guard let files = given.urlSchemeHandler(forURLScheme: InstanceDescriptorDefaults.scheme) else { return KpWebView(frame: frame, configuration: given) }
        let own = WKWebViewConfiguration()
        own.websiteDataStore = given.websiteDataStore
        own.userContentController = given.userContentController
        own.preferences = given.preferences
        own.defaultWebpagePreferences = given.defaultWebpagePreferences
        own.applicationNameForUserAgent = given.applicationNameForUserAgent
        own.allowsInlineMediaPlayback = given.allowsInlineMediaPlayback
        own.allowsAirPlayForMediaPlayback = given.allowsAirPlayForMediaPlayback
        own.mediaTypesRequiringUserActionForPlayback = given.mediaTypesRequiringUserActionForPlayback
        own.suppressesIncrementalRendering = given.suppressesIncrementalRendering
        own.setURLSchemeHandler(KpSchemeHandler(proxy: .shared, files: files), forURLScheme: InstanceDescriptorDefaults.scheme)
        return KpWebView(frame: frame, configuration: own)
    }
}

extension KpProxy {
    /// The app's proxy. Its file holds copies only: one that cannot be opened is made new.
    static let shared: KpProxy = {
        let files = FileManager.default
        var folder = files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Station", isDirectory: true)
        func open() throws -> KpProxy {
            try files.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? folder.setResourceValues(values)
            return try KpProxy(folder: folder)
        }
        if let proxy = try? open() { return proxy }
        try? files.removeItem(at: folder)
        do { return try open() } catch { fatalError("No place for the station's copies: \(error)") }
    }()
}

/// Capacitor always brings a plugin that asks any server, one for the system's cookies and one that
/// opens another folder as the page. The page has the proxy and its own files instead, so these take
/// their names and can do nothing.
@objc(NoHttp)
class NoHttp: CAPPlugin, CAPBridgedPlugin {
    let identifier = "CAPHttpPlugin"
    let jsName = "CapacitorHttp"
    let pluginMethods: [CAPPluginMethod] = []
}
@objc(NoCookies)
class NoCookies: CAPPlugin, CAPBridgedPlugin {
    let identifier = "CAPCookiesPlugin"
    let jsName = "CapacitorCookies"
    let pluginMethods: [CAPPluginMethod] = []
}

@objc(NoWebView)
class NoWebView: CAPPlugin, CAPBridgedPlugin {
    let identifier = "CAPWebViewPlugin"
    let jsName = "WebView"
    let pluginMethods: [CAPPluginMethod] = []
}

/// The app's web view: no ‹ › bar above the keyboard.
class KpWebView: WKWebView {
    override var inputAccessoryView: UIView? { nil }
}

/// The app's one short buzz, «Leicht», and the Atemschutz alarm's «Warnung» (web: lib/haptics). iOS has
/// no vibration in the browser.
@objc(Feel)
class Feel: CAPPlugin, CAPBridgedPlugin {
    let identifier = "Feel"
    let jsName = "Feel"
    let pluginMethods: [CAPPluginMethod] = ["buzz", "warn"].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }
    @objc func warn(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
            call.resolve()
        }
    }
    @objc func buzz(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            call.resolve()
        }
    }
}

/// The app's page in the iPhone's settings, for a permission that was refused (web: lib/native/features).
@objc(PhoneSettings)
class PhoneSettings: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PhoneSettings"
    let jsName = "PhoneSettings"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise)]
    @objc func open(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let page = URL(string: UIApplication.openSettingsURLString) else { return call.reject("No settings") }
            UIApplication.shared.open(page) { _ in call.resolve() }
        }
    }
}
