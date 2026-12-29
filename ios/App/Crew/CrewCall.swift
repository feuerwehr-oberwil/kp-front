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

    /// Asks the station for nothing and says nobody's name: iOS follows redirects in a transfer that it holds.
    static func nudge(_ pass: CrewPass) -> URLRequest? {
        guard let station = URL(string: pass.station), station.scheme == "https" else { return nil }
        var out = URLRequest(url: station.appendingPathComponent("api/config"))
        out.httpMethod = "HEAD"
        out.httpShouldHandleCookies = false
        return out
    }

    static func answer(_ alarm: String) -> String? {
        alarm.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")).map { "/api/crew/alarms/\($0)/answer" }
    }

    enum Outcome { case done, later, never }
    /// 404: the push can be faster than the station's own note of the alarm. ⚠️ 401 ends nothing here: it can come from
    /// a proxy on the way. Whether the sign-in is over is the page's to find out, and then it calls `stop`.
    /// ⚠️ Only the station's own JSON settles anything: a proxy on the way answers with pages of its own, also with 200 or
    /// 403. `press`: an answer to an alarm is there once the station says which one it holds.
    static func outcome(_ status: Int?, _ body: Data, press: Bool = false) -> Outcome {
        guard let status, let said = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] else { return .later }
        switch status {
        case 200..<300: return press && holds(body) == nil ? .later : .done
        case 401, 404, 408, 425, 429, 500...: return .later
        default: return said["detail"] == nil ? .later : .never
        }
    }
    /// The answer that the station holds after a press.
    static func holds(_ body: Data) -> String? {
        ((try? JSONSerialization.jsonObject(with: body)) as? [String: Any])?["my_answer"].flatMap { $0 as? String }.flatMap { ["coming", "not_coming"].contains($0) ? $0 : nil }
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
