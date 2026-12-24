// «Standort teilen» with the iPhone locked (web: lib/useShareMyPosition). A page gets no position and
// sends nothing once it is in the background, so here the phone does both, with the station's session.
// It starts only by a tap in the open app («Beim Verwenden» is enough then), iOS shows its blue sign
// all the time, and it ends with «nicht mehr teilen», with the Einsatz or with the app.
import Capacitor
import CoreLocation

@objc(SharePosition)
class SharePosition: CAPPlugin, CAPBridgedPlugin, CLLocationManagerDelegate {
    let identifier = "SharePosition"
    let jsName = "SharePosition"
    let pluginMethods: [CAPPluginMethod] = ["start", "stop", "current"].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    /// What the web says once: where to report, as whom and how often.
    private struct Order {
        /// one tap on «teilen», for the account signed in then
        let id = UUID()
        var account: String
        var path: String, person: [String: Any], headers: [String: String]
        var every: TimeInterval, moved: Double, accuracy: Double
    }
    private var places: CLLocationManager?
    private var order: Order?
    /// the report on its way
    private var sending: Status?
    private var began = Date(), asked = Date.distantPast
    private var sent: CLLocation?, sentAt: Date?
    /// the last word, for the web when it is back in front
    private var word: [String: Any]?
    /// a forgotten one ends by itself, long after an Einsatz
    private static let longest: TimeInterval = 12 * 3600

    private static weak var current: SharePosition?
    /// Signed out, or the app leaves its station: nothing is reported any more.
    static func clear() { DispatchQueue.main.async { current?.end() } }

    override func load() {
        Self.current = self
        NotificationCenter.default.addObserver(self, selector: #selector(front), name: UIApplication.didBecomeActiveNotification, object: nil)
    }
    @objc private func front() { if let word { notifyListeners("position", data: word) } }

    /// `path` of the station, `person` as the station takes it, `headers`, `sendMs`, `minMoveM`, `maxAccuracyM`.
    @objc func start(_ call: CAPPluginCall) {
        guard let path = call.getString("path"), path.hasPrefix("/api/incidents/"), let person = call.getObject("person"), let account = KpProxy.shared.account else { return call.reject("No order") }
        let order = Order(account: account, path: path, person: person, headers: call.getObject("headers") as? [String: String] ?? [:],
                          every: (call.getDouble("sendMs") ?? 20_000) / 1000, moved: call.getDouble("minMoveM") ?? 25, accuracy: call.getDouble("maxAccuracyM") ?? 500)
        DispatchQueue.main.async {
            self.end()
            self.order = order
            self.began = Date()
            let places = CLLocationManager()
            self.places = places
            places.delegate = self
            places.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
            places.pausesLocationUpdatesAutomatically = false
            places.showsBackgroundLocationIndicator = true
            places.requestWhenInUseAuthorization()
            places.allowsBackgroundLocationUpdates = true
            places.startUpdatingLocation()
            call.resolve()
        }
    }
    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.end(); call.resolve() }
    }

    /// iOS can restart the page behind a locked screen; the sharing goes on and the page takes it up again.
    @objc func current(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(self.order.map { ["path": $0.path] } ?? [:]) }
    }

    private func end(_ state: String? = nil) {
        places?.stopUpdatingLocation()
        places?.delegate = nil
        places = nil
        order = nil
        sending?.cancel()
        sending = nil
        sent = nil
        sentAt = nil
        asked = .distantPast
        word = nil
        if let state { tell(state) }
    }
    private func tell(_ state: String) {
        var word: [String: Any] = ["state": state]
        if let sentAt { word["at"] = sentAt.timeIntervalSince1970 * 1000 }
        self.word = word
        if UIApplication.shared.applicationState == .active { notifyListeners("position", data: word) }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if [.denied, .restricted].contains(manager.authorizationStatus) { end("denied") }
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let order, let spot = locations.last, spot.timestamp.timeIntervalSinceNow > -10 else { return }
        if Date().timeIntervalSince(began) > Self.longest { return end("paused") }
        // a dot with a circle of hundreds of metres is no place (web: maxAccuracyM)
        guard spot.horizontalAccuracy >= 0, spot.horizontalAccuracy <= order.accuracy else { return tell("imprecise") }
        let moved = sent.map { spot.distance(from: $0) } ?? .infinity
        guard Date().timeIntervalSince(sentAt ?? .distantPast) >= order.every || moved >= order.moved else { return }
        // one report at a time; an answer that hangs holds the next one up for a while only
        guard Date().timeIntervalSince(asked) > order.every else { return }
        asked = Date()
        Task { @MainActor in await self.report(spot, order) }
    }

    @MainActor private func report(_ spot: CLLocation, _ order: Order) async {
        let at = Date()
        var said = order.person
        said["lat"] = spot.coordinate.latitude
        said["lng"] = spot.coordinate.longitude
        said["accuracy_m"] = spot.horizontalAccuracy
        said["ts"] = ISO8601DateFormatter().string(from: at)
        guard let body = try? JSONSerialization.data(withJSONObject: said) else { return }
        var status = await post(order.path, order, body)
        // the page renews the session as it goes; nobody does while the iPhone is locked
        if status == 401, self.order?.id == order.id, await post("/api/auth/refresh", order, nil) == 200, self.order?.id == order.id {
            status = await post(order.path, order, body)
        }
        // ended meanwhile, or started again
        guard self.order?.id == order.id else { return }
        sending = nil
        switch status {
        case 200..<300:
            asked = .distantPast
            sent = spot
            sentAt = at
            tell("on")
        case 409: end("taken")
        // signed out, or the Einsatz is over
        case 401, 403, 404, 410: end("failing")
        default: if sentAt == nil { tell("failing") }
        }
    }

    /// The station's status, 0 = no answer. Only as the account that shares.
    @MainActor private func post(_ path: String, _ order: Order, _ body: Data?) async -> Int {
        await withCheckedContinuation { answer in
            var request = KpRequest(method: "POST", path: path, headers: order.headers.merging(["Content-Type": "application/json"]) { $1 }, body: body)
            request.account = order.account
            let status = Status { answer.resume(returning: $0) }
            status.job = KpProxy.shared.start(request, status)
            // a renewal belongs to the session, not to the report: it is never broken off
            if body != nil { sending = status }
        }
    }
    private final class Status: KpSink {
        var job: KpProxy.Job?
        private var status = 0
        private var done: ((Int) -> Void)?
        init(_ done: @escaping (Int) -> Void) { self.done = done }
        func head(_ status: Int, _ headers: [String: String]) { self.status = status }
        func body(_ data: Data) {}
        func end() { done?(status); done = nil }
        func fail(_ error: Error) { done?(0); done = nil }
        func cancel() {
            job?.cancel()
            KpProxy.shared.queue.async { self.fail(URLError(.cancelled)) }
        }
    }
}
