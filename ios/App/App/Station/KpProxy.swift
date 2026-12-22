// The app's own page talks to «/api/…» as in the browser. This proxy answers those requests:
// it asks the chosen station over HTTPS and keeps the copies that work without network.
//
// Login. The page's address is capacitor://localhost, so the station's cookies cannot live in the
// web view. They stay here, in the app's own cookie storage:
//   · the page never sees one – `Set-Cookie` is taken off every answer, `Cookie` off every request;
//   · only «/api/…» of the ONE chosen station gets them, over HTTPS, and no redirect is followed;
//   · `Origin`, `Referer` and `Sec-Fetch-*` are left out. The station's origin gate (app/main.py ·
//     enforce_request_origin) then treats the app like its other clients that are no browser. The
//     gate itself and the cookies stay as they are: nothing changes for a browser.
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// One request of the page. `path` is everything after the host, as asked.
struct KpRequest {
    var method: String
    var path: String
    var headers: [String: String]
    var body: Data?
    /// the page asked past every cache (`fetch` with no-store, no-cache or reload)
    var fresh = false

    func header(_ name: String) -> String? { headers.first { $0.key.caseInsensitiveCompare(name) == .orderedSame }?.value }
}

/// Where an answer goes: `head`, any number of `body`, then `end` – or `fail`. On the proxy's queue.
protocol KpSink: AnyObject {
    func head(_ status: Int, _ headers: [String: String])
    func body(_ data: Data)
    func end()
    func fail(_ error: Error)
}

final class KpProxy: NSObject, @unchecked Sendable {
    /// Who the page says is signed in; it decides which copies may be used and kept.
    private enum Who: Equatable { case account(id: String, media: Bool), link, nobody }

    /// One page request on its way. The page may drop it at any time.
    final class Job {
        fileprivate weak var proxy: KpProxy?
        fileprivate var sink: KpSink?
        fileprivate var task: URLSessionTask?
        fileprivate var begun = false
        /// the page's last words («keepalive»): sent even when the page is gone
        fileprivate var finishes = false
        func cancel() { proxy?.queue.async { self.sink = nil; if !self.finishes { self.task?.cancel() } } }
    }

    /// One request to a server, for a page request or to renew a copy.
    private struct Call {
        var job: Job?
        var request: URLRequest
        var keep: (cache: KpCache, url: String)?
        var retries: [Double]
        var epoch: Int
        var kept = Data()
        var headers: [String: String] = [:]
        var again: Double?
        var failed: ((Error) -> Void)?
        var done: (() -> Void)?
    }

    let queue = DispatchQueue(label: "ch.kpfront.station")
    private let store: KpStore
    private let plainHTTP: Bool
    private var station: URL?
    private var who: Who?
    private var waiting: [() -> Void] = []
    private var calls: [Int: Call] = [:]
    private var renewing: Set<String> = []
    /// Goes up when the copies are dropped: an answer asked for before that is not kept after it.
    private var epoch = 0
    private lazy var session: URLSession = {
        let setup = URLSessionConfiguration.default
        setup.httpCookieAcceptPolicy = .always
        setup.httpShouldSetCookies = true
        // The page has its own time limits; this one only ends what nobody waits for.
        setup.timeoutIntervalForRequest = 300
        setup.httpMaximumConnectionsPerHost = 8
        let calls = OperationQueue()
        calls.underlyingQueue = queue
        calls.maxConcurrentOperationCount = 1
        return URLSession(configuration: setup, delegate: self, delegateQueue: calls)
    }()

    /// `plainHTTP` is for the tests on this machine; the app only takes HTTPS stations.
    init(folder: URL, plainHTTP: Bool = false) throws {
        store = try KpStore(file: folder.appendingPathComponent("station.sqlite"))
        self.plainHTTP = plainHTTP
        super.init()
        station = store.fact("station").flatMap { address($0) }
    }

    /// The chosen station, e.g. for a file download beside the page (PlanFolder).
    var address: URL? { queue.sync { station } }

    func start(_ request: KpRequest, _ sink: KpSink) -> Job {
        let job = Job()
        job.proxy = self
        job.sink = sink
        job.finishes = request.header("X-Kp-Finish") != nil
        queue.async { self.route(request, job) }
        return job
    }

    // MARK: Routes

    private func route(_ request: KpRequest, _ job: Job) {
        if request.path.hasPrefix("/__kp/t/") { mapTile(request, job) }
        else if request.path.hasPrefix("/__kp/") { control(request, job) }
        else if request.path.hasPrefix("/api/") { station(request, job) }
        else { answer(job, 404) }
    }

    private func station(_ request: KpRequest, _ job: Job) {
        guard let station, let url = URL(string: station.absoluteString + request.path), url.host == station.host, url.port == station.port else {
            return answer(job, 503, ["detail": "Keine Station gewählt"])
        }
        var out = URLRequest(url: url)
        out.httpMethod = request.method
        out.httpBody = request.body
        for (name, value) in request.headers where Self.passes(name) { out.setValue(value, forHTTPHeaderField: name) }
        let link = request.header("X-Incident-Link") == "use"
        let rule = request.method == "GET" ? KpRules.rule(for: request.path, ranged: request.header("Range") != nil) : .network(keep: false)
        let retries = request.method == "GET" ? KpRules.retries(for: request.path) : []

        func network(_ keep: KpCache?, fresh: Bool, failed: ((Error) -> Void)? = nil, for asker: Job? = job, done: (() -> Void)? = nil) {
            out.cachePolicy = fresh ? .reloadIgnoringLocalCacheData : .useProtocolCachePolicy
            send(Call(job: asker, request: out, keep: keep.map { ($0, request.path) }, retries: retries, epoch: epoch, failed: failed, done: done))
        }

        switch rule {
        case .network(let keep): network(nil, fresh: !keep || request.fresh)
        case .copyFirst(let cache):
            allowed(cache, link, job) { ok in
                guard ok else { return network(nil, fresh: true) }
                let copy = self.store.entry(cache.name, request.path)
                if let copy, !self.old(copy, cache) { return self.answer(job, copy) }
                network(cache, fresh: true) { error in
                    if let copy { self.answer(job, copy) } else { self.fail(job, error) }
                }
            }
        case .copyThenFresh(let cache):
            allowed(cache, link, job) { ok in
                guard ok else { return network(nil, fresh: true) }
                guard let copy = self.store.entry(cache.name, request.path) else { return network(cache, fresh: false) }
                if self.old(copy, cache) {
                    return network(cache, fresh: false) { _ in self.answer(job, copy) }
                }
                self.answer(job, copy)
                guard self.renewing.insert(request.path).inserted else { return }
                network(cache, fresh: false, failed: { _ in }, for: nil) { self.renewing.remove(request.path) }
            }
        case .networkFirst(let cache, let wait):
            allowed(cache, link, job) { ok in
                guard ok else { return network(nil, fresh: true) }
                let copy = self.store.entry(cache.name, request.path)
                network(cache, fresh: true) { error in
                    if let copy { self.answer(job, copy) } else { self.fail(job, error) }
                }
                guard let copy else { return }
                self.queue.asyncAfter(deadline: .now() + wait) {
                    // the late answer still renews the copy
                    if !job.begun { self.answer(job, copy) }
                }
            }
        }
    }

    /// «/__kp/t/<host>/<path>»: a tile of the map, from the device or its map server. `X-Kp-Tile`
    /// is what the page's fetch asked for: `keep` takes a tile of the station's area over into the
    /// Einsatz, `only` just loads it (the area download stores it itself).
    private func mapTile(_ request: KpRequest, _ job: Job) {
        let address = String(request.path.dropFirst("/__kp/t/".count))
        guard request.method == "GET", let url = URL(string: "https://" + address), let host = url.host, KpRules.isMapHost(host), url.port == nil, url.user == nil else {
            return answer(job, 404)
        }
        let key = "https://" + address, cache = KpRules.mapTiles, wish = request.header("X-Kp-Tile")
        var out = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        out.httpShouldHandleCookies = false
        // the map servers see what the browser shows them: which site asks (CARTO's key belongs to
        // the station's address) and that it is a web view
        if let station { out.setValue(station.absoluteString + "/", forHTTPHeaderField: "Referer") }
        if let agent = request.header("User-Agent") { out.setValue(agent, forHTTPHeaderField: "User-Agent") }
        if wish == "only" { return send(Call(job: job, request: out, keep: nil, retries: [], epoch: epoch)) }
        var copy = store.entry(cache.name, key)
        if copy == nil, let area = store.entry(KpRules.stationTiles, key) {
            copy = area
            if wish == "keep", store.put(cache.name, key, area) { store.remove(KpRules.stationTiles, [key]) }
        }
        if let copy, !old(copy, cache) { return answer(job, copy) }
        send(Call(job: job, request: out, keep: (cache, key), retries: [], epoch: epoch, failed: { error in
            if let copy { self.answer(job, copy) } else { self.fail(job, error) }
        }))
    }

    // MARK: What the page asks the app itself («/__kp/…»)

    private func control(_ request: KpRequest, _ job: Job) {
        let parts = URLComponents(string: request.path)
        func value(_ name: String) -> String? { parts?.queryItems?.first { $0.name == name }?.value }
        let sent = request.body.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any] ?? [:]
        let cache = value("cache")
        switch (request.method, parts?.path ?? "") {
        case ("GET", "/__kp/station"):
            answer(job, 200, Self.json(url: station?.absoluteString, name: store.fact("name")))
        case ("POST", "/__kp/station"):
            choose(sent["url"] as? String ?? "", take: sent["take"] as? Bool ?? false, job)
        case ("DELETE", "/__kp/station"):
            forget()
            answer(job, 200, [:])
        case ("POST", "/__kp/session"):
            signedIn(sent)
            answer(job, 200, [:])
        case ("GET", "/__kp/caches"):
            answer(job, 200, store.names())
        case ("GET", "/__kp/keys"):
            answer(job, 200, store.urls(cache ?? ""))
        case ("GET", "/__kp/entry"):
            guard let url = value("url"), let name = cache ?? store.holders(url).first, readable(name), let copy = store.entry(name, url) else { return answer(job, 404) }
            answer(job, copy)
        case ("PUT", "/__kp/entry"):
            // the page only stores the map tiles of the station's area
            guard cache == KpRules.stationTiles, let url = value("url"), url.hasPrefix("https://"), let body = request.body else { return answer(job, 400) }
            let at = value("at").flatMap(Double.init).map { $0 / 1000 } ?? Date().timeIntervalSince1970
            // a tile an Einsatz has taken over stays its own
            let owner = store.entry(KpRules.mapTiles.name, url) == nil ? KpRules.stationTiles : KpRules.mapTiles.name
            answer(job, store.put(owner, url, KpEntry(at: at, headers: ["Content-Type": request.header("Content-Type") ?? "application/octet-stream"], body: body)) ? 200 : 507)
        case ("POST", "/__kp/remove"):
            let name = cache ?? ""
            let gone = (sent["urls"] as? [String]).map { store.remove(name, $0) }
                ?? (sent["oldest"] as? Int).map { store.removeOldest(name, $0) } ?? store.drop(name)
            answer(job, 200, ["removed": gone])
        default: answer(job, 404)
        }
    }

    /// Asks whether a KP Front answers there, without cookies; `take` makes it the app's station.
    /// The public demo sleeps between visits and needs up to half a minute to wake.
    private func choose(_ text: String, take: Bool, _ job: Job) {
        guard let url = address(text) else { return answer(job, 400, ["reason": "address"]) }
        guard let probe = URL(string: url.absoluteString + "/api/config") else { return answer(job, 400, ["reason": "address"]) }
        var ask = URLRequest(url: probe, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45)
        ask.httpShouldHandleCookies = false
        let collector = Collector { status, body in
            self.queue.async {
                guard let status else { return self.answer(job, 200, ["ok": false, "reason": "unreachable"]) }
                let config = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
                guard status == 200, let config, let identity = config["identity"] as? [String: Any] else {
                    return self.answer(job, 200, ["ok": false, "reason": "other"])
                }
                let name = identity["appName"] as? String ?? identity["shortName"] as? String
                if take {
                    if self.station != url { self.forget() }
                    self.station = url
                    self.store.setFact("station", url.absoluteString)
                    self.store.setFact("name", name)
                }
                self.answer(job, 200, Self.json(url: url.absoluteString, name: name, ok: true))
            }
        }
        let asking = Job()
        asking.sink = collector
        send(Call(job: asking, request: ask, keep: nil, retries: [], epoch: epoch))
    }

    private static func json(url: String?, name: String?, ok: Bool? = nil) -> [String: Any] {
        var out: [String: Any] = ["url": NSNull(), "name": NSNull()]
        if let url { out["url"] = url }
        if let name { out["name"] = name }
        if let ok { out["ok"] = ok }
        return out
    }

    /// An origin only, HTTPS only: no path, no user, no query.
    private func address(_ text: String) -> URL? {
        var parts = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines))
        parts?.path = ""
        guard let parts, let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.scheme == "https" || (plainHTTP && parts.scheme == "http") else { return nil }
        return parts.url
    }

    /// Leave the station: its session and every copy go. The page clears its own data.
    private func forget() {
        epoch += 1
        for call in calls.values where call.keep != nil { call.job?.task?.cancel() }
        station = nil
        who = nil
        store.dropAll()
        session.configuration.urlCache?.removeAllCachedResponses()
        let jar = session.configuration.httpCookieStorage
        jar?.cookies?.forEach { jar?.deleteCookie($0) }
    }

    // MARK: Who may use a copy (public/sw-media-cache.js has the browser's half)

    private func signedIn(_ said: [String: Any]) {
        switch said["kind"] as? String {
        case "user":
            let id = said["userId"] as? String ?? "", role = said["role"] as? String
            who = .account(id: id, media: role == "editor" || role == "el")
            let owner = who == .account(id: id, media: true) ? id : "restricted/" + id
            if store.fact("owner") != owner {
                store.drop("incident-media")
                store.drop("tafel-pages")
                store.setFact("owner", owner)
            }
        case "link": who = .link
        default:
            who = .nobody
            epoch += 1
            KpRules.onSignOut.forEach { store.drop($0) }
            store.setFact("owner", nil)
            session.configuration.urlCache?.removeAllCachedResponses()
        }
        let held = waiting
        waiting = []
        held.forEach { $0() }
    }

    /// The page says who it is right after its start; a request from before that waits up to a second.
    private func allowed(_ cache: KpCache, _ link: Bool, _ job: Job, _ then: @escaping (Bool) -> Void) {
        if cache.access == .anyone { return then(true) }
        if link { return then(false) }
        guard who == nil else { return then(may(cache.access)) }
        var asked = false
        let go = { if !asked { asked = true; then(self.may(cache.access)) } }
        waiting.append(go)
        queue.asyncAfter(deadline: .now() + 1, execute: go)
    }

    private func may(_ access: KpCache.Access) -> Bool {
        guard case .account(_, let media)? = who else { return false }
        return access == .account || media
    }

    private func readable(_ cache: String) -> Bool {
        if cache == KpRules.mapTiles.name || cache == KpRules.stationTiles { return true }
        return may(["incident-media", "tafel-pages"].contains(cache) ? .media : .account)
    }

    private func old(_ copy: KpEntry, _ cache: KpCache) -> Bool {
        cache.maxAge.map { Date().timeIntervalSince1970 - copy.at > $0 } ?? false
    }

    // MARK: Answers

    private func answer(_ job: Job, _ copy: KpEntry) {
        guard !job.begun, let sink = job.sink else { return }
        job.begun = true
        var headers = copy.headers
        headers["Content-Length"] = String(copy.body.count)
        headers["X-Kp-At"] = String(Int(copy.at * 1000))
        sink.head(200, headers)
        if !copy.body.isEmpty { sink.body(copy.body) }
        sink.end()
        job.sink = nil
    }

    private func answer(_ job: Job, _ status: Int, _ json: Any? = nil) {
        guard !job.begun, let sink = job.sink else { return }
        job.begun = true
        let body = json.flatMap { try? JSONSerialization.data(withJSONObject: $0) } ?? Data()
        sink.head(status, ["Content-Type": "application/json", "Cache-Control": "no-store", "Content-Length": String(body.count)])
        if !body.isEmpty { sink.body(body) }
        sink.end()
        job.sink = nil
    }

    private func fail(_ job: Job?, _ error: Error) {
        guard let job, let sink = job.sink else { return }
        job.sink = nil
        sink.fail(error)
    }

    // MARK: The network

    private func send(_ call: Call) {
        if let job = call.job, job.sink == nil, !job.finishes, call.keep == nil { return }
        let task = session.dataTask(with: call.request)
        call.job?.task = task
        calls[task.taskIdentifier] = call
        task.resume()
    }

    /// Request headers that stay in the app: cookies and what tells the page's own address.
    private static func passes(_ name: String) -> Bool {
        let n = name.lowercased()
        return !["cookie", "origin", "referer", "host", "accept-encoding", "content-length", "connection"].contains(n)
            && !n.hasPrefix("sec-") && !n.hasPrefix("x-kp-") && !n.hasPrefix("access-control-")
    }

    /// Answer headers for the page. The body is already unpacked here, so its packed length goes too.
    private static func pageHeaders(_ response: HTTPURLResponse) -> [String: String] {
        var out: [String: String] = [:]
        for (name, value) in response.allHeaderFields { out[String(describing: name)] = String(describing: value) }
        let packed = out.keys.contains { $0.lowercased() == "content-encoding" }
        return out.filter { name, _ in
            let n = name.lowercased()
            return !["set-cookie", "set-cookie2", "content-encoding", "transfer-encoding", "connection", "keep-alive", "strict-transport-security"].contains(n)
                && !(packed && n == "content-length")
        }
    }

    /// Reads a small answer of the station for the app itself.
    private final class Collector: KpSink {
        private var status: Int?, data = Data()
        private var done: ((Int?, Data) -> Void)?
        init(_ done: @escaping (Int?, Data) -> Void) { self.done = done }
        func head(_ status: Int, _ headers: [String: String]) { self.status = status }
        func body(_ data: Data) { if self.data.count < 4_000_000 { self.data.append(data) } }
        func end() { done?(status, data); done = nil }
        func fail(_ error: Error) { done?(nil, Data()); done = nil }
    }
}

extension KpProxy: URLSessionDataDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard var call = calls[dataTask.taskIdentifier], let http = response as? HTTPURLResponse else { return completionHandler(.cancel) }
        if http.statusCode == 503, let pause = call.retries.first {
            call.again = pause
            calls[dataTask.taskIdentifier] = call
            return completionHandler(.allow)
        }
        if http.statusCode != 200 { call.keep = nil }
        call.headers = Self.pageHeaders(http)
        calls[dataTask.taskIdentifier] = call
        if let job = call.job, let sink = job.sink, !job.begun {
            job.begun = true
            sink.head(http.statusCode, call.headers)
        } else if call.job != nil {
            // answered from the copy meanwhile: this answer only renews it
            calls[dataTask.taskIdentifier]?.job = nil
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let call = calls[dataTask.taskIdentifier], call.again == nil else { return }
        if call.keep != nil { calls[dataTask.taskIdentifier]?.kept.append(data) }
        call.job?.sink?.body(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard var call = calls.removeValue(forKey: task.taskIdentifier) else { return }
        if let pause = call.again, error == nil {
            call.again = nil
            call.retries.removeFirst()
            let next = call
            queue.asyncAfter(deadline: .now() + pause) { self.send(next) }
            return
        }
        defer { call.done?() }
        if let error {
            if let job = call.job, job.begun { fail(job, error) }
            else if let failed = call.failed { failed(error) }
            else { fail(call.job, error) }
            return
        }
        if let (cache, url) = call.keep, call.epoch == epoch {
            var headers = call.headers
            // the station's clock at that moment is no clock later (lib/serverClock)
            headers = headers.filter { !["x-server-time", "date", "age"].contains($0.key.lowercased()) }
            store.put(cache.name, url, KpEntry(at: Date().timeIntervalSince1970, headers: headers, body: call.kept))
            let extra = store.count(cache.name) - cache.max
            if extra > 0 { store.removeOldest(cache.name, extra) }
        }
        call.job?.sink?.end()
        call.job?.sink = nil
    }
}
