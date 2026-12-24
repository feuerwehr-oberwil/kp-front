// The share sheet's «KP Front»: says where the shared things go, takes a line of text, and leaves
// both in the app's box (ShareBox). iOS lets no share sheet open its app and this one has no login,
// so the app sends them when it is next in front (web: components/SharedIn).
import UIKit
import UniformTypeIdentifiers

@objc(ShareViewController)
final class ShareViewController: UIViewController, UITextViewDelegate {
    private let what = UILabel(), place = UILabel(), hint = UILabel(), text = UITextView(), empty = UILabel()
    private let save = UIButton(configuration: .filled())
    private var files: [(data: Data, name: String)] = []
    private var missing = 0
    private var reading = true
    private let now = ShareBox.Now()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        view.tintColor = UIColor(red: 0.91, green: 0.22, blue: 0.17, alpha: 1)

        let cancel = UIButton(configuration: .plain(), primaryAction: UIAction(title: "Abbrechen") { [weak self] _ in
            self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
        })
        save.addAction(UIAction(title: "Sichern") { [weak self] _ in self?.keep() }, for: .primaryActionTriggered)
        save.configuration?.title = "Sichern"
        save.isEnabled = false
        let title = UILabel()
        title.text = "In den Verlauf"
        title.font = .preferredFont(forTextStyle: .headline)
        title.textAlignment = .center
        let head = UIStackView(arrangedSubviews: [cancel, title, save])
        head.alignment = .center
        cancel.setContentHuggingPriority(.required, for: .horizontal)
        save.setContentHuggingPriority(.required, for: .horizontal)

        place.font = .preferredFont(forTextStyle: .title3)
        place.text = now.target?.name ?? "Nächster geöffneter Einsatz"
        what.font = .preferredFont(forTextStyle: .body)
        what.textColor = .secondaryLabel
        what.text = "Wird gelesen …"
        text.font = .preferredFont(forTextStyle: .body)
        text.backgroundColor = .secondarySystemBackground
        text.layer.cornerRadius = 10
        text.textContainerInset = UIEdgeInsets(top: 12, left: 10, bottom: 12, right: 10)
        text.delegate = self
        text.accessibilityLabel = "Text zum Eintrag"
        empty.text = "Text zum Eintrag (freiwillig)"
        empty.font = text.font
        empty.textColor = .placeholderText
        empty.isAccessibilityElement = false
        hint.font = .preferredFont(forTextStyle: .footnote)
        hint.textColor = .secondaryLabel
        hint.text = now.target == nil ? "Öffne in KP Front einen Einsatz und erfasse den Eintrag dort." : "Wird gesendet, sobald du KP Front öffnest."
        for label in [title, place, what, hint] { label.adjustsFontForContentSizeCategory = true; label.numberOfLines = 0 }

        let stack = UIStackView(arrangedSubviews: [head, place, what, text, hint])
        stack.axis = .vertical
        stack.spacing = 12
        stack.setCustomSpacing(4, after: place)
        stack.translatesAutoresizingMaskIntoConstraints = false
        empty.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        text.addSubview(empty)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
            stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
            head.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            text.heightAnchor.constraint(equalToConstant: 120),
            empty.topAnchor.constraint(equalTo: text.topAnchor, constant: 12),
            empty.leadingAnchor.constraint(equalTo: text.leadingAnchor, constant: 15),
        ])
        Task { await read() }
    }

    func textViewDidChange(_ textView: UITextView) { settle() }

    /// «Sichern» works once everything is read and there is something to save.
    private func settle() {
        empty.isHidden = !text.text.isEmpty
        save.isEnabled = !reading && (!files.isEmpty || !text.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    @MainActor private func read() async {
        let items = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        var words: [String] = []
        for item in items {
            switch await Self.read(item) {
            case .file(let data, let name): files.append((data, name))
            case .words(let said): words.append(said)
            case nil: missing += 1
            }
        }
        if !words.isEmpty { text.text = (words + [text.text]).filter { !$0.isEmpty }.joined(separator: "\n") }
        let count = files.count == 1 ? files[0].name : files.isEmpty ? "Text" : "\(files.count) Dateien"
        what.text = missing == 0 ? count : "\(count) – \(missing) nicht lesbar"
        reading = false
        settle()
    }

    private func keep() {
        do {
            try ShareBox.save(files, note: text.text.trimmingCharacters(in: .whitespacesAndNewlines), now)
            extensionContext?.completeRequest(returningItems: nil)
        } catch {
            hint.text = "Nicht gesichert. Versuche es noch einmal."
            hint.textColor = .systemRed
        }
    }

    private enum Part { case file(Data, String), words(String) }

    /// Pictures, recordings and documents as they are; links and plain text as words.
    private static func read(_ item: NSItemProvider) async -> Part? {
        for type in [UTType.url, .plainText] where item.hasItemConformingToTypeIdentifier(type.identifier) && !item.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            let value = try? await item.loadItem(forTypeIdentifier: type.identifier)
            if let url = value as? URL, !url.isFileURL { return .words(url.absoluteString) }
            if let text = value as? String { return .words(text) }
        }
        guard let id = item.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .data) == true && $0 != UTType.fileURL.identifier }),
              let type = UTType(id) else { return nil }
        let ending = type.preferredFilenameExtension ?? "dat"
        let base = item.suggestedName ?? "Geteilt"
        return await withCheckedContinuation { done in
            _ = item.loadDataRepresentation(forTypeIdentifier: id) { data, _ in
                done.resume(returning: data.map { .file($0, base.lowercased().hasSuffix(".\(ending)") || base.contains(".") ? base : "\(base).\(ending)") })
            }
        }
    }
}
