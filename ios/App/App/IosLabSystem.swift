// The iOS-Labor's «System» tests: the position on a locked iPhone, and two devices without any
// network. Debug builds only, like IosLab.swift.
#if DEBUG
import Capacitor
import CoreLocation
import MultipeerConnectivity
import UIKit

extension IosLab {
    /// `action`: start · stop · read. Resolves with what was recorded so far.
    @objc func track(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            switch call.getString("action") {
            case "start": self.walk.start()
            case "stop": self.walk.stop()
            default: break
            }
            call.resolve(self.walk.summary)
        }
    }

    /// `action`: start · ping · stop. Peers and ping times arrive as «nearby» events.
    @objc func nearby(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            switch call.getString("action") {
            case "start":
                self.peers?.stop()
                self.peers = LabNearby { names, ms in
                    var data: [String: Any] = ["peers": names]
                    if let ms { data["ms"] = ms }
                    self.notifyListeners("nearby", data: data)
                }
            case "ping": self.peers?.ping()
            default: self.peers?.stop(); self.peers = nil
            }
            call.resolve(["name": self.peers?.name ?? ""])
        }
    }
}

/// Records the position while the iPhone is locked. «Beim Verwenden» is enough when the
/// recording starts in the open app; iOS then shows its blue sign.
final class LabWalk: NSObject, CLLocationManagerDelegate {
    private let places = CLLocationManager()
    private var points: [CLLocation] = []
    private var locked = 0
    private var running = false

    func start() {
        points = []
        locked = 0
        running = true
        places.delegate = self
        places.desiredAccuracy = kCLLocationAccuracyBest
        places.pausesLocationUpdatesAutomatically = false
        places.showsBackgroundLocationIndicator = true
        places.requestWhenInUseAuthorization()
        places.allowsBackgroundLocationUpdates = true
        places.startUpdatingLocation()
    }
    func stop() {
        running = false
        places.stopUpdatingLocation()
        places.allowsBackgroundLocationUpdates = false
    }
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        points += locations
        // protected data closes a few seconds after the iPhone is locked: the proof that it was
        if !UIApplication.shared.isProtectedDataAvailable { locked += locations.count }
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}

    var summary: [String: Any] {
        var meters = 0.0, gap = 0.0
        for (from, to) in zip(points, points.dropFirst()) {
            meters += to.distance(from: from)
            gap = max(gap, to.timestamp.timeIntervalSince(from.timestamp))
        }
        let status = places.authorizationStatus
        var seconds = 0.0
        if let first = points.first, let last = points.last { seconds = last.timestamp.timeIntervalSince(first.timestamp) }
        return ["running": running, "denied": status == .denied || status == .restricted, "points": points.count, "locked": locked,
                "meters": meters, "seconds": seconds, "gap": gap, "accuracy": points.last?.horizontalAccuracy ?? 0]
    }
}

/// Finds other devices with this screen open, over Bluetooth and direct Wi-Fi, and measures the
/// way there and back. Both sides look and answer, so there is no first and second device.
final class LabNearby: NSObject, MCSessionDelegate, MCNearbyServiceAdvertiserDelegate, MCNearbyServiceBrowserDelegate {
    let name: String
    private let changed: (_ peers: [String], _ ms: Double?) -> Void
    private let me: MCPeerID
    private let session: MCSession
    private let advertiser: MCNearbyServiceAdvertiser
    private let browser: MCNearbyServiceBrowser

    init(changed: @escaping (_ peers: [String], _ ms: Double?) -> Void) {
        // iOS gives apps only «iPhone» as the name
        name = "\(UIDevice.current.model) \(Int.random(in: 10...99))"
        self.changed = changed
        me = MCPeerID(displayName: name)
        session = MCSession(peer: me, securityIdentity: nil, encryptionPreference: .required)
        advertiser = MCNearbyServiceAdvertiser(peer: me, discoveryInfo: nil, serviceType: "kp-labor")
        browser = MCNearbyServiceBrowser(peer: me, serviceType: "kp-labor")
        super.init()
        session.delegate = self
        advertiser.delegate = self
        browser.delegate = self
        advertiser.startAdvertisingPeer()
        browser.startBrowsingForPeers()
    }
    func stop() {
        advertiser.stopAdvertisingPeer()
        browser.stopBrowsingForPeers()
        session.disconnect()
    }
    func ping() { send("ping \(Date().timeIntervalSince1970)", to: session.connectedPeers) }

    private func send(_ text: String, to peers: [MCPeerID]) {
        guard !peers.isEmpty else { return }
        try? session.send(Data(text.utf8), toPeers: peers, with: .reliable)
    }
    private func tell(_ ms: Double? = nil) {
        let names = session.connectedPeers.map(\.displayName)
        DispatchQueue.main.async { self.changed(names, ms) }
    }

    func session(_ session: MCSession, peer: MCPeerID, didChange state: MCSessionState) { tell() }
    func session(_ session: MCSession, didReceive data: Data, fromPeer peer: MCPeerID) {
        let parts = String(decoding: data, as: UTF8.self).split(separator: " ")
        guard parts.count == 2, let sent = Double(parts[1]) else { return }
        if parts[0] == "ping" { send("pong \(sent)", to: [peer]) } else { tell((Date().timeIntervalSince1970 - sent) * 1000) }
    }
    func session(_ session: MCSession, didReceive stream: InputStream, withName streamName: String, fromPeer peer: MCPeerID) {}
    func session(_ session: MCSession, didStartReceivingResourceWithName name: String, fromPeer peer: MCPeerID, with progress: Progress) {}
    func session(_ session: MCSession, didFinishReceivingResourceWithName name: String, fromPeer peer: MCPeerID, at url: URL?, withError error: Error?) {}

    func advertiser(_ advertiser: MCNearbyServiceAdvertiser, didReceiveInvitationFromPeer peer: MCPeerID, withContext context: Data?,
                    invitationHandler: @escaping (Bool, MCSession?) -> Void) { invitationHandler(true, session) }
    func browser(_ browser: MCNearbyServiceBrowser, foundPeer peer: MCPeerID, withDiscoveryInfo info: [String: String]?) {
        // one of the two invites, or both invitations collide
        if name < peer.displayName { browser.invitePeer(peer, to: session, withContext: nil, timeout: 20) }
    }
    func browser(_ browser: MCNearbyServiceBrowser, lostPeer peer: MCPeerID) {}
}
#endif
