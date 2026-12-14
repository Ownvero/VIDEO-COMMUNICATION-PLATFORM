import Foundation
import AVFoundation
import CoreVideo

func expect(_ condition: Bool, _ message: String) throws {
    if !condition { throw RecorderIssue("Check failed. " + message) }
}

// One second, 24 fps, a moving stripe and an audible tone. No device access.
func fixture(_ url: URL, red: Bool, width: Int = 320, height: Int = 180, sound: Bool = true) async throws {
    let base = url.deletingLastPathComponent().appending(path: UUID().uuidString)
    let video = base.appendingPathExtension("mp4")
    let audio = base.appendingPathExtension("caf")
    defer { try? FileManager.default.removeItem(at: video); try? FileManager.default.removeItem(at: audio) }
    let writer = try AVAssetWriter(outputURL: video, fileType: .mp4)
    let track = AVAssetWriterInput(mediaType: .video, outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height
    ])
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: track, sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height
    ])
    writer.add(track)
    guard writer.startWriting() else { throw writer.error ?? RecorderIssue("Encoder unavailable.") }
    writer.startSession(atSourceTime: .zero)
    for frame in 0..<24 {
        for _ in 0..<1000 where !track.isReadyForMoreMediaData { try await Task.sleep(for: .milliseconds(5)) }
        guard track.isReadyForMoreMediaData, let pool = adaptor.pixelBufferPool else {
            throw writer.error ?? RecorderIssue("Encoder stalled.")
        }
        var image: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &image)
        guard let image else { throw RecorderIssue("Cannot allocate a test frame.") }
        CVPixelBufferLockBaseAddress(image, [])
        let pixels = CVPixelBufferGetBaseAddress(image)!.assumingMemoryBound(to: UInt32.self)
        let stride = CVPixelBufferGetBytesPerRow(image) / 4
        for y in 0..<height {
            for x in 0..<width {
                pixels[y * stride + x] = x == frame * 12 ? 0xffffffff : (red ? 0xffff0000 : 0xff0000ff)
            }
        }
        CVPixelBufferUnlockBaseAddress(image, [])
        try expect(adaptor.append(image, withPresentationTime: CMTime(value: Int64(frame), timescale: 24)), "append frame")
    }
    writer.endSession(atSourceTime: CMTime(value: 24, timescale: 24))
    track.markAsFinished()
    await writer.finishWriting()
    try expect(writer.status == .completed, "fixture encoded")
    if !sound {
        try FileManager.default.moveItem(at: video, to: url)
        return
    }
    let format = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1)!
    do {
        let file = try AVAudioFile(forWriting: audio, settings: format.settings)
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 48000)!
        buffer.frameLength = 48000
        for i in 0..<48000 {
            let frequency = red ? 220.0 : 440.0
            buffer.floatChannelData![0][i] = Float(0.1 * sin(Double(i) * 2 * .pi * frequency / 48000))
        }
        try file.write(from: buffer)
    }

    let combo = AVMutableComposition()
    for (type, assetURL) in [(AVMediaType.video, video), (.audio, audio)] {
        let destination = combo.addMutableTrack(withMediaType: type, preferredTrackID: kCMPersistentTrackID_Invalid)!
        let input = AVURLAsset(url: assetURL)
        defer { withExtendedLifetime(input) {} }
        let source = try await input.loadTracks(withMediaType: type).first!
        try destination.insertTimeRange(CMTimeRange(start: .zero, duration: CMTime(value: 1, timescale: 1)),
                                        of: source, at: .zero)
    }
    guard let export = AVAssetExportSession(asset: combo, presetName: AVAssetExportPresetHighestQuality) else {
        throw RecorderIssue("Cannot produce the test movie.")
    }
    try await export.export(to: url, as: .mp4)
}

func verifyFrame(_ asset: AVAsset, at second: Double, red: Bool) async throws {
    let decoder = AVAssetImageGenerator(asset: asset)
    decoder.requestedTimeToleranceBefore = .zero
    decoder.requestedTimeToleranceAfter = .zero
    let (image, _) = try await decoder.image(at: CMTime(seconds: second, preferredTimescale: 600))
    let target = CGContext(data: nil, width: 8, height: 8, bitsPerComponent: 8, bytesPerRow: 32,
                           space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    target.draw(image, in: CGRect(x: 0, y: 0, width: 8, height: 8))
    let rgba = target.data!.assumingMemoryBound(to: UInt8.self)
    try expect(rgba[red ? 0 : 2] > 200 && rgba[red ? 2 : 0] < 50, "frame at \(second)s has expected color")
}

#if !VISUAL
@main
struct MediaTests {
    @MainActor static func main() async {
        do { try await run() }
        catch { print("FAIL  \(error)"); exit(1) }
    }

    @MainActor static func run() async throws {
        let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let library = try Catalogue(at: directory)
        let owner = try LibraryLock(in: directory)
        defer { withExtendedLifetime(owner) {} }
        var blocked = false
        do { _ = try LibraryLock(in: directory) } catch { blocked = true }
        try expect(blocked, "concurrent app process rejected")
        let abandoned = try library.begin()
        try library.discardEmpty(abandoned)
        try expect(try library.list().isEmpty, "cancelled start")
        let take = try library.begin()
        try take.expectPart(0, audio: true)
        try await fixture(take.part(0), red: true)
        try take.expectPart(1, audio: true)
        try await fixture(take.part(1), red: false)
        let reopened = try Catalogue(at: directory)
        try expect(try reopened.list().first?.id == take.id, "persisted UUID")
        try expect(try reopened.list().first?.duration == nil, "interrupted take discovered")
        try expect(try await reopened.recoverInterrupted() == 0, "automatic recovery")
        let duration = try await Movie.inspect(take.movie)
        try expect(abs(duration - 2) < 0.05, "joined duration")
        try expect(try library.list().first?.duration == duration, "committed duration")
        try await reopened.finish(take)
        try library.rename(take, to: "  Team walkthrough  ")
        try expect(try reopened.list().first?.title == "Team walkthrough", "rename persisted and trimmed")
        let title = "What's new? – 版"
        try reopened.rename(take, to: title)
        for invalid in ["   ", String(repeating: "X", count: 141), "x\nx", "a\u{0000}b"] {
            var refused = false
            do { try reopened.rename(take, to: invalid) } catch { refused = true }
            try expect(refused, "invalid name refused")
        }
        try expect(try library.list().first?.title == title, "bound title retained")
        try expect(try library.list().first?.movie == take.movie, "rename keeps original URL")
        print("PASS  SQLite display names, validation and stable file identity")
        let movie = AVURLAsset(url: take.movie)
        try await verifyFrame(movie, at: 0.5, red: true)
        try await verifyFrame(movie, at: 1.5, red: false)
        let audio = try await movie.loadTracks(withMediaType: .audio)
        try expect(audio.count == 1, "retained the audio track")
        let audioDuration = try await audio[0].load(.timeRange).duration.seconds
        try expect(abs(audioDuration - duration) < 0.05, "joined audio duration")
        print("PASS  SQLite recovery, idempotent commit, MP4 join, decoded frame order, video \(duration)s, audio \(audioDuration)s")

        if let path = ProcessInfo.processInfo.environment["OWNVERO_TEST_FIXTURE"] {
            try FileManager.default.copyItem(at: take.movie, to: URL(fileURLWithPath: path))
        }
        let single = try reopened.begin()
        try FileManager.default.copyItem(at: take.movie, to: single.part(0))
        try await reopened.finish(single)
        try expect(try Data(contentsOf: take.movie) == Data(contentsOf: single.movie), "one-take output is byte-identical")

        let broken = try reopened.begin()
        try FileManager.default.copyItem(at: take.movie, to: broken.part(0))
        try Data([0,1,2,3]).write(to: broken.part(1))
        var rejected = false
        do { try await reopened.finish(broken) } catch { rejected = true }
        try expect(rejected && FileManager.default.fileExists(atPath: broken.part(0).path), "retain parts on invalid input")
        try expect(!FileManager.default.fileExists(atPath: broken.movie.path), "no partial export")
        _ = try reopened.begin()
        try expect(try await reopened.recoverInterrupted() == 1, "failed recovery reported")
        try expect(try reopened.list().count == 3, "empty incomplete entry cleaned up")
        print("PASS  exclusive library lock, lossless single part and interrupted part preservation")

        let recovered = directory.appending(path: "Partial.mp4")
        let saved = try await Movie.saveBeginning(broken, to: recovered)
        try expect(abs(saved - duration) < 0.05, "save playable beginning")
        try expect(try Data(contentsOf: recovered) == Data(contentsOf: broken.part(0)), "saved prefix matches original")
        try expect(try Data(contentsOf: broken.part(1)) == Data([0,1,2,3]), "broken tail untouched")
        rejected = false
        do { _ = try await Movie.saveBeginning(broken, to: recovered) } catch { rejected = true }
        try expect(rejected, "no overwrite on repeated recovery")
        let missingAudio = try library.begin()
        try missingAudio.expectPart(0, audio: true)
        try await fixture(missingAudio.part(0), red: false, sound: false)
        rejected = false
        do { try await library.finish(missingAudio) } catch { rejected = true }
        try expect(rejected && FileManager.default.fileExists(atPath: missingAudio.part(0).path), "requested audio missing")
        let missingTail = try library.begin()
        try missingTail.expectPart(0, audio: true)
        try await fixture(missingTail.part(0), red: true)
        try missingTail.expectPart(1, audio: true)
        try await fixture(missingTail.part(1), red: false)
        try missingTail.expectPart(2, audio: true)
        rejected = false
        do { try await library.finish(missingTail) } catch { rejected = true }
        try expect(rejected, "missing last writer")
        let partial = directory.appending(path: "Recovered join.mp4")
        let partialSeconds = try await Movie.saveBeginning(missingTail, to: partial)
        try expect(abs(partialSeconds - 2) < 0.05, "two-part salvage")
        try await verifyFrame(AVURLAsset(url: partial), at: 0.5, red: true)
        try await verifyFrame(AVURLAsset(url: partial), at: 1.5, red: false)
        try expect(try missingTail.inventory(prefixOnly: true).parts.count == 2, "salvaged parts retained")
        print("PASS  journal checks, missing audio and non-destructive playable prefix export")

        rejected = false
        do { try DiskReserve.ensure(free: DiskReserve.minimum + 999, additional: 1000) } catch { rejected = true }
        try expect(rejected, "insufficient space")
        try DiskReserve.ensure(free: DiskReserve.minimum + 1000, additional: 1000)
        let settings = CaptureSettings()
        try expect(!settings.checkpoint && Phase.checkpointing.canStop && !Phase.checkpointing.canPause,
                   "continuous by default and stop available during checkpoints")
        try expect(try settings.resolution(size: CGSize(width: 2560, height: 1440), scale: 2) == (1920,1080), "Retina cap")
        try expect(try settings.resolution(size: CGSize(width: 849, height: 1201), scale: 1) == (848,1200), "portrait")
        try expect(clockString(7380) == "02:03:00", "time format")
        print("PASS  disk reserve, sizing and timer")
        let importURL = directory.appending(path: "Demo for onboarding.mp4")
        try FileManager.default.copyItem(at: take.movie, to: importURL)
        let imported = try await library.importMP4(importURL)
        try expect(imported.title == "Demo for onboarding" && imported.duration == duration, "file import metadata")
        try expect(try Data(contentsOf: imported.movie) == Data(contentsOf: importURL), "file import identity")
        let count = try library.list().count
        let symbolic = directory.appending(path:"indirect.mp4")
        try FileManager.default.createSymbolicLink(at:symbolic,withDestinationURL:importURL)
        for url in [broken.part(1),symbolic] {
            var refused = false
            do { _ = try await library.importMP4(url) } catch { refused = true }
            try expect(refused, "invalid file or symlink rejected")
        }
        try expect(try library.list().count == count, "failed import left no entry")
        print("PASS  local file import, source identity, safe failure and symlink rejection")
    }
}
#endif
