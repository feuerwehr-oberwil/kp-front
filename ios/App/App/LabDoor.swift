// The ways into the app from outside it: a Home or Lock Screen widget, and the control for the
// Action button, the Control Center and the Lock Screen's corner. Compiled into the app and the
// widget extension, because iOS opens the app only for an intent both know.
import AppIntents

@available(iOS 18.0, *)
struct LabDoorIntent: OpenIntent {
    static var title: LocalizedStringResource = "KP Front öffnen"
    @Parameter(title: "Ziel") var target: LabDoor
    init() { target = .app }
    @MainActor func perform() async throws -> some IntentResult {
        #if DEBUG && !WIDGETS
        IosLab.entered(by: "control")
        #endif
        return .result()
    }
}

@available(iOS 18.0, *)
enum LabDoor: String, AppEnum {
    case app
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Ziel"
    static var caseDisplayRepresentations: [LabDoor: DisplayRepresentation] = [.app: "KP Front"]
}
