// The member's areas («Im Dorf», CrewArea): iOS wakes the app at the edge of a circle, the app asks for
// its position once, decides here and forgets it. ⚠️ No position is stored, logged or sent; the
// station hears only «available» or not (CrewBox · waiting).
import CoreLocation
import UIKit

@MainActor
final class CrewFence: NSObject {
    static let shared = CrewFence()
    private let box = CrewBox.shared
    private var manager: CLLocationManager?
    private var task = UIBackgroundTaskIdentifier.invalid
    private static let mark = "crew.", leash = "crew.self"

    /// iOS keeps circles only for an app that may always see the place, and exactly.
    var allowed: Bool { let now = manager ?? CLLocationManager(); return now.authorizationStatus == .authorizedAlways && now.accuracyAuthorization == .fullAccuracy }
    private var area: CrewArea? { box.area.flatMap { CrewArea($0.areas) } }

    /// At each start of the app, also the one iOS makes at an edge. Without areas nothing runs.
    func start() {
        guard area != nil else { return }
        ready()
        watch()
    }

    private func ready() {
        guard manager == nil else { return }
        let new = CLLocationManager()
        new.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
        manager = new
        new.delegate = self
    }

    /// Nil = off.
    func set(_ areas: [[[[Double]]]]?) {
        guard let areas else { return off(tell: true) }
        box.area = .init(areas: areas, inside: nil)
        ready()
        watch()
    }

    /// `tell`: the last «out» must not stay at the station. After a sign-out there is nobody to tell.
    func off(tell: Bool) {
        let was = box.area != nil
        box.area = nil
        for region in manager?.monitoredRegions ?? [] where region.identifier.hasPrefix(Self.mark) { manager?.stopMonitoring(for: region) }
        if was, tell { say(true) }
    }

    /// The circles, and a look at once.
    private func watch() {
        guard let manager, let area else { return }
        guard allowed else { return lost() }
        let fences = area.fences.enumerated().map { region($1, "\(Self.mark)\($0)") }
        for old in manager.monitoredRegions where old.identifier.hasPrefix(Self.mark) && old.identifier != Self.leash && !fences.contains(where: { $0.identifier == old.identifier }) { manager.stopMonitoring(for: old) }
        fences.forEach { manager.startMonitoring(for: $0) }
        look()
    }

    private func region(_ circle: CrewArea.Circle, _ id: String) -> CLCircularRegion {
        CLCircularRegion(center: .init(latitude: circle.center.lat, longitude: circle.center.lng), radius: min(circle.radius, manager?.maximumRegionMonitoringDistance ?? circle.radius), identifier: id)
    }

    /// One position. iOS gives an app that it woke some seconds; this asks for more until it is decided.
    func look() {
        guard let manager, area != nil, allowed else { return }
        if task == .invalid { task = UIApplication.shared.beginBackgroundTask(withName: "crew.area") { MainActor.assumeIsolated { self.rest() } } }
        manager.requestLocation()
    }
    private func rest() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }

    private func decide(_ place: CLLocation?) {
        guard let manager, let area, var held = box.area, let place, place.timestamp.timeIntervalSinceNow > -300, place.horizontalAccuracy >= 0 else { return rest() }
        let point = CrewArea.Point(lat: place.coordinate.latitude, lng: place.coordinate.longitude)
        manager.startMonitoring(for: region(area.leash(point), Self.leash))
        let now = area.inside(point, accuracy: place.horizontalAccuracy, before: held.inside)
        if now != held.inside {
            held.inside = now
            box.area = held
            CrewPhone.tell("state")
        }
        if let now, box.status?.available != now { say(now) }
        Task {
            await CrewSender.shared.flush()
            rest()
        }
    }

    private func say(_ available: Bool) {
        box.status = .init(available: available, at: Date())
        Task { await CrewSender.shared.flush() }
    }

    /// The permission is gone: this phone no longer knows, and «out» must not stand for that.
    private func lost() {
        if var held = box.area, held.inside != nil { held.inside = nil; box.area = held }
        if box.status?.available == false { say(true) }
    }

    /// In two steps, as iOS wants it: while the app is used, then always. iOS asks each only once; after
    /// that the way leads to the settings.
    func ask() async {
        ready()
        guard let manager else { return }
        if manager.authorizationStatus == .notDetermined {
            manager.requestWhenInUseAuthorization()
            await dialog()
        }
        if manager.authorizationStatus == .authorizedWhenInUse, !UserDefaults.standard.bool(forKey: "crew.askedAlways") {
            UserDefaults.standard.set(true, forKey: "crew.askedAlways")
            manager.requestAlwaysAuthorization()
            await dialog()
        } else if !allowed { await CrewPhone.openSettings() }
    }
    /// Until the system's question is gone. The app is not active while it stands.
    private func dialog() async {
        try? await Task.sleep(nanoseconds: 1_000_000_000)
        while UIApplication.shared.applicationState != .active { try? await Task.sleep(nanoseconds: 300_000_000) }
        try? await Task.sleep(nanoseconds: 300_000_000)
    }
}

extension CrewFence: @preconcurrency CLLocationManagerDelegate {
    func locationManager(_ manager: CLLocationManager, didEnterRegion region: CLRegion) { look() }
    func locationManager(_ manager: CLLocationManager, didExitRegion region: CLRegion) { look() }
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) { decide(locations.last) }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) { decide(manager.location) }
    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard box.area != nil else { return }
        watch()
        CrewPhone.checksMayHaveChanged()
    }
}
