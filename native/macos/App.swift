import AppKit
import Combine
import SwiftUI

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private var recorder: Recorder!
    private var window: NSWindow!
    private var status: NSStatusItem!
    private var subscription: AnyCancellable?
    private var quitPending = false
    private var editors: [UUID: StudioWindow] = [:]
    private var lock: LibraryLock?

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                   appropriateFor: nil, create: true)
            let catalogue = try Catalogue(at: base.appending(path: "Ownvero/Recordings"))
            lock = try LibraryLock(in: catalogue.root)
            recorder = try Recorder(catalogue: catalogue)
        } catch {
            NSAlert(error: error).runModal()
            NSApp.terminate(nil)
            return
        }

        let host = NSHostingView(rootView: RecorderView(recorder: recorder))
        host.sizingOptions = [.minSize, .maxSize, .intrinsicContentSize]
        window = NSWindow(contentRect: NSRect(origin: .zero, size: host.fittingSize),
                          styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "Ownvero"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.backgroundColor = NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
                ? NSColor(srgbRed: 0.078, green: 0.081, blue: 0.092, alpha: 1)
                : NSColor.white
        }
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.center()
        recorder.edit = { [weak self] take in self?.openStudio(take) }
        recorder.showWindow = { [weak self] in self?.showWindow() }
        recorder.hideWindow = { [weak self] in self?.window.orderOut(nil) }

        status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        status.menu = NSMenu()
        status.menu?.delegate = self
        let menu = NSMenu()
        let root = NSMenuItem()
        menu.addItem(root)
        root.submenu = NSMenu()
        root.submenu?.delegate = self
        let edit = NSMenu(title: "Edit")
        for (label, action, key) in [("Undo","undo:","z"), ("Redo","redo:","Z"), ("Cut","cut:","x"), ("Copy","copy:","c"),
                                      ("Paste","paste:","v"), ("Select All","selectAll:","a")] {
            edit.addItem(withTitle: label, action: NSSelectorFromString(action), keyEquivalent: key)
        }
        let item = NSMenuItem()
        menu.addItem(item)
        item.submenu = edit
        NSApp.mainMenu = menu

        subscription = recorder.objectWillChange.sink { [weak self] _ in
            DispatchQueue.main.async { self?.refresh() }
        }
        refresh()
        showWindow()
        recorder.recoverInterrupted()
    }

    private func openStudio(_ take: Take) {
        guard let resources = Bundle.main.resourceURL else { return }
        if let open = editors[take.id] {
            open.window.makeKeyAndOrderFront(nil)
            return
        }
        let studio = StudioWindow(take: take, folder: resources.appending(path: "Studio"))
        editors[take.id] = studio
        studio.onClose = { [weak self] in
            self?.editors[take.id] = nil
            self?.showWindow()
        }
        studio.window.makeKeyAndOrderFront(nil)
    }

    private func refresh() {
        let phase = recorder.phase
        let title = phase.canStop ? " " + recorder.clock : (phase == .countdown ? " \(recorder.remaining)" : "")
        let symbol = phase == .paused ? "pause.circle" : (phase.canStop ? "record.circle.fill" : "record.circle")
        let button = status.button
        button?.font = .monospacedDigitSystemFont(ofSize: 12, weight: .medium)
        button?.image = NSImage(systemSymbolName: symbol, accessibilityDescription: "Ownvero \(phase.rawValue)")
        button?.imagePosition = .imageLeading
        button?.contentTintColor = phase == .recording ? .systemRed : nil
        button?.title = title
        button?.toolTip = "Ownvero · \(phase.rawValue)\(title)"

        let needed = window.contentView?.fittingSize ?? .zero
        if needed.height > 0 && needed != window.contentView?.frame.size {
            let oldTop = window.frame.maxY
            window.setContentSize(needed)
            let top = min(oldTop, window.screen?.visibleFrame.maxY ?? oldTop)
            let bottom = window.screen?.visibleFrame.minY ?? 0
            window.setFrameTopLeftPoint(NSPoint(x: window.frame.minX, y: max(top, bottom + window.frame.height)))
        }
        if quitPending && phase == .idle {
            quitPending = false
            NSApp.reply(toApplicationShouldTerminate: recorder.issue == nil)
        }
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        func command(_ title: String, _ action: Selector, _ key: String = "") {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
            item.target = self
            menu.addItem(item)
        }
        command("Show Ownvero", #selector(showWindow))
        let phase = recorder.phase
        if phase == .idle {
            command("Record \(recorder.settings.source.rawValue.lowercased())…", #selector(record), "r")
            command("Import MP4…", #selector(importMP4), "o")
            command("Library", #selector(library))
        }
        if phase.canCancel { command("Cancel", #selector(cancel)) }
        if phase.canPause {
            command(phase == .paused ? "Resume" : "Pause", #selector(pause), "P")
        }
        if phase.canStop { command("Stop & save", #selector(stop), ".") }
        menu.addItem(.separator())
        command("Close window", #selector(hide), "w")
        command("Quit Ownvero", #selector(quit), "q")
    }

    @objc private func record() { showWindow(); recorder.start() }
    @objc private func importMP4() { showWindow(); recorder.chooseMovie() }
    @objc private func library() { recorder.libraryVisible = true; showWindow() }
    @objc private func pause() { recorder.pauseOrResume() }
    @objc private func stop() { recorder.stop() }
    @objc private func cancel() { recorder.cancel() }
    @objc private func quit() { NSApp.terminate(nil) }
    @objc private func hide() { NSApp.keyWindow?.performClose(nil) }
    @objc private func showWindow() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showWindow()
        return true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard editors.values.allSatisfy({ $0.windowShouldClose($0.window) }) else { return .terminateCancel }
        guard let recorder, recorder.phase != .idle else { return .terminateNow }
        if recorder.phase.canCancel { recorder.cancel(); return .terminateNow }
        if recorder.phase == .permission { return .terminateCancel }
        if recorder.phase.canStop {
            let alert = NSAlert()
            alert.messageText = "Stop recording and save before quitting?"
            alert.addButton(withTitle: "Stop, save & quit")
            alert.addButton(withTitle: "Keep open")
            guard alert.runModal() == .alertFirstButtonReturn else { return .terminateCancel }
            if recorder.phase == .idle { return .terminateCancel }
            recorder.stop()
        }
        quitPending = true
        return .terminateLater
    }
}

@main
struct Ownvero {
    @MainActor static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.setActivationPolicy(.regular)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
