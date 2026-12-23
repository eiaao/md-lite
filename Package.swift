// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "DocDazi",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "DocDazi", targets: ["DocDazi"]),
        .executable(name: "DocDaziQuickLook", targets: ["DocDaziQuickLook"])
    ],
    dependencies: [.package(url: "https://github.com/swiftlang/swift-markdown.git", from: "0.5.0")],
    targets: [
        .executableTarget(name: "DocDazi", dependencies: [.product(name: "Markdown", package: "swift-markdown")]),
        // Finder's Quick Look preview. An app extension starts in NSExtensionMain, not in main.swift.
        .executableTarget(
            name: "DocDaziQuickLook",
            dependencies: [.product(name: "Markdown", package: "swift-markdown")],
            linkerSettings: [.unsafeFlags(["-Xlinker", "-e", "-Xlinker", "_NSExtensionMain", "-Xlinker", "-application_extension"])]
        ),
        .testTarget(name: "DocDaziTests", dependencies: ["DocDazi"])
    ]
)
