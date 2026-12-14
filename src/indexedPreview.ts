import { FrameReader, type Picture } from "./frames.ts";
import { openReader, type PcmReader, smallSource } from "./pcm.ts";
import { editedDuration } from "./demux.ts";
import type { Source } from "./contracts.ts";

// Firefox can clamp a paused Mac movie to its first edit. Some playback-only
// WebKit builds advance the picture while MediaElementAudioSourceNode is mute.
// In those cases use the same packet timeline as precise export. Keep ordinary
// playback native, especially for linked media and long, unindexed recordings.
export async function indexedPreview(
  blob: Blob,
  source: Source,
  reported: number,
) {
  if (
    source.tracks ||
    !source.width ||
    !globalThis.VideoDecoder ||
    !globalThis.AudioDecoder
  )
    return;
  const playbackOnly =
    !globalThis.MediaRecorder &&
    blob.size <= smallSource.bytes &&
    source.duration <= smallSource.seconds;
  const clamped =
    reported + 0.001 < source.duration &&
    (await editedDuration(blob, reported).catch(() => reported)) > reported;
  if (!playbackOnly && !clamped) return;
  const video = await FrameReader.open(blob);
  if (!video) return;
  try {
    const audio = await openReader(blob, blob.type, source.duration, 48000, {
      stream: true,
    });
    return new IndexedPreview(video, audio);
  } catch {
    video.close();
    return;
  }
}

// Serialize requests from scrubbing, cancelled plays and fresh seeks, so a
// late decoder callback cannot retire a newer picture or interrupt a new read.
export class IndexedPreview {
  private readonly video: FrameReader;
  private readonly audio: PcmReader;
  private tail = Promise.resolve();
  private closed = false;
  constructor(video: FrameReader, audio: PcmReader) {
    this.video = video;
    this.audio = audio;
  }
  private enqueue(signal: AbortSignal, read: () => Promise<void>) {
    const next = this.tail.then(async () => {
      signal.throwIfAborted();
      if (this.closed) throw new DOMException("Closed", "AbortError");
      await read();
    });
    this.tail = next.catch(() => {});
    return next;
  }
  thumbnails() {
    return this.video.fork();
  }
  close() {
    this.closed = true;
    this.video.close();
    this.audio.close();
  }
  paint(
    at: number,
    signal: AbortSignal,
    draw: (frame: Picture | undefined) => void,
  ) {
    return this.enqueue(signal, async () => {
      const frame = await this.video.at(at);
      signal.throwIfAborted();
      draw(frame);
    });
  }
  async play(
    from: number,
    to: number,
    signal: AbortSignal,
    gain: GainNode,
    start: () => void,
    draw: (frame: Picture | undefined, at: number) => void,
  ) {
    const context = gain.context;
    const rate = this.audio.rate;
    const active = new Set<AudioBufferSourceNode>();
    const stop = () => {
      for (const node of active) {
        node.stop();
        node.disconnect();
      }
      active.clear();
    };
    signal.addEventListener("abort", stop, { once: true });
    let queued = 0;
    const samples = Math.ceil((to - from) * rate);
    // Keep a one-second block available while another is being decoded.
    // A quarter-second queue underruns when a busy browser also builds
    // the filmstrip. Two stereo float blocks use at most 768 kB at 48 kHz.
    const block = rate;
    const chunk = async () => {
      const count = Math.min(block, samples - queued);
      const b = context.createBuffer(2, count, rate);
      await this.enqueue(signal, async () => {
        const data = await this.audio.read(
          Math.round(from * rate) + queued,
          count,
        );
        signal.throwIfAborted();
        for (let c = 0; c < 2; c++) b.getChannelData(c).set(data[c]);
      });
      return b;
    };
    try {
      await this.paint(from, signal, (frame) => draw(frame, from));
      // Schedule a bounded lead, never a whole decoded movie. Both the
      // picture selection and the next audio block use one hardware clock.
      let next = await chunk();
      signal.throwIfAborted();
      start();
      const origin = context.currentTime;
      let previous = 0;
      let last = performance.now();
      while (!signal.aborted) {
        const now = context.currentTime - origin;
        if (now !== previous) {
          previous = now;
          last = performance.now();
        }
        if (performance.now() - last > 10000)
          throw Error("Audio playback stalled. Check your output device.");
        if (now >= to - from && queued >= samples) return;
        if (queued < samples && queued / rate <= now + block / rate) {
          if (queued) next = await chunk();
          signal.throwIfAborted();
          const when = origin + queued / rate;
          const late = context.currentTime - when;
          if (late > 0.04)
            throw Error("Playback fell behind. Pause other work and retry.");
          const node = context.createBufferSource();
          node.buffer = next;
          node.connect(gain);
          node.onended = () => {
            node.disconnect();
            active.delete(node);
          };
          active.add(node);
          node.start(when, Math.max(0, late));
          queued += next.length;
        }
        const at = from + context.currentTime - origin;
        if (at < to) await this.paint(at, signal, (frame) => draw(frame, at));
        await new Promise<void>((done) => {
          const id = requestAnimationFrame(() => {
            signal.removeEventListener("abort", cancel);
            done();
          });
          const cancel = () => {
            cancelAnimationFrame(id);
            done();
          };
          signal.addEventListener("abort", cancel, { once: true });
        });
      }
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener("abort", stop);
      stop();
    }
  }
}
