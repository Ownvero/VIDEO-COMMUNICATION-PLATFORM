import type { Project } from "./contracts.ts";
import { dimensions, load, paint, render } from "./render.ts";
import { duration } from "./model.ts";
import { movie } from "./movie.ts";

const rate = 44100,
  fps = 30;
const micros = (samples: number) => Math.round((samples * 1e6) / rate);
const sound: AudioEncoderConfig = {
  codec: "mp4a.40.2",
  sampleRate: rate,
  numberOfChannels: 2,
  bitrate: 160000,
};
function settings(p: Project): VideoEncoderConfig {
  const [width, height] = dimensions(p.sources[0], p.edit);
  return {
    codec: "avc1.420028",
    width,
    height,
    framerate: fps,
    bitrate: 8000000,
    latencyMode: "realtime",
    avc: { format: "avc" },
  };
}
export async function canRenderPrecisely(p: Project) {
  try {
    if (
      !globalThis.VideoEncoder ||
      !globalThis.AudioEncoder ||
      !globalThis.AudioDecoder ||
      duration(p.edit.clips) > 60
    )
      return false;
    const config = settings(p);
    if (
      Math.min(config.width, config.height) > 1080 ||
      Math.max(config.width, config.height) > 1920
    )
      return false;
    const used = new Set(p.edit.clips.map((c) => c.source));
    for (const source of p.sources)
      if (used.has(source.id)) {
        if (source.tracks) {
          if (source.tracks.mic) used.add(source.tracks.mic);
          if (source.tracks.system) used.add(source.tracks.system);
        }
      }
    if (
      p.sources.some(
        (s) =>
          used.has(s.id) && (s.duration > 600 || s.bytes > 150 * 1024 ** 2),
      )
    )
      return false;
    return (
      !!(await VideoEncoder.isConfigSupported(config)).supported &&
      !!(await AudioEncoder.isConfigSupported(sound)).supported &&
      !!(await AudioDecoder.isConfigSupported(sound)).supported
    );
  } catch {
    return false;
  }
}
function bytes(chunk: EncodedAudioChunk | EncodedVideoChunk) {
  const packet = new Uint8Array(chunk.byteLength);
  chunk.copyTo(packet);
  return packet;
}
function description(input: AllowSharedBufferSource | undefined) {
  if (!input) throw Error("Missing codec configuration.");
  const view = ArrayBuffer.isView(input)
    ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    : new Uint8Array(input);
  return new Uint8Array(view);
}
async function encodeSound(
  pcm: Int16Array<ArrayBuffer>,
  signal: AbortSignal,
  output: EncodedAudioChunkOutputCallback,
) {
  let failure: DOMException | undefined;
  const enc = new AudioEncoder({
    output,
    error: (e) => {
      failure = e;
    },
  });
  try {
    enc.configure(sound);
    const samples = pcm.length / 2;
    for (let i = 0; i < samples; i += 4096) {
      signal.throwIfAborted();
      const count = Math.min(4096, samples - i);
      const frame = new AudioData({
        format: "s16",
        sampleRate: rate,
        numberOfChannels: 2,
        timestamp: micros(i),
        numberOfFrames: count,
        data: pcm.subarray(2 * i, 2 * (i + count)),
      });
      try {
        enc.encode(frame);
      } finally {
        frame.close();
      }
      if (enc.encodeQueueSize > 16) await drain(enc, signal);
      if (failure) throw failure;
    }
    await enc.flush();
    if (failure) throw failure;
  } finally {
    if (enc.state !== "closed") enc.close();
  }
}
async function drain(enc: VideoEncoder | AudioEncoder, signal: AbortSignal) {
  const until = performance.now() + 10000;
  while (enc.encodeQueueSize > 4 && enc.state !== "closed") {
    signal.throwIfAborted();
    if (performance.now() > until) throw Error("The encoder stalled.");
    await new Promise((done) => setTimeout(done, 5));
  }
}
// An AAC encoder can prepend silence without reporting it in its timestamps.
// Measure this implementation with a separate, local impulse. The probe bytes
// never enter the movie. The muxer's edit list skips the measured delay.
async function delay(signal: AbortSignal) {
  const pulse = new Int16Array(8192);
  pulse[3000] = pulse[3001] = 30000;
  const packets: EncodedAudioChunk[] = [];
  let config: AudioDecoderConfig | undefined;
  await encodeSound(pulse, signal, (chunk, meta) => {
    config ??= meta?.decoderConfig;
    packets.push(chunk);
  });
  if (!config) throw Error("AAC configuration is unavailable.");
  let peak = 0,
    index = 0,
    total = 0,
    failure: unknown;
  const decoder = new AudioDecoder({
    error: (e) => {
      failure = e;
    },
    output: (frame) => {
      try {
        const values = new Float32Array(frame.numberOfFrames);
        frame.copyTo(values, { format: "f32-planar", planeIndex: 0 });
        for (let i = 0; i < values.length; i++) {
          const v = Math.abs(values[i]);
          if (v > peak) {
            peak = v;
            index = total + i;
          }
        }
        total += values.length;
      } catch (e) {
        failure = e;
      } finally {
        frame.close();
      }
    },
  });
  try {
    decoder.configure(config);
    for (const chunk of packets) decoder.decode(chunk);
    await decoder.flush();
    if (failure) throw failure;
    const offset = index - 1500;
    if (peak < 0.05 || offset < 0 || offset > 4096)
      throw Error("Cannot measure audio delay.");
    return offset;
  } finally {
    if (decoder.state !== "closed") decoder.close();
  }
}

export async function preciseMovie(
  p: Project,
  signal: AbortSignal,
  allowSilent: () => boolean,
  progress: (n: number) => void,
) {
  const ticks = Math.round(duration(p.edit.clips) * rate);
  if (ticks <= 0 || !(await canRenderPrecisely(p)))
    throw Error("This timeline cannot be rendered frame by frame.");
  signal.throwIfAborted();
  const audio: Uint8Array<ArrayBuffer>[] = [],
    video: Uint8Array<ArrayBuffer>[] = [],
    keys: number[] = [];
  // Never silently lose the mix if an audio channel is missing or corrupt.
  let mixed: Blob | undefined;
  try {
    mixed = await render(p, "WAV", signal, (n) => progress(0.04 * n));
  } catch (error) {
    signal.throwIfAborted();
    if (!allowSilent()) throw error;
  }
  let priming = 0;
  let aac: Uint8Array<ArrayBuffer> | undefined;
  if (mixed) {
    priming = await delay(signal);
    const pcm = new Int16Array(
      await mixed.slice(44).arrayBuffer(),
      0,
      ticks * 2,
    );
    await encodeSound(pcm, signal, (chunk, meta) => {
      if (meta?.decoderConfig?.description)
        aac = description(meta.decoderConfig.description);
      audio.push(bytes(chunk));
    });
    if (!aac || audio.length * 1024 < ticks + priming)
      throw Error("The AAC encoder returned incomplete sound.");
  }
  const config = settings(p),
    { width, height } = config;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext("2d", { alpha: false });
  if (!g) throw Error("No movie canvas available.");
  let failure: unknown, avc: Uint8Array<ArrayBuffer> | undefined;
  const enc = new VideoEncoder({
    error: (e) => {
      failure = e;
    },
    output: (chunk, meta) => {
      try {
        if (chunk.timestamp !== micros((video.length * rate) / fps))
          throw Error("Unexpected frame order.");
        if (meta?.decoderConfig?.description) {
          const desc = description(meta.decoderConfig.description);
          if (
            avc &&
            (avc.length !== desc.length || desc.some((v, i) => avc![i] !== v))
          )
            throw Error("The encoder changed settings during export.");
          avc = desc;
        }
        if (chunk.type === "key") keys.push(video.length + 1);
        video.push(bytes(chunk));
      } catch (e) {
        failure = e;
      }
    },
  });
  const scope = new AbortController();
  const release = () => scope.abort();
  signal.addEventListener("abort", release, { once: true });
  try {
    signal.throwIfAborted();
    const deck = await load(p.sources, scope.signal);
    enc.configure(config);
    const count = Math.ceil((ticks * fps) / rate);
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      if (failure) throw failure;
      if (enc.encodeQueueSize > 6) await drain(enc, signal);
      await paint(deck, g, p.edit, i / fps, signal);
      const stamp = micros((i * rate) / fps);
      const frame = new VideoFrame(canvas, {
        timestamp: stamp,
        duration: micros(Math.min(ticks, ((i + 1) * rate) / fps)) - stamp,
      });
      try {
        enc.encode(frame, { keyFrame: i % 60 === 0 });
      } finally {
        frame.close();
      }
      progress(0.05 + (0.94 * (i + 1)) / count);
    }
    await enc.flush();
    signal.throwIfAborted();
    if (failure) throw failure;
    if (!avc || video.length !== count)
      throw Error("The encoder did not produce every frame.");
    return movie({
      width,
      height,
      video,
      audio,
      aac,
      avc,
      priming,
      ticks,
      keys,
    });
  } finally {
    signal.removeEventListener("abort", release);
    release();
    if (enc.state !== "closed") enc.close();
  }
}
