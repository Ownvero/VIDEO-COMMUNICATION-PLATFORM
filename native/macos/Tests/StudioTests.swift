import AppKit
import Foundation
import WebKit

@main
struct StudioTests {
    @MainActor static func wait(_ view: WKWebView, _ condition: String) async throws {
        for _ in 0..<150 {
            try await Task.sleep(for: .milliseconds(100))
            if (try? await view.evaluateJavaScript("Boolean(" + condition + ")")) as? Bool == true { return }
        }
        let message = try? await view.evaluateJavaScript("document.body.innerText")
        print("Timeout.", condition, message as Any)
        throw RecorderIssue("Unexpected native Studio state.")
    }
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            do { try await run(); exit(0) }
            catch { print("FAIL",error); exit(1) }
        }
        app.run()
    }
    @MainActor static func run() async throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let catalogue = try Catalogue(at: root)
        let take = try catalogue.begin()
        let original = URL(fileURLWithPath: "../../tests/native-fixture.mp4")
        try FileManager.default.copyItem(at: original, to: take.part(0))
        try await catalogue.finish(take)
        let folder = URL(fileURLWithPath: ".build/Studio")
        let files = StudioAssets(folder: folder, take: take)
        for invalid in ["https://example.invalid/take","ownvero://other/media/0",
                        "ownvero://studio/media/-1","ownvero://studio/movie.mp4","ownvero://studio/take?path=root"] {
            if (try? files.data(for: URL(string: invalid)!)) != nil { throw RecorderIssue("Unexpected read.") }
        }
        let session = UUID()
        let store = WKWebsiteDataStore(forIdentifier:session)
        defer { store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast, completionHandler: {}) }
        let studio = StudioWindow(take: take, folder: folder, store: store)
        let web = studio.web
        studio.window.setContentSize(CGSize(width: 1280, height: 760))
        studio.window.alphaValue = 0.01
        studio.window.ignoresMouseEvents = true
        studio.window.orderBack(nil)
        defer { studio.window.close() }
        let ready = "document.querySelector('[aria-label=Play]:enabled')"
        try await wait(web,ready)
        try await wait(web,"!document.body.innerText.includes('Share')")
        let pixel = "document.querySelector('canvas').getContext('2d').getImageData(60,45,1,1).data"
        try await wait(web,pixel + "[0]>150 && " + pixel + "[2]<80")
        print("PASS  local MP4 import, preview, offline scope and isolated file paths")
        try await Task.sleep(for: .milliseconds(600))
        let image = try await web.takeSnapshot(configuration:nil)
        let bitmap = NSBitmapImageRep(data:image.tiffRepresentation!)!
        try bitmap.representation(using:.png,properties:[:])!.write(to: URL(fileURLWithPath:".build/native-studio.png"))
        let choose = "window.choose = (label) => [...document.querySelectorAll('button')].find(b=>b.textContent.trim()===label).click();"
        let unedited = root.appending(path:"original.mp4")
        studio.testDestination = unedited
        _ = try await web.evaluateJavaScript(choose + "choose('Export')")
        try await wait(web,"document.querySelector('dialog[open]')")
        _ = try await web.evaluateJavaScript("choose('MP4')")
        for _ in 0..<100 {
            try await Task.sleep(for: .milliseconds(100))
            if FileManager.default.fileExists(atPath: unedited.path) { break }
        }
        guard try Data(contentsOf: unedited) == Data(contentsOf: original) else {
            throw RecorderIssue("MP4 export changed the media.")
        }
        print("PASS  unedited MP4 is byte-identical")
        _ = try await web.evaluateJavaScript(choose + """
        const head=document.querySelector('[aria-label=Playhead]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(head,1.25);
        head.dispatchEvent(new Event("input",{bubbles:true}));
        """)
        try await wait(web,"[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Split'&&!b.disabled)")
        try await wait(web,pixel + "[2]>150 && " + pixel + "[0]<80")
        _ = try await web.evaluateJavaScript("choose('Split')")
        try await wait(web,"document.querySelectorAll('.clip').length===2 && document.body.innerText.includes('Saved locally')")
        _ = try await web.evaluateJavaScript("document.body.dataset.firstPage='true'")
        web.reload()
        try await wait(web,"!document.body.dataset.firstPage")
        try await wait(web,"document.querySelectorAll('.clip').length===2 && " + ready)
        print("PASS  edit, local autosave and reopen")
        studio.testDestination = root.appending(path:"export.ownvero")
        _ = try await web.evaluateJavaScript(choose + "choose('Export')")
        try await wait(web,"document.querySelector('dialog[open]')")
        try await wait(web,"document.querySelector('dialog').innerText.includes('Chrome') && ![...document.querySelectorAll('dialog button')].some(b=>['MP4','WebM'].includes(b.textContent.trim()))")
        print("PASS  edited WebKit video encoding unavailable with transfer guidance")
        _ = try await web.evaluateJavaScript("choose('Editable project')")
        for _ in 0..<100 {
            try await Task.sleep(for: .milliseconds(100))
            if let data = try? Data(contentsOf:studio.testDestination!), data.starts(with:Data("OVR1".utf8)) {
                print("PASS  native download of editable project")
                return
            }
        }
        throw RecorderIssue("Download did not finish.")
    }

}
