// swift-tools-version: 5.10
import PackageDescription

let package = Package(
    name: "TransposeBar",
    platforms: [.macOS("14.2")], // Core Audio process taps need macOS 14.2+
    targets: [
        // Real-time audio core (C API over the Signalsmith Stretch C++ library).
        .target(
            name: "AudioCore",
            path: "Sources/AudioCore",
            cxxSettings: [
                .headerSearchPath("../../Vendor"),
                .define("SIGNALSMITH_USE_ACCELERATE"),
                .unsafeFlags(["-O3"]),
            ],
            linkerSettings: [.linkedFramework("Accelerate"), .linkedFramework("CoreAudio")]
        ),
        // Key detection + music helpers (pure Swift, shared by the app and the self-test).
        .target(name: "TransposeCore", dependencies: ["AudioCore"], path: "Sources/TransposeCore"),
        // The menu-bar app.
        .executableTarget(
            name: "TransposeBar",
            dependencies: ["AudioCore", "TransposeCore"],
            path: "Sources/TransposeBar"
        ),
        // Offline self-test: `swift run SelfTest`
        .executableTarget(
            name: "SelfTest",
            dependencies: ["AudioCore", "TransposeCore"],
            path: "Sources/SelfTest"
        ),
    ],
    cxxLanguageStandard: .cxx17
)
