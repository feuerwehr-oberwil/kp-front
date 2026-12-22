// The web view's half of the proxy: «/api/…» and «/__kp/…» of the app's page go to KpProxy,
// everything else is a file of the web code inside the app (Capacitor's own handler).
import WebKit

final class KpSchemeHandler: NSObject, WKURLSchemeHandler {
    private let proxy: KpProxy
    private let files: WKURLSchemeHandler
    private var answers: [ObjectIdentifier: Answer] = [:]

    init(proxy: KpProxy, files: WKURLSchemeHandler) {
        self.proxy = proxy
        self.files = files
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, url.path.hasPrefix("/api/") || url.path.hasPrefix("/__kp/") else {
            return files.webView(webView, start: task)
        }
        // the station answers the app's own page only
        guard let page = task.request.mainDocumentURL, page.scheme == url.scheme, page.host == url.host else {
            return task.didFailWithError(URLError(.noPermissionsToReadFile))
        }
        var request = KpRequest(method: task.request.httpMethod ?? "GET", path: Self.path(url), headers: task.request.allHTTPHeaderFields ?? [:],
                                body: task.request.httpBody ?? task.request.httpBodyStream.map(Self.read))
        request.fresh = ![.useProtocolCachePolicy, .returnCacheDataElseLoad].contains(task.request.cachePolicy)
        let id = ObjectIdentifier(task)
        let answer = Answer(task) { [weak self] in self?.answers[id] = nil }
        answers[id] = answer
        answer.job = proxy.start(request, answer)
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        guard let answer = answers.removeValue(forKey: ObjectIdentifier(task)) else { return files.webView(webView, stop: task) }
        answer.task = nil
        answer.job?.cancel()
    }

    /// Path and query exactly as the page wrote them (an encoded «:» or «/» stays encoded).
    private static func path(_ url: URL) -> String {
        let text = url.absoluteString.split(separator: "#", maxSplits: 1)[0]
        let start = text.range(of: "://").flatMap { text[$0.upperBound...].firstIndex(of: "/") }
        return start.map { String(text[$0...]) } ?? "/"
    }

    private static func read(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data(), part = [UInt8](repeating: 0, count: 65_536)
        while case let n = stream.read(&part, maxLength: part.count), n > 0 { data.append(part, count: n) }
        return data
    }

    /// Passes an answer on to the web view, on the main thread and never after the page dropped it.
    private final class Answer: KpSink {
        var task: WKURLSchemeTask?
        var job: KpProxy.Job?
        private let url: URL
        private let done: () -> Void
        init(_ task: WKURLSchemeTask, _ done: @escaping () -> Void) {
            self.task = task
            self.done = done
            url = task.request.url!
        }
        func head(_ status: Int, _ headers: [String: String]) {
            main { $0.didReceive(HTTPURLResponse(url: self.url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!) }
        }
        func body(_ data: Data) { main { $0.didReceive(data) } }
        func end() { main { $0.didFinish(); self.finish() } }
        func fail(_ error: Error) { main { $0.didFailWithError(error); self.finish() } }
        private func main(_ go: @escaping (WKURLSchemeTask) -> Void) { DispatchQueue.main.async { if let task = self.task { go(task) } } }
        private func finish() { task = nil; done() }
    }
}
