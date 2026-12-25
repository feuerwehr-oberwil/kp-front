// The control for the Action button, the Control Center and the Lock Screen's corner. Compiled into
// the app and the widget extension, because iOS opens the app only for an intent both know.
import AppIntents

@available(iOS 18.0, *)
struct DoorIntent: OpenIntent {
    static var title: LocalizedStringResource = "KP Front öffnen"
    @Parameter(title: "Ziel") var target: Door
    init() { target = .app }
    func perform() async throws -> some IntentResult { .result() }
}

@available(iOS 18.0, *)
enum Door: String, AppEnum {
    case app
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Ziel"
    static var caseDisplayRepresentations: [Door: DisplayRepresentation] = [.app: "KP Front"]
}
