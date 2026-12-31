// swift-tools-version:5.9
// The rules of the crew alarm (ios/App/Crew) without a phone, on Linux and macOS: `swift test`. Not part of the app.
import PackageDescription

let package = Package(name: "CrewCheck", platforms: [.macOS(.v13)], dependencies: [
    .package(url: "https://github.com/apple/swift-crypto.git", from: "3.0.0"),
], targets: [
    .target(name: "CrewCore", dependencies: [.product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.linux]))]),
    .testTarget(name: "CrewCoreTests", dependencies: ["CrewCore"], exclude: ["vector.json"]),
])
