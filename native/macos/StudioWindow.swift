import AppKit
import WebKit

// A separate scheme handler per window grants read access only to the chosen
// recording and the four signed application assets. No local HTTP listener.
@MainActor
final class StudioAssets: NSObject, WKURLSchemeHandler {
    static let home = URL(string: "ownvero://studio/index.html")!
    private static let chunkSize = 2 * 1024 * 1024
    private let folder: URL
    private let take: Take

    init(folder: URL, take: Take) {
        self.folder = folder
        self.take = take
    }

    func data(for url: URL) throws -> (String, Data) {
        guard url.scheme == "ownvero", url.host == "studio",
              url.user == nil, url.password == nil, url.port == nil, url.query == nil else {
            throw URLError(.noPermissionsToReadFile)
        }
        let types = ["/index.html": "text/html", "/editor.js": "text/javascript",
                     "/editor.css": "text/css", "/icon.svg": "image/svg+xml"]
        if let type = types[url.path] {
            return (type, try Data(contentsOf: folder.appending(path: url.lastPathComponent)))
        }
        if url.path == "/take" {
            let attrs = try take.movie.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
            guard attrs.isRegularFile == true, attrs.isSymbolicLink != true,
                  let size = attrs.fileSize, size > 0 else { throw URLError(.fileDoesNotExist) }
            return ("application/json", try JSONSerialization.data(withJSONObject: [
                "id": take.id.uuidString, "title": take.title, "bytes": size, "chunkSize": Self.chunkSize
            ]))
        }
        guard let index = Int(url.lastPathComponent), (0...1_000_000).contains(index),
              url.path == "/media/\(index)" else { throw URLError(.resourceUnavailable) }
        let fd = open(take.movie.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw URLError(.fileDoesNotExist) }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? file.close() }
        try file.seek(toOffset: UInt64(index * Self.chunkSize))
        guard let bytes = try file.read(upToCount: Self.chunkSize), !bytes.isEmpty else {
            throw URLError(.cannotDecodeContentData)
        }
        return ("video/mp4", bytes)
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, task.request.httpMethod == "GET" else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        do {
            let (type, bytes) = try data(for: url)
            task.didReceive(URLResponse(url: url, mimeType: type, expectedContentLength: bytes.count,
                                        textEncodingName: type == "video/mp4" ? nil : "utf-8"))
            task.didReceive(bytes)
            task.didFinish()
        } catch {
            task.didFailWithError(URLError(.cannotOpenFile))
        }
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

// Only the signed main page can enqueue a render. Backpressure keeps at most
// one source packet or frame transfer live in a given Studio window.
@MainActor
private final class MovieBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let encoder = MovieEncoder()
    private var operation: Task<Void, Never>?
    private var id: UUID?
    var rendering: Bool { id != nil }

    func stop() {
        operation?.cancel()
        id = nil
        Task { await encoder.clear() }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url == StudioAssets.home,
              message.webView?.url == StudioAssets.home, let command = try? ExportCommand(message.body) else {
            replyHandler(nil, "Invalid export request.")
            return
        }
        if command.op == "cancel" && command.job == id {
            operation?.cancel()
            if operation == nil { stop() }
            replyHandler("", nil)
            return
        }
        guard operation == nil, command.op == "open" ? id == nil : command.job == id else {
            replyHandler(nil, "The export is busy or no longer active.")
            return
        }
        id = command.job
        operation = Task {
            do {
                let result = try await encoder.handle(command)
                try Task.checkCancellation()
                if command.op == "release" { id = nil }
                operation = nil
                replyHandler(result, nil)
            } catch {
                await encoder.clear()
                id = nil
                operation = nil
                replyHandler(nil, error.localizedDescription)
            }
        }
    }
}

@MainActor
final class StudioWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    let window: NSWindow
    let web: WKWebView
    var onClose: () -> Void = {}
    private var downloads: Set<WKDownload> = []
    private let movie = MovieBridge()
    #if STUDIO_TEST
    var testDestination: URL?
    #endif

    init(take: Take, folder: URL, store: WKWebsiteDataStore? = nil) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store ?? .default()
        config.userContentController.addScriptMessageHandler(movie, contentWorld: .page, name: "movie")
        config.mediaTypesRequiringUserActionForPlayback = []
        config.setURLSchemeHandler(StudioAssets(folder: folder, take: take), forURLScheme: "ownvero")
        let desktop = NSScreen.main?.visibleFrame.size ?? CGSize(width: 1280, height: 800)
        let rect = NSRect(x: 0, y: 0, width: min(1420, desktop.width - 32), height: min(920, desktop.height - 60))
        web = WKWebView(frame: rect, configuration: config)
        window = NSWindow(contentRect: rect, styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        super.init()
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsLinkPreview = false
        window.delegate = self
        window.contentView = web
        window.isReleasedWhenClosed = false
        window.title = "Ownvero Studio  —  \(take.title)"
        window.contentMinSize = CGSize(width: 900, height: 540)
        window.center()
        web.load(URLRequest(url: StudioAssets.home))
    }

    func windowWillClose(_ notification: Notification) {
        movie.stop()
        web.stopLoading()
        onClose()
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard !downloads.isEmpty || movie.rendering else { return true }
        let message = NSAlert()
        message.messageText = movie.rendering ? "Finish or cancel the export before closing Studio." : "Finish saving before closing Studio."
        message.runModal()
        return false
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        if url == StudioAssets.home {
            decisionHandler(.allow)
        } else if url?.scheme == "blob", navigationAction.shouldPerformDownload {
            decisionHandler(.download)
        } else {
            decisionHandler(.cancel)
            if url?.absoluteString == "ownvero://studio/close" {
                DispatchQueue.main.async { [weak self] in self?.window.performClose(nil) }
            }
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        downloads.insert(download)
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        #if STUDIO_TEST
        completionHandler(testDestination)
        #else
        let panel = NSSavePanel()
        panel.title = "Save Studio export"
        panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        panel.beginSheetModal(for: window) { [weak self] result in
            guard result == .OK, let file = panel.url else {
                self?.downloads.remove(download)
                completionHandler(nil)
                return
            }
            completionHandler(file)
        }
        #endif
    }

    func downloadDidFinish(_ download: WKDownload) { downloads.remove(download) }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        guard downloads.remove(download) != nil else { return }
        #if STUDIO_TEST
        print("Failed test download", error)
        #else
        NSAlert(error: error).beginSheetModal(for: window)
        #endif
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.beginSheetModal(for: window) { response in completionHandler(response == .OK ? panel.urls : nil) }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "Continue")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { result in completionHandler(result == .alertFirstButtonReturn) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        movie.stop()
        let alert = NSAlert()
        alert.messageText = "Studio stopped. Reopen the recording to continue from your last saved edit."
        alert.beginSheetModal(for: window) { [weak self] _ in self?.window.close() }
    }
}
