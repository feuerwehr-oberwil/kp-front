// Which of the station's answers the app keeps, and how it uses the copy. The browser's rules are
// in vite.config.ts (runtimeCaching), public/sw-media-cache.js and public/sw-tile-store.js: the
// names, limits and order here follow them, so the web code finds what it expects.
import Foundation

struct KpCache {
    let name: String
    var max: Int
    var maxAge: Double?
    /// who may use the copy
    var access: Access = .account
    enum Access { case anyone, account, media }
}

enum KpRule {
    /// Always ask the station. `keep: false` also passes the HTTP cache by.
    case network(keep: Bool)
    /// The copy first; the station only without one, or behind one past its age.
    case copyFirst(KpCache)
    /// The copy at once, and a fresh one behind it. A copy past its age waits 3 seconds for the fresh one.
    case copyThenFresh(KpCache)
    /// The station first; the copy when it does not answer within `wait` seconds.
    case networkFirst(KpCache, wait: Double)
}

enum KpRules {
    private static let day = 86_400.0
    static let mapTiles = KpCache(name: "tile:map", max: 4000, maxAge: 30 * day, access: .anyone)
    static let stationTiles = "tile:station"

    /// The map hosts the app may ask, and nothing else outside the station.
    private static let mapHost = expression(#"^([a-d]\.|tiles-[a-d]\.)?(basemaps\.cartocdn\.com|tile\.openstreetmap\.org|[a-c]\.tile\.opentopomap\.org|server\.arcgisonline\.com|(wmts|vectortiles)\.geo\.admin\.ch|geowms\.bl\.ch)$"#)
    private static let profile = expression(#"^api3\.geo\.admin\.ch/rest/services/profile\.json\?"#)
    /// Where the answer to «<host>/<path>» outside the station is kept; nil = the app does not ask there.
    /// The height profile of a path has a store of its own, so that map tiles never push it out. Its
    /// ground does not change, so the copy comes first here (the browser asks the network first).
    static func outside(_ address: String, host: String) -> KpCache? {
        if matches(mapHost, host) { return mapTiles }
        return matches(profile, address) ? KpCache(name: "height-profiles", max: 300, maxAge: 30 * day) : nil
    }

    /// «/api/…» as the station will read it: no way out by «..», an empty part or a backslash.
    static func isStationPath(_ path: String) -> Bool {
        guard path.hasPrefix("/api/"), let read = path.split(separator: "?", maxSplits: 1)[0].removingPercentEncoding else { return false }
        let parts = read.dropFirst().split(separator: "/", omittingEmptySubsequences: false)
        return !read.contains("\\") && !parts.dropLast().contains("") && !parts.contains(".") && !parts.contains("..")
    }
    /// The path as the station matches it: decoded, without its query.
    static func plain(_ path: String) -> String { path.split(separator: "?", maxSplits: 1).first?.removingPercentEncoding ?? "" }
    static let signOut = "/api/auth/logout"
    static let renewal = "/api/auth/refresh"
    static func signsIn(_ path: String) -> Bool { plain(path) == "/api/auth/login" }
    /// What begins, renews or ends a session.
    static func signs(_ method: String, _ path: String) -> Bool { method == "POST" && ["/api/auth/login", renewal, signOut].contains(plain(path)) }
    /// The other answer that says who is signed in.
    static func saysWho(_ method: String, _ path: String) -> Bool { method == "GET" && plain(path) == "/api/auth/me" }
    /// The names and the station's logo on the login screen: the same for everybody, and asked while a
    /// sign-out still runs.
    static func isForAll(_ path: String) -> Bool { plain(path) == "/api/auth/roster" || plain(path).hasPrefix("/api/branding/file/") }

    /// Everything of the station that goes when the session is refused or signed out.
    static let onSignOut = ["incident-media", "tafel-pages", "reference-data", "station-geodata", "reference-plans",
                            "checklist-assets", "height-profiles", "tile:plan", "tile:manifest"]

    private static let reference: [(NSRegularExpression, KpRule)] = ([
        (#"^/api/reference/[^/?]+/tiles/\d+/\d+/\d+/\d+/\d+$"#, .copyFirst(KpCache(name: "tile:plan", max: 12_000, maxAge: 90 * day))),
        (#"^/api/reference/[^/?]+/tiles\?"#, .networkFirst(KpCache(name: "tile:manifest", max: 400, maxAge: 90 * day), wait: 3)),
        (#"^/api/reference/(?:objects|building)(?:\?|$)"#, .network(keep: false)),
        // the maps for the device: the page unpacks them into `tile:station`, a second copy helps nobody
        (#"^/api/reference/map(?:%3[Aa]|:)(?:base|photo)(?:\?|$)"#, .network(keep: false)),
        (#"^/api/reference/[^/?]+/alignments(?:\?|$)"#, .network(keep: false)),
        (#"^/api/reference/(?:underground|houses|hydrant-edge|addresses|gwr)(?:\?|$)"#, .network(keep: true)),
        (#"^/api/reference/(?:checklists|tafel|inventory)(?:%3[Aa]|:)(?:[^/?:%]|%(?!3[Aa]))+\?v=\d+&at=\d+$"#, .network(keep: true)),
        (#"^/api/reference/plan(?:%3[Aa]|:)[^?]*\?(?:[^#]*&)?v=\d+"#, .copyFirst(KpCache(name: "reference-plans", max: 60))),
        // the pictures of the checklists and the vehicle photos of «Geräte»
        (#"^/api/reference/(?:checklists(?:%3[Aa]|:)[^/?:%]+(?:%3[Aa]|:)p\d+|inventory(?:%3[Aa]|:)[^/?:%]+(?:%3[Aa]|:)[^/?:%]+)(?:\?v=\d+)?$"#, .copyFirst(KpCache(name: "checklist-assets", max: 400, maxAge: 180 * day))),
        (#"^/api/reference/plans/manifest(?:\?|$)"#, .network(keep: false)),
        (#"^/api/reference/geo(?:%3[Aa]|:)[^/?]+(?:\?(?:v=\d+)?&?(?:form=c1)?)?$"#, .copyThenFresh(KpCache(name: "station-geodata", max: 100, maxAge: 30 * day))),
        (#"^/api/reference/"#, .copyThenFresh(KpCache(name: "reference-data", max: 50, maxAge: 30 * day))),
    ] as [(String, KpRule)]).map { (expression($0.0), $0.1) }

    private static let picture = expression(#"^/api/media/[^/?]+(?:/thumb|/page)?$"#)
    private static let rendition = expression(#"^/api/(?:media/[^/?]+/(?:thumb|page)$|object-visits/[^/]+/attachments/[^/?]+(?:/view|\?(?:.*&)?thumb=1))"#)

    /// `path` with its query, as the page asked.
    static func rule(for path: String, ranged: Bool) -> KpRule {
        // a part with an encoded «/» may be another address for the station: never kept
        if path.range(of: "%2f", options: .caseInsensitive) != nil { return .network(keep: false) }
        if path.hasPrefix("/api/media/") {
            guard matches(picture, path), !ranged else { return .network(keep: false) }
            return .copyFirst(path.hasSuffix("/page")
                ? KpCache(name: "tafel-pages", max: 40, maxAge: 30 * day, access: .media)
                : KpCache(name: "incident-media", max: 200, maxAge: 30 * day, access: .media))
        }
        return reference.first { matches($0.0, path) }?.1 ?? .network(keep: true)
    }

    /// A picture the station still renders answers 503; it is asked again after these pauses.
    static func retries(for path: String) -> [Double] { matches(rendition, path) ? [1, 2, 4] : [] }

    private static func expression(_ pattern: String) -> NSRegularExpression { try! NSRegularExpression(pattern: pattern) }
    private static func matches(_ e: NSRegularExpression, _ text: String) -> Bool {
        e.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }
}
