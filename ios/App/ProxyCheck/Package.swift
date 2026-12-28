// swift-tools-version:5.9
// The app's station proxy (App/Station) behind a small web server, on Linux: the browser tests run
// the built web code against the same Swift code that runs in the app. Not part of the app.
import PackageDescription

let package = Package(name: "ProxyCheck", targets: [
    .systemLibrary(name: "CSQLite", pkgConfig: "sqlite3", providers: [.apt(["libsqlite3-dev"])]),
    .executableTarget(name: "ProxyCheck", dependencies: [.target(name: "CSQLite", condition: .when(platforms: [.linux]))]),
])
