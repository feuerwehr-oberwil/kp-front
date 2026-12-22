// The iOS-Labor's «Erfassen» tests: camera with location, dictation, document scanner, the inbox
// of the share extension. Debug builds only, like IosLab.swift.
#if DEBUG
import AVFoundation
import Capacitor
import CoreLocation
import PDFKit
import Speech
import UIKit
import VisionKit

extension IosLab {
    /// Takes one photo and resolves with a small `picture` and where it was taken.
    @objc func camera(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController, UIImagePickerController.isSourceTypeAvailable(.camera) else {
                call.reject("No camera", "failed"); return
            }
            let camera = LabCamera(call: call) { self.sheet = nil }
            self.sheet = camera
            camera.show(on: host)
        }
    }

    /// Scans pages with Apple's document camera and resolves with their number and the PDF's size.
    @objc func scan(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController, VNDocumentCameraViewController.isSupported else {
                call.reject("No document camera", "failed"); return
            }
            let scanner = LabScanner(call: call) { self.sheet = nil }
            self.sheet = scanner
            let picker = VNDocumentCameraViewController()
            picker.delegate = scanner
            host.present(picker, animated: true)
        }
    }

    /// `action`: start (`words` = terms to expect) · stop. The text so far arrives as «heard» events.
    @objc func dictate(_ call: CAPPluginCall) {
        guard call.getString("action") == "start" else { dictation?.stop(); dictation = nil; call.resolve(); return }
        let words = call.getArray("words", String.self) ?? []
        SFSpeechRecognizer.requestAuthorization { speech in
            AVAudioSession.sharedInstance().requestRecordPermission { microphone in
                DispatchQueue.main.async {
                    guard speech == .authorized, microphone else { call.reject("Speech or microphone not allowed", "denied"); return }
                    do {
                        self.dictation?.stop()
                        let dictation = try LabDictation(words: words) { text, problem in
                            self.notifyListeners("heard", data: ["text": text, "problem": problem ?? ""])
                        }
                        self.dictation = dictation
                        call.resolve(["locale": dictation.locale, "onDevice": dictation.onDevice])
                    } catch { call.reject(error.localizedDescription, "failed") }
                }
            }
        }
    }

    /// What the share extension left for the app, newest first. `clear` empties the inbox.
    @objc func inbox(_ call: CAPPluginCall) {
        guard let folder = LabInbox.folder else { call.reject("No app group", "failed"); return }
        let files = FileManager.default
        if call.getBool("clear") == true { try? files.removeItem(at: folder) }
        let found = (try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey, .creationDateKey])) ?? []
        let entries: [[String: Any]] = found.map { url in
            let info = try? url.resourceValues(forKeys: [.fileSizeKey, .creationDateKey])
            var entry: [String: Any] = ["name": LabInbox.name(of: url), "bytes": info?.fileSize ?? 0,
                                        "at": (info?.creationDate?.timeIntervalSince1970 ?? 0) * 1000]
            if let picture = UIImage(contentsOfFile: url.path)?.labPicture { entry["picture"] = picture }
            return entry
        }
        call.resolve(["entries": entries.sorted { ($0["at"] as? Double ?? 0) > ($1["at"] as? Double ?? 0) }])
    }
}

private extension UIImage {
    /// A small JPEG for the lab screen, as a data URL.
    var labPicture: String? {
        let scale = min(1, 640 / max(size.width, size.height))
        let small = preparingThumbnail(of: CGSize(width: size.width * scale, height: size.height * scale))
        return small?.jpegData(compressionQuality: 0.7).map { "data:image/jpeg;base64," + $0.base64EncodedString() }
    }
}

private final class LabCamera: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate, CLLocationManagerDelegate {
    private let call: CAPPluginCall
    private let done: () -> Void
    private let places = CLLocationManager()
    /// iOS shows «Foto benutzen» after the shutter, so the direction is looked up by the photo's time
    private var headings: [(at: Date, degrees: Double)] = []

    init(call: CAPPluginCall, done: @escaping () -> Void) {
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
        picker.delegate = self
        host.present(picker, animated: true)
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {}
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}
    func locationManager(_ manager: CLLocationManager, didUpdateHeading heading: CLHeading) {
        guard heading.headingAccuracy >= 0 else { return }
        headings.append((Date(), heading.trueHeading >= 0 ? heading.trueHeading : heading.magneticHeading))
    }

    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        let exif = (info[.mediaMetadata] as? [String: Any])?["{Exif}"] as? [String: Any]
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = "yyyy:MM:dd HH:mm:ss"
        let taken = (exif?["DateTimeOriginal"] as? String).flatMap(format.date(from:)) ?? Date()
        var result: [String: Any] = [:]
        if let place = places.location {
            result["lat"] = place.coordinate.latitude
            result["lon"] = place.coordinate.longitude
            result["accuracy"] = place.horizontalAccuracy
        }
        if let heading = headings.min(by: { abs($0.at.timeIntervalSince(taken)) < abs($1.at.timeIntervalSince(taken)) }) {
            result["heading"] = heading.degrees
        }
        if let picture = (info[.originalImage] as? UIImage)?.labPicture { result["picture"] = picture }
        call.resolve(result)
        close(picker)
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

private final class LabScanner: NSObject, VNDocumentCameraViewControllerDelegate {
    private let call: CAPPluginCall
    private let done: () -> Void
    init(call: CAPPluginCall, done: @escaping () -> Void) {
        self.call = call
        self.done = done
    }
    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
        let pdf = PDFDocument()
        for index in 0..<scan.pageCount {
            if let page = PDFPage(image: scan.imageOfPage(at: index)) { pdf.insert(page, at: pdf.pageCount) }
        }
        var result: [String: Any] = ["pages": scan.pageCount, "bytes": pdf.dataRepresentation()?.count ?? 0]
        if scan.pageCount > 0, let picture = scan.imageOfPage(at: 0).labPicture { result["picture"] = picture }
        call.resolve(result)
        close(controller)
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

/// German speech to text while the microphone runs. On the device where iOS can, so it works
/// without network and nothing leaves the phone.
final class LabDictation {
    let locale: String
    let onDevice: Bool
    private let engine = AVAudioEngine()
    private let request = SFSpeechAudioBufferRecognitionRequest()
    private var task: SFSpeechRecognitionTask?

    init(words: [String], heard: @escaping (_ text: String, _ problem: String?) -> Void) throws {
        let german = ["de-CH", "de-DE"].compactMap { SFSpeechRecognizer(locale: Locale(identifier: $0)) }
        guard let recognizer = german.first(where: \.supportsOnDeviceRecognition) ?? german.first else {
            throw CocoaError(.featureUnsupported)
        }
        locale = recognizer.locale.identifier
        onDevice = recognizer.supportsOnDeviceRecognition
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = onDevice
        request.contextualStrings = words
        if #available(iOS 16.0, *) { request.addsPunctuation = true }

        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement, options: .duckOthers)
        try session.setActive(true, options: .notifyOthersOnDeactivation)
        let input = engine.inputNode
        input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { [request] buffer, _ in request.append(buffer) }
        engine.prepare()
        try engine.start()
        task = recognizer.recognitionTask(with: request) { result, error in
            heard(result?.bestTranscription.formattedString ?? "", error?.localizedDescription)
        }
    }

    /// Ends the recording. The last words may still arrive.
    func stop() {
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        request.endAudio()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
#endif
