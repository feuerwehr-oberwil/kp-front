// Expose only the shared plan directory. rename(2) replaces the old copy in one operation.
import Capacitor
import UIKit
import UniformTypeIdentifiers

class PlanBridgeController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(PlanFolder())
    }
}

@objc(PlanFolder)
class PlanFolder: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PlanFolder"
    let jsName = "PlanFolder"
    let pluginMethods: [CAPPluginMethod] = ["root", "prepare", "show", "size", "install", "remove"].map {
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

    @objc func install(_ call: CAPPluginCall) {
        do {
            let url = try target(call)
            let slot = files.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("kp-plan-copy.tmp")
            try files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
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
