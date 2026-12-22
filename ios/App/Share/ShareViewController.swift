// The share sheet's «KP Labor»: copies what was shared into the app's inbox and says so. iOS does
// not let an extension open its app, so the note asks for that.
import UIKit
import UniformTypeIdentifiers

@objc(ShareViewController)
final class ShareViewController: UIViewController {
    private let note = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        note.text = "Wird übernommen …"
        note.font = .preferredFont(forTextStyle: .title3)
        note.numberOfLines = 0
        note.textAlignment = .center
        let close = UIButton(configuration: .filled(), primaryAction: UIAction(title: "Fertig") { [weak self] _ in
            self?.extensionContext?.completeRequest(returningItems: nil)
        })
        let stack = UIStackView(arrangedSubviews: [note, close])
        stack.axis = .vertical
        stack.spacing = 20
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
            close.heightAnchor.constraint(greaterThanOrEqualToConstant: 50),
        ])
        Task { await take() }
    }

    @MainActor private func take() async {
        let items = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        var saved = 0
        for item in items {
            if let (data, name) = await Self.read(item), (try? LabInbox.save(data, name: name)) != nil { saved += 1 }
        }
        note.text = saved == items.count && saved > 0
            ? (saved == 1 ? "Übernommen. Öffne KP Labor." : "\(saved) Teile übernommen. Öffne KP Labor.")
            : "\(saved) von \(items.count) übernommen."
    }

    /// Files (photos, PDFs) as they are; links and plain text as a text file.
    private static func read(_ item: NSItemProvider) async -> (Data, String)? {
        let file = item.registeredTypeIdentifiers.compactMap(UTType.init).first {
            ($0.conforms(to: .image) || $0.conforms(to: .pdf) || $0.conforms(to: .audiovisualContent))
        }
        if let file {
            let ending = file.preferredFilenameExtension ?? "dat"
            let base = item.suggestedName ?? "Geteilt"
            return await withCheckedContinuation { done in
                _ = item.loadDataRepresentation(forTypeIdentifier: file.identifier) { data, _ in
                    done.resume(returning: data.map { ($0, base.lowercased().hasSuffix(".\(ending)") ? base : "\(base).\(ending)") })
                }
            }
        }
        for type in [UTType.url, .plainText] where item.hasItemConformingToTypeIdentifier(type.identifier) {
            let value = try? await item.loadItem(forTypeIdentifier: type.identifier)
            if let url = value as? URL { return (Data(url.absoluteString.utf8), "Link.txt") }
            if let text = value as? String { return (Data(text.utf8), "Text.txt") }
        }
        return nil
    }
}
