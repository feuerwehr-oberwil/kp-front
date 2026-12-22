// The Live Activity's data, compiled into the app (starts and updates it) and into the widget
// extension (draws it). The clocks run from these dates, so a locked phone needs no update.
import ActivityKit
import Foundation

@available(iOS 16.2, *)
struct TruppActivity: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        /// the most urgent Trupp; `trupp` is its id, for a tap on the clock
        var trupp: String
        var name: String
        /// its last Kontakt – the big clock counts up from here
        var contact: Date
        /// when the next Kontakt is due – also the content's staleDate, which turns the clock amber
        var due: Date
        /// how many more Trupps are im Einsatz
        var others: Int
    }
    var incident: String
    var started: Date

    /// What a tap on the clock opens (SceneDelegate).
    static func link(_ trupp: String) -> URL? {
        trupp.addingPercentEncoding(withAllowedCharacters: .alphanumerics).flatMap { URL(string: "ch.kpfront.app://trupp/\($0)") }
    }
}
