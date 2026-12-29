// The app's own page talks to «/api/…» as in the browser. This proxy answers those requests:
// it asks the chosen station over HTTPS and keeps the copies that work without network.
//
// Login. The page's address is capacitor://localhost, so the station's cookies cannot live in the
// web view. They stay here, in a store of the proxy's own (KpSession), out of reach of the system's
// shared cookies and of every plugin:
//   · the page never sees one – `Set-Cookie` is taken off every answer, `Cookie` off every request;
//   · only «/api/…» of the ONE chosen station gets them, over HTTPS, and no redirect is followed;
//   · `Origin`, `Referer` and `Sec-Fetch-*` are left out. The station's origin gate (app/main.py ·
//     enforce_request_origin) then treats the app like its other clients that are no browser. The
//     gate itself and the cookies stay as they are: nothing changes for a browser;
//   · who is signed in is read from the station's own answers. The page can end a session, never
//     claim one;
//   · a session, and with it everything asked under it, is one «visit». After a sign-out, another
//     account or another station, an answer that is still on its way sets no cookie, keeps no copy
//     and does not reach the page;
//   · sign-in, renewal and sign-out go one after the other, and the cookies of such an answer are
//     taken together with the account it names, or not at all. No other answer brings a session.
//     A sign-out counts at once and reaches the station also when the page no longer waits for it;
//   · a member of the crew has a session of their own (cookie «crew_session», backend/app/crew/auth.py)
//     beside the account's. Neither ends the other. Only answers of «/api/crew/…» bring or renew it, and
//     none of them does once it was ended. `onCrew` hands it to the phone's own calls (App/CrewPhone).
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
    /// only while this account is signed in (what the phone sends without the page)
    var account: String?
    /// only in this visit (an upload whose bytes were read beside the page)
    var visit: Int?
    /// seconds without a sign of the station until it counts as no answer
    var limit: TimeInterval?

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
        /// pauses before it is asked again, while the answer is one of `busy`
        var retries: [Double]
        var busy: Set<Int> = [503]
        /// the visit it was asked in
        var visit: Int
        /// its answer is for the one who asked: nobody gets it once the visit is over
        var personal = false
        /// the member's visit it was asked in; nil = not a call of the crew's part
        var crew: Int?
        /// an answer of «/api/auth/…» says who is signed in: held back until it is taken as a whole
        var identity = false
        var said: HTTPURLResponse?
        var task: URLSessionTask?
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
    private var signedIn: KpSession {
        didSet {
            store.setFact("session", signedIn.text)
            if oldValue.user?.id != signedIn.user?.id { onAccount(signedIn.user?.id) }
        }
    }
    /// Sign-in, renewal and sign-out: one on its way, the others wait. `left` is the session a sign-out
    /// ends; the app has forgotten it by then.
    private struct Turn { var request: KpRequest, job: Job, out: URLRequest, left: KpSession? }
    private var signing = false
    private var turns: [Turn] = []
    private var calls: [Int: Call] = [:]
    private var renewing: Set<String> = []
    private var visit = 0
    /// The member's sign-in, by number: counts on when a session begins or ends. ⚠️ An answer to what was asked under
    /// an earlier one changes nothing and reaches nobody.
    private var crewVisit = 0
    /// What else on the phone belongs to the station and goes with it (alarms, shared files).
    var onLeave: () -> Void = {}
    /// Another account is signed in, or none: what else on the phone belongs to the one before.
    var onAccount: (String?) -> Void = { _ in }
    /// A member of the crew signed in or out on this phone. On the proxy's queue.
    var onCrew: () -> Void = {}
    /// The member's session, for the phone's own calls to «/api/crew/…».
    var crew: CrewPass? { queue.sync { pass } }
    private var pass: CrewPass? {
        guard let station, let crumb = member, (crumb.until ?? .infinity) > Date().timeIntervalSince1970 else { return nil }
        return CrewPass(station: station.absoluteString, cookie: crumb.value)
    }

    /// Where the member's session stays: the keychain, in the tests a variable. Never in the store's file.
    struct Vault { var read: () -> Data?, write: (Data?) -> Void }
    private struct Member: Codable { var station: String, crumb: KpSession.Crumb }
    private let vault: Vault
    /// Read each time: before the first unlock of the phone the keychain gives nothing, and later it does.
    private var member: KpSession.Crumb? {
        get { vault.read().flatMap { try? JSONDecoder().decode(Member.self, from: $0) }.flatMap { $0.station == station?.absoluteString ? $0.crumb : nil } }
        set {
            let before = member?.value
            vault.write(newValue.flatMap { crumb in station.flatMap { try? JSONEncoder().encode(Member(station: $0.absoluteString, crumb: crumb)) } })
            if before != newValue?.value { onCrew() }
        }
    }
    /// The account signed in.
    var account: String? { queue.sync { signedIn.user?.id } }
    private lazy var session: URLSession = {
        let setup = URLSessionConfiguration.default
        setup.httpCookieStorage = nil
        setup.httpCookieAcceptPolicy = .never
        setup.httpShouldSetCookies = false
        // The page has its own time limits; this one only ends what nobody waits for.
        setup.timeoutIntervalForRequest = 300
        setup.httpMaximumConnectionsPerHost = 8
        let calls = OperationQueue()
        calls.underlyingQueue = queue
        calls.maxConcurrentOperationCount = 1
        return URLSession(configuration: setup, delegate: self, delegateQueue: calls)
    }()

    /// `plainHTTP` is for the tests on this machine; the app only takes HTTPS stations.
    init(folder: URL, vault: Vault, plainHTTP: Bool = false) throws {
        store = try KpStore(file: folder.appendingPathComponent("station.sqlite"))
        self.plainHTTP = plainHTTP
        self.vault = vault
        signedIn = KpSession(store.fact("session"))
        super.init()
        station = store.fact("station").flatMap { address($0) }
    }

    /// A request to the station with the session, for a file that is loaded beside the page (PlanFolder).
    /// Its file may only be used while `current` still knows the visit. None once nobody is signed in:
    /// the station would refuse every plan that is left.
    func request(_ path: String) -> (request: URLRequest, visit: Int)? {
        queue.sync { signedIn.user == nil ? nil : stationRequest(path).map { ($0, visit) } }
    }
    func current(_ asked: Int) -> Bool { queue.sync { asked == visit } }
    var chosen: Bool { queue.sync { station != nil } }
    /// The visit that runs now.
    var now: Int { queue.sync { visit } }

    func start(_ request: KpRequest, _ sink: KpSink) -> Job {
        let job = Job()
        job.proxy = self
        job.sink = sink
        job.finishes = request.header("X-Kp-Finish") != nil || KpRules.plain(request.path) == KpRules.signOut || KpRules.endsCrew(request.method, request.path)
        queue.async { self.route(request, job) }
        return job
    }

    // MARK: Routes

    private func route(_ request: KpRequest, _ job: Job) {
        if let account = request.account, account != signedIn.user?.id { return fail(job, URLError(.cancelled)) }
        if let asked = request.visit, asked != visit { return fail(job, URLError(.cancelled)) }
        if request.path.hasPrefix("/__kp/t/") { mapTile(request, job) }
        else if request.path.hasPrefix("/__kp/") { control(request, job) }
        else if request.path.hasPrefix("/api/") { station(request, job) }
        else { answer(job, 404) }
    }

    private func stationRequest(_ path: String) -> URLRequest? {
        guard KpRules.isStationPath(path), let station, let url = URL(string: station.absoluteString + path), url.host == station.host, url.port == station.port else { return nil }
        var out = URLRequest(url: url)
        out.httpShouldHandleCookies = false
        // ⚠️ the member's session goes to the crew's part and nowhere else
        let cookies = [signedIn.header(for: url.path), KpRules.isCrew(path) ? pass.map { "\(CrewCall.cookie)=\($0.cookie)" } : nil].compactMap { $0 }
        out.setValue(cookies.isEmpty ? nil : cookies.joined(separator: "; "), forHTTPHeaderField: "Cookie")
        return out
    }

    private func station(_ request: KpRequest, _ job: Job) {
        guard station != nil else { return answer(job, 503, ["detail": "Keine Station gewählt"]) }
        guard var out = stationRequest(request.path) else { return answer(job, 404) }
        out.httpMethod = request.method
        out.httpBody = request.body
        for (name, value) in request.headers where Self.passes(name) { out.setValue(value, forHTTPHeaderField: name) }
        if let limit = request.limit { out.timeoutInterval = limit }
        if KpRules.signs(request.method, request.path) { return sign(request, job, out) }
        let crew = KpRules.isCrew(request.path)
        // over at once, whatever the station answers; `out` still carries the session it ends
        if KpRules.endsCrew(request.method, request.path) { endCrew() }
        let link = request.header("X-Incident-Link") == "use"
        let rule = request.method == "GET" ? KpRules.rule(for: request.path, ranged: request.header("Range") != nil) : .network(keep: false)
        // the guest of an Einsatz link is nobody's account
        let identity = KpRules.saysWho(request.method, request.path) && !link
        let retries = request.method == "GET" ? KpRules.retries(for: request.path) : []

        func network(_ keep: KpCache?, fresh: Bool, failed: ((Error) -> Void)? = nil, for asker: Job? = job, done: (() -> Void)? = nil) {
            out.cachePolicy = fresh ? .reloadIgnoringLocalCacheData : .useProtocolCachePolicy
            send(Call(job: asker, request: out, keep: keep.map { ($0, request.path) }, retries: retries, visit: visit, personal: !KpRules.isForAll(request.path), crew: crew ? crewVisit : nil, identity: identity, failed: failed, done: done))
        }

        switch rule {
        // a link's guest never gets the account's answer out of the HTTP cache: the station decides
        case .network(let keep): network(nil, fresh: !keep || request.fresh || link)
        case .copyFirst(let cache):
            guard may(cache.access, link) else { return network(nil, fresh: true) }
            let copy = store.entry(cache.name, request.path)
            if let copy, !old(copy, cache) { return answer(job, copy) }
            network(cache, fresh: true) { error in
                if let copy { self.answer(job, copy) } else { self.fail(job, error) }
            }
        case .copyThenFresh(let cache):
            guard may(cache.access, link) else { return network(nil, fresh: true) }
            guard let copy = store.entry(cache.name, request.path) else { return network(cache, fresh: false) }
            if old(copy, cache) {
                return network(cache, fresh: false) { _ in self.answer(job, copy) }
            }
            answer(job, copy)
            guard renewing.insert(request.path).inserted else { return }
            network(cache, fresh: false, failed: { _ in }, for: nil) { self.renewing.remove(request.path) }
        case .networkFirst(let cache, let wait):
            guard may(cache.access, link) else { return network(nil, fresh: true) }
            let copy = store.entry(cache.name, request.path)
            network(cache, fresh: true) { error in
                if let copy { self.answer(job, copy) } else { self.fail(job, error) }
            }
            guard let copy else { return }
            queue.asyncAfter(deadline: .now() + wait) {
                // the late answer still renews the copy
                if !job.begun { self.answer(job, copy) }
            }
        }
    }

    private func sign(_ request: KpRequest, _ job: Job, _ out: URLRequest) {
        let ends = KpRules.plain(request.path) == KpRules.signOut
        turns.append(Turn(request: request, job: job, out: out, left: ends ? signedIn : nil))
        // over at once, whatever the station answers and whenever it is this one's turn
        if ends { signOut() }
        nextTurn()
    }

    private func nextTurn() {
        while !signing, !turns.isEmpty {
            var turn = turns.removeFirst()
            let account = turn.request.account, says = turn.left == nil
            guard turn.job.sink != nil || turn.job.finishes, account == nil || account == signedIn.user?.id else { fail(turn.job, URLError(.cancelled)); continue }
            signing = true
            turn.out.timeoutInterval = 30
            turn.out.cachePolicy = .reloadIgnoringLocalCacheData
            turn.out.setValue((turn.left ?? signedIn).header(for: turn.out.url?.path ?? ""), forHTTPHeaderField: "Cookie")
            send(Call(job: turn.job, request: turn.out, retries: [], visit: visit, personal: says, identity: says, done: {
                self.signing = false
                self.nextTurn()
            }))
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
        // the map servers see that KP Front asks. Only CARTO also sees the station's address: its key
        // belongs to that address
        if let station, host.hasSuffix(".cartocdn.com") { out.setValue(station.absoluteString + "/", forHTTPHeaderField: "Referer") }
        if let agent = request.header("User-Agent") { out.setValue(agent + " KPFront", forHTTPHeaderField: "User-Agent") }
        if wish == "only" { return send(Call(job: job, request: out, keep: nil, retries: [], visit: visit)) }
        var copy = store.entry(cache.name, key)
        if copy == nil, let area = store.entry(KpRules.stationTiles, key) {
            copy = area
            if wish == "keep", store.put(cache.name, key, area) { store.remove(KpRules.stationTiles, [key]) }
        }
        if let copy, !old(copy, cache) { return answer(job, copy) }
        send(Call(job: job, request: out, keep: (cache, key), retries: [], visit: visit, failed: { error in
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
            answer(job, forget() ? 200 : 500, [:])
        case ("POST", "/__kp/session"):
            if sent["kind"] as? String == "logged-out" { signOut() }
            answer(job, 200, [:])
        case ("GET", "/__kp/caches"):
            answer(job, 200, store.names().filter(readable))
        case ("GET", "/__kp/keys"):
            answer(job, 200, cache.map { readable($0) ? store.urls($0) : [] } ?? [])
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
    /// The public demo sleeps between visits. While a server wakes, it answers with an error of its
    /// own (the demo: 500, until its database is up) or of its gateway: asked again for 45 seconds.
    /// Only without a station (or after `forget`): the page cannot ask another server beside it.
    private func choose(_ text: String, take: Bool, _ job: Job) {
        guard let url = address(text) else { return answer(job, 400, ["reason": "address"]) }
        guard let probe = URL(string: url.absoluteString + "/api/config"), station == nil else { return answer(job, 400, ["reason": "address"]) }
        let asked = visit
        var ask = URLRequest(url: probe, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45)
        ask.httpShouldHandleCookies = false
        let collector = Collector { status, body in
            self.queue.async {
                // the page is gone, or it chose otherwise meanwhile
                guard asked == self.visit, job.sink != nil, self.station == nil else { return self.fail(job, URLError(.cancelled)) }
                guard let status, !Self.serverErrors.contains(status) else { return self.answer(job, 200, ["ok": false, "reason": "unreachable"]) }
                let config = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
                guard status == 200, let config, let identity = config["identity"] as? [String: Any] else {
                    return self.answer(job, 200, ["ok": false, "reason": "other"])
                }
                let name = identity["appName"] as? String ?? identity["shortName"] as? String
                if take {
                    // another question of the door that still waits is not asked again
                    self.visit += 1
                    // the keychain outlives a deleted app
                    self.vault.write(nil)
                    self.station = url
                    self.store.setFact("station", url.absoluteString)
                    self.store.setFact("name", name)
                }
                self.answer(job, 200, Self.json(url: url.absoluteString, name: name, ok: true))
            }
        }
        let asking = Job()
        asking.sink = collector
        send(Call(job: asking, request: ask, keep: nil, retries: Array(repeating: 3, count: 15), busy: Self.serverErrors, visit: visit))
    }
    private static let serverErrors = Set(500...599)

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

    /// Leave the station: its session, every copy and whatever is still on its way. The page clears
    /// its own data. False when a copy could not be deleted.
    private func forget() -> Bool {
        visit += 1
        crewVisit += 1
        let open = calls.values
        calls = [:]
        for call in open {
            call.task?.cancel()
            fail(call.job, URLError(.cancelled))
        }
        renewing = []
        signing = false
        turns.forEach { fail($0.job, URLError(.cancelled)) }
        turns = []
        guard store.dropAll() else { return false }
        member = nil
        station = nil
        signedIn = KpSession()
        dropHTTPCache()
        onLeave()
        return true
    }

    // MARK: Who is signed in

    /// Signed out, or refused by the station. The cookies go here, whatever the station heard of it;
    /// only the mark of a known device stays, as in the browser, and the member's own session.
    private func signOut() {
        endVisit()
        // a sign-in or a renewal that still waits is from before it
        for turn in turns where turn.left == nil { fail(turn.job, URLError(.cancelled)) }
        turns.removeAll { $0.left == nil }
        signedIn = KpSession(crumbs: signedIn.crumbs.filter { $0.key == "known_device" })
        KpRules.onSignOut.forEach { store.drop($0) }
        dropHTTPCache()
    }

    /// The member signed out of the crew's part. The account stays.
    private func endCrew() {
        nextCrew()
        member = nil
        dropHTTPCache()
    }
    private func nextCrew() {
        crewVisit += 1
        for call in calls.values where call.crew != nil { fail(call.job, URLError(.cancelled)) }
    }

    /// What was asked until now reaches nobody any more. A change that is on its way still arrives at the
    /// station.
    private func endVisit() {
        visit += 1
        for call in calls.values where call.personal && call.crew == nil { fail(call.job, URLError(.cancelled)) }
    }

    /// The station answered who this is («/api/auth/login», «me», «refresh»): its cookies and the account
    /// in one step. A refusal only brings cookies that end.
    private func adopt(_ answer: HTTPURLResponse, _ body: Data) {
        var next = signedIn
        let before = next.user
        _ = next.take(answer) { $0 != CrewCall.cookie }
        guard answer.statusCode == 200 else { return signedIn = next }
        guard let said = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any], let id = said["id"] as? String, said["link_scoped"] as? Bool != true else { return }
        let role = said["role"] as? String
        let user = KpSession.User(id: id, media: role == "editor" || role == "el", until: (said["session_until"] as? String).flatMap(KpSession.date))
        next.user = user
        signedIn = next
        // the pictures of an Einsatz are kept for one account in one role; the rest is the station's
        if let before, before.id == user.id, before.media == user.media { return }
        // asked while nobody was signed in, or by the same person in another role: the page may have it
        if let before, before.id != user.id { endVisit() } else { visit += 1 }
        store.drop("incident-media")
        store.drop("tafel-pages")
        dropHTTPCache()
    }

    private func may(_ access: KpCache.Access, _ link: Bool = false) -> Bool {
        if access == .anyone { return true }
        guard !link, let user = signedIn.user, user.until.map({ $0 > Date().timeIntervalSince1970 }) ?? true else { return false }
        return access == .account || user.media
    }

    private func readable(_ cache: String) -> Bool {
        if cache == KpRules.mapTiles.name || cache == KpRules.stationTiles { return true }
        return may(["incident-media", "tafel-pages"].contains(cache) ? .media : .account)
    }

    private func dropHTTPCache() { session.configuration.urlCache?.removeAllCachedResponses() }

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
        sink.head(200, Self.inert(headers))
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
        var call = call
        call.task = task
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
        return inert(out.filter { name, _ in
            let n = name.lowercased()
            return !["set-cookie", "set-cookie2", "content-encoding", "transfer-encoding", "connection", "keep-alive", "strict-transport-security"].contains(n)
                && !(packed && n == "content-length")
        })
    }

    /// Whatever a station or a map server sends is data for the page, never a page or a script of the
    /// app's own address: no HTML, no JavaScript, and as a document it could run nothing.
    private static func inert(_ headers: [String: String]) -> [String: String] {
        var out = headers.filter { !["content-security-policy", "x-content-type-options"].contains($0.key.lowercased()) }
        out["X-Content-Type-Options"] = "nosniff"
        out["Content-Security-Policy"] = "sandbox; script-src 'none'"
        for (name, value) in out where name.lowercased() == "content-type" {
            let type = value.lowercased()
            if type.contains("html") || type.contains("script") || (type.contains("xml") && !type.hasPrefix("image/svg+xml")) { out[name] = "text/plain; charset=utf-8" }
        }
        return out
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
        if call.busy.contains(http.statusCode), let pause = call.retries.first {
            call.again = pause
            calls[dataTask.taskIdentifier] = call
            return completionHandler(.allow)
        }
        if call.identity {
            calls[dataTask.taskIdentifier]?.said = http
            return completionHandler(.allow)
        }
        if call.crew.map({ $0 == crewVisit }) ?? (call.visit == visit), let station, http.url?.host == station.host, http.url?.port == station.port {
            var next = call.crew == nil ? signedIn : KpSession(crumbs: member.map { [CrewCall.cookie: $0] } ?? [:])
            let brings = next.take(http, only: call.crew == nil ? { !KpSession.sessions.contains($0) } : { $0 == CrewCall.cookie })
            // the member's session only begins or goes on here; it ends when the page says so (`endCrew`)
            if brings, call.crew == nil { signedIn = next } else if brings, let crumb = next.crumbs[CrewCall.cookie] {
                if crumb.value != member?.value {
                    calls[dataTask.taskIdentifier] = nil
                    nextCrew()
                    call.crew = crewVisit
                }
                member = crumb
            }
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
        if call.keep != nil || call.identity { calls[dataTask.taskIdentifier]?.kept.append(data) }
        if !call.identity { call.job?.sink?.body(data) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard var call = calls.removeValue(forKey: task.taskIdentifier) else { return }
        if let pause = call.again, error == nil {
            call.again = nil
            call.retries.removeFirst()
            let next = call
            queue.asyncAfter(deadline: .now() + pause) {
                if next.visit == self.visit { self.send(next) } else { self.fail(next.job, URLError(.cancelled)) }
            }
            return
        }
        defer { call.done?() }
        if let error {
            if let job = call.job, job.begun { fail(job, error) }
            else if let failed = call.failed { failed(error) }
            else { fail(call.job, error) }
            return
        }
        if let said = call.said {
            // asked before a sign-in or a sign-out: it tells of a session that is over. And nobody is signed
            // in behind a page that has given up on it.
            guard call.visit == visit, call.job?.sink != nil || !KpRules.signsIn(call.request.url?.path ?? "") else {
                // renewed or signed in under a sign-out that waits: this is the session it ends
                for turn in turns.indices { _ = turns[turn].left?.take(said) { $0 != CrewCall.cookie } }
                return fail(call.job, URLError(.cancelled))
            }
            adopt(said, call.kept)
            call.job?.begun = true
            call.job?.sink?.head(said.statusCode, Self.pageHeaders(said))
            if !call.kept.isEmpty { call.job?.sink?.body(call.kept) }
        }
        if let (cache, url) = call.keep, call.visit == visit {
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
