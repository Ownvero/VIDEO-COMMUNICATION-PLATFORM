import AppKit
import SwiftUI

// Render only our NSHostingView into a bitmap. No display, microphone or camera input.
@main
struct VisualTests {
    @MainActor static func main() async throws {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        app.finishLaunching()
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let library = try Catalogue(at: root)
        let take = try library.begin()
        try await fixture(take.part(0), red: true)
        try await library.finish(take)
        try library.rename(take, to: "Design review")
        _ = try library.begin()
        let recorder = try Recorder(catalogue: library)
        for (style, name, showLibrary) in [(NSAppearance.Name.darkAqua, "recorder-dark", false),
                                           (.aqua, "recorder-light", false),
                                           (.darkAqua, "options-dark", false),
                                           (.darkAqua, "library-dark", true)] {
            recorder.libraryVisible = showLibrary
            recorder.optionsVisible = name == "options-dark"
            let host = NSHostingView(rootView: RecorderView(recorder: recorder))
            host.appearance = NSAppearance(named: style)
            let window = NSWindow(contentRect: NSRect(origin: .zero, size: host.fittingSize),
                                  styleMask: .borderless, backing: .buffered, defer: false)
            window.appearance = host.appearance
            window.contentView = host
            try await Task.sleep(for: .milliseconds(450))
            window.setContentSize(host.fittingSize)
            window.displayIfNeeded()
            host.layoutSubtreeIfNeeded()
            let image = host.bitmapImageRepForCachingDisplay(in: host.bounds)!
            host.cacheDisplay(in: host.bounds, to: image)
            let png = image.representation(using: .png, properties: [:])!
            try png.write(to: URL(fileURLWithPath: ".build/\(name).png"))
            print("Rendered \(name) \(host.fittingSize)")
            withExtendedLifetime(window) {}
        }
    }
}
