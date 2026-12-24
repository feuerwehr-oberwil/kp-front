// What was shared into the app from Photos, WhatsApp, Mail … (web: lib/native/features · Inbox).
import Capacitor
import UniformTypeIdentifiers

@objc(Inbox)
class Inbox: CAPPlugin, CAPBridgedPlugin {
    let identifier = "Inbox"
    let jsName = "Inbox"
    let pluginMethods: [CAPPluginMethod] = ["list", "remove", "expect"].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }
    private var files: FileManager { .default }

    override func load() {
        // shared while the app slept: seen when it comes to the front
        NotificationCenter.default.addObserver(self, selector: #selector(look), name: UIApplication.didBecomeActiveNotification, object: nil)
    }
    @objc private func look() { if !Self.own().isEmpty { notifyListeners("shared", data: [:]) } }

    /// Every share for this station with its slip, oldest first. One an open sheet saved after the app had
    /// left the station before goes; one without a readable slip belongs to nobody.
    private static func shares() -> [(at: URL, slip: ShareBox.Slip)] {
        guard let folder = ShareBox.folder else { return [] }
        let all = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)) ?? []
        return all.filter(\.hasDirectoryPath).sorted { $0.lastPathComponent < $1.lastPathComponent }.compactMap { share in
            guard let data = try? Data(contentsOf: share.appendingPathComponent(ShareBox.slip)), let slip = try? JSONDecoder().decode(ShareBox.Slip.self, from: data) else { return nil }
            guard slip.box == ShareBox.box else { try? FileManager.default.removeItem(at: share); return nil }
            return (share, slip)
        }
    }
    /// What the account signed in may see and read (Station/KpSchemeHandler): its own, and what was shared
    /// while nobody was.
    static func own() -> [(at: URL, slip: ShareBox.Slip)] {
        guard let account = KpProxy.shared.account else { return [] }
        return shares().filter { $0.slip.account == nil || $0.slip.account == account }
    }

    /// One item per share, oldest first. `others`: how many wait for somebody else.
    @objc func list(_ call: CAPPluginCall) {
        let own = Self.own()
        let items: [[String: Any]] = own.map { share, slip in
            let inside = ((try? files.contentsOfDirectory(at: share, includingPropertiesForKeys: nil)) ?? []).sorted { $0.lastPathComponent < $1.lastPathComponent }
            let parts: [[String: Any]] = inside.filter { $0.lastPathComponent != ShareBox.slip }.map { file in
                let name = file.lastPathComponent.split(separator: "_", maxSplits: 1).last.map(String.init) ?? file.lastPathComponent
                return ["path": file.path, "name": name, "mime": UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"]
            }
            let id = share.lastPathComponent
            var item: [String: Any] = ["id": id, "at": Double(id.split(separator: "-").first ?? "0") ?? 0, "files": parts]
            item["note"] = slip.note
            item["incident"] = slip.incident
            return item
        }
        call.resolve(["items": items, "others": Self.shares().count - own.count])
    }

    @objc func remove(_ call: CAPPluginCall) {
        let ids = call.getArray("ids", String.self) ?? []
        for (share, _) in Self.own() where ids.contains(share.lastPathComponent) { try? files.removeItem(at: share) }
        call.resolve()
    }

    @objc func expect(_ call: CAPPluginCall) {
        ShareBox.target = call.getString("incident").map { ShareBox.Target(id: $0, name: call.getString("name") ?? "") }
        call.resolve()
    }
}
