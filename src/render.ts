import { geometry } from "./framing.ts";
import { withDuration } from "./webm.ts";
import { GIFEncoder, quantize, applyPalette } from "./gif.ts";
import {
  duration,
  defaultMix,
  defaults,
  locate,
  focusAt,
  fadeGain,
} from "./model.ts";
import type { Project, Source, Edit } from "./contracts.ts";
import { event, media, playable, seek } from "./store.ts";
import { mimeFor, release } from "./capture.ts";

type Player = HTMLVideoElement & {
  layers?: {
    camera?: HTMLVideoElement;
    mic?: HTMLVideoElement;
    system?: HTMLVideoElement;
  };
};
export type Frame = CanvasImageSource & {
  videoWidth: number;
  videoHeight: number;
  readyState: number;
  layers?: Player["layers"];
};
export type Deck = Map<string, Player>;
const group = (v: Player) => [
  v,
  ...Object.values(v.layers ?? {}).filter((x): x is HTMLVideoElement => !!x),
];
async function position(v: Player, t: number) {
  await Promise.all(
    group(v).map((x) => seek(x, Math.min(t, Math.max(0, x.duration - 0.001)))),
  );
}
export async function load(sources: Source[], signal: AbortSignal) {
  const deck: Deck = new Map();
  const dispose = () =>
    deck.forEach((v) => {
      v.pause();
      URL.revokeObjectURL(v.src);
      v.removeAttribute("src");
      v.load();
    });
  signal.addEventListener("abort", dispose, { once: true });
  try {
    for (const s of sources) {
      const b = await playable(s);
      signal.throwIfAborted();
      const v = document.createElement("video");
      deck.set(s.id, v);
      v.playsInline = true;
      v.preload = "auto";
      v.src = URL.createObjectURL(b);
      await event(v, "loadeddata");
      if (!Number.isFinite(v.duration)) {
        await seek(v, 1e7);
        await seek(v, 0);
      }
    }
    for (const s of sources) {
      if (s.tracks)
        deck.get(s.id)!.layers = {
          camera: deck.get(s.tracks.camera || ""),
          mic: deck.get(s.tracks.mic || ""),
          system: deck.get(s.tracks.system || ""),
        };
    }
    return deck;
  } catch (e) {
    dispose();
    throw e;
  }
}
export function dimensions(s: Source, edit: Edit, max = 2160) {
  const ratio = edit.layout.ratio || (s.width || 1280) / (s.height || 720);
  const h = Math.min(s.height || 720, max, 3840 / ratio);
  return [
    Math.max(2, Math.round((h * ratio) / 2) * 2),
    Math.max(2, Math.round(h / 2) * 2),
  ];
}
export function draw(
  ctx: CanvasRenderingContext2D,
  v: Frame,
  edit: Edit,
  t: number,
) {
  const { width: w, height: h } = ctx.canvas,
    l = edit.layout;
  if (l.gradient) {
    const grad = ctx.createLinearGradient(0, h, w, 0);
    grad.addColorStop(0, l.background);
    grad.addColorStop(1, l.gradient);
    ctx.fillStyle = grad;
  } else ctx.fillStyle = l.background;
  ctx.fillRect(0, 0, w, h);
  if (v.videoWidth && v.readyState >= 2) {
    const { clip, at } = locate(edit.clips, t);
    const f = focusAt(clip.focus, at);
    const { sw, sh, x, y, dw, dh, dx, dy } = geometry(
      w,
      h,
      v.videoWidth,
      v.videoHeight,
      l,
      f,
    );
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, sw, sh, (l.radius * h) / 720);
    if (l.padding) {
      ctx.shadowColor = "#0007";
      ctx.shadowBlur = h * 0.05;
      ctx.shadowOffsetY = h * 0.02;
      ctx.fill();
      ctx.shadowColor = "transparent";
    }
    if (l.border) {
      ctx.strokeStyle = "#ffffffbd";
      ctx.lineWidth = h / 180;
      ctx.stroke();
    }
    ctx.clip();
    ctx.drawImage(v, dx, dy, dw, dh);
    const cam = v.layers?.camera,
      mix = l.mix ?? defaultMix;
    if (cam?.videoWidth && cam.readyState >= 2 && mix.size > 0) {
      const d = (Math.min(sw, sh) * mix.size) / 100,
        left = x + ((sw - d) * mix.x) / 100,
        top = y + ((sh - d) * mix.y) / 100;
      const edge = Math.min(cam.videoWidth, cam.videoHeight);
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(left, top, d, d, mix.square ? d * 0.1 : d / 2);
      ctx.clip();
      ctx.drawImage(
        cam,
        (cam.videoWidth - edge) / 2,
        (cam.videoHeight - edge) / 2,
        edge,
        edge,
        left,
        top,
        d,
        d,
      );
      ctx.restore();
    }
    ctx.fillStyle = "#000";
    for (const m of l.masks) {
      // Round outward so fractional edge samples are also occluded.
      ctx.fillRect(
        Math.floor(dx + dw * m.x) - 1,
        Math.floor(dy + dh * m.y) - 1,
        Math.ceil(dw * m.w) + 3,
        Math.ceil(dh * m.h) + 3,
      );
    }
    ctx.restore();
  }
  const size = Math.min(w / 20, h / 24);
  ctx.font = "600 " + size + "px system-ui";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  function label(
    text: string,
    y: number,
    style: typeof l.captionStyle = "Classic",
  ) {
    const bw = Math.min(w * 0.94, ctx.measureText(text).width + size);
    ctx.fillStyle =
      style === "Highlight"
        ? "#fce161"
        : style === "Paper"
          ? "#fffffff2"
          : "rgba(0,0,0,0.85)";
    ctx.beginPath();
    ctx.roundRect((w - bw) / 2, y - size * 0.85, bw, size * 1.7, size * 0.2);
    ctx.fill();
    ctx.fillStyle = style === "Classic" ? "white" : "#13141b";
    ctx.fillText(text, w / 2, y, w * 0.9);
  }
  if (!v.videoWidth && !l.title) {
    ctx.fillStyle = "#fff";
    ctx.fillText("Audio  /  " + Math.floor(t) + "s", w / 2, h / 2);
  }
  if (l.title) label(l.title, h * 0.1);
  if (l.captions) {
    const cue = edit.cues.find((c) => c.start <= t && t < c.end);
    if (cue) {
      const lines: string[] = [];
      for (const para of cue.text.split(/\r?\n/)) {
        let line = "";
        for (const word of para.split(/\s+/)) {
          const next = line ? line + " " + word : word;
          if (line && ctx.measureText(next).width > w * 0.84) {
            lines.push(line);
            line = word;
          } else line = next;
        }
        if (line) lines.push(line);
      }
      const max = Math.max(1, Math.floor((h * 0.72) / (size * 1.78)));
      const scale = Math.min(1, max / lines.length);
      if (lines.length) {
        ctx.save();
        ctx.translate(w / 2, h * 0.89);
        ctx.scale(scale, scale);
        ctx.translate(-w / 2, 0);
        lines.forEach((line, i) =>
          label(line, -(lines.length - 1 - i) * size * 1.78, l.captionStyle),
        );
        ctx.restore();
      }
    }
  }
}
export async function paint(
  deck: Deck,
  ctx: CanvasRenderingContext2D,
  edit: Edit,
  t: number,
  signal: AbortSignal,
) {
  const { clip, at } = locate(edit.clips, t),
    v = deck.get(clip.source)!;
  await position(v, Math.max(clip.start, Math.min(at, clip.end - 0.01)));
  signal.throwIfAborted();
  draw(ctx, v, edit, t);
}
// Both preview and recording use the decoded media clock. Pause the encoder at cuts.
export async function play(
  deck: Deck,
  ctx: CanvasRenderingContext2D,
  edit: Edit,
  start: number,
  signal: AbortSignal,
  tick: (n: number) => void,
  rec?: MediaRecorder,
  outputGain?: GainNode,
) {
  const total = duration(edit.clips);
  let base = 0;
  const stop = () => deck.forEach((v) => v.pause());
  signal.addEventListener("abort", stop, { once: true });
  try {
    for (const c of edit.clips) {
      const end = base + c.end - c.start;
      if (start >= end) {
        base = end;
        continue;
      }
      signal.throwIfAborted();
      const v = deck.get(c.source)!;
      const setGain = (time: number) => {
        const n = edit.layout.gain * fadeGain(edit.layout.fade, time, total);
        if (outputGain)
          outputGain.gain.setTargetAtTime(
            n,
            outputGain.context.currentTime,
            0.004,
          );
        else v.volume = n;
        if (v.layers?.mic) v.layers.mic.volume = mix.mic * (outputGain ? 1 : n);
        if (v.layers?.system)
          v.layers.system.volume = mix.system * (outputGain ? 1 : n);
      };
      const mix = edit.layout.mix ?? defaultMix;
      setGain(Math.max(base, start));
      await position(v, c.start + Math.max(0, start - base));
      signal.throwIfAborted();
      draw(ctx, v, edit, Math.max(start, base));
      if (rec?.state === "inactive") rec.start(1000);
      else if (rec?.state === "paused") rec.resume();
      const layers = group(v);
      await Promise.all(layers.map((x) => x.play()));
      await new Promise<void>((resolve, reject) => {
        let raf = 0,
          last = performance.now(),
          at = v.currentTime;
        const finish = (error?: Error) => {
          cancelAnimationFrame(raf);
          signal.removeEventListener("abort", abort);
          layers.forEach((x) => x.pause());
          if (rec?.state === "recording") rec.pause();
          if (error) reject(error);
          else resolve();
        };
        const abort = () => finish(new DOMException("Stopped", "AbortError"));
        const frame = () => {
          if (signal.aborted) return abort();
          if (v.error || performance.now() - last > 10000)
            return finish(Error("Playback stalled. Check the source."));
          if (v.currentTime !== at) {
            last = performance.now();
            at = v.currentTime;
          }
          if (at >= c.end || v.ended) {
            tick(end);
            return finish();
          }
          for (const x of layers) {
            if (
              x !== v &&
              !x.ended &&
              !x.seeking &&
              at < x.duration &&
              Math.abs(at - x.currentTime) > 0.12
            )
              x.currentTime = at;
          }
          const t = base + at - c.start;
          if (edit.layout.fade) setGain(t);
          draw(ctx, v, edit, t);
          tick(t);
          raf = requestAnimationFrame(frame);
        };
        signal.addEventListener("abort", abort, { once: true });
        frame();
      });
      base = end;
    }
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}
export function original(p: Project) {
  const c = p.edit.clips[0],
    s = p.sources[0];
  return (
    p.edit.clips.length === 1 &&
    !c.focus?.length &&
    !s.tracks &&
    s.id === c.source &&
    c.start === 0 &&
    s.duration === c.end &&
    JSON.stringify(p.edit.layout) === JSON.stringify(defaults) &&
    /^(audio|video)\/(webm|mp4)\b/.test(s.mime)
  );
}
export type Format = "WebM" | "MP4" | "GIF" | "WAV";
export async function render(
  p: Project,
  format: Format,
  signal: AbortSignal,
  progress: (value: number) => void,
) {
  const { edit } = p,
    total = duration(edit.clips);
  if (format === "WAV") return wav(p, signal, progress);
  const scope = new AbortController();
  signal.addEventListener("abort", () => scope.abort(), { once: true });
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = dimensions(
    p.sources[0],
    edit,
    format === "GIF" ? 360 : 2160,
  );
  const ctx = canvas.getContext("2d", {
    alpha: false,
    willReadFrequently: format === "GIF",
  })!;
  let stream: MediaStream | undefined,
    context: AudioContext | undefined,
    rec: MediaRecorder | undefined;
  const onHide = () => {
    if (document.hidden)
      scope.abort(Error("Keep Studio visible while rendering. Please retry."));
  };
  document.addEventListener("visibilitychange", onHide);
  try {
    const deck = await load(p.sources, scope.signal);
    if (format === "GIF") {
      if (total > 30) throw Error("Trim GIFs to 30 seconds or less.");
      const gif = GIFEncoder();
      for (let i = 0; i < total * 10; i++) {
        await paint(deck, ctx, edit, i / 10, scope.signal);
        const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data,
          palette = quantize(rgba, 128);
        gif.writeFrame(
          applyPalette(rgba, palette),
          canvas.width,
          canvas.height,
          { palette, delay: 100 },
        );
        progress(i / (total * 10));
      }
      gif.finish();
      return new Blob([gif.bytes()], { type: "image/gif" });
    }
    const mime = mimeFor(false, format === "MP4");
    if (!mime || !mime.includes(format.toLowerCase()))
      throw Error("This encoder is unavailable.");
    // Initialise the capture surface before the browser snapshots its first frame.
    await paint(deck, ctx, edit, 0, scope.signal);
    stream = canvas.captureStream(30);
    context = new AudioContext();
    await context.resume();
    const dest = context.createMediaStreamDestination();
    const gain = context.createGain();
    gain.gain.value = edit.layout.fade ? 0 : edit.layout.gain;
    gain.connect(dest);
    for (const v of deck.values())
      context.createMediaElementSource(v).connect(gain);
    stream.addTrack(dest.stream.getAudioTracks()[0]);
    rec = new MediaRecorder(stream, {
      mimeType: mime,
      videoBitsPerSecond: 8000000,
    });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    rec.onerror = () =>
      scope.abort(Error("Encoding failed. Choose another format."));
    await play(
      deck,
      ctx,
      edit,
      0,
      scope.signal,
      (t) => progress(t / total),
      rec,
      gain,
    );
    const flushed = new Promise<void>((resolve) => {
      rec!.onstop = () => resolve();
    });
    rec.stop();
    await flushed;
    scope.signal.throwIfAborted();
    if (!chunks.length) throw Error("No output frames. Try a longer clip.");
    return withDuration(new Blob(chunks, { type: mime }), total);
  } catch (e) {
    throw scope.signal.reason ?? e;
  } finally {
    document.removeEventListener("visibilitychange", onHide);
    if (rec && rec.state !== "inactive") rec.stop();
    release(stream);
    void context?.close();
    scope.abort();
  }
}
export async function decoded(s: Source) {
  if (s.bytes > 150 * 1024 ** 2 || s.duration > 600)
    throw Error(
      "Audio analysis is limited to 150 MB and 10 minutes per source.",
    );
  const context = new OfflineAudioContext(2, 1, 44100);
  return context.decodeAudioData(await (await media(s)).arrayBuffer());
}
async function wav(
  p: Project,
  signal: AbortSignal,
  progress: (n: number) => void,
) {
  const rate = 44100,
    total = duration(p.edit.clips);
  if (total > 600) throw Error("WAV export is limited to 10 minutes.");
  const n = Math.ceil(total * rate),
    buffer = new ArrayBuffer(44 + 4 * n),
    view = new DataView(buffer);
  function str(i: number, s: string) {
    for (const c of s) view.setUint8(i++, c.charCodeAt(0));
  }
  function u(i: number, x: number) {
    view.setUint32(i, x, true);
  }
  str(0, "RIFF");
  u(4, 36 + 4 * n);
  str(8, "WAVEfmt ");
  u(16, 16);
  u(20, 0x20001);
  u(24, rate);
  u(28, rate * 4);
  u(32, 0x100004);
  str(36, "data");
  u(40, n * 4);
  // Adjacent cuts of the same recording share decoded buffers.
  const audioCache = new Map<string, Promise<AudioBuffer>>();
  let offset = 0;
  for (const c of p.edit.clips) {
    signal.throwIfAborted();
    const src = p.sources.find((s) => s.id === c.source)!;
    const mix = p.edit.layout.mix ?? defaultMix;
    const inputs = src.tracks
      ? (
          [
            ["mic", mix.mic],
            ["system", mix.system],
          ] as const
        ).flatMap(([role, gain]) => {
          const s = p.sources.find((s) => s.id === src.tracks![role]);
          return s ? [{ s, gain }] : [];
        })
      : [{ s: src, gain: 1 }];
    if (!inputs.length) throw Error("No audio track on this source.");
    const decodedInputs = await Promise.all(
      inputs.map(async ({ s, gain }) => {
        if (!audioCache.has(s.id)) {
          if (audioCache.size >= 2)
            audioCache.delete(audioCache.keys().next().value!);
          audioCache.set(s.id, decoded(s));
        }
        return { audio: await audioCache.get(s.id)!, gain };
      }),
    ).catch(() => {
      throw Error(
        "Cannot decode audio. Check for an audio track and a source under 150 MB / 10 minutes.",
      );
    });
    const end = offset + c.end - c.start;
    for (let ch = 0; ch < 2; ch++) {
      const signals = decodedInputs.map(({ audio, gain }) => ({
        data: audio.getChannelData(Math.min(ch, audio.numberOfChannels - 1)),
        gain,
      }));
      const skip = Math.round((c.start - offset) * rate);
      for (let i = Math.round(offset * rate); i < Math.round(end * rate); i++) {
        let value = 0;
        for (const { data, gain } of signals)
          value += (data[i + skip] || 0) * gain * p.edit.layout.gain;
        view.setInt16(
          44 + i * 4 + ch * 2,
          Math.max(
            -1,
            Math.min(1, value * fadeGain(p.edit.layout.fade, i / rate, total)),
          ) * 32767,
          true,
        );
      }
    }
    offset = end;
    progress(offset / total);
  }
  signal.throwIfAborted();
  return new Blob([buffer], { type: "audio/wav" });
}
