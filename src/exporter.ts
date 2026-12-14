import { flushCodec, startVideo } from "./encoderStartup.ts";
import { trackTime } from "./trackTime.ts";
// Frame-by-frame export without a duration limit.
//
// Each timeline position is painted with the preview's draw path and encoded
// with WebCodecs. Audio is mixed in one-second windows from random-access
// readers. Encoded samples stream to a file in the origin private file
// system; only sample tables stay in memory. The finished file is parsed and
// decoded again before it is reported as complete.
import type { Project } from "./contracts.ts";
import { dimensions, draw, load, paint, type Frame } from "./render.ts";
import { duration, locate } from "./model.ts";
import { FrameReader } from "./frames.ts";
import { media } from "./store.ts";
import { MovieWriter } from "./movie.ts";
import { WebmWriter } from "./matroska.ts";
import type { Processor } from "./mixer.ts";
import {
  openSound,
  describeSound,
  type SoundReport,
  type SoundSource,
} from "./sound.ts";
import type { SoundSettings } from "./dsp.ts";
import { openSink, type Sink } from "./sink.ts";
import { opusSamples, packetCounts } from "./demux.ts";
import { StreamReader, tick } from "./pcm.ts";

export type Container = "mp4" | "webm";
export type Quality = "high" | "balanced" | "light";
export type Preset = {
  container: Container;
  height: number; // 0 keeps the source height (up to 2160)
  fps: 24 | 30 | 60;
  quality: Quality;
  sound?: SoundSettings;
};
export const defaultPreset: Preset = {
  container: "mp4",
  height: 0,
  fps: 30,
  quality: "balanced",
};
export type Plan = {
  preset: Preset;
  width: number;
  height: number;
  video: VideoEncoderConfig;
  audio?: AudioEncoderConfig;
  sound: "aac" | "opus" | "none";
  seconds: number;
  estimate: number; // bytes
  hardware: boolean;
};
export type Report = {
  container: Container;
  width: number;
  height: number;
  fps: number;
  frames: number;
  packets: number;
  seconds: number;
  bytes: number;
  elapsed: number;
  video: string;
  audio: string;
  disk: boolean;
  checks: string[];
  sound?: string;
  loudness?: SoundReport;
};

const rate = 48000;
const bitsPerPixel: Record<Quality, number> = {
  high: 0.14,
  balanced: 0.08,
  light: 0.045,
};
const audioBits: Record<Quality, number> = {
  high: 192000,
  balanced: 160000,
  light: 96000,
};

// H.264 levels by macroblocks per frame and per second (ITU-T H.264 Table A-1).
const levels: [number, number, number][] = [
  [0x1f, 3600, 108000],
  [0x20, 5120, 216000],
  [0x28, 8192, 245760],
  [0x2a, 8704, 522240],
  [0x32, 22080, 589824],
  [0x33, 36864, 983040],
  [0x34, 36864, 2073600],
];
export function avcCodec(width: number, height: number, fps: number) {
  const frame = Math.ceil(width / 16) * Math.ceil(height / 16);
  const level = levels.find(([, f, s]) => frame <= f && frame * fps <= s);
  if (!level) throw Error("This size and frame rate exceed H.264 level 5.2.");
  return "avc1.4200" + level[0].toString(16).padStart(2, "0");
}
function vp9Codec(width: number, height: number) {
  const pixels = width * height;
  const level = pixels <= 921600 ? 31 : pixels <= 2228224 ? 41 : 51;
  return "vp09.00." + level + ".08";
}

export function outputSize(p: Project, height: number) {
  const [w, h] = dimensions(p.sources[0], p.edit, 2160);
  if (!height) return [w, h];
  const ratio = w / h;
  const target = Math.min(height, 2160, Math.floor(3840 / Math.max(1, ratio)));
  return [
    Math.max(2, Math.round((target * ratio) / 2) * 2),
    Math.max(2, Math.round(target / 2) * 2),
  ];
}

async function videoConfig(
  container: Container,
  width: number,
  height: number,
  fps: number,
  quality: Quality,
) {
  const bitrate = Math.round(width * height * fps * bitsPerPixel[quality]);
  const base = {
    width,
    height,
    framerate: fps,
    bitrate,
    bitrateMode: "variable" as const,
    latencyMode: "realtime" as const,
  };
  const candidates: VideoEncoderConfig[] =
    container === "mp4"
      ? [
          {
            ...base,
            codec: avcCodec(width, height, fps),
            avc: { format: "avc" },
          },
        ]
      : [
          { ...base, codec: vp9Codec(width, height) },
          { ...base, codec: "vp8" },
        ];
  for (const c of candidates) {
    const hw = await VideoEncoder.isConfigSupported({
      ...c,
      hardwareAcceleration: "prefer-hardware",
    }).catch(() => ({ supported: false }));
    if (hw.supported)
      return {
        config: { ...c, hardwareAcceleration: "prefer-hardware" as const },
        hardware: true,
      };
    const sw = await VideoEncoder.isConfigSupported(c).catch(() => ({
      supported: false,
    }));
    if (sw.supported) return { config: c, hardware: false };
  }
  return undefined;
}

async function audioConfig(container: Container, quality: Quality) {
  const base = {
    sampleRate: rate,
    numberOfChannels: 2,
    bitrate: audioBits[quality],
  };
  const options: [AudioEncoderConfig, "aac" | "opus"][] =
    container === "mp4"
      ? [
          [{ ...base, codec: "mp4a.40.2" }, "aac"],
          [{ ...base, codec: "opus" }, "opus"],
        ]
      : [[{ ...base, codec: "opus" }, "opus"]];
  for (const [config, name] of options) {
    const enc = await AudioEncoder.isConfigSupported(config).catch(() => ({
      supported: false,
    }));
    const dec = await AudioDecoder.isConfigSupported({
      codec: config.codec,
      sampleRate: rate,
      numberOfChannels: 2,
    }).catch(() => ({ supported: false }));
    if (enc.supported && dec.supported) return { config, name };
  }
  return undefined;
}

// Explicit plan or an explanation. Never falls back to a smaller picture or
// a lower frame rate than requested.
export async function plan(p: Project, preset: Preset): Promise<Plan> {
  if (!globalThis.VideoEncoder || !globalThis.AudioEncoder)
    throw Error("This browser has no WebCodecs encoders.");
  const seconds = duration(p.edit.clips);
  if (!(seconds > 0)) throw Error("The timeline is empty.");
  const [width, height] = outputSize(p, preset.height);
  const video = await videoConfig(
    preset.container,
    width,
    height,
    preset.fps,
    preset.quality,
  );
  if (!video)
    throw Error(
      "This browser cannot encode " +
        width +
        "×" +
        height +
        " at " +
        preset.fps +
        " fps as " +
        (preset.container === "mp4" ? "H.264" : "VP9 or VP8") +
        ". Choose a smaller size, a lower frame rate or the other format.",
    );
  const audio = await audioConfig(preset.container, preset.quality);
  const estimate = Math.ceil(
    (((video.config.bitrate ?? 0) + (audio?.config.bitrate ?? 0)) / 8) *
      seconds *
      1.25 +
      1e6,
  );
  return {
    preset,
    width,
    height,
    video: video.config,
    audio: audio?.config,
    sound: audio?.name ?? "none",
    seconds,
    estimate,
    hardware: video.hardware,
  };
}

export async function checkSpace(bytes: number) {
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
  if (!estimate?.quota) return;
  const free = estimate.quota - (estimate.usage ?? 0);
  const reserve = 256 * 1024 ** 2;
  if (free < bytes + reserve)
    throw Error(
      "Not enough browser storage for this export: about " +
        Math.ceil(bytes / 1024 ** 2) +
        " MB needed, " +
        Math.floor(Math.max(0, free - reserve) / 1024 ** 2) +
        " MB available. Free disk space or choose a lighter preset.",
    );
}

function copy(chunk: EncodedAudioChunk | EncodedVideoChunk) {
  const b = new Uint8Array(chunk.byteLength);
  chunk.copyTo(b);
  return b;
}
function bytesOf(input: AllowSharedBufferSource | undefined) {
  if (!input) return undefined;
  const view = ArrayBuffer.isView(input)
    ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    : new Uint8Array(input);
  return new Uint8Array(view);
}
async function settle(
  enc: VideoEncoder | AudioEncoder,
  limit: number,
  signal: AbortSignal,
) {
  const until = performance.now() + 30000;
  while (enc.encodeQueueSize > limit && enc.state === "configured") {
    signal.throwIfAborted();
    if (performance.now() > until) throw Error("The encoder stalled.");
    await tick();
  }
}

// Encoder delay of this implementation, measured with a local impulse that
// never enters the movie. The container's edit list or pre-skip removes it.
export async function measureDelay(
  config: AudioEncoderConfig,
  signal: AbortSignal,
) {
  const pulse = new Float32Array(rate);
  pulse[6000] = 0.9;
  const packets: EncodedAudioChunk[] = [];
  let failure: unknown;
  let description: Uint8Array<ArrayBuffer> | undefined;
  const enc = new AudioEncoder({
    output: (c, meta) => {
      description ??= bytesOf(meta?.decoderConfig?.description);
      packets.push(c);
    },
    error: (e) => (failure = e),
  });
  try {
    enc.configure(config);
    const frame = new AudioData({
      format: "f32-planar",
      sampleRate: rate,
      numberOfChannels: 2,
      numberOfFrames: pulse.length,
      timestamp: 0,
      data: Float32Array.from([...pulse, ...pulse]),
    });
    try {
      enc.encode(frame);
    } finally {
      frame.close();
    }
    await flushCodec(enc, signal);
  } finally {
    if (enc.state !== "closed") enc.close();
  }
  if (failure) throw failure;
  signal.throwIfAborted();
  let peak = 0,
    index = 0,
    total = 0;
  const dec = new AudioDecoder({
    output: (d) => {
      try {
        const v = new Float32Array(d.numberOfFrames);
        d.copyTo(v, { planeIndex: 0, format: "f32-planar" });
        for (let i = 0; i < v.length; i++)
          if (Math.abs(v[i]) > peak) {
            peak = Math.abs(v[i]);
            index = total + i;
          }
        total += v.length;
      } finally {
        d.close();
      }
    },
    error: (e) => (failure = e),
  });
  // Raw AAC packets need the encoder's AudioSpecificConfig. Opus needs
  // a zero pre-skip here so the calibration impulse measures the full delay.
  try {
    dec.configure({
      codec: config.codec,
      sampleRate: rate,
      numberOfChannels: 2,
      description: config.codec === "opus" ? opusHead(0) : description,
    });
    for (const p of packets) dec.decode(p);
    await flushCodec(dec, signal);
  } finally {
    if (dec.state !== "closed") dec.close();
  }
  if (failure) throw failure;
  const offset = index - 6000;
  if (peak < 0.05 || offset < 0 || offset > 8192)
    throw Error("Cannot measure the audio encoder delay.");
  return offset;
}

function opusHead(priming: number) {
  const head = new Uint8Array(19);
  head.set(new TextEncoder().encode("OpusHead"));
  const v = new DataView(head.buffer);
  head[8] = 1;
  head[9] = 2;
  v.setUint16(10, priming, true);
  v.setUint32(12, rate, true);
  return head;
}

type Packet = {
  audio: boolean;
  us: number;
  data: Uint8Array<ArrayBuffer>;
  key: boolean;
  samples: number;
};

// Movies and stills share one frame path, including timed camera layers,
// privacy masks, and the indexed or media-element fallback. Release decoder
// resources on cancellation as well as on partial initialization failures.
export async function openPainter(
  p: Project,
  width: number,
  height: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const readers = new Map<string, FrameReader>();
  const closeReaders = () => {
    for (const r of readers.values()) r.close();
    readers.clear();
  };
  const scope = new AbortController();
  const close = () => {
    signal.removeEventListener("abort", close);
    scope.abort();
    closeReaders();
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext("2d", { alpha: false });
    if (!g) throw Error("No export canvas is available.");
    // Sequential decoding when every picture source supports it.
    const pictures = new Set(p.edit.clips.map((c) => c.source));
    for (const c of p.edit.clips) {
      const cam = p.sources.find((s) => s.id === c.source)?.tracks?.camera;
      if (cam) pictures.add(cam);
    }
    for (const id of pictures) {
      const s = p.sources.find((x) => x.id === id);
      const r = s && (await FrameReader.open(await media(s)));
      if (!r) break;
      if (signal.aborted) {
        r.close();
        signal.throwIfAborted();
      }
      readers.set(id, r);
    }
    const sequential = readers.size === pictures.size;
    if (!sequential) closeReaders();
    const deck = sequential ? undefined : await load(p.sources, scope.signal);
    const blank = {
      videoWidth: 0,
      videoHeight: 0,
      readyState: 0,
    } as unknown as Frame;
    const picture = async (t: number) => {
      scope.signal.throwIfAborted();
      if (deck) return paint(deck, g, p.edit, t, scope.signal);
      const { clip, at } = locate(p.edit.clips, t);
      const target = Math.max(clip.start, Math.min(at, clip.end - 1e-6));
      const main = await readers.get(clip.source)!.at(target);
      const camera = p.sources.find((s) => s.id === clip.source)?.tracks
        ?.camera;
      const when = camera
        ? trackTime(
            p.edit.layout.mix,
            "camera",
            target,
            p.sources.find((s) => s.id === camera)!.duration,
            camera,
          )
        : undefined;
      const layer =
        camera && when !== undefined
          ? await readers.get(camera)!.at(when)
          : undefined;
      const frame = main
        ? Object.assign(main, {
            layers: { camera: layer as unknown as HTMLVideoElement },
          })
        : blank;
      draw(g, frame as unknown as Frame, p.edit, t);
    };
    return { canvas, sequential, paint: picture, close };
  } catch (error) {
    close();
    throw error;
  }
}

export async function exportMovie(
  p: Project,
  preset: Preset,
  options: {
    signal: AbortSignal;
    progress: (done: number) => void;
    allowSilent: () => boolean;
    processors?: Processor[];
    name: string;
    sink?: Sink;
  },
): Promise<{ blob: Blob; report: Report }> {
  const { signal, progress } = options;
  const started = performance.now();
  const job = await plan(p, preset);
  if (job.sound === "none" && !options.allowSilent())
    throw Error("This browser cannot encode audio for this format.");
  await checkSpace(job.estimate);
  signal.throwIfAborted();
  const { width, height } = job;
  const fps = preset.fps;
  const ticks = Math.round(job.seconds * rate);
  const count = Math.ceil((ticks * fps) / rate);

  // Check the mix opens before encoding any pictures.
  const measures = job.audio && preset.sound?.loudness !== undefined;
  let mix: SoundSource | undefined;
  if (job.audio) {
    try {
      mix = await openSound(p, rate, media, preset.sound, {
        signal,
        processors: options.processors,
        measuring: (d) => progress(d * 0.1),
      });
    } catch (e) {
      if (signal.aborted || !options.allowSilent()) throw e;
    }
  }
  const frameProgress = (d: number) => progress(measures ? 0.1 + 0.9 * d : d);
  const sound = mix ? job.sound : "none";
  let priming = 0,
    sink: Sink;
  try {
    signal.throwIfAborted();
    if (mix) priming = await measureDelay(job.audio!, signal);
    sink = options.sink ?? (await openSink(options.name));
  } catch (error) {
    mix?.close();
    throw error;
  }
  let painter: Awaited<ReturnType<typeof openPainter>> | undefined;
  let videoEncoder: VideoEncoder | undefined,
    audioEncoder: AudioEncoder | undefined;
  try {
    signal.throwIfAborted();
    let failure: unknown;
    const queue: Packet[] = [];
    let mp4: MovieWriter | undefined, webm: WebmWriter | undefined;
    let avc: Uint8Array<ArrayBuffer> | undefined,
      aac: Uint8Array<ArrayBuffer> | undefined;
    let lastVideo = -1,
      lastAudio = -1,
      audioDone = !mix;
    const mux = (k: Packet) => {
      if (preset.container === "mp4") {
        mp4 ??= new MovieWriter(
          {
            width,
            height,
            avc: avc!,
            fps,
            rate,
            sound:
              sound === "aac"
                ? { codec: "aac", config: aac!, channels: 2, priming }
                : sound === "opus"
                  ? {
                      codec: "opus",
                      config: opusHead(priming),
                      channels: 2,
                      priming,
                    }
                  : undefined,
          },
          (b) => sink.write(b),
        );
        if (k.audio) mp4.audio(k.data, k.samples);
        else mp4.video(k.data, k.key);
      } else {
        webm ??= new WebmWriter(
          {
            width,
            height,
            codec: job.video.codec.startsWith("vp8") ? "V_VP8" : "V_VP9",
            sound:
              sound === "opus"
                ? { head: opusHead(priming), channels: 2, priming }
                : undefined,
          },
          (b) => sink.write(b),
        );
        if (k.audio) webm.audio(k.data, k.us);
        else webm.video(k.data, k.us, k.key);
      }
    };
    // Emit in time order once both tracks have reached a point.
    const pump = (final = false) => {
      queue.sort((a, b) => a.us - b.us || Number(b.audio) - Number(a.audio));
      while (queue.length) {
        const k = queue[0];
        const bound = Math.min(lastVideo, audioDone ? Infinity : lastAudio);
        if (!final && k.us > bound) break;
        if (!k.audio && !avc && preset.container === "mp4") break;
        queue.shift();
        mux(k);
      }
    };
    let preference = "";
    const videoCallbacks: VideoEncoderInit = {
      output: (chunk, meta) => {
        try {
          const desc = bytesOf(meta?.decoderConfig?.description);
          if (desc && preset.container === "mp4") {
            if (
              avc &&
              (avc.length !== desc.length || desc.some((v, i) => avc![i] !== v))
            )
              throw Error("The encoder changed settings during export.");
            avc = desc;
          }
          lastVideo = chunk.timestamp;
          queue.push({
            audio: false,
            us: chunk.timestamp,
            data: copy(chunk),
            key: chunk.type === "key",
            samples: 0,
          });
        } catch (e) {
          failure = e;
        }
      },
      error: (e) => (failure = e),
    };
    if (mix) {
      audioEncoder = new AudioEncoder({
        output: (chunk, meta) => {
          const desc = bytesOf(meta?.decoderConfig?.description);
          if (desc && sound === "aac") aac = desc;
          lastAudio = chunk.timestamp;
          const data = copy(chunk);
          queue.push({
            audio: true,
            us: chunk.timestamp,
            data,
            key: true,
            samples:
              sound === "aac"
                ? 1024
                : (opusSamples(data) ??
                  Math.round(((chunk.duration ?? 20000) * rate) / 1e6)),
          });
        },
        error: (e) => (failure = e),
      });
      audioEncoder.configure(job.audio!);
    }
    painter = await openPainter(p, width, height, signal);
    const { canvas, sequential, paint: picture } = painter;
    let mixed = 0;
    const window = rate;
    const encodeAudio = async (until: number) => {
      if (!mix || !audioEncoder) return;
      while (mixed < Math.min(until, ticks)) {
        const n = Math.min(window, ticks - mixed);
        const [l, r] = await mix.next(n);
        const data = new Float32Array(2 * n);
        for (let i = 0; i < n; i++) {
          data[i] = Math.max(-1, Math.min(1, l[i]));
          data[n + i] = Math.max(-1, Math.min(1, r[i]));
        }
        const frame = new AudioData({
          format: "f32-planar",
          sampleRate: rate,
          numberOfChannels: 2,
          numberOfFrames: n,
          timestamp: Math.round((mixed * 1e6) / rate),
          data,
        });
        try {
          audioEncoder.encode(frame);
        } finally {
          frame.close();
        }
        mixed += n;
        await settle(audioEncoder, 8, signal);
      }
    };
    const gop = fps * 2;
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      if (failure) throw failure;
      // Keep the sound about one second ahead of the pictures.
      await encodeAudio(Math.round(((i + fps) * rate) / fps));
      if (videoEncoder) await settle(videoEncoder, 4, signal);
      await picture(i / fps);
      const stamp = Math.round((i * 1e6) / fps);
      const end = Math.round(
        (Math.min(ticks, ((i + 1) * rate) / fps) * 1e6) / rate,
      );
      const frame = new VideoFrame(canvas, {
        timestamp: stamp,
        duration: end - stamp,
      });
      try {
        if (!videoEncoder) {
          const started = await startVideo(
            job.video,
            frame,
            videoCallbacks,
            signal,
          );
          videoEncoder = started.encoder;
          preference = started.preference;
        } else videoEncoder.encode(frame, { keyFrame: i % gop === 0 });
      } finally {
        frame.close();
      }
      pump();
      if (sink.disk) await sink.drain(64 * 1024 ** 2);
      frameProgress((i + 1) / count);
    }
    await encodeAudio(ticks);
    if (!videoEncoder) throw Error("The timeline is too short to export.");
    await flushCodec(videoEncoder, signal);
    if (audioEncoder) await flushCodec(audioEncoder, signal);
    audioDone = true;
    lastVideo = Infinity;
    if (failure) throw failure;
    signal.throwIfAborted();
    pump(true);
    let head: Uint8Array<ArrayBuffer>,
      tail: Uint8Array<ArrayBuffer> = new Uint8Array(0),
      frames: number,
      packets: number;
    if (mp4) {
      head = mp4.header(ticks);
      frames = mp4.frames;
      packets = mp4.packets;
    } else if (webm) {
      ({ head, tail } = webm.finish((ticks * 1000) / rate));
      frames = webm.frames;
      packets = webm.packets;
    } else throw Error("The encoder returned no pictures.");
    if (frames !== count)
      throw Error("The encoder did not produce every frame.");
    const payload = await sink.finish();
    const blob = new Blob([head, payload, tail], {
      type: preset.container === "mp4" ? "video/mp4" : "video/webm",
    });
    const checks = await verify(blob, {
      frames: count,
      seconds: ticks / rate,
      width,
      height,
      audio: sound !== "none",
      signal,
    });
    return {
      blob,
      report: {
        container: preset.container,
        width,
        height,
        fps,
        frames,
        packets,
        seconds: ticks / rate,
        bytes: blob.size,
        elapsed: (performance.now() - started) / 1000,
        video:
          job.video.codec +
          " (" +
          preference +
          ")" +
          (sequential ? ", sequential decode" : ", seek decode"),
        audio: sound === "none" ? "none" : job.audio!.codec,
        sound: mix && preset.sound ? describeSound(preset.sound) : undefined,
        loudness: mix?.report,
        disk: sink.disk,
        checks,
      },
    };
  } catch (e) {
    await sink.discard();
    throw e;
  } finally {
    painter?.close();
    mix?.close();
    if (videoEncoder && videoEncoder.state !== "closed") videoEncoder.close();
    if (audioEncoder && audioEncoder.state !== "closed") audioEncoder.close();
  }
}

// Re-read the finished file: container tables, browser playback metadata,
// pictures at the start, middle and end, and decoded sound at both ends.
export async function verify(
  blob: Blob,
  expect: {
    frames: number;
    seconds: number;
    width: number;
    height: number;
    audio: boolean;
    signal: AbortSignal;
  },
) {
  expect.signal.throwIfAborted();
  const checks: string[] = [];
  const fail = (why: string) => {
    throw Error("The finished file failed verification: " + why);
  };
  const { video, audio } = await packetCounts(blob);
  if (video.count !== expect.frames)
    fail(video.count + " pictures instead of " + expect.frames + ".");
  checks.push(video.count + " pictures indexed");
  for (let i = 1; i < video.count; i++)
    if (video.times[i] < video.times[i - 1]) fail("pictures out of order.");
  if (expect.audio) {
    if (!audio?.count) fail("the sound track is missing.");
    const end = audio!.times[audio!.count - 1];
    if (Math.abs(end - expect.seconds) > 0.25)
      fail(
        "sound ends at " +
          end.toFixed(3) +
          " s, not " +
          expect.seconds.toFixed(3) +
          " s.",
      );
    checks.push(audio!.count + " sound packets indexed");
    const reader = new StreamReader(blob, audio!, rate);
    try {
      for (const at of [0, Math.max(0, expect.seconds - 1)]) {
        expect.signal.throwIfAborted();
        const pcm = await reader.read(Math.round(at * rate), rate / 2);
        if (pcm.some((c) => c.some((v) => !Number.isFinite(v))))
          fail("sound did not decode.");
      }
      checks.push("sound decoded at start and end");
    } finally {
      reader.close();
    }
  }
  const v = document.createElement("video");
  v.muted = true;
  const url = URL.createObjectURL(blob);
  // Metadata and seek events may never arrive when a decoder or backing
  // file becomes unavailable. Keep cancellation responsive during readback.
  function waitFor(event: "loadedmetadata" | "seeked", action: () => void) {
    const { signal } = expect;
    signal.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown) => {
        clearTimeout(timer);
        v.removeEventListener(event, ready);
        v.removeEventListener("error", failed);
        signal.removeEventListener("abort", cancel);
        if (error) reject(error);
        else resolve();
      };
      const ready = () => finish();
      const failed = () =>
        finish(Error("The browser cannot decode the finished file."));
      const cancel = () => finish(signal.reason);
      const timer = setTimeout(
        () =>
          finish(Error("The browser timed out checking the finished file.")),
        30000,
      );
      signal.addEventListener("abort", cancel, { once: true });
      v.addEventListener("error", failed);
      v.addEventListener(event, ready);
      try {
        action();
      } catch (e) {
        finish(e);
      }
    });
  }
  try {
    await waitFor("loadedmetadata", () => {
      v.src = url;
    });
    if (v.videoWidth !== expect.width || v.videoHeight !== expect.height)
      fail("picture size " + v.videoWidth + "×" + v.videoHeight + ".");
    if (
      Number.isFinite(v.duration) &&
      Math.abs(v.duration - expect.seconds) > 0.1
    )
      fail(
        "duration " +
          v.duration.toFixed(3) +
          " s instead of " +
          expect.seconds.toFixed(3) +
          " s.",
      );
    checks.push(
      "browser reports " +
        v.videoWidth +
        "×" +
        v.videoHeight +
        ", " +
        v.duration.toFixed(3) +
        " s",
    );
    for (const at of [
      0,
      expect.seconds / 2,
      Math.max(0, expect.seconds - 0.05),
    ]) {
      await waitFor("seeked", () => {
        v.currentTime = at;
      });
    }
    checks.push("pictures decoded at start, middle and end");
  } finally {
    v.removeAttribute("src");
    v.load();
    URL.revokeObjectURL(url);
  }
  return checks;
}
