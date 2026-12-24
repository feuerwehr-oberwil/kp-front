// Camera with place, document scanner and dictation for the Journal (web: lib/native/features ·
// Capture). iOS asks for camera, place or microphone at the first use, never before.
import AVFoundation
import Capacitor
import CoreLocation
import PDFKit
import Speech
import UIKit
import VisionKit

@objc(Capture)
class Capture: CAPPlugin, CAPBridgedPlugin {
    let identifier = "Capture"
    let jsName = "Capture"
    let pluginMethods: [CAPPluginMethod] = ["photo", "scan", "dictate"].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }
    /// what is open right now, kept alive here
    private var sheet: AnyObject?
    private var dictation: Dictation?

    @objc func photo(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard ![.denied, .restricted].contains(AVCaptureDevice.authorizationStatus(for: .video)) else { return call.reject("Camera not allowed", "denied") }
            guard let host = self.bridge?.viewController, UIImagePickerController.isSourceTypeAvailable(.camera) else { return call.reject("No camera", "failed") }
            let camera = PlacedCamera(call) { self.sheet = nil }
            self.sheet = camera
            camera.show(on: host)
        }
    }

    @objc func scan(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard ![.denied, .restricted].contains(AVCaptureDevice.authorizationStatus(for: .video)) else { return call.reject("Camera not allowed", "denied") }
            guard let host = self.bridge?.viewController, VNDocumentCameraViewController.isSupported else { return call.reject("No document camera", "failed") }
            let scanner = DocumentScanner(call) { self.sheet = nil }
            self.sheet = scanner
            let picker = VNDocumentCameraViewController()
            picker.delegate = scanner
            host.present(picker, animated: true)
        }
    }

    /// `action`: start (`words` = names to expect) · stop. The text so far arrives as «heard».
    @objc func dictate(_ call: CAPPluginCall) {
        guard call.getString("action") == "start" else {
            // kept until the next start: its last words are still on their way
            DispatchQueue.main.async { self.dictation?.stop(); call.resolve() }
            return
        }
        let words = call.getArray("words", String.self) ?? []
        SFSpeechRecognizer.requestAuthorization { speech in
            AVAudioSession.sharedInstance().requestRecordPermission { microphone in
                DispatchQueue.main.async {
                    guard speech == .authorized, microphone else { return call.reject("Speech or microphone not allowed", "denied") }
                    do {
                        self.dictation?.stop()
                        self.dictation = try Dictation(words: words) { text, final, problem in
                            var said: [String: Any] = ["text": text, "final": final]
                            if let problem { said["problem"] = problem }
                            self.notifyListeners("heard", data: said)
                        }
                        call.resolve()
                    } catch { call.reject(error.localizedDescription, "failed") }
                }
            }
        }
    }

    /// Where a photo or scan waits for the web to read it. Emptied at every start of the app.
    static let folder = FileManager.default.temporaryDirectory.appendingPathComponent("Capture", isDirectory: true)
    override func load() { Self.clear() }
    /// The page has read them by then; a new session starts with none.
    static func clear() { try? FileManager.default.removeItem(at: folder) }

    /// `account`: who was signed in when the camera opened. Nobody else gets the picture.
    fileprivate static func save(_ data: Data, _ name: String, _ mime: String, for account: String?) throws -> [String: Any] {
        guard account == KpProxy.shared.account else { throw CocoaError(.userCancelled) }
        let place = folder.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
        let file = place.appendingPathComponent(name.replacingOccurrences(of: "/", with: "-"))
        try data.write(to: file)
        // somebody else signed in meanwhile: the folder may have been emptied before this file was there
        guard account == KpProxy.shared.account else { try? FileManager.default.removeItem(at: place); throw CocoaError(.userCancelled) }
        return ["path": file.path, "name": file.lastPathComponent, "mime": mime]
    }
}

private final class PlacedCamera: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate, CLLocationManagerDelegate {
    private let call: CAPPluginCall
    private let done: () -> Void
    private let account = KpProxy.shared.account
    private let places = CLLocationManager()
    /// iOS shows «Foto benutzen» after the shutter, so place and direction are looked up by the photo's time
    private var headings: [(at: Date, degrees: Double)] = []
    private var spots: [CLLocation] = []

    init(_ call: CAPPluginCall, done: @escaping () -> Void) {
        self.call = call
        self.done = done
    }

    func show(on host: UIViewController) {
        places.delegate = self
        places.desiredAccuracy = kCLLocationAccuracyBest
        places.requestWhenInUseAuthorization()
        places.startUpdatingLocation()
        places.startUpdatingHeading()
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.modalPresentationStyle = .fullScreen // an iPad would show it as a sheet that a swipe closes without an answer
        picker.delegate = self
        host.present(picker, animated: true)
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) { spots += locations }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}
    func locationManager(_ manager: CLLocationManager, didUpdateHeading heading: CLHeading) {
        guard heading.headingAccuracy >= 0 else { return }
        headings.append((Date(), heading.trueHeading >= 0 ? heading.trueHeading : heading.magneticHeading))
    }

    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        defer { close(picker) }
        let exif = (info[.mediaMetadata] as? [String: Any])?["{Exif}"] as? [String: Any]
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = "yyyy:MM:dd HH:mm:ss"
        let taken = (exif?["DateTimeOriginal"] as? String).flatMap(format.date(from:)) ?? Date()
        func gap(_ date: Date) -> Double { abs(date.timeIntervalSince(taken)) }
        guard let data = (info[.originalImage] as? UIImage)?.jpegData(compressionQuality: 0.9),
              var result = try? Capture.save(data, "Foto.jpg", "image/jpeg", for: account) else { return call.reject("No picture", "failed") }
        result["at"] = taken.timeIntervalSince1970 * 1000
        // a place from more than a minute before is where the phone was, not the photo
        if let spot = spots.min(by: { gap($0.timestamp) < gap($1.timestamp) }), gap(spot.timestamp) < 60, spot.horizontalAccuracy >= 0 {
            result["lat"] = spot.coordinate.latitude
            result["lon"] = spot.coordinate.longitude
            result["accuracy"] = spot.horizontalAccuracy
            if let heading = headings.min(by: { gap($0.at) < gap($1.at) }) { result["heading"] = heading.degrees }
        }
        call.resolve(result)
    }
    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        call.reject("Cancelled", "cancelled")
        close(picker)
    }
    private func close(_ picker: UIImagePickerController) {
        places.stopUpdatingLocation()
        places.stopUpdatingHeading()
        picker.dismiss(animated: true)
        done()
    }
}

private final class DocumentScanner: NSObject, VNDocumentCameraViewControllerDelegate {
    private let call: CAPPluginCall
    private let done: () -> Void
    private let account = KpProxy.shared.account
    init(_ call: CAPPluginCall, done: @escaping () -> Void) {
        self.call = call
        self.done = done
    }
    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
        defer { close(controller) }
        let pdf = PDFDocument()
        for index in 0..<scan.pageCount {
            // the camera's full size makes a page of several MB; this still prints sharp
            let page = scan.imageOfPage(at: index)
            let side = max(page.size.width, page.size.height), scale = min(1, 2400 / max(side, 1))
            let small = page.preparingThumbnail(of: CGSize(width: page.size.width * scale, height: page.size.height * scale)) ?? page
            if let jpeg = small.jpegData(compressionQuality: 0.7), let image = UIImage(data: jpeg), let sheet = PDFPage(image: image) { pdf.insert(sheet, at: pdf.pageCount) }
        }
        guard pdf.pageCount > 0, let data = pdf.dataRepresentation(),
              var result = try? Capture.save(data, (call.getString("name") ?? "Dokument") + ".pdf", "application/pdf", for: account) else { return call.reject("No pages", "failed") }
        result["pages"] = pdf.pageCount
        call.resolve(result)
    }
    func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
        call.reject("Cancelled", "cancelled")
        close(controller)
    }
    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) {
        call.reject(error.localizedDescription, "failed")
        close(controller)
    }
    private func close(_ controller: UIViewController) {
        controller.dismiss(animated: true)
        done()
    }
}

/// German speech to text while the microphone runs. On the phone itself where iOS can, so it works
/// without network and nothing leaves the phone.
private final class Dictation {
    private let engine = AVAudioEngine()
    private let request = SFSpeechAudioBufferRecognitionRequest()
    private var task: SFSpeechRecognitionTask?

    init(words: [String], heard: @escaping (_ text: String, _ final: Bool, _ problem: String?) -> Void) throws {
        let german = ["de-CH", "de-DE"].compactMap { SFSpeechRecognizer(locale: Locale(identifier: $0)) }
        guard let recognizer = german.first(where: \.supportsOnDeviceRecognition) else { throw CocoaError(.featureUnsupported) }
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = true
        request.contextualStrings = Array(words.prefix(100))
        if #available(iOS 16.0, *) { request.addsPunctuation = true }

        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement, options: .duckOthers)
        try session.setActive(true, options: .notifyOthersOnDeactivation)
        let input = engine.inputNode
        input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { [request] buffer, _ in request.append(buffer) }
        engine.prepare()
        try engine.start()
        task = recognizer.recognitionTask(with: request) { result, error in
            heard(result?.bestTranscription.formattedString ?? "", result?.isFinal ?? (error != nil), result == nil ? error?.localizedDescription : nil)
        }
    }

    /// Ends the recording. The last words may still arrive.
    func stop() {
        guard engine.isRunning else { return }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        request.endAudio()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
