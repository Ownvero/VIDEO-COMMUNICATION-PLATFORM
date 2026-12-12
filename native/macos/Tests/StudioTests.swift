import AppKit
import Foundation
import AVFoundation
import WebKit

// WebKit can create its destination before it writes a complete file.
// Forward the real delegate callbacks, then inspect media only after finish.
@MainActor
private final class DownloadObserver: NSObject, WKNavigationDelegate, WKDownloadDelegate {
    let studio: StudioWindow
    var result: Result<Void, Error>?

    init(_ studio: StudioWindow) {
        self.studio = studio
        super.init()
        studio.web.navigationDelegate = self
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        studio.webView(webView, decidePolicyFor: action, decisionHandler: decisionHandler)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        studio.webView(webView, navigationAction: navigationAction, didBecome: download)
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        studio.download(download, decideDestinationUsing: response,
                        suggestedFilename: suggestedFilename, completionHandler: completionHandler)
    }

    func downloadDidFinish(_ download: WKDownload) {
        studio.downloadDidFinish(download)
        result = .success(())
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        studio.download(download, didFailWithError: error, resumeData: resumeData)
        result = .failure(error)
    }
}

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
    @MainActor static func export(_ studio: StudioWindow, format: String = "MP4") async throws {
        let web = studio.web
        let observer = DownloadObserver(studio)
        defer { web.navigationDelegate = studio }
        _ = try await web.evaluateJavaScript("choose('\(format)')")
        for _ in 0..<600 {
            if let result = observer.result { return try result.get() }
            if try await web.evaluateJavaScript("!!document.querySelector('dialog [role=alert]')") as? Bool == true { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        print(try await web.evaluateJavaScript("document.querySelector('dialog')?.innerText") as Any)
        throw RecorderIssue("Download did not finish: \(format)")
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
        try await protocolChecks()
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
        try await export(studio)
        guard try Data(contentsOf: unedited) == Data(contentsOf: original) else {
            throw RecorderIssue("MP4 export changed the media.")
        }
        print("PASS  unedited MP4 is byte-identical")
        _ = try await web.evaluateJavaScript(choose + """
        const head=document.querySelector('[aria-label=Playhead]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(head,1.0);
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
        _ = try await web.evaluateJavaScript(choose + """
        document.querySelector('[aria-label="Move clip right"]').click()
        """)
        try await wait(web,"document.querySelector('[aria-label=Playhead]').valueAsNumber>0.9")
        _ = try await web.evaluateJavaScript("choose('Add privacy mask')")
        try await wait(web,"document.querySelector('.mask')")
        _ = try await web.evaluateJavaScript("""
        function change(name,x) {
            const slider = document.querySelector('input[aria-label="'+name+'"]');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider,x);
            slider.dispatchEvent(new Event('input',{bubbles:true}));
        }
        change('Volume',60);
        """)
        _ = try await web.evaluateJavaScript("change('Fade in and out',0.35)")
        try await wait(web,"document.body.innerText.includes('Saved locally')")
        _ = try await web.evaluateJavaScript(choose + "choose('Export')")
        try await wait(web,"document.querySelector('dialog[open]')")
        let edited = root.appending(path:"edited.mp4")
        studio.testDestination = edited
        try await export(studio)
        try await RenderedMovie.verify(edited)
        _ = try await web.evaluateJavaScript("""
        const trimEnd = document.querySelector('[aria-label="Trim end"]')
        trimEnd.value='0.88'
        trimEnd.dispatchEvent(new FocusEvent('focusout',{bubbles:true}))
        """)
        try await wait(web,"document.querySelector('[aria-label=Playhead]').max==='1.88' && document.body.innerText.includes('Saved locally')")
        let trimmed = root.appending(path:"trimmed.mp4")
        studio.testDestination = trimmed
        _ = try await web.evaluateJavaScript("choose('Export')")
        try await wait(web,"document.querySelector('dialog[open]')")
        try await export(studio)
        let duration = try await Movie.inspect(trimmed)
        try expect(abs(duration - 1.88) < 0.01, "trim duration")
        print("PASS  fractional trim to",duration,"seconds")
        studio.testDestination = root.appending(path:"export.ownvero")
        _ = try await web.evaluateJavaScript(choose + "choose('Export')")
        try await wait(web,"document.querySelector('dialog[open]')")
        try await export(studio, format: "Editable project")
        try expect(try Data(contentsOf: studio.testDestination!).starts(with: Data("OVR1".utf8)), "project header")
        print("PASS  native download of editable project")
        try await highDefinition(catalogue, folder: folder, root: root, store: store, choose: choose)
    }

    @MainActor static func highDefinition(_ catalogue: Catalogue, folder: URL, root: URL,
                                           store: WKWebsiteDataStore, choose: String) async throws {
        let source = root.appending(path:"Silent 1080p.mp4")
        try await fixture(source,red:true,width:1920,height:1080,sound:false)
        let take = try await catalogue.importMP4(source)
        let studio = StudioWindow(take:take,folder:folder,store:store)
        let web = studio.web
        studio.window.setContentSize(CGSize(width: 1280, height: 760))
        studio.window.alphaValue = 0.01
        studio.window.ignoresMouseEvents = true
        studio.window.orderBack(nil)
        defer { studio.window.close() }
        try await wait(web,"document.querySelector('[aria-label=Play]:enabled')")
        _ = try await web.evaluateJavaScript(choose + "choose('Add privacy mask')")
        try await wait(web,"document.querySelector('.mask') && document.body.innerText.includes('Saved locally')")
        let destination = root.appending(path:"movie1080.mp4")
        studio.testDestination = destination
        _ = try await web.evaluateJavaScript("choose('Export')")
        try await wait(web,"document.querySelector('dialog[open]')")
        _ = try await web.evaluateJavaScript("choose('MP4')")
        try await wait(web,"document.querySelector('dialog progress')")
        _ = try await web.evaluateJavaScript("choose('Cancel export')")
        try await wait(web,"!document.querySelector('dialog[open]')")
        try await Task.sleep(for:.milliseconds(350))
        try expect(!FileManager.default.fileExists(atPath: destination.path), "cancelled movie wrote a file")
        print("PASS  cancelled export produces no download")
        _ = try await web.evaluateJavaScript("choose('Export')")
        try await wait(web,"document.querySelector('dialog[open]')")
        let started = Date()
        try await export(studio)
        let output = AVURLAsset(url:destination)
        try expect(try await output.loadTracks(withMediaType:.audio).isEmpty, "no spurious audio track")
        let video = try await output.loadTracks(withMediaType:.video).first!
        try expect(try await video.load(.naturalSize) == CGSize(width:1920,height:1080), "HD dimensions")
        try expect(abs(try await Movie.inspect(destination) - 1) < 0.01, "silent movie duration")
        print("PASS  import to Studio, retry after cancellation, silent 1080p MP4 in \(Date().timeIntervalSince(started))s")
    }

    static func protocolChecks() async throws {
        let encoder = MovieEncoder()
        let id = UUID().uuidString
        func command(_ op: String, _ payload: String = "") throws -> ExportCommand {
            try ExportCommand(["job":id, "op":op, "payload":payload, "index":0, "offset":0])
        }
        let valid = """
        {"width":320,"height":180,"frames":24,"gain":1,"fade":0,"clips":[{"source":0,"start":0,"end":1}],
         "inputs":[{"mime":"video/mp4","bytes":32,"video":true}]}
        """
        let invalid = valid.replacingOccurrences(of:"320", with:"24000")
        for packet in [try command("open",invalid),try command("read")] {
            do { _ = try await encoder.handle(packet) } catch { continue }
            throw RecorderIssue("Unexpected protocol success.")
        }
        for packet in [try command("upload","AA=="),try command("prepare"),try command("append"),try command("finish")] {
            _ = try await encoder.handle(command("open",valid))
            do { _ = try await encoder.handle(packet) } catch { continue }
            throw RecorderIssue("Malformed packet accepted.")
        }
        print("PASS  oversized dimensions, expired job, missing bytes, early frame and incomplete movie rejected")
    }

}
