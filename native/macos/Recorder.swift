import AppKit
import AVFoundation
import ScreenCaptureKit
import SwiftUI
import UniformTypeIdentifiers

enum Source: String, CaseIterable {
    case display = "Display", window = "Window", app = "App"

    var mode: SCContentSharingPickerMode {
        switch self {
        case .display: return .singleDisplay
        case .window: return .singleWindow
        case .app: return .singleApplication
        }
    }

    var symbol: String {
        switch self {
        case .display: return "display"
        case .window: return "macwindow"
        case .app: return "square.stack"
        }
    }
}

struct CaptureSettings {
    var source = Source.display
    var mic = false
    var sound = false
    var fps = 30
    var height = 1080
    var cursor = true
    var clicks = false
    var countdown = true
    var minimize = true
    var checkpoint = false

    func resolution(size: CGSize, scale: Double) throws -> (Int, Int) {
        let w = size.width * scale
        let h = size.height * scale
        guard w.isFinite, h.isFinite, w >= 16, h >= 16 else {
            throw RecorderIssue("Choose a larger window or another display.")
        }
        // Keep either orientation within the selected 16:9 envelope. Never upscale.
        let factor = min(1, Double(height) / min(w, h), Double(height) * 16 / 9 / max(w, h))
        let width = Int(w * factor / 2) * 2
        let height = Int(h * factor / 2) * 2
        guard width >= 16, height >= 16 else { throw RecorderIssue("The selected area is too narrow.") }
        return (width, height)
    }

    func configuration(for filter: SCContentFilter) throws -> SCStreamConfiguration {
        let config = SCStreamConfiguration()
        (config.width, config.height) = try resolution(size: filter.contentRect.size,
                                                        scale: Double(filter.pointPixelScale))
        config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
        config.preservesAspectRatio = true
        config.queueDepth = 5
        config.showsCursor = cursor
        config.showMouseClicks = clicks && cursor
        if config.showMouseClicks { config.pixelFormat = kCVPixelFormatType_32BGRA }
        config.capturesAudio = sound
        config.excludesCurrentProcessAudio = true
        config.captureMicrophone = mic
        config.streamName = "Ownvero"
        return config
    }
}

func clockString(_ seconds: Double) -> String {
    let count = seconds.isFinite ? max(0, Int(seconds)) : 0
    return String(format: "%02d:%02d:%02d", count / 3600, count / 60 % 60, count % 60)
}

enum Phase: String {
    case idle = "Ready", permission = "Checking access", picking = "Select a source"
    case importing = "Importing MP4"
    case countdown = "Starting in", starting = "Starting", recording = "Recording"
    case checkpointing = "Closing recording part"
    case pausing = "Pausing", paused = "Paused", stopping = "Stopping", saving = "Saving"
    var canPause: Bool { self == .recording || self == .paused }
    var canStop: Bool { canPause || self == .starting || self == .pausing || self == .checkpointing }
    var canCancel: Bool { self == .countdown || self == .picking }
}

@MainActor
final class Recorder: NSObject, ObservableObject, SCContentSharingPickerObserver, SCStreamDelegate, SCRecordingOutputDelegate {
    @Published var settings = CaptureSettings()
    @Published private(set) var phase: Phase = .idle
    @Published private(set) var clock = "00:00:00"
    @Published private(set) var remaining = 0
    @Published private(set) var takes: [Take] = []
    @Published private(set) var resolution = ""
    @Published var issue: String?
    @Published var libraryVisible = false
    @Published var optionsVisible = false

    let catalogue: Catalogue
    var showWindow: () -> Void = {}
    var edit: (Take) -> Void = { _ in }
    var hideWindow: () -> Void = {}
    private var current: Take?
    private var stream: SCStream?
    private var output: SCRecordingOutput?
    private var part = 0
    private var completed: Double = 0
    private var stopped = false
    private var partBytes: Int64 = 0
    private var timer: Task<Void, Never>?
    private var attempt = UUID()

    init(catalogue: Catalogue) throws {
        self.catalogue = catalogue
        super.init()
        takes = try catalogue.list()
        libraryVisible = takes.contains { $0.duration == nil }
    }

    func start() {
        guard phase == .idle else { return }
        issue = nil
        phase = .permission
        libraryVisible = false
        Task {
            do {
                try DiskReserve.check(catalogue.root)
                if settings.mic {
                    guard await AVCaptureDevice.requestAccess(for: .audio),
                          AVCaptureDevice.default(for: .audio) != nil else {
                        throw RecorderIssue("Microphone unavailable. Connect a mic and allow access in System Settings, or turn off the microphone.")
                    }
                }
                var config = SCContentSharingPickerConfiguration()
                config.allowedPickerModes = settings.source.mode
                config.allowsChangingSelectedContent = false
                if let id = Bundle.main.bundleIdentifier { config.excludedBundleIDs = [id] }
                let picker = SCContentSharingPicker.shared
                picker.defaultConfiguration = config
                picker.maximumStreamCount = 1
                picker.add(self)
                picker.isActive = true
                phase = .picking
                picker.present()
            } catch {
                phase = .idle
                issue = error.localizedDescription
            }
        }
    }

    private func dismissPicker() {
        SCContentSharingPicker.shared.remove(self)
        SCContentSharingPicker.shared.isActive = false
    }

    func cancel() {
        guard phase.canCancel else { return }
        attempt = UUID()
        dismissPicker()
        phase = .idle
        showWindow()
    }

    private func selected(_ filter: SCContentFilter) async {
        guard phase == .picking else { return }
        let ticket = attempt
        phase = .countdown
        do {
            let config = try settings.configuration(for: filter)
            resolution = "\(config.width) × \(config.height) · \(settings.fps) fps"
            if settings.countdown {
                for value in [3, 2, 1] {
                    remaining = value
                    try await Task.sleep(for: .seconds(1))
                    guard attempt == ticket else { return }
                }
            }

            phase = .starting
            stopped = false
            partBytes = 0
            completed = 0
            clock = clockString(0)
            part = 0
            current = try catalogue.begin()
            let capture = SCStream(filter: filter, configuration: config, delegate: self)
            stream = capture
            try attach()
            if settings.minimize { hideWindow() }
            try await capture.startCapture()
        } catch {
            guard attempt == ticket else { return }
            await interrupt(error)
        }
    }

    private func attach() throws {
        guard let stream, let current else { throw RecorderIssue("The recording session has ended.") }
        try DiskReserve.check(catalogue.root, additional: partBytes)
        let config = SCRecordingOutputConfiguration()
        guard config.availableVideoCodecTypes.contains(.h264), config.availableOutputFileTypes.contains(.mp4) else {
            throw RecorderIssue("H.264 recording is unavailable on this Mac.")
        }
        config.outputURL = current.part(part)
        config.videoCodecType = .h264
        config.outputFileType = .mp4
        let next = SCRecordingOutput(configuration: config, delegate: self)
        try current.expectPart(part, audio: settings.mic || settings.sound)
        try stream.addRecordingOutput(next)
        output = next
        part += 1
        watchOutput(next)
    }

    private func watchOutput(_ active: SCRecordingOutput) {
        timer?.cancel()
        timer = Task { [weak self] in
            var idleTicks = 0
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
                guard let self, self.output === active else { return }
                let duration = active.recordedDuration.seconds
                self.clock = clockString(self.completed + (duration.isFinite ? duration : 0))
                if self.phase == .recording {
                    idleTicks = 0
                    // Reserve join space before closing even the first automatic part.
                    let joining = self.part > 1 || self.settings.checkpoint
                    let extra = joining ? self.partBytes + max(0, Int64(active.recordedFileSize)) : 0
                    do { try DiskReserve.check(self.catalogue.root, additional: extra) }
                    catch { self.issue = error.localizedDescription; self.stop(); continue }
                    if self.settings.checkpoint, duration.isFinite, duration >= 120, let stream = self.stream {
                        self.phase = .checkpointing
                        do { try stream.removeRecordingOutput(active) }
                        catch { await self.interrupt(error); return }
                    }
                } else {
                    idleTicks += 1
                    if idleTicks > 20 {
                        await self.interrupt(RecorderIssue("The recorder stopped responding. Check the library for saved parts."))
                        return
                    }
                }
            }
        }
    }

    func pauseOrResume() {
        do {
            if phase == .recording, let output, let stream {
                phase = .pausing
                try stream.removeRecordingOutput(output)
            } else if phase == .paused {
                phase = .starting
                try attach()
            }
        } catch { Task { await interrupt(error) } }
    }

    func stop() {
        guard phase.canStop, let capture = stream else { return }
        phase = .stopping
        Task {
            do {
                try await capture.stopCapture()
                guard stream === capture else { return }
                stopped = true
                if output == nil { await save() }
            } catch {
                if stream === capture { await interrupt(error) }
            }
        }
    }

    private func reset() {
        timer?.cancel()
        timer = nil
        output = nil
        stream = nil
        attempt = UUID()
        dismissPicker()
        current = nil
    }

    private func save() async {
        guard let take = current else { return }
        phase = .saving
        reset()
        showWindow()
        await complete(take)
    }

    func recoverInterrupted() {
        guard phase == .idle, takes.contains(where: { $0.duration == nil }) else { return }
        phase = .saving
        Task {
            do {
                if try await catalogue.recoverInterrupted() > 0 {
                    issue = "Some recordings need attention. Free up disk space and choose Recover to retry, or use Recording actions to save the playable beginning."
                }
            } catch { issue = error.localizedDescription }
            refreshLibrary()
        }
    }

    func chooseMovie() {
        guard phase == .idle else { return }
        let panel = NSOpenPanel()
        panel.title = "Import a movie"
        panel.prompt = "Import & Edit"
        panel.message = "Copy an MP4 up to 1 GB to this Mac’s Ownvero library and open it in Studio."
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.resolvesAliases = false
        panel.allowedContentTypes = [.mpeg4Movie]
        guard panel.runModal() == .OK, let source = panel.url, phase == .idle else { return }
        phase = .importing
        issue = nil
        Task {
            do {
                let imported = try await catalogue.importMP4(source)
                refreshLibrary()
                edit(imported)
            } catch {
                refreshLibrary()
                issue = error.localizedDescription
            }
        }
    }

    func rename(_ take: Take, to name: String) {
        do {
            try catalogue.rename(take, to: name)
            takes = try catalogue.list()
        } catch { issue = error.localizedDescription }
    }

    func recover(_ take: Take) {
        guard phase == .idle, take.duration == nil else { return }
        issue = nil
        phase = .saving
        Task { await complete(take) }
    }

    func saveBeginning(_ take: Take) {
        guard phase == .idle, take.duration == nil else { return }
        let save = NSSavePanel()
        save.title = "Save playable beginning"
        save.message = "Save a separate MP4 up to the first missing or unreadable part. Audio or later sections may be absent. The original parts will stay in the library."
        save.allowedContentTypes = [.mpeg4Movie]
        save.nameFieldStringValue = "Recovered-" + take.movie.lastPathComponent
        guard save.runModal() == .OK, let destination = save.url, phase == .idle else { return }
        issue = nil
        phase = .saving
        Task {
            do {
                let seconds = try await Movie.saveBeginning(take, to: destination)
                issue = "Saved \(clockString(seconds)) as a separate copy. Check the audio and ending before sharing."
            } catch { issue = error.localizedDescription }
            refreshLibrary()
        }
    }

    private func complete(_ take: Take) async {
        do { try await catalogue.finish(take) }
        catch { issue = error.localizedDescription }
        refreshLibrary()
    }

    private func refreshLibrary() {
        do { takes = try catalogue.list() }
        catch { issue = error.localizedDescription }
        phase = .idle
        libraryVisible = !takes.isEmpty
    }

    private func interrupt(_ error: Error) async {
        guard phase != .idle && phase != .saving else { return }
        let oldCapture = stream
        let take = current
        phase = .saving
        reset()
        issue = error.localizedDescription
        showWindow()
        try? await oldCapture?.stopCapture()
        if let take { try? catalogue.discardEmpty(take) }
        refreshLibrary()
    }

    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
        Task { @MainActor in
            if stream == nil { await selected(filter) }
        }
    }

    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        Task { @MainActor in if phase == .picking { cancel() } }
    }

    nonisolated func contentSharingPickerStartDidFailWithError(_ error: Error) {
        Task { @MainActor in if phase == .picking { cancel(); issue = error.localizedDescription } }
    }

    nonisolated func stream(_ stream: SCStream, didStopWithError error: Error) {
        Task { @MainActor in if self.stream === stream { await interrupt(error) } }
    }

    nonisolated func recordingOutputDidStartRecording(_ recordingOutput: SCRecordingOutput) {
        Task { @MainActor in
            guard output === recordingOutput, phase == .starting else { return }
            phase = .recording
        }
    }

    nonisolated func recordingOutput(_ recordingOutput: SCRecordingOutput, didFailWithError error: Error) {
        Task { @MainActor in if output === recordingOutput { await interrupt(error) } }
    }

    nonisolated func recordingOutputDidFinishRecording(_ recordingOutput: SCRecordingOutput) {
        Task { @MainActor in
            guard output === recordingOutput else { return }
            timer?.cancel()
            output = nil
            let duration = recordingOutput.recordedDuration.seconds
            if duration.isFinite { completed += duration }
            partBytes += max(0, Int64(recordingOutput.recordedFileSize))
            clock = clockString(completed)
            if phase == .pausing {
                phase = .paused
            } else if phase == .checkpointing {
                // Stop may have won the race while this output was finalising.
                // Only the checkpointing state is allowed to open the next part.
                phase = .starting
                do { try attach() }
                catch { await interrupt(error) }
            } else if phase == .stopping {
                if stopped { await save() }
            } else {
                await interrupt(RecorderIssue("Capture ended unexpectedly. Recover the saved movie from the library."))
            }
        }
    }
}
