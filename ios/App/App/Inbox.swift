// What was shared into the app from Photos, WhatsApp, Mail … (web: lib/native/features · Inbox).
import Capacitor
import UniformTypeIdentifiers

@objc(Inbox)
class Inbox: CAPPlugin, CAPBridgedPlugin {
    let identifier = "Inbox"
    let jsName = "Inbox"
    let pluginMethods: [CAPPluginMethod] = ["list", "remove", "expect"].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }
    private let files = FileManager.default

    override func load() {
        // shared while the app slept: seen when it comes to the front
        NotificationCenter.default.addObserver(self, selector: #selector(look), name: UIApplication.didBecomeActiveNotification, object: nil)
    }
    @objc private func look() { if !own().isEmpty { notifyListeners("shared", data: [:]) } }

    private func shares() -> [URL] {
        guard let folder = ShareBox.folder else { return [] }
        return ((try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)) ?? [])
            .filter(\.hasDirectoryPath).sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    private func slip(_ share: URL) -> ShareBox.Slip? {
        (try? Data(contentsOf: share.appendingPathComponent(ShareBox.slip))).flatMap { try? JSONDecoder().decode(ShareBox.Slip.self, from: $0) }
    }
    /// What the account signed in may see: its own, and what was shared while nobody was.
    private func own() -> [URL] {
        guard let account = KpProxy.shared.account else { return [] }
        return shares().filter { slip($0)?.account.map { $0 == account } ?? true }
    }

    /// One item per share, oldest first. `others`: how many wait for somebody else.
    @objc func list(_ call: CAPPluginCall) {
        let own = own()
        let items: [[String: Any]] = own.map { share in
            let inside = ((try? files.contentsOfDirectory(at: share, includingPropertiesForKeys: nil)) ?? []).sorted { $0.lastPathComponent < $1.lastPathComponent }
            let parts: [[String: Any]] = inside.filter { $0.lastPathComponent != ShareBox.slip }.map { file in
                let name = file.lastPathComponent.split(separator: "_", maxSplits: 1).last.map(String.init) ?? file.lastPathComponent
                return ["path": file.path, "name": name, "mime": UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"]
            }
            let id = share.lastPathComponent
            let slip = slip(share)
            var item: [String: Any] = ["id": id, "at": Double(id.split(separator: "-").first ?? "0") ?? 0, "files": parts]
            item["note"] = slip?.note
            item["incident"] = slip?.incident
            return item
        }
        call.resolve(["items": items, "others": shares().count - own.count])
    }

    @objc func remove(_ call: CAPPluginCall) {
        let ids = call.getArray("ids", String.self) ?? []
        for share in own() where ids.contains(share.lastPathComponent) { try? files.removeItem(at: share) }
        call.resolve()
    }

    @objc func expect(_ call: CAPPluginCall) {
        ShareBox.target = call.getString("incident").map { ShareBox.Target(id: $0, name: call.getString("name") ?? "") }
        call.resolve()
    }
}
