// The one place the app and its extensions share: files and keychain of the app group.
import Foundation

enum AppGroup {
    static let id: String = {
        var id = Bundle.main.bundleIdentifier ?? ""
        // an extension's ID is the app's plus one part
        if Bundle.main.bundlePath.hasSuffix(".appex") { id = id.split(separator: ".").dropLast().joined(separator: ".") }
        return "group.\(id)"
    }()
    static var folder: URL? { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: id) }
}
