import AVFoundation
import Foundation

// Decode saved bytes using AVFoundation in a separate read pass. Sampling
// the editor's canvas would not catch an inverted or truncated H.264 track.
struct RenderedMovie {
    static func frame(_ image: CGImage, blue: Bool) throws {
        guard image.width == 320, image.height == 180,
              let bitmap = CGContext(data: nil, width: image.width, height: image.height,
                                     bitsPerComponent: 8, bytesPerRow: image.width * 4,
                                     space: CGColorSpaceCreateDeviceRGB(),
                                     bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
            throw RecorderIssue("Unexpected video dimensions.")
        }
        bitmap.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        let pixels = bitmap.data!.assumingMemoryBound(to: UInt8.self)
        func rgb(_ x: Int, _ y: Int) -> [UInt8] {
            let start = 4 * (y * image.width + x)
            return [pixels[start], pixels[start+1], pixels[start+2]]
        }
        let masked = rgb(70, 35)
        let scene = rgb(217, 125)
        guard masked.max()! < 30 else { throw RecorderIssue("Mask did not cover the target pixel. \(masked)") }
        guard scene[blue ? 2 : 0] > 175, scene[blue ? 0 : 2] < 60 else {
            throw RecorderIssue("Frame outside the mask was wrong. \(scene)")
        }
    }

    static func verify(_ url: URL) async throws {
        let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
        let length = try await Movie.inspect(url)
        guard abs(length - 2) < 0.01,
              let video = try await asset.loadTracks(withMediaType: .video).first,
              abs(try await video.load(.nominalFrameRate) - 24) < 0.05,
              let audio = try await asset.loadTracks(withMediaType: .audio).first,
              abs(try await audio.load(.timeRange).duration.seconds - 2) < 0.002 else {
            throw RecorderIssue("Unexpected movie timing or missing track.")
        }
        let decoder = AVAssetImageGenerator(asset: asset)
        decoder.requestedTimeToleranceBefore = .zero
        decoder.requestedTimeToleranceAfter = .zero
        for (index, blue) in [(0,true), (11,true), (23,true), (24,false), (35,false), (47,false)] {
            let (image,_) = try await decoder.image(at:CMTime(value:CMTimeValue(index),timescale:24))
            try frame(image,blue:blue)
        }
        print("PASS  H.264 MP4 · decoded 2.0 s at 24 fps, reordered scenes, first/last frames, exact cut and opaque mask")
        let reader = try AVAssetReader(asset:asset)
        let pcm = AVAssetReaderTrackOutput(track:audio, outputSettings:[
            AVFormatIDKey:kAudioFormatLinearPCM, AVSampleRateKey:48000, AVNumberOfChannelsKey:2,
            AVLinearPCMBitDepthKey:32, AVLinearPCMIsFloatKey:true, AVLinearPCMIsBigEndianKey:false,
            AVLinearPCMIsNonInterleaved:false
        ])
        reader.add(pcm)
        guard reader.startReading() else { throw RecorderIssue("Cannot decode the AAC track.") }
        var samples: [Float] = []
        while let packet = pcm.copyNextSampleBuffer() {
            guard let block = CMSampleBufferGetDataBuffer(packet) else { continue }
            let length = CMBlockBufferGetDataLength(block)
            guard length > 0 else { continue }
            var pcm = [Float](repeating:0, count:length / 4)
            let result = pcm.withUnsafeMutableBytes { bytes in
                CMBlockBufferCopyDataBytes(block,atOffset:0,dataLength:length,destination:bytes.baseAddress!)
            }
            guard result == noErr else { throw RecorderIssue("Invalid AAC output.") }
            // Inspect the left channel directly, avoiding stereo downmix gain.
            for frame in stride(from:0,to:pcm.count,by:2) { samples.append(pcm[frame]) }
        }
        guard reader.status == .completed, samples.count == 96000 else { throw RecorderIssue("Truncated AAC track.") }
        func rms(_ slice:ArraySlice<Float>) -> Float {
            sqrt(slice.reduce(0.0) { $0 + $1 * $1 } / Float(slice.count))
        }
        func hz(_ start:Int) -> Int {
            // Rising zero crossings in a half-second of the generated tone.
            var crossings = 0
            for i in start..<(start+24000) where samples[i] < 0 && samples[i+1] >= 0 {
                crossings += 1
            }
            return crossings*2
        }
        let first = hz(12000), second = hz(60000)
        let level = rms(samples[18000..<27000])
        let opening = rms(samples.prefix(2000)), ending = rms(samples.suffix(2000))
        guard abs(first-440) < 8, abs(second-220) < 8, level > 0.02, level < 0.055,
              opening < level * 0.3, ending < level * 0.3 else {
            throw RecorderIssue("Expected reversed tones, 60 percent gain and fades. \(first), \(second) Hz. \(opening), \(level), \(ending) RMS")
        }
        print("PASS  AAC · \(first) then \(second) Hz, timeline gain and fades, \(samples.count) decoded samples")
    }
}
