// Usage: ProxyCheck <port> <folder of the web code> <data folder>
// Serves the web code and hands «/api/…» and «/__kp/…» to KpProxy, as KpSchemeHandler does in the app.
import Foundation
#if canImport(Glibc)
import Glibc
#else
import Darwin
#endif

setvbuf(stdout, nil, _IOLBF, 0)
signal(SIGPIPE, SIG_IGN)
let port = UInt16(CommandLine.arguments[1])!, web = CommandLine.arguments[2]
var member: Data?
let proxy = try KpProxy(folder: URL(fileURLWithPath: CommandLine.arguments[3]), vault: .init(read: { member }, write: { member = $0 }), plainHTTP: true)

func send(_ fd: Int32, _ data: Data) -> Bool {
    data.withUnsafeBytes { raw in
        var sent = 0
        while sent < raw.count {
            let n = write(fd, raw.baseAddress! + sent, raw.count - sent)
            if n <= 0 { return false }
            sent += n
        }
        return true
    }
}

final class Client: KpSink {
    let fd: Int32, done = DispatchSemaphore(value: 0)
    var job: KpProxy.Job?
    init(_ fd: Int32) { self.fd = fd }
    func head(_ status: Int, _ headers: [String: String]) {
        let lines = headers.filter { !["connection", "content-length"].contains($0.key.lowercased()) }.map { "\($0): \($1)\r\n" }.joined()
        let length = headers.first { $0.key.lowercased() == "content-length" }.map { "Content-Length: \($0.value)\r\n" } ?? ""
        _ = send(fd, Data("HTTP/1.1 \(status) X\r\n\(lines)\(length)Connection: close\r\n\r\n".utf8))
    }
    func body(_ data: Data) { if !send(fd, data) { job?.cancel(); done.signal() } }
    func end() { done.signal() }
    /// The page sees a broken connection, as from didFailWithError.
    func fail(_ error: Error) { done.signal() }
}

let types = ["html": "text/html; charset=utf-8", "js": "text/javascript", "mjs": "text/javascript", "css": "text/css", "json": "application/json", "svg": "image/svg+xml",
             "wasm": "application/wasm", "woff2": "font/woff2", "png": "image/png", "webp": "image/webp"]

func serve(_ fd: Int32) {
    defer { shutdown(fd, Int32(SHUT_RDWR)); close(fd) }
    var data = Data(), part = [UInt8](repeating: 0, count: 65_536), split: Range<Data.Index>?
    while split == nil {
        let n = read(fd, &part, part.count)
        if n <= 0 { return }
        data.append(part, count: n)
        split = data.range(of: Data("\r\n\r\n".utf8))
    }
    let lines = String(decoding: data[..<split!.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
    let first = lines[0].split(separator: " ")
    var headers: [String: String] = [:]
    for line in lines.dropFirst() { if let c = line.firstIndex(of: ":") { headers[String(line[..<c])] = line[line.index(after: c)...].trimmingCharacters(in: .whitespaces) } }
    func header(_ name: String) -> String? { headers.first { $0.key.lowercased() == name }?.value }
    var body = Data(data[split!.upperBound...])
    let length = header("content-length").flatMap(Int.init) ?? 0
    while body.count < length { let n = read(fd, &part, part.count); if n <= 0 { return }; body.append(part, count: n) }
    let path = String(first[1])
    if path.hasPrefix("/api/") || path.hasPrefix("/__kp/") {
        let client = Client(fd)
        var request = KpRequest(method: String(first[0]), path: path, headers: headers, body: length > 0 ? body : nil)
        request.fresh = ["no-cache", "no-store"].contains(header("cache-control") ?? "")
        client.job = proxy.start(request, client)
        // a page that gives up closes its connection, as WebKit stops the task
        var byte: UInt8 = 0
        while client.done.wait(timeout: .now() + 0.05) == .timedOut {
            if recv(fd, &byte, 1, Int32(MSG_PEEK) | Int32(MSG_DONTWAIT)) == 0 { client.job?.cancel(); return }
        }
        return
    }
    let file = path.split(separator: "?")[0].removingPercentEncoding ?? "/"
    let name = file.contains("..") || (file as NSString).pathExtension.isEmpty ? "/index.html" : file
    guard let found = FileManager.default.contents(atPath: web + name) else { _ = send(fd, Data("HTTP/1.1 404 X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8)); return }
    let type = types[(name as NSString).pathExtension] ?? "application/octet-stream"
    _ = send(fd, Data("HTTP/1.1 200 OK\r\nContent-Type: \(type)\r\nContent-Length: \(found.count)\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n".utf8)) && send(fd, found)
}

#if canImport(Glibc)
let server = socket(AF_INET, Int32(SOCK_STREAM.rawValue), 0)
#else
let server = socket(AF_INET, SOCK_STREAM, 0)
#endif
var yes: Int32 = 1
setsockopt(server, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
var here = sockaddr_in()
here.sin_family = sa_family_t(AF_INET)
here.sin_port = port.bigEndian
here.sin_addr.s_addr = in_addr_t(0x7f00_0001).bigEndian
let bound = withUnsafePointer(to: &here) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(server, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
guard bound == 0, listen(server, 128) == 0 else { fatalError("port \(port) is taken") }
print("ready on http://localhost:\(port)")
while true {
    let fd = accept(server, nil, nil)
    if fd >= 0 { Thread { serve(fd) }.start() }
}
