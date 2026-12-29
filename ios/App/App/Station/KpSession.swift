// The session at the station: its cookies and who they belong to. KpProxy keeps it, one per station.
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct KpSession: Codable {
    struct Crumb: Codable { var value: String, path: String, until: Double? }
    struct User: Codable { var id: String, media: Bool, until: Double? }
    /// the cookies by name
    var crumbs: [String: Crumb] = [:]
    /// as the station last said
    var user: User?
    /// The cookies that are a session. Each comes only with the answers meant for it (KpProxy).
    static let sessions: Set = ["access_token", "refresh_token", CrewCall.cookie]
    /// The secret of a member of the crew, while it is good.
    var crew: String? { crumbs[CrewCall.cookie].flatMap { ($0.until ?? .infinity) > Date().timeIntervalSince1970 ? $0.value : nil } }

    init(crumbs: [String: Crumb] = [:]) { self.crumbs = crumbs }
    init(_ text: String?) {
        self = text.flatMap { try? JSONDecoder().decode(KpSession.self, from: Data($0.utf8)) } ?? KpSession()
    }
    var text: String? { (try? JSONEncoder().encode(self)).map { String(decoding: $0, as: UTF8.self) } }

    /// The `Cookie` line for a path of the station.
    func header(for path: String) -> String? {
        let now = Date().timeIntervalSince1970
        let sent = crumbs.filter { path.hasPrefix($0.value.path) && ($0.value.until ?? .infinity) > now }
        return sent.isEmpty ? nil : sent.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value.value)" }.joined(separator: "; ")
    }

    /// Takes the cookies of an answer that `only` lets through, if it brings any; one that has run out goes.
    mutating func take(_ answer: HTTPURLResponse, only: (String) -> Bool) -> Bool {
        guard let url = answer.url, let line = answer.allHeaderFields.first(where: { String(describing: $0.key).lowercased() == "set-cookie" })?.value as? String else { return false }
        for cookie in HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": line], for: url) where only(cookie.name) {
            if ["", "\"\""].contains(cookie.value) || cookie.expiresDate.map({ $0 <= Date() }) ?? false { crumbs[cookie.name] = nil }
            else { crumbs[cookie.name] = Crumb(value: cookie.value, path: cookie.path, until: cookie.expiresDate?.timeIntervalSince1970) }
        }
        return true
    }

    static func date(_ text: String) -> Double? {
        let read = ISO8601DateFormatter()
        read.formatOptions = [.withInternetDateTime]
        // the station writes microseconds, which this reader does not know
        return read.date(from: text.replacingOccurrences(of: #"\.\d+"#, with: "", options: .regularExpression))?.timeIntervalSince1970
    }
}
