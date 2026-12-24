// The page's «Filesystem» (web: lib/native/downloads and planSync/files), under the name of Capacitor's
// plugin and with the same answers. That one reads and writes every file of the app, the station's
// session too; this one knows a download on its way to the share sheet, a plan being fetched and the
// plans in «Dateien».
import Capacitor

@objc(AppFiles)
class AppFiles: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AppFiles"
    let jsName = "Filesystem"
    let pluginMethods: [CAPPluginMethod] = ["writeFile", "appendFile", "readFile", "stat", "deleteFile"].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }
    private let files = FileManager.default

    override func load() { Self.clear() }
    /// Downloads are handed over by then: none waits for the next start or the next account.
    static func clear() { try? FileManager.default.removeItem(at: downloads) }
    static let downloads = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("downloads", isDirectory: true)

    /// Whether a file is in one of these folders, whatever its path says (Station/KpSchemeHandler).
    static func inside(_ file: URL, _ folders: [URL?]) -> Bool {
        let path = file.standardizedFileURL.resolvingSymlinksInPath().path
        return folders.compactMap { $0?.standardizedFileURL.resolvingSymlinksInPath().path }.contains { path.hasPrefix($0 + "/") }
    }

    private func file(_ call: CAPPluginCall) throws -> URL {
        let path = call.getString("path") ?? "", parts = path.components(separatedBy: "/")
        let slot = path.range(of: #"^kp-plan-[a-z0-9-]+\.tmp$"#, options: .regularExpression) != nil
        let place: FileManager.SearchPathDirectory? = switch call.getString("directory") {
        case "CACHE" where slot || parts[0] == "downloads": .cachesDirectory
        case "DOCUMENTS" where parts[0] == "Einsatzpläne": .documentDirectory
        default: nil
        }
        guard let place, slot || parts.count > 1, !parts.contains(".."), !parts.contains("") else { throw CocoaError(.fileReadNoPermission) }
        return files.urls(for: place, in: .userDomainMask)[0].appendingPathComponent(path)
    }
    private func answer(_ call: CAPPluginCall, _ work: () throws -> [String: Any]) {
        do { call.resolve(try work()) } catch { call.reject("File failed") }
    }
    /// Text as «utf8», everything else in base64.
    private func data(_ call: CAPPluginCall) throws -> Data {
        let text = call.getString("data") ?? ""
        guard let data = call.getString("encoding") == nil ? Data(base64Encoded: text) : Data(text.utf8) else { throw CocoaError(.fileWriteInapplicableStringEncoding) }
        return data
    }

    @objc func writeFile(_ call: CAPPluginCall) {
        answer(call) {
            let file = try file(call)
            if call.getBool("recursive") == true { try files.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true) }
            try data(call).write(to: file, options: .atomic)
            return ["uri": file.absoluteString]
        }
    }
    @objc func appendFile(_ call: CAPPluginCall) {
        answer(call) {
            let handle = try FileHandle(forWritingTo: file(call))
            defer { try? handle.close() }
            try handle.seekToEnd()
            try handle.write(contentsOf: data(call))
            return [:]
        }
    }
    /// `length` bytes from `offset`, in base64.
    @objc func readFile(_ call: CAPPluginCall) {
        answer(call) {
            let handle = try FileHandle(forReadingFrom: file(call))
            defer { try? handle.close() }
            try handle.seek(toOffset: UInt64(max(0, call.getInt("offset") ?? 0)))
            let part = try call.getInt("length").map { try handle.read(upToCount: max(0, $0)) } ?? handle.readToEnd()
            return ["data": (part ?? Data()).base64EncodedString()]
        }
    }
    @objc func stat(_ call: CAPPluginCall) {
        answer(call) {
            let file = try file(call)
            let size = try files.attributesOfItem(atPath: file.path)[.size] as? NSNumber
            return ["type": "file", "size": size ?? 0, "uri": file.absoluteString]
        }
    }
    @objc func deleteFile(_ call: CAPPluginCall) {
        answer(call) { try files.removeItem(at: file(call)); return [:] }
    }
}

/// The page's «Share» (web: lib/native/downloads), with the answers of Capacitor's plugin: the share sheet
/// for one or more downloads. That one hands over any file of the app.
@objc(ShareSheet)
class ShareSheet: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ShareSheet"
    let jsName = "Share"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise)]

    @objc func share(_ call: CAPPluginCall) {
        let files = (call.getArray("files", String.self) ?? []).compactMap { URL(string: $0) }.filter { $0.isFileURL && AppFiles.inside($0, [AppFiles.downloads]) }
        guard !files.isEmpty else { return call.reject("No file to share") }
        DispatchQueue.main.async {
            var host = self.bridge?.viewController
            while let above = host?.presentedViewController { host = above }
            guard let host, !(host is UIActivityViewController) else { return call.reject("Can't share while sharing is in progress") }
            let sheet = UIActivityViewController(activityItems: files, applicationActivities: nil)
            sheet.completionWithItemsHandler = { target, completed, _, error in
                if let error { call.reject("Error sharing item", nil, error) }
                else if completed { call.resolve(["activityType": target?.rawValue ?? ""]) }
                else { call.reject("Share canceled") }
            }
            // on the iPad it hangs in the middle of the page
            sheet.popoverPresentationController?.sourceView = host.view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: host.view.bounds.midX, y: host.view.bounds.midY, width: 0, height: 0)
            sheet.popoverPresentationController?.permittedArrowDirections = []
            host.present(sheet, animated: true)
        }
    }
}
