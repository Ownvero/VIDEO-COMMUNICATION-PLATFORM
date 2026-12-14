// Random-access stereo PCM at a fixed rate for one source, without decoding
// the whole recording into memory.
//
// Sources with supported sample tables are indexed, decoded on demand by
// WebCodecs and resampled with a
// stateless filter, so sequential windows reproduce a one-pass result.
import { BlobReader, audioIndex, type AudioIndex } from "./demux.ts";
import { inputSpan, ratio, resample, type Ratio } from "./resample.ts";

export type PcmReader = {
  rate: number;
  // Holds the whole decoded source rather than a small window.
  heavy: boolean;
  read(start: number, count: number): Promise<Float32Array[]>;
  close(): void;
};

// Yield without timer clamping so hidden tabs keep exporting.
export const tick = () =>
  new Promise<void>((done) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      done();
    };
    channel.port2.postMessage(0);
  });

// A browser codec may stop consuming input without reporting an error.
// Keep the UI interruptible and fail with a recoverable message in this case.
export async function drainDecodeQueue(
  decoder: Pick<AudioDecoder, "decodeQueueSize" | "state">,
  limit: number,
) {
  if (decoder.decodeQueueSize <= limit) return;
  const deadline = performance.now() + 30000;
  while (decoder.decodeQueueSize > limit && decoder.state === "configured") {
    if (performance.now() > deadline)
      throw Error("Decoding stalled. Retry the export or check the source.");
    await tick();
  }
}

export function bufferReader(buffer: AudioBuffer): PcmReader {
  const channels = [0, 1].map((c) =>
    buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1)),
  );
  return {
    rate: buffer.sampleRate,
    heavy: true,
    async read(start, count) {
      return channels.map((data) => {
        const out = new Float32Array(count);
        const from = Math.max(0, start),
          to = Math.min(data.length, start + count);
        if (to > from) out.set(data.subarray(from, to), from - start);
        return out;
      });
    },
    close() {},
  };
}

const preroll = 0.1; // seconds decoded before a seek target (Opus needs 80 ms)

// Zero OpusHead pre-skip before handing it to WebCodecs AudioDecoder.
// Chromium trims OpusHead pre-skip on every configure() (including seeks),
// which causes double subtraction and mid-stream truncation. StreamReader
// accounts for container pre-skip / edit lists explicitly instead.
function decoderDescription(index: AudioIndex) {
  const desc = index.description;
  if (
    index.codec === "opus" &&
    desc &&
    desc.length >= 12 &&
    desc[0] === 0x4f &&
    desc[1] === 0x70 &&
    desc[2] === 0x75 &&
    desc[3] === 0x73 &&
    desc[4] === 0x48 &&
    desc[5] === 0x65 &&
    desc[6] === 0x61 &&
    desc[7] === 0x64
  ) {
    const copy = new Uint8Array(desc);
    copy[10] = 0;
    copy[11] = 0;
    return copy;
  }
  return desc;
}

export class StreamReader implements PcmReader {
  readonly rate: number;
  readonly heavy = false;
  private r: Ratio;
  private decoder?: AudioDecoder;
  private next = 0; // next packet to feed
  private ended = false;
  private failure: unknown;
  private waiting?: () => void;
  // Expected presentation sample start for each queued chunk, and running cursor.
  private pending: number[] = [];
  private cursor?: number;
  // Decoded audio at the source rate for samples [start, start + length).
  private start = 0;
  private length = 0;
  private data = [new Float32Array(0), new Float32Array(0)];
  // WebKit's GStreamer decoder buffers a stream with a negative initial PTS,
  // then emits it in reverse order at flush. Shift only the decoder clock.
  // The pending queue still positions output on the signed source timeline.
  private readonly epochUs: number;
  private readonly packets: BlobReader;
  private readonly index: AudioIndex;
  constructor(blob: Blob, index: AudioIndex, rate: number) {
    this.packets = new BlobReader(blob, 256 * 1024);
    this.index = index;
    this.epochUs = Math.min(0, Math.round((index.times[0] ?? 0) * 1e6));
    this.rate = rate;
    this.r = ratio(index.sampleRate, rate);
  }
  private position(packet: number) {
    return (
      Math.round(this.index.times[packet] * this.index.sampleRate) -
      this.index.skip
    );
  }
  private reserve(end: number) {
    const need = end - this.start;
    if (need <= this.data[0].length) return;
    const size = Math.max(need, this.data[0].length * 2, 65536);
    this.data = this.data.map((old) => {
      const grown = new Float32Array(size);
      grown.set(old.subarray(0, this.length));
      return grown;
    });
  }
  private store(frame: AudioData) {
    try {
      const expected = this.pending.shift();
      const fallback =
        Math.round(
          ((frame.timestamp + this.epochUs) * this.index.sampleRate) / 1e6,
        ) - this.index.skip;
      // Preserve contiguous PCM across sub-2 ms container timestamp rounding
      // (e.g. 1 ms Matroska ticks), while snapping to exact container positions
      // across pauses, dropped packets, or cumulative clock drift.
      const tol = Math.max(
        2,
        Math.ceil(
          (this.index.sampleRate * Math.max(2000, this.index.tickUs * 2)) / 1e6,
        ),
      );
      if (this.cursor === undefined) {
        this.cursor = expected ?? fallback;
      } else if (
        expected !== undefined &&
        Math.abs(expected - this.cursor) > tol
      ) {
        this.cursor = expected;
      }
      const at = this.cursor;
      const n = frame.numberOfFrames;
      this.cursor += n;
      if (at + n <= this.start) return;
      this.reserve(at + n);
      const channels = frame.numberOfChannels;
      const tmp = new Float32Array(n);
      for (let c = 0; c < 2; c++) {
        frame.copyTo(tmp, {
          planeIndex: Math.min(c, channels - 1),
          format: "f32-planar",
        });
        const offset = at - this.start;
        if (offset >= 0) this.data[c].set(tmp, offset);
        else this.data[c].set(tmp.subarray(-offset), 0);
      }
      // Gaps between packets stay silent (zero-initialised storage).
      this.length = Math.max(this.length, at + n - this.start);
    } finally {
      frame.close();
      this.waiting?.();
    }
  }
  private seek(target: number) {
    if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    const t =
      (target - preroll * this.index.sampleRate + this.index.skip) /
      this.index.sampleRate;
    let lo = 0,
      hi = this.index.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.index.times[mid] <= t) lo = mid;
      else hi = mid - 1;
    }
    this.next = Math.max(0, lo);
    this.ended = this.index.count === 0;
    this.pending = [];
    this.cursor = undefined;
    // Decode preroll for codec state, but do not allocate the silent region
    // between a packet before a gap and a seek into that gap.
    this.start = target;
    this.length = 0;
    for (const d of this.data) d.fill(0);
    this.failure = undefined;
    const decoder = new AudioDecoder({
      output: (frame) => {
        if (this.decoder === decoder) this.store(frame);
        else frame.close();
      },
      error: (e) => {
        this.failure = e;
        this.waiting?.();
      },
    });
    decoder.configure({
      codec: this.index.codec,
      sampleRate: this.index.sampleRate,
      numberOfChannels: this.index.channels,
      description: decoderDescription(this.index),
    });
    this.decoder = decoder;
  }
  private async output() {
    await new Promise<void>((done) => {
      const timer = setTimeout(done, 2000);
      this.waiting = () => {
        clearTimeout(timer);
        done();
      };
    });
    this.waiting = undefined;
  }
  private async cover(first: number, last: number) {
    if (
      !this.decoder ||
      first < this.start ||
      first > this.start + this.length + this.index.sampleRate
    )
      this.seek(first);
    // Drop decoded audio that later windows can no longer use.
    const drop = Math.min(first, this.start + this.length) - this.start;
    if (drop > 0) {
      for (const d of this.data) d.copyWithin(0, drop, this.length);
      this.length -= drop;
      for (const d of this.data) d.fill(0, this.length);
      this.start += drop;
    }
    if (!this.length) this.start = first;
    const decoder = this.decoder!;
    // A long pause must not cause a correspondingly large PCM allocation.
    // Drain delayed output before returning implicit silence. The next
    // window can feed the first packet after the gap when it comes into range.
    const horizon = last + Math.ceil(this.index.sampleRate * 0.15);
    let stalled = 0;
    while (this.start + this.length < last && !this.ended) {
      if (this.failure) throw this.failure;
      if (this.next >= this.index.count) {
        await decoder.flush();
        this.ended = true;
        break;
      }
      if (this.position(this.next) > horizon) {
        if (this.pending.length) await decoder.flush();
        break;
      }
      // Feed a few packets ahead, then wait for decoded output.
      const before = this.length;
      const beforeCursor = this.cursor;
      for (let i = 0; i < 8 && this.next < this.index.count; i++, this.next++) {
        if (this.position(this.next) > horizon) break;
        const at = this.index.offsets[this.next],
          size = this.index.sizes[this.next];
        const data = await this.packets.bytes(at, size);
        this.pending.push(this.position(this.next));
        decoder.decode(
          new EncodedAudioChunk({
            type: "key",
            timestamp:
              Math.round(this.index.times[this.next] * 1e6) - this.epochUs,
            data,
          }),
        );
      }
      await drainDecodeQueue(decoder, 0);
      if (
        this.length === before &&
        this.cursor === beforeCursor &&
        this.next < this.index.count &&
        this.position(this.next) <= horizon
      ) {
        await this.output();
        if (
          this.length === before &&
          this.cursor === beforeCursor &&
          ++stalled > 50
        )
          throw Error("The audio decoder stopped producing output.");
      } else stalled = 0;
    }
    if (this.failure) throw this.failure;
  }
  async read(start: number, count: number) {
    const { first, last } = inputSpan(this.r, start, count);
    await this.cover(first, last);
    return this.data.map((d) =>
      resample(this.r, d.subarray(0, this.length), this.start, start, count),
    );
  }
  // Releases the decoder and decoded audio; the index stays for later reads.
  close() {
    this.packets.release();
    if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    this.decoder = undefined;
    this.pending = [];
    this.cursor = undefined;
    this.data = [new Float32Array(0), new Float32Array(0)];
    this.length = 0;
  }
}

// Within these limits unsupported containers fall back to decodeAudioData.
export const smallSource = { bytes: 150 * 1024 ** 2, seconds: 600 };

export async function openReader(
  blob: Blob,
  mime: string,
  duration: number,
  rate: number,
  options: { stream?: boolean } = {},
): Promise<PcmReader> {
  const small =
    blob.size <= smallSource.bytes && duration <= smallSource.seconds;
  if (globalThis.AudioDecoder) {
    try {
      const index = await audioIndex(blob, mime);
      const supported = await AudioDecoder.isConfigSupported({
        codec: index.codec,
        sampleRate: index.sampleRate,
        numberOfChannels: index.channels,
        description: decoderDescription(index),
      });
      if (supported.supported) return new StreamReader(blob, index, rate);
      if (options.stream || !small)
        throw Error("This browser cannot decode " + index.codec + " audio.");
    } catch (e) {
      if (options.stream || !small)
        throw Error(
          "Cannot stream audio from this file (" +
            (e instanceof Error ? e.message : String(e)) +
            "). Files over 150 MB or 10 minutes need WebM or MP4 audio.",
        );
    }
  } else if (options.stream || !small) {
    throw Error(
      "This browser has no WebCodecs audio decoder for streaming large files.",
    );
  }
  const context = new OfflineAudioContext(2, 1, rate);
  return bufferReader(await context.decodeAudioData(await blob.arrayBuffer()));
}
