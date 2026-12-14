// Sequential picture access for export. Decoding forward with WebCodecs
// avoids the media element's per-seek decode from the previous keyframe, and
// presentation timestamps select exactly the picture shown at each time.
import { BlobReader, videoIndex, type AudioIndex } from "./demux.ts";
import { drainDecodeQueue, tick } from "./pcm.ts";

export type Picture = VideoFrame & {
  videoWidth: number;
  videoHeight: number;
  readyState: number;
};

export class FrameReader {
  private decoder?: VideoDecoder;
  private next = 0;
  private ended = false;
  private failure: unknown;
  private frames: VideoFrame[] = []; // decoded, ascending timestamps
  private current?: Picture;
  private readonly packets: BlobReader;
  private readonly index: AudioIndex;
  private readonly config: VideoDecoderConfig;
  constructor(blob: Blob, index: AudioIndex, config: VideoDecoderConfig) {
    this.packets = new BlobReader(blob, 256 * 1024);
    this.index = index;
    this.config = config;
  }
  static async open(blob: Blob) {
    if (!globalThis.VideoDecoder) return;
    const video = await videoIndex(blob).catch(() => undefined);
    if (!video?.count || !video.keys[0]) return;
    const config: VideoDecoderConfig = {
      codec: video.codec,
      description: /^(avc1|av01)/.test(video.codec)
        ? video.description
        : undefined,
      optimizeForLatency: false,
    };
    const ok = await VideoDecoder.isConfigSupported(config).catch(() => ({
      supported: false,
    }));
    return ok.supported ? new FrameReader(blob, video, config) : undefined;
  }
  // Share immutable packet metadata with the filmstrip. The decoder, byte
  // window and current frame stay private to each consumer.
  fork() {
    return new FrameReader(this.packets.blob, this.index, this.config);
  }
  private reset(time: number) {
    if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    for (const f of this.frames) f.close();
    this.frames = [];
    this.current?.close();
    this.current = undefined;
    // Latest random access point at or before the target. Pictures may be
    // reordered, so start a little earlier than the presentation time.
    let k = 0;
    for (let i = 0; i < this.index.count; i++) {
      if (this.index.times[i] > time + 0.5 && this.index.keys[i]) break;
      if (this.index.keys[i] && this.index.times[i] <= time + 0.001) k = i;
    }
    this.next = k;
    this.ended = false;
    this.failure = undefined;
    const decoder = new VideoDecoder({
      output: (f) => {
        if (this.decoder !== decoder) return f.close();
        // Keep ascending order; reordered output is rare after decoding.
        let i = this.frames.length;
        while (i > 0 && this.frames[i - 1].timestamp > f.timestamp) i--;
        this.frames.splice(i, 0, f);
      },
      error: (e) => {
        if (this.decoder === decoder) this.failure = e;
      },
    });
    decoder.configure(this.config);
    this.decoder = decoder;
  }
  private async feed() {
    const decoder = this.decoder!;
    if (this.next >= this.index.count) {
      if (!this.ended) {
        await decoder.flush();
        this.ended = true;
      }
      return;
    }
    const at = this.index.offsets[this.next],
      size = this.index.sizes[this.next];
    const data = await this.packets.bytes(at, size);
    decoder.decode(
      new EncodedVideoChunk({
        type: this.index.keys[this.next] ? "key" : "delta",
        timestamp: Math.round(this.index.times[this.next] * 1e6),
        data,
      }),
    );
    this.next++;
    await drainDecodeQueue(decoder, 2);
  }
  // The picture presented at `time` seconds, or undefined before the first.
  async at(time: number): Promise<Picture | undefined> {
    // Tolerate container timestamp quantization (e.g. 1 ms Matroska ticks where
    // 2/30 s = 66.67 ms is stored as 67 ms) so 30/24/60 fps sources never drop frames.
    const tol = Math.min(1500, Math.max(100, this.index.tickUs));
    const us = Math.round(time * 1e6) + tol;
    const fed =
      this.next < this.index.count ? this.index.times[this.next] : Infinity;
    // Restart for a backward move, or at a keyframe for a jump far ahead.
    let jump = false;
    if (this.decoder && time - fed > 3)
      for (
        let i = this.next;
        i < this.index.count && this.index.times[i] <= time + 0.001;
        i++
      )
        if (this.index.keys[i]) jump = true;
    if (!this.decoder || jump || (this.current && this.current.timestamp > us))
      this.reset(time);
    let idle = 0;
    // Decode until a picture after the target exists, or the stream ends.
    while (
      !this.ended &&
      !(
        this.frames.length && this.frames[this.frames.length - 1].timestamp > us
      )
    ) {
      if (this.failure) throw this.failure;
      // During a long seek, only the latest picture up to the target is
      // needed. Retaining a full decoded UHD GOP can exhaust GPU memory.
      while (this.frames.length > 1) this.frames.shift()!.close();
      const before = this.frames.length;
      await this.feed();
      if (this.frames.length !== before) idle = 0;
      else if (this.ended) break;
      else if (++idle > 400) {
        if (idle > 4000)
          throw Error("The video decoder stopped producing pictures.");
        await tick();
      }
    }
    if (this.failure) throw this.failure;
    let pick: VideoFrame | undefined;
    while (this.frames.length && this.frames[0].timestamp <= us) {
      pick?.close();
      pick = this.frames.shift();
    }
    if (pick) {
      this.current?.close();
      this.current = Object.assign(pick, {
        videoWidth: pick.displayWidth,
        videoHeight: pick.displayHeight,
        readyState: 4,
      });
    }
    return this.current;
  }
  close() {
    this.packets.release();
    if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    this.decoder = undefined;
    for (const f of this.frames) f.close();
    this.frames = [];
    this.current?.close();
    this.current = undefined;
  }
}
