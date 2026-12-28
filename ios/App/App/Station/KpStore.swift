// What the app keeps of a station's answers, so it opens without network: one SQLite file.
// In the browser this is the service worker's Cache Storage and tile database; WebKit gives an
// app's own pages (capacitor://) neither, so the proxy (KpProxy) keeps the copies here.
import Foundation
#if canImport(SQLite3)
import SQLite3
#else
import CSQLite
#endif

/// One kept answer. `url` is the path for the station's own answers, the full address for map tiles.
struct KpEntry {
    var at: Double
    var headers: [String: String]
    var body: Data
}

/// Not thread-safe: every call comes from the proxy's queue.
final class KpStore {
    private var db: OpaquePointer?
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    init(file: URL) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        guard sqlite3_open(file.path, &db) == SQLITE_OK else { throw CocoaError(.fileReadUnknown) }
        sqlite3_busy_timeout(db, 2000)
        run("PRAGMA auto_vacuum=INCREMENTAL")
        run("PRAGMA journal_mode=WAL")
        run("PRAGMA synchronous=NORMAL")
        run("PRAGMA secure_delete=ON")
        run("CREATE TABLE IF NOT EXISTS entries(cache TEXT, url TEXT, at REAL, headers TEXT, body BLOB, PRIMARY KEY(cache, url)) WITHOUT ROWID")
        run("CREATE INDEX IF NOT EXISTS age ON entries(cache, at)")
        run("CREATE TABLE IF NOT EXISTS facts(key TEXT PRIMARY KEY, value TEXT)")
    }

    deinit { sqlite3_close(db) }

    func entry(_ cache: String, _ url: String) -> KpEntry? {
        var found: KpEntry?
        run("SELECT at, headers, body FROM entries WHERE cache=? AND url=?", [cache, url]) { row in
            let headers = (try? JSONDecoder().decode([String: String].self, from: Data(self.text(row, 1).utf8))) ?? [:]
            let size = Int(sqlite3_column_bytes(row, 2))
            let body = sqlite3_column_blob(row, 2).map { Data(bytes: $0, count: size) } ?? Data()
            found = KpEntry(at: sqlite3_column_double(row, 0), headers: headers, body: body)
        }
        return found
    }

    /// The caches that hold this address.
    func holders(_ url: String) -> [String] { strings("SELECT cache FROM entries WHERE url=?", [url]) }

    @discardableResult
    func put(_ cache: String, _ url: String, _ entry: KpEntry) -> Bool {
        let headers = (try? JSONEncoder().encode(entry.headers)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        return run("INSERT OR REPLACE INTO entries VALUES(?,?,?,?,?)", [cache, url, entry.at, headers, entry.body])
    }

    /// Every kept address, oldest first.
    func urls(_ cache: String) -> [String] { strings("SELECT url FROM entries WHERE cache=? ORDER BY at", [cache]) }
    func names() -> [String] { strings("SELECT DISTINCT cache FROM entries", []) }

    func count(_ cache: String) -> Int {
        var n = 0
        run("SELECT count(*) FROM entries WHERE cache=?", [cache]) { n = Int(sqlite3_column_int64($0, 0)) }
        return n
    }

    /// How many went.
    @discardableResult
    func remove(_ cache: String, _ urls: [String]) -> Int {
        run("BEGIN")
        let gone = urls.reduce(0) { run("DELETE FROM entries WHERE cache=? AND url=?", [cache, $1]) ? $0 + Int(sqlite3_changes(db)) : $0 }
        run("COMMIT")
        return gone
    }

    @discardableResult
    func removeOldest(_ cache: String, _ limit: Int) -> Int {
        run("DELETE FROM entries WHERE cache=? AND url IN (SELECT url FROM entries WHERE cache=? ORDER BY at LIMIT ?)", [cache, cache, limit])
            ? Int(sqlite3_changes(db)) : 0
    }

    @discardableResult
    func drop(_ cache: String) -> Int {
        guard run("DELETE FROM entries WHERE cache=?", [cache]) else { return 0 }
        let gone = Int(sqlite3_changes(db))
        run("PRAGMA incremental_vacuum")
        return gone
    }

    /// All or nothing; false when it did not work.
    func dropAll() -> Bool {
        guard run("BEGIN IMMEDIATE") else { return false }
        guard run("DELETE FROM entries"), run("DELETE FROM facts"), run("COMMIT") else { run("ROLLBACK"); return false }
        run("PRAGMA incremental_vacuum")
        run("PRAGMA wal_checkpoint(TRUNCATE)")
        return true
    }

    func fact(_ key: String) -> String? { strings("SELECT value FROM facts WHERE key=?", [key]).first }
    func setFact(_ key: String, _ value: String?) {
        if let value { run("INSERT OR REPLACE INTO facts VALUES(?,?)", [key, value]) } else { run("DELETE FROM facts WHERE key=?", [key]) }
    }

    private func strings(_ sql: String, _ values: [Any]) -> [String] {
        var out: [String] = []
        run(sql, values) { out.append(self.text($0, 0)) }
        return out
    }

    private func text(_ row: OpaquePointer?, _ column: Int32) -> String {
        sqlite3_column_text(row, column).map { String(cString: $0) } ?? ""
    }

    @discardableResult
    private func run(_ sql: String, _ values: [Any] = [], _ row: ((OpaquePointer?) -> Void)? = nil) -> Bool {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else { return false }
        defer { sqlite3_finalize(statement) }
        for (i, value) in values.enumerated() {
            let at = Int32(i + 1)
            switch value {
            case let v as String: sqlite3_bind_text(statement, at, v, -1, Self.transient)
            case let v as Double: sqlite3_bind_double(statement, at, v)
            case let v as Int: sqlite3_bind_int64(statement, at, Int64(v))
            case let v as Data:
                if v.isEmpty { sqlite3_bind_zeroblob(statement, at, 0) }
                else { _ = v.withUnsafeBytes { sqlite3_bind_blob(statement, at, $0.baseAddress, Int32(v.count), Self.transient) } }
            default: return false
            }
        }
        while true {
            switch sqlite3_step(statement) {
            case SQLITE_ROW: row?(statement)
            case SQLITE_DONE: return true
            default: return false
            }
        }
    }
}
