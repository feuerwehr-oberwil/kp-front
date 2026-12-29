// «Im Dorf»: is this place inside one of the member's areas? Pure geometry on the phone.
//
// iOS only wakes the app at the edge of a circle, and an area is a polygon. So there are two kinds of
// circles: one round each area, and one round the phone itself that reaches exactly to the nearest edge.
// As long as the phone stays in that one, the answer cannot have changed.
import Foundation

struct CrewArea {
    struct Point: Equatable { var lat: Double, lng: Double }
    struct Circle: Equatable { var center: Point, radius: Double }

    /// Out counts only this far past the edge (metres): a house on the border does not flicker.
    static let margin = 100.0
    /// iOS notices smaller circles late or never.
    static let smallest = 150.0
    /// iOS watches 20 circles per app; one is the phone's own.
    static let most = 19

    /// polygons → rings → points
    let polygons: [[[Point]]]

    /// GeoJSON coordinates of a MultiPolygon, `[lng, lat]`. Nil when there is nothing to stand in.
    init?(_ areas: [[[[Double]]]]) {
        var out: [[[Point]]] = []
        for area in areas {
            let rings = area.map { $0.compactMap { $0.count >= 2 && abs($0[1]) <= 90 && abs($0[0]) <= 180 ? Point(lat: $0[1], lng: $0[0]) : nil } }
            guard !rings.isEmpty, rings.allSatisfy({ $0.count >= 3 }), !zip(rings, area).contains(where: { $0.count != $1.count }) else { return nil }
            out.append(rings)
        }
        guard !out.isEmpty else { return nil }
        polygons = out
    }

    /// Metres to the nearest edge: more than 0 inside, less than 0 outside.
    func depth(_ place: Point) -> Double {
        let depths = polygons.map { rings -> Double in
            let flat = rings.map { $0.map { Self.metres(from: place, to: $0) } }
            // a hole counts as outside: every ring turns the answer round
            let inside = flat.reduce(false) { $0 != Self.around($1) }
            let edge = flat.map(Self.nearest).min() ?? .infinity
            return inside ? edge : -edge
        }
        return depths.max() ?? -.infinity
    }

    /// In or out after a new position; `before` stays when the position cannot tell.
    func inside(_ place: Point, accuracy: Double, before: Bool?) -> Bool? {
        guard accuracy >= 0 else { return before }
        let depth = depth(place)
        guard let before else { return accuracy <= max(abs(depth), Self.margin) ? depth >= 0 : nil }
        // a coarse position decides only what it can
        let unsure = accuracy > Self.margin ? accuracy : 0
        return before ? depth > -max(Self.margin, unsure) : depth >= unsure
    }

    /// One circle round each area. More than iOS takes: one round all of them.
    var fences: [Circle] {
        let each = polygons.map { Self.circle($0[0]) }
        return each.count <= Self.most ? each : [Self.circle(polygons.flatMap { $0[0] })]
    }

    /// The phone's own circle.
    func leash(_ place: Point) -> Circle { Circle(center: place, radius: max(Self.smallest, abs(depth(place)))) }

    // MARK: Geometry. A station's area is some kilometres wide: a flat map round the place is exact enough.

    private static let perDegree = 111_320.0
    private static func metres(from: Point, to: Point) -> (x: Double, y: Double) {
        ((to.lng - from.lng) * perDegree * cos(from.lat * .pi / 180), (to.lat - from.lat) * perDegree)
    }
    /// Whether the ring goes round the origin.
    private static func around(_ ring: [(x: Double, y: Double)]) -> Bool {
        var inside = false, last = ring[ring.count - 1]
        for next in ring {
            if (next.y > 0) != (last.y > 0), 0 < (last.x - next.x) * (0 - next.y) / (last.y - next.y) + next.x { inside.toggle() }
            last = next
        }
        return inside
    }
    private static func nearest(_ ring: [(x: Double, y: Double)]) -> Double {
        var best = Double.infinity, last = ring[ring.count - 1]
        for next in ring {
            let (dx, dy) = (next.x - last.x, next.y - last.y), long = dx * dx + dy * dy
            let t = long == 0 ? 0 : max(0, min(1, -(last.x * dx + last.y * dy) / long))
            best = min(best, hypot(last.x + t * dx, last.y + t * dy))
            last = next
        }
        return best
    }
    private static func circle(_ ring: [Point]) -> Circle {
        let (lats, lngs) = (ring.map(\.lat), ring.map(\.lng))
        let center = Point(lat: (lats.min()! + lats.max()!) / 2, lng: (lngs.min()! + lngs.max()!) / 2)
        let reach = ring.map { let at = metres(from: center, to: $0); return hypot(at.x, at.y) }.max() ?? 0
        return Circle(center: center, radius: max(smallest, reach + margin))
    }
}
