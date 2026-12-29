// The phone's own calls to the station, without the page: answers, receipts, status, the device.
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The member's session as the phone's own calls use it: one cookie of one station. KpProxy hands it
/// over (KpProxy · onCrew); nobody else makes one.
struct CrewPass: Codable, Equatable { var station: String, cookie: String }

enum CrewCall {
    static let cookie = "crew_session"

    /// Only to that station, only over HTTPS, only below /api/crew, and only with the member's cookie.
    static func request(_ pass: CrewPass, _ method: String, _ path: String) -> URLRequest? {
        guard KpPath.isCrew(path), let station = URL(string: pass.station), station.scheme == "https", let host = station.host,
              let url = URL(string: pass.station + path), url.scheme == "https", url.host == host, url.port == station.port, url.user == nil else { return nil }
        var out = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        out.httpMethod = method
        out.httpShouldHandleCookies = false
        out.setValue("\(cookie)=\(pass.cookie)", forHTTPHeaderField: "Cookie")
        out.setValue("application/json", forHTTPHeaderField: "Content-Type")
        // no leftover Einsatz link narrows a member's request
        out.setValue("off", forHTTPHeaderField: "X-Incident-Link")
        return out
    }

    static func answer(_ alarm: String) -> String? {
        alarm.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")).map { "/api/crew/alarms/\($0)/answer" }
    }

    enum Outcome { case done, later, never }
    /// 404: the push can be faster than the station's own note of the alarm. 401: somebody signs in again,
    /// or the queue goes with the sign-out.
    static func outcome(_ status: Int?) -> Outcome {
        switch status {
        case .some(200..<300): .done
        case nil, .some(401), .some(404), .some(408), .some(425), .some(429), .some(500...): .later
        default: .never
        }
    }
    /// The station names receipts whose alarm it does not know yet.
    static func unknown(_ body: Data) -> Bool { !((((try? JSONSerialization.jsonObject(with: body)) as? [String: Any])?["unknown"] as? [String]) ?? []).isEmpty }

    /// Until the next try of the system's own transfer: soon at first, then every quarter of an hour.
    static func pause(_ age: TimeInterval) -> TimeInterval { min(max(age, 15), 900) }
}

/// The part of KpRules that the notification extension needs too.
enum KpPath {
    static func isCrew(_ path: String) -> Bool {
        guard path.hasPrefix("/api/crew/"), let read = path.removingPercentEncoding else { return false }
        return !read.contains("\\") && !read.contains("//") && !read.split(separator: "/").contains { $0 == ".." || $0 == "." }
    }
}
