import AVFoundation
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

// The export protocol carries bytes and validated timeline indices. A project
// cannot specify local filenames, remote media references or an output path.
private let chunkSize = 1 << 20
private let fps: Int32 = 24
private let maxBytes = 1 << 30
private func mediaTime(_ seconds: Double) -> CMTime {
    CMTime(seconds: seconds, preferredTimescale: 60_000)
}

struct ExportCommand: Sendable {
    let job: UUID
    let op: String
    let index: Int
    let clip: Int
    let offset: Int
    let at: Double
    let payload: String

    init(_ body: Any) throws {
        guard let fields = body as? [String: Any],
              let id = fields["job"] as? String, let uuid = UUID(uuidString: id),
              let operation = fields["op"] as? String else {
            throw RecorderIssue("Missing export request.")
        }
        job = uuid
        op = operation
        index = fields["index"] as? Int ?? -1
        clip = fields["clip"] as? Int ?? -1
        offset = fields["offset"] as? Int ?? -1
        at = fields["at"] as? Double ?? -1
        payload = fields["payload"] as? String ?? ""
        guard payload.utf8.count <= 14 * chunkSize else { throw RecorderIssue("Oversized media packet.") }
    }
}

private struct ExportPlan: Decodable {
    struct Input: Decodable {
        let bytes: Int
        let mime: String
        let video: Bool
        var suffix: String {
            switch mime {
            case "video/mp4", "video/x-m4v": return "mp4"
            case "video/quicktime": return "mov"
            case "audio/mp4", "audio/x-m4a": return "m4a"
            case "audio/mpeg": return "mp3"
            case "audio/wav", "audio/x-wav": return "wav"
            default: return ""
            }
        }
    }
    struct Clip: Decodable {
        let source: Int
        let start: Double
        let end: Double
    }
    let width: Int
    let height: Int
    let frames: Int
    let gain: Double
    let fade: Double
    let inputs: [Input]
    let clips: [Clip]

    var length: Double { clips.reduce(0) { $0 + $1.end - $1.start } }
    var sourceBytes: Int { inputs.reduce(0) { $0 + $1.bytes } }
    var bitrate: Int { max(1_200_000, width * height * 5) }
    func validate() throws {
        guard (16...1920).contains(width), (16...1920).contains(height),
              min(width, height) <= 1080, width % 2 == 0, height % 2 == 0,
              (1...24).contains(inputs.count), (1...500).contains(clips.count),
              (0...1).contains(gain), (0...2).contains(fade),
              inputs.allSatisfy({ (1...maxBytes).contains($0.bytes) && !$0.suffix.isEmpty }),
              sourceBytes <= maxBytes,
              clips.allSatisfy({ inputs.indices.contains($0.source) && $0.start >= 0 && $0.end > $0.start && $0.end <= 86400 }),
              length > 0, length <= 300, frames > 0, frames == Int(ceil(length * Double(fps) - 1e-8)) else {
            throw RecorderIssue("Check this timeline. Use up to 1080p, 24 inputs and five minutes of video.")
        }
    }
}

// Swift owns a single private temporary directory for one movie. Every exit,
// including closing Studio or cancelling during a seek, releases this lease.
private final class Scratch {
    let root: URL
    init(reserve: Int64) throws {
        let temp = FileManager.default.temporaryDirectory
        try DiskReserve.check(temp, additional: reserve)
        root = temp.appending(path: "ownvero-render-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false,
                                               attributes: [.posixPermissions: 0o700])
    }
    deinit { try? FileManager.default.removeItem(at: root) }
}

private final class InputMovie {
    let asset: AVURLAsset
    let images: AVAssetImageGenerator?
    let audio: [AVAssetTrack]
    let duration: Double
    init(url: URL, expectVideo: Bool) async throws {
        let source = AVURLAsset(url: url, options: [
            AVURLAssetPreferPreciseDurationAndTimingKey: true,
            AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue
        ])
        let seconds = try await source.load(.duration).seconds
        let tracks = try await source.loadTracks(withMediaType: .audio)
        let video = try await source.loadTracks(withMediaType: .video)
        guard seconds.isFinite, seconds > 0, try await source.load(.isPlayable),
              tracks.count <= 8, !tracks.isEmpty || !video.isEmpty, !video.isEmpty == expectVideo else {
            throw RecorderIssue("A clip cannot be read by macOS. Use a local H.264 MP4 or export the project for Chrome.")
        }
        if !video.isEmpty {
            let generator = AVAssetImageGenerator(asset: source)
            generator.appliesPreferredTrackTransform = true
            generator.maximumSize = CGSize(width: 3840, height: 3840)
            generator.requestedTimeToleranceBefore = .zero
            generator.requestedTimeToleranceAfter = .zero
            images = generator
        } else {
            images = nil
        }
        asset = source
        duration = seconds
        audio = tracks
    }

    func frame(_ seconds: Double) async throws -> String {
        guard let images else { return "" }
        let target = mediaTime(min(seconds, max(0, duration - 0.001)))
        let (frame, _) = try await images.image(at: target)
        try Task.checkCancellation()
        return try autoreleasepool {
            let bytes = NSMutableData()
            let options = [kCGImageDestinationLossyCompressionQuality: 0.98] as CFDictionary
            guard let dest = CGImageDestinationCreateWithData(bytes, UTType.jpeg.identifier as CFString, 1, nil) else {
                throw RecorderIssue("Unable to prepare a preview frame.")
            }
            CGImageDestinationAddImage(dest, frame, options)
            guard CGImageDestinationFinalize(dest), bytes.length <= 16 * chunkSize else {
                throw RecorderIssue("The media frame is too large. Try a smaller source.")
            }
            return bytes.base64EncodedString()
        }
    }
}

private final class VideoWriter {
    let soundtrack: Soundtrack?
    let writer: AVAssetWriter
    let video: AVAssetWriterInput
    let pixels: AVAssetWriterInputPixelBufferAdaptor
    let url: URL
    let width, height: Int

    init(_ url: URL, plan: ExportPlan, soundtrack: Soundtrack?) throws {
        self.soundtrack = soundtrack
        self.url = url
        width = plan.width
        height = plan.height
        writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let compression: [String: Any] = [
            AVVideoAverageBitRateKey: plan.bitrate,
            AVVideoExpectedSourceFrameRateKey: fps,
            AVVideoMaxKeyFrameIntervalKey: fps * 2,
            AVVideoAllowFrameReorderingKey: false
        ]
        video = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: compression
        ])
        video.expectsMediaDataInRealTime = false
        pixels = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height
        ])
        guard writer.canAdd(video) else { throw RecorderIssue("This Mac cannot encode that canvas size.") }
        writer.add(video)
        if let soundtrack {
            guard writer.canAdd(soundtrack.input) else { throw RecorderIssue("This Mac cannot encode AAC audio.") }
            writer.add(soundtrack.input)
        }
        guard writer.startWriting() else { throw writer.error ?? RecorderIssue("The H.264 encoder is unavailable.") }
        writer.startSession(atSourceTime: .zero)
        try soundtrack?.start()
    }

    private func unpack(_ png: String) throws -> CGImage {
        guard let data = Data(base64Encoded: png),
              let image = CGImageSourceCreateWithData(data as CFData, nil),
              CGImageSourceGetType(image) as String? == UTType.png.identifier,
              let props = CGImageSourceCopyPropertiesAtIndex(image, 0, nil) as? [CFString: Any],
              props[kCGImagePropertyPixelWidth] as? Int == width, props[kCGImagePropertyPixelHeight] as? Int == height,
              let frame = CGImageSourceCreateImageAtIndex(image, 0, nil) else {
            throw RecorderIssue("Unexpected image dimensions. The movie was not saved.")
        }
        return frame
    }

    func sample(_ png: String, index: Int) throws -> FrameSample {
        try FrameSample(index: index, image: unpack(png))
    }

    func append(_ png: String, index: Int) async throws {
        let horizon = Double(index) / Double(fps) + 0.25
        try soundtrack?.fill(until: horizon)
        for _ in 0..<1000 {
            guard writer.status == .writing && !video.isReadyForMoreMediaData else { break }
            try soundtrack?.fill(until: .infinity, limit: 1)
            try await Task.sleep(for: .milliseconds(10))
        }
        try Task.checkCancellation()
        guard writer.status == .writing, video.isReadyForMoreMediaData, let pool = pixels.pixelBufferPool else {
            throw writer.error ?? RecorderIssue("The H.264 encoder stopped responding.")
        }
        try autoreleasepool {
            let frame = try unpack(png)
            var value: CVPixelBuffer?
            guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &value) == kCVReturnSuccess, let buffer = value,
                  CVPixelBufferLockBaseAddress(buffer, []) == kCVReturnSuccess else {
                throw RecorderIssue("Insufficient memory to render this frame.")
            }
            do {
                defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
                let flags = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
                guard let address = CVPixelBufferGetBaseAddress(buffer),
                      let context = CGContext(data: address, width: width, height: height, bitsPerComponent: 8,
                                              bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
                                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: flags) else {
                    throw RecorderIssue("Unable to draw the movie frame.")
                }
                context.draw(frame, in: CGRect(x: 0, y: 0, width: width, height: height))
            }
            let timestamp = CMTime(value: CMTimeValue(index), timescale: fps)
            guard pixels.append(buffer, withPresentationTime: timestamp) else {
                throw writer.error ?? RecorderIssue("Could not save a frame. Check available disk space.")
            }
        }
    }

    func finish(_ length: Double) async throws {
        video.markAsFinished()
        if let soundtrack {
            for _ in 0..<1000 {
                try soundtrack.fill(until: .infinity)
                if soundtrack.finished { break }
                guard writer.status == .writing else { throw writer.error ?? RecorderIssue("Audio encoding stopped.") }
                try await Task.sleep(for: .milliseconds(10))
            }
            guard soundtrack.finished else { throw RecorderIssue("Audio processing timed out.") }
        }
        writer.endSession(atSourceTime: mediaTime(length))
        await writer.finishWriting()
        guard writer.status == .completed else { throw writer.error ?? RecorderIssue("Could not complete the H.264 stream.") }
    }
    deinit { if writer.status == .writing { writer.cancelWriting() } }
}

// The reader applies trims and ramps in timeline time. Interleave PCM with
// video using writer backpressure, avoiding re-encoding and extra movie files.
private final class Soundtrack {
    let input: AVAssetWriterInput
    let reader: AVAssetReader
    let output: AVAssetReaderAudioMixOutput
    private(set) var finished = false
    private var through: Double = 0

    init?(plan: ExportPlan, inputs: [InputMovie]) async throws {
        let composition = AVMutableComposition()
        var lanes: [AVMutableCompositionTrack] = []
        var position = 0.0
        for clip in plan.clips {
            try Task.checkCancellation()
            let requested = CMTimeRange(start: mediaTime(clip.start), end: mediaTime(clip.end))
            for (index, track) in inputs[clip.source].audio.enumerated() {
                let actual = try await track.load(.timeRange)
                let interval = CMTimeRangeGetIntersection(requested, otherRange: actual)
                guard interval.isValid, !interval.isEmpty else { continue }
                while lanes.count <= index {
                    guard let lane = composition.addMutableTrack(withMediaType: .audio,
                                                                 preferredTrackID: kCMPersistentTrackID_Invalid) else {
                        throw RecorderIssue("Could not prepare an audio track.")
                    }
                    lanes.append(lane)
                }
                let offset = mediaTime(position) + (interval.start - requested.start)
                try lanes[index].insertTimeRange(interval, of: track, at: offset)
            }
            position += clip.end - clip.start
        }
        guard !lanes.isEmpty else { return nil }
        let duration = mediaTime(plan.length)
        let actual = try await composition.load(.duration)
        if actual < duration { composition.insertEmptyTimeRange(CMTimeRange(start: actual, end: duration)) }
        let gain = Float(plan.gain)
        let fade = mediaTime(min(plan.fade, plan.length / 2))
        let mix = AVMutableAudioMix()
        mix.inputParameters = lanes.map { lane in
            let parameters = AVMutableAudioMixInputParameters(track: lane)
            if fade > .zero {
                parameters.setVolumeRamp(fromStartVolume: 0, toEndVolume: gain,
                                         timeRange: CMTimeRange(start: .zero, duration: fade))
                parameters.setVolumeRamp(fromStartVolume: gain, toEndVolume: 0,
                                         timeRange: CMTimeRange(start: duration - fade, duration: fade))
            } else {
                parameters.setVolume(gain, at: .zero)
            }
            return parameters
        }
        output = AVAssetReaderAudioMixOutput(audioTracks: lanes, audioSettings: [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 2,
            AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false
        ])
        output.audioMix = mix
        reader = try AVAssetReader(asset: composition)
        reader.timeRange = CMTimeRange(start: .zero, duration: duration)
        guard reader.canAdd(output) else { throw RecorderIssue("Could not decode the timeline audio.") }
        reader.add(output)
        input = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 2,
            AVEncoderBitRateKey: 160_000
        ])
        input.expectsMediaDataInRealTime = false
    }

    func start() throws {
        guard reader.startReading() else { throw reader.error ?? RecorderIssue("Cannot read timeline audio.") }
    }

    func fill(until horizon: Double, limit: Int = 32) throws {
        for _ in 0..<limit {
            guard !finished, through < horizon, input.isReadyForMoreMediaData else { break }
            try Task.checkCancellation()
            guard let packet = output.copyNextSampleBuffer() else {
                guard reader.status == .completed else { throw reader.error ?? RecorderIssue("Incomplete sound mix.") }
                finished = true
                input.markAsFinished()
                break
            }
            through = CMSampleBufferGetPresentationTimeStamp(packet).seconds + CMSampleBufferGetDuration(packet).seconds
            guard through.isFinite, input.append(packet) else { throw RecorderIssue("Cannot encode this sound mix.") }
        }
    }
    deinit { if reader.status == .reading { reader.cancelReading() } }
}

// Compare RGB thumbnails after compression. A frozen frame, inverted picture
// or wrong clip at either end should stop the save, not silently ship.
private struct FrameSample {
    let index: Int
    let channels: [UInt8]

    init(index: Int, image: CGImage) throws {
        self.index = index
        guard let context = CGContext(data: nil, width: 16, height: 12, bitsPerComponent: 8, bytesPerRow: 64,
                                      space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
            throw RecorderIssue("Cannot allocate a movie verification frame.")
        }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: 16, height: 12))
        guard let ptr = context.data else { throw RecorderIssue("Cannot read the verification frame.") }
        channels = Array(UnsafeBufferPointer(start: ptr.assumingMemoryBound(to: UInt8.self), count: 16 * 12 * 4))
    }

    func check(_ decoder: AVAssetImageGenerator) async throws {
        let (image, _) = try await decoder.image(at: CMTime(value: CMTimeValue(index), timescale: fps))
        let result = try FrameSample(index: index, image: image)
        let error = zip(channels, result.channels).reduce(0) { sum, pair in sum + abs(Int(pair.0) - Int(pair.1)) }
        guard error < channels.count * 18 else {
            throw RecorderIssue("The encoded image did not match the timeline. Try exporting your editable project.")
        }
    }
}

private func validateMovie(_ url: URL, plan: ExportPlan, audio: Bool, samples: [FrameSample]) async throws {
    let movie = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
    let duration = try await movie.load(.duration).seconds
    guard abs(duration - plan.length) < 0.05,
          let video = try await movie.loadTracks(withMediaType: .video).first,
          try await video.load(.naturalSize) == CGSize(width: plan.width, height: plan.height) else {
        throw RecorderIssue("The output duration or size did not match the timeline.")
    }
    if audio {
        guard let track = try await movie.loadTracks(withMediaType: .audio).first,
              abs(try await track.load(.timeRange).duration.seconds - plan.length) < 0.08 else {
            throw RecorderIssue("The output audio did not match the timeline.")
        }
    }
    let reader = try AVAssetReader(asset: movie)
    let frames = AVAssetReaderTrackOutput(track: video, outputSettings: nil)
    frames.alwaysCopiesSampleData = false
    reader.add(frames)
    guard reader.startReading() else { throw RecorderIssue("Cannot check movie timestamps.") }
    var count = 0
    while let buffer = frames.copyNextSampleBuffer() {
        try Task.checkCancellation()
        // Reader emits empty format/discontinuity markers around samples.
        guard CMSampleBufferGetNumSamples(buffer) != 0 else { continue }
        let timestamp = CMSampleBufferGetPresentationTimeStamp(buffer).seconds
        guard abs(timestamp - Double(count) / Double(fps)) < 0.004 else {
            throw RecorderIssue("An exported frame is out of order.")
        }
        count += 1
    }
    guard reader.status == .completed, count == plan.frames else {
        throw RecorderIssue("The encoder lost a frame. Close other apps and retry.")
    }
    let decoder = AVAssetImageGenerator(asset: movie)
    decoder.requestedTimeToleranceBefore = .zero
    decoder.requestedTimeToleranceAfter = .zero
    for sample in samples { try await sample.check(decoder) }
}

private final class RenderSession {
    let id: UUID
    let plan: ExportPlan
    let scratch: Scratch
    let files: [URL]
    var written: [Int]
    var inputs: [InputMovie] = []
    var video: VideoWriter?
    var expectedFrame = 0
    var pending = false
    var samples: [FrameSample] = []
    var result: URL?

    init(_ command: ExportCommand) throws {
        guard command.payload.utf8.count <= 128 * 1024 else { throw RecorderIssue("Oversized timeline.") }
        let settings = try JSONDecoder().decode(ExportPlan.self, from: Data(command.payload.utf8))
        try settings.validate()
        let estimated = Int64(Double(settings.bitrate) / 8 * settings.length * 1.4)
        let storage = try Scratch(reserve: Int64(settings.sourceBytes) + estimated)
        scratch = storage
        id = command.job
        plan = settings
        files = settings.inputs.enumerated().map { index, item in
            storage.root.appending(path: "input-\(index).\(item.suffix)")
        }
        written = Array(repeating: 0, count: files.count)
    }

    func upload(_ command: ExportCommand) throws {
        let i = command.index
        guard video == nil, files.indices.contains(i), written[i] == command.offset,
              command.payload.utf8.count <= chunkSize * 2,
              let bytes = Data(base64Encoded: command.payload),
              bytes.count == min(chunkSize, plan.inputs[i].bytes - command.offset), !bytes.isEmpty else {
            throw RecorderIssue("Incomplete source media packet.")
        }
        if command.offset == 0 {
            try bytes.write(to: files[i], options: .withoutOverwriting)
        } else {
            let handle = try FileHandle(forWritingTo: files[i])
            defer { try? handle.close() }
            try handle.seek(toOffset: UInt64(command.offset))
            try handle.write(contentsOf: bytes)
        }
        written[i] += bytes.count
    }

    func prepare() async throws {
        guard video == nil, written == plan.inputs.map(\.bytes) else { throw RecorderIssue("Missing source bytes.") }
        for (index, url) in files.enumerated() {
            try Task.checkCancellation()
            let input = try await InputMovie(url: url, expectVideo: plan.inputs[index].video)
            inputs.append(input)
        }
        guard plan.clips.allSatisfy({ $0.end <= inputs[$0.source].duration + 0.05 }) else {
            throw RecorderIssue("A clip extends beyond its media.")
        }
        let soundtrack = try await Soundtrack(plan: plan, inputs: inputs)
        video = try VideoWriter(scratch.root.appending(path: "movie.mp4"), plan: plan, soundtrack: soundtrack)
    }

    func decode(_ request: ExportCommand) async throws -> String {
        guard video != nil, result == nil, !pending, request.index == expectedFrame,
              request.index < plan.frames, plan.clips.indices.contains(request.clip) else {
            throw RecorderIssue("Unexpected source frame sequence.")
        }
        let timeline = Double(expectedFrame) / Double(fps)
        let clip = plan.clips[request.clip]
        let prior = plan.clips.prefix(request.clip).reduce(0.0) { $0 + $1.end - $1.start }
        guard request.at.isFinite, request.at >= clip.start, request.at <= clip.end,
              abs(request.at - (timeline - prior + clip.start)) < 0.0001 else {
            throw RecorderIssue("Unexpected source frame time.")
        }
        pending = true
        return try await inputs[clip.source].frame(request.at)
    }

    func append(_ request: ExportCommand) async throws {
        guard let video, result == nil, pending, request.index == expectedFrame else {
            throw RecorderIssue("Unexpected output frame sequence.")
        }
        if expectedFrame % 240 == 0 { try DiskReserve.check(scratch.root) }
        if expectedFrame == 0 || expectedFrame == plan.frames - 1 || expectedFrame == plan.frames / 2 {
            samples.append(try video.sample(request.payload, index: expectedFrame))
        }
        try await video.append(request.payload, index: expectedFrame)
        expectedFrame += 1
        pending = false
    }

    func finalize() async throws -> String {
        guard result == nil, let video, expectedFrame == plan.frames, !pending else {
            throw RecorderIssue("Incomplete video. Please retry.")
        }
        try await video.finish(plan.length)
        try Task.checkCancellation()
        let output = video.url
        try await validateMovie(output, plan: plan, audio: video.soundtrack != nil, samples: samples)
        guard let count = try output.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              (32...maxBytes).contains(count) else { throw RecorderIssue("Movie exceeds 1 GB.") }
        result = output
        return String(count)
    }

    func read(_ offset: Int) throws -> String {
        guard let result, (0..<maxBytes).contains(offset), offset % chunkSize == 0 else {
            throw RecorderIssue("Unexpected movie transfer.")
        }
        let handle = try FileHandle(forReadingFrom: result)
        defer { try? handle.close() }
        try handle.seek(toOffset: UInt64(offset))
        guard let bytes = try handle.read(upToCount: chunkSize), !bytes.isEmpty else {
            throw RecorderIssue("Incomplete export packet.")
        }
        return bytes.base64EncodedString()
    }
}

// Run media decoding, disk I/O, encoding and validation off AppKit's main actor.
actor MovieEncoder {
    private var active: RenderSession?

    func handle(_ command: ExportCommand) async throws -> String {
        try Task.checkCancellation()
        if command.op == "open" {
            guard active == nil else { throw RecorderIssue("Another export is in progress.") }
            active = try RenderSession(command)
            return ""
        }
        guard let session = active, session.id == command.job else {
            throw RecorderIssue("Invalid or expired export.")
        }
        do {
            switch command.op {
            case "upload": try session.upload(command)
            case "prepare": try await session.prepare()
            case "decode": return try await session.decode(command)
            case "append": try await session.append(command)
            case "finish": return try await session.finalize()
            case "read": return try session.read(command.offset)
            case "cancel", "release": active = nil
            default: throw RecorderIssue("Unknown export request.")
            }
            return ""
        } catch {
            active = nil
            throw error
        }
    }
    func clear() { active = nil }
}
