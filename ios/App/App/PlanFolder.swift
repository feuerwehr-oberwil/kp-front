// Expose only the shared plan directory. rename(2) replaces the old copy in one operation.
import Capacitor
import CryptoKit
import Network
import UIKit
import UniformTypeIdentifiers
import WebKit

class PlanBridgeController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(PlanFolder())
        bridge?.registerPluginInstance(AreaNetwork())
        bridge?.registerPluginInstance(Feel())
        #if DEBUG
        bridge?.registerPluginInstance(IosLab())
        #endif
    }

    override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        KpWebView(frame: frame, configuration: configuration)
    }
}

@objc(PlanFolder)
class PlanFolder: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PlanFolder"
    let jsName = "PlanFolder"
    let pluginMethods: [CAPPluginMethod] = ["root", "prepare", "show", "size", "inventory", "digest", "transfer", "install", "remove"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private let files = FileManager.default
    private var directory: URL {
        files.urls(for: .documentDirectory, in: .userDomainMask)[0].resolvingSymlinksInPath().appendingPathComponent("Einsatzpläne", isDirectory: true)
    }

    private func target(_ call: CAPPluginCall) throws -> URL {
        let path = call.getString("path") ?? ""
        let parts = path.components(separatedBy: "/")
        let stamp = path.range(of: #"^_STAND [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{4}\.txt$"#, options: .regularExpression) != nil
        guard stamp || (parts.count == 2 && path.lowercased().hasSuffix(".pdf")
                        && parts.allSatisfy({ !$0.isEmpty && !$0.hasPrefix(".") })) else {
            throw CocoaError(.fileReadInvalidFileName)
        }
        let url = directory.appendingPathComponent(path)
        let base = files.urls(for: .documentDirectory, in: .userDomainMask)[0].resolvingSymlinksInPath()
        guard url.resolvingSymlinksInPath().path == base.appendingPathComponent("Einsatzpläne").appendingPathComponent(path).path else {
            throw CocoaError(.fileReadInvalidFileName)
        }
        return url
    }

    @objc func root(_ call: CAPPluginCall) { call.resolve(["id": "documents"]) }

    // Copy the current WebView session after the manifest request has renewed it, if needed.
    @objc func prepare(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let store = self.bridge?.webView?.configuration.websiteDataStore.httpCookieStore else {
                call.reject("No WebView")
                return
            }
            store.getAllCookies { cookies in
                cookies.forEach { HTTPCookieStorage.shared.setCookie($0) }
                call.resolve()
            }
        }
    }

    @objc func show(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController else { call.reject("No view"); return }
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
            picker.directoryURL = self.directory
            host.present(picker, animated: true) { call.resolve() }
        }
    }

    @objc func size(_ call: CAPPluginCall) {
        do {
            let url = try target(call)
            let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize
            call.resolve(["bytes": size ?? -1])
        } catch let e as NSError where e.domain == NSCocoaErrorDomain && e.code == NSFileReadNoSuchFileError {
            call.resolve(["bytes": -1])
        } catch { call.reject("Read failed") }
    }

    @objc func inventory(_ call: CAPPluginCall) {
        do {
            if !files.fileExists(atPath: directory.path) { call.resolve(["paths": []]); return }
            var paths: [String] = []
            func scan(_ dir: URL) throws {
                for file in try files.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey]) {
                    let info = try file.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
                    if info.isSymbolicLink == true { continue }
                    if info.isDirectory == true { try scan(file) }
                    else if file.pathExtension.lowercased() == "pdf" { paths.append(String(file.path.dropFirst(directory.path.count + 1))) }
                }
            }
            try scan(directory)
            call.resolve(["paths": paths])
        } catch { call.reject("Inventory failed") }
    }

    private func slot(_ call: CAPPluginCall) throws -> URL {
        guard let name = call.getString("slot"), name.range(of: #"^kp-plan-[a-z0-9-]+\.tmp$"#, options: .regularExpression) != nil else {
            throw CocoaError(.fileReadInvalidFileName)
        }
        return files.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent(name)
    }

    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    private func fileDigest(_ file: URL) throws -> String {
        let input = try FileHandle(forReadingFrom: file)
        defer { try? input.close() }
        var hash = SHA256()
        while let bytes = try input.read(upToCount: 65536), !bytes.isEmpty { hash.update(data: bytes) }
        return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }

    @objc func digest(_ call: CAPPluginCall) {
        do { call.resolve(["hex": try fileDigest(target(call))]) }
        catch { call.reject("Digest failed") }
    }

    @objc func transfer(_ call: CAPPluginCall) {
        guard let resource = call.getString("resource"), resource.hasPrefix("/api/reference/"),
              let base = bridge?.config.serverURL, let url = URL(string: resource, relativeTo: base)?.absoluteURL else {
            call.reject("Invalid resource"); return
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue(call.getString("linkMode"), forHTTPHeaderField: "X-Incident-Link")
        Task {
            do {
                let (file, response) = try await URLSession.shared.download(for: request, delegate: NoRedirect())
                defer { try? files.removeItem(at: file) }
                guard let http = response as? HTTPURLResponse, http.statusCode == 200 else { throw URLError(.badServerResponse) }
                let digest = try fileDigest(file)
                try files.moveItem(at: file, to: slot(call))
                call.resolve(["version": http.value(forHTTPHeaderField: "X-Plan-Version") ?? "", "digest": digest])
            } catch { call.reject("Download failed") }
        }
    }

    @objc func install(_ call: CAPPluginCall) {
        do {
            let url = try target(call)
            let slot = try self.slot(call)
            try files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            if call.getBool("preserveExisting") == true && files.fileExists(atPath: url.path) {
                let parent = url.deletingLastPathComponent()
                let preferred = url.deletingPathExtension().lastPathComponent + " (alt) (alt).pdf"
                let saved = preferred.utf8.count <= 255 && !files.fileExists(atPath: parent.appendingPathComponent(preferred).path)
                    ? preferred : slot.deletingPathExtension().lastPathComponent + " (alt) (alt).pdf"
                try files.moveItem(at: url, to: parent.appendingPathComponent(saved))
            }
            guard rename(slot.path, url.path) == 0 else { throw CocoaError(.fileWriteUnknown) }
            call.resolve()
        } catch { call.reject("Install failed") }
    }

    @objc func remove(_ call: CAPPluginCall) {
        do {
            let url = try target(call)
            // A spelling-only rename may still resolve the indexed path to the new file.
            if let keep = call.getString("keepPath") {
                let kept = directory.appendingPathComponent(keep)
                let oldID = try files.attributesOfItem(atPath: url.path)[.systemFileNumber] as? NSNumber
                let newID = try files.attributesOfItem(atPath: kept.path)[.systemFileNumber] as? NSNumber
                if let oldID, oldID == newID { call.resolve(); return }
            }
            try files.removeItem(at: url)
            call.resolve()
        } catch let e as NSError where e.domain == NSCocoaErrorDomain && [NSFileNoSuchFileError, NSFileReadNoSuchFileError].contains(e.code) {
            call.resolve()
        } catch { call.reject("Remove failed") }
    }
}

// Read the active path when the station area sync asks. Low Data Mode also pauses downloads.
@objc(AreaNetwork)
class AreaNetwork: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AreaNetwork"
    let jsName = "AreaNetwork"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise)]
    @objc func status(_ call: CAPPluginCall) {
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { path in
            monitor.cancel()
            call.resolve(["unmetered": path.status == .satisfied && !path.isExpensive && !path.isConstrained])
        }
        monitor.start(queue: DispatchQueue.global(qos: .utility))
    }
}
