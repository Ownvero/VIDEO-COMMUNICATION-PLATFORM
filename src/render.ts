import { delay, roles, trackTime } from "./trackTime.ts";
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
import type { Project, Source, Edit, Mix } from "./contracts.ts";
import { event, media, playable, seek } from "./store.ts";
import { indexedPreview, type IndexedPreview } from "./indexedPreview.ts";
import { indexedCapture, previewMedia } from "./previewMedia.ts";
import { openSound, type SoundSource } from "./sound.ts";
import type { SoundSettings } from "./dsp.ts";
import { preview, disposePreview, pausePreview, route } from "./liveAudio.ts";
import { openSink, type Sink } from "./sink.ts";
import { mimeFor, release } from "./capture.ts";

type LinkedPlayer = HTMLVideoElement & { sourceId?: string };
export type Player = LinkedPlayer & {
  indexed?: IndexedPreview;
  opaquePreview?: boolean;
  layers?: {
    camera?: LinkedPlayer;
    mic?: LinkedPlayer;
    system?: LinkedPlayer;
  };
};
export type Frame = CanvasImageSource & {
  videoWidth: number;
  videoHeight: number;
  readyState: number;
  layers?: Player["layers"];
};
export type Deck = Map<string, Player>;
const linked = (v: Player) =>
  roles.flatMap((role) => {
    const player = v.layers?.[role];
    return player ? [{ role, player }] : [];
  });
async function position(v: Player, t: number, mix?: Mix) {
  function move(x: HTMLVideoElement, when: number) {
    return seek(x, Math.max(0, Math.min(when, x.duration - 0.001)));
  }
  await Promise.all([
    move(v, t),
    ...linked(v).map(({ role, player }) =>
      move(player, t - delay(mix, role, player.sourceId)),
    ),
  ]);
}
export async function load(sources: Source[], signal: AbortSignal) {
  const deck: Deck = new Map();
  const dispose = () => {
    disposePreview(deck);
    deck.forEach((v) => {
      v.indexed?.close();
      v.pause();
      URL.revokeObjectURL(v.src);
      v.removeAttribute("src");
      v.load();
    });
  };
  signal.addEventListener("abort", dispose, { once: true });
  try {
    for (const s of sources) {
      const original = await playable(s).catch((error) => {
        throw Error(
          s.name +
            ": " +
            error.message +
            ". Choose Relink source in Media to reconnect the file.",
        );
      });
      signal.throwIfAborted();
      const v: Player = document.createElement("video");
      v.sourceId = s.id;
      deck.set(s.id, v);
      const standalone =
        !s.tracks &&
        !sources.some(
          (x) => x.tracks && Object.values(x.tracks).includes(s.id),
        );
      if (standalone && (await indexedCapture(original))) {
        v.opaquePreview = true;
        v.indexed = await indexedPreview(original, s, s.duration);
        signal.throwIfAborted();
        if (!v.indexed)
          throw Error(
            "Cannot preview this VP8 recording. Try Chrome or Firefox.",
          );
        continue;
      }
      const b = standalone ? original : await previewMedia(original);
      v.opaquePreview = b !== original;
      signal.throwIfAborted();
      v.playsInline = true;
      v.preload = "auto";
      v.src = URL.createObjectURL(b);
      await event(v, "loadeddata");
      if (!Number.isFinite(v.duration)) {
        await seek(v, 1e7);
        await seek(v, 0);
      }
      if (standalone) v.indexed = await indexedPreview(b, s, v.duration);
      signal.throwIfAborted();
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
  function drawCamCover(
    cam: HTMLVideoElement,
    bx: number,
    by: number,
    bw: number,
    bh: number,
    rad: number,
    mirror: boolean,
    shadow: boolean,
    ring: boolean,
  ) {
    const camRatio = cam.videoWidth / cam.videoHeight;
    const boxRatio = bw / bh;
    let sx = 0,
      sy = 0,
      swCam = cam.videoWidth,
      shCam = cam.videoHeight;
    if (camRatio > boxRatio) {
      swCam = cam.videoHeight * boxRatio;
      sx = (cam.videoWidth - swCam) / 2;
    } else {
      shCam = cam.videoWidth / boxRatio;
      sy = (cam.videoHeight - shCam) / 2;
    }
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, rad);
    if (shadow) {
      ctx.shadowColor = "rgba(0,0,0,0.42)";
      ctx.shadowBlur = Math.max(8, Math.min(bw, bh) * 0.14);
      ctx.shadowOffsetY = Math.max(3, Math.min(bw, bh) * 0.045);
      ctx.fillStyle = "#111";
      ctx.fill();
      ctx.shadowColor = "transparent";
    }
    ctx.clip();
    if (mirror) {
      ctx.translate(bx + bw, by);
      ctx.scale(-1, 1);
      ctx.drawImage(cam, sx, sy, swCam, shCam, 0, 0, bw, bh);
    } else {
      ctx.drawImage(cam, sx, sy, swCam, shCam, bx, by, bw, bh);
    }
    ctx.restore();
    if (ring) {
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, rad);
      ctx.strokeStyle = "rgba(255,255,255,0.72)";
      ctx.lineWidth = Math.max(1.5, h / 260);
      ctx.stroke();
      ctx.restore();
    }
  }
  function drawMasks(dx: number, dy: number, dw: number, dh: number) {
    if (!l.masks.length) return;
    ctx.save();
    // Privacy masks must remain 100% opaque even during clip fade transitions.
    ctx.globalAlpha = 1;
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
  if (v.videoWidth && v.readyState >= 2) {
    const { clip, at } = locate(edit.clips, t);
    const f = focusAt(clip.focus, at);
    const cam = v.layers?.camera,
      mix = l.mix ?? defaultMix;
    const camActive =
      !!cam?.videoWidth &&
      cam.readyState >= 2 &&
      (!(cam instanceof HTMLVideoElement) ||
        trackTime(mix, "camera", at, cam.duration, cam.sourceId) !== undefined);
    const camMode = clip.cameraLayout ?? "bubble";
    const radius = (l.radius * h) / 720;
    const trans = clip.transition ?? "none";
    const clipLen = clip.end - clip.start;
    const transDur = Math.min(0.35, clipLen * 0.3);
    const inTrans =
      trans !== "none" && transDur > 0.01 && at - clip.start < transDur;
    const p = inTrans
      ? Math.max(0, Math.min(1, (at - clip.start) / transDur))
      : 1;
    const ease = 1 - (1 - p) ** 3;
    ctx.save();
    if (inTrans) {
      ctx.globalAlpha = ease;
      if (trans === "zoom") {
        const sc = 0.94 + 0.06 * ease;
        ctx.translate(w / 2, h / 2);
        ctx.scale(sc, sc);
        ctx.translate(-w / 2, -h / 2);
      } else if (trans === "slide") {
        ctx.translate(w * 0.045 * (1 - ease), 0);
      }
    }
    if (camActive && camMode === "full") {
      const { sw, sh, x, y } = geometry(
        w,
        h,
        v.videoWidth,
        v.videoHeight,
        l,
        { at, scale: 1, x: 50, y: 50 },
      );
      drawCamCover(
        cam!,
        x,
        y,
        sw,
        sh,
        radius,
        !!mix.mirror,
        l.padding > 0,
        !!l.border,
      );
    } else if (camActive && camMode === "split") {
      const padFrac = Math.max(l.padding, 3) / 100;
      const outerX = w * padFrac,
        outerY = h * padFrac,
        outerW = w - outerX * 2,
        outerH = h - outerY * 2;
      const gap = Math.max(10, Math.round(outerW * 0.02));
      const screenBoxW = (outerW - gap) * 0.68;
      const camBoxW = outerW - gap - screenBoxW;
      const screenScale = Math.min(
        screenBoxW / v.videoWidth,
        outerH / v.videoHeight,
      );
      const sw = v.videoWidth * screenScale,
        sh = v.videoHeight * screenScale;
      const totalW = sw + gap + camBoxW;
      const x = (w - totalW) / 2,
        y = (h - sh) / 2;
      const dw = sw * f.scale,
        dh = sh * f.scale,
        dx = x + ((sw - dw) * f.x) / 100,
        dy = y + ((sh - dh) * f.y) / 100;
      const panelRadius = Math.max(radius, h * 0.016);
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x, y, sw, sh, panelRadius);
      ctx.shadowColor = "#0007";
      ctx.shadowBlur = h * 0.045;
      ctx.shadowOffsetY = h * 0.018;
      ctx.fillStyle = "#111";
      ctx.fill();
      ctx.shadowColor = "transparent";
      if (l.border) {
        ctx.strokeStyle = "#ffffffbd";
        ctx.lineWidth = h / 180;
        ctx.stroke();
      }
      ctx.clip();
      ctx.drawImage(v, dx, dy, dw, dh);
      drawMasks(dx, dy, dw, dh);
      ctx.restore();
      drawCamCover(
        cam!,
        x + sw + gap,
        y,
        camBoxW,
        sh,
        panelRadius,
        !!mix.mirror,
        true,
        !!l.border,
      );
    } else {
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
      ctx.roundRect(x, y, sw, sh, radius);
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
      if (camActive && camMode !== "hidden" && mix.size > 0) {
        const d = (Math.min(sw, sh) * mix.size) / 100,
          left = x + ((sw - d) * mix.x) / 100,
          top = y + ((sh - d) * mix.y) / 100;
        const shape = mix.shape ?? (mix.square ? "square" : "circle");
        const camRadius =
          shape === "circle"
            ? d / 2
            : shape === "rounded"
              ? d * 0.22
              : d * 0.1;
        drawCamCover(
          cam!,
          left,
          top,
          d,
          d,
          camRadius,
          !!mix.mirror,
          mix.shadow !== false,
          mix.shadow !== false,
        );
      }
      drawMasks(dx, dy, dw, dh);
      ctx.restore();
    }
    ctx.restore();
  }
  const baseSize = Math.min(w / 20, h / 24);
  const capSize = baseSize * (l.captionScale ?? 1);
  ctx.font = "600 " + baseSize + "px system-ui";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  function label(
    text: string,
    y: number,
    style:
      | NonNullable<typeof l.captionStyle>
      | NonNullable<typeof l.titleStyle> = "Classic",
    size = baseSize,
  ) {
    ctx.font = "600 " + size + "px system-ui";
    if (style === "Modern" || style === "Minimal") {
      ctx.save();
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;
      ctx.lineWidth = Math.max(2, size * 0.16);
      ctx.strokeStyle = "rgba(0,0,0,0.88)";
      ctx.shadowColor = "rgba(0,0,0,0.65)";
      ctx.shadowBlur = size * 0.28;
      ctx.shadowOffsetY = size * 0.08;
      ctx.strokeText(text, w / 2, y, w * 0.9);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(text, w / 2, y, w * 0.9);
      ctx.restore();
      return;
    }
    const bw = Math.min(w * 0.94, ctx.measureText(text).width + size);
    ctx.fillStyle =
      style === "Highlight"
        ? "#fce161"
        : style === "Paper"
          ? "#fffffff2"
          : "rgba(0,0,0,0.85)";
    ctx.beginPath();
    ctx.roundRect((w - bw) / 2, y - size * 0.85, bw, size * 1.7, size * 0.24);
    ctx.fill();
    ctx.fillStyle = style === "Classic" ? "white" : "#13141b";
    ctx.fillText(text, w / 2, y, w * 0.9);
  }
  if (!v.videoWidth && !l.title) {
    ctx.fillStyle = "#fff";
    ctx.fillText("Audio  /  " + Math.floor(t) + "s", w / 2, h / 2);
  }
  if (l.title) {
    const titleY =
      l.titlePosition === "center"
        ? h * 0.5
        : l.titlePosition === "bottom"
          ? h * 0.89
          : h * 0.1;
    label(l.title, titleY, l.titleStyle ?? "Classic", baseSize);
  }
  if (l.captions) {
    const cue = edit.cues.find((c) => c.start <= t && t < c.end);
    if (cue) {
      ctx.font = "600 " + capSize + "px system-ui";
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
      const max = Math.max(1, Math.floor((h * 0.72) / (capSize * 1.78)));
      const scale = Math.min(1, max / lines.length);
      if (lines.length) {
        const anchorY = l.captionPosition === "top" ? h * 0.13 : h * 0.89;
        ctx.save();
        ctx.translate(w / 2, anchorY);
        ctx.scale(scale, scale);
        ctx.translate(-w / 2, 0);
        if (l.captionStyle === "Karaoke") {
          const allWords = lines.flatMap((line) => line.split(" "));
          const prog = Math.max(
            0,
            Math.min(
              0.9999,
              (t - cue.start) / Math.max(0.05, cue.end - cue.start),
            ),
          );
          const activeWord = Math.floor(prog * allWords.length);
          let wordCursor = 0;
          lines.forEach((line, i) => {
            const ly =
              l.captionPosition === "top"
                ? i * capSize * 1.78
                : -(lines.length - 1 - i) * capSize * 1.78;
            ctx.font = "700 " + capSize + "px system-ui";
            const words = line.split(" ");
            const lineWidth = ctx.measureText(line).width;
            const bw = Math.min(w * 0.94, lineWidth + capSize * 1.1);
            ctx.fillStyle = "rgba(18,18,24,0.88)";
            ctx.beginPath();
            ctx.roundRect(
              (w - bw) / 2,
              ly - capSize * 0.88,
              bw,
              capSize * 1.76,
              capSize * 0.3,
            );
            ctx.fill();
            const spaceW = ctx.measureText(" ").width;
            const fit = lineWidth > w * 0.88 ? (w * 0.88) / lineWidth : 1;
            let cx = w / 2 - (lineWidth * fit) / 2;
            ctx.save();
            ctx.textAlign = "left";
            for (const word of words) {
              const ww = ctx.measureText(word).width * fit;
              const isCurrent = wordCursor === activeWord;
              const isPast = wordCursor < activeWord;
              if (isCurrent) {
                ctx.fillStyle = "#ff715c";
                ctx.beginPath();
                ctx.roundRect(
                  cx - capSize * 0.16,
                  ly - capSize * 0.66,
                  ww + capSize * 0.32,
                  capSize * 1.32,
                  capSize * 0.22,
                );
                ctx.fill();
              }
              ctx.fillStyle = isCurrent
                ? "#141114"
                : isPast
                  ? "#ffffff"
                  : "rgba(255,255,255,0.68)";
              ctx.fillText(word, cx, ly, ww + 1);
              cx += ww + spaceW * fit;
              wordCursor++;
            }
            ctx.restore();
          });
        } else {
          lines.forEach((line, i) => {
            const ly =
              l.captionPosition === "top"
                ? i * capSize * 1.78
                : -(lines.length - 1 - i) * capSize * 1.78;
            label(line, ly, l.captionStyle ?? "Classic", capSize);
          });
        }
        ctx.restore();
      }
    }
  }
}
const blank = { videoWidth: 0, videoHeight: 0, readyState: 0 } as Frame;
// Use the same source timeline for change detection and visible scrubbing.
export async function sampleFrame(
  v: Player,
  at: number,
  ctx: CanvasRenderingContext2D,
  signal: AbortSignal,
) {
  const { width, height } = ctx.canvas;
  if (v.indexed)
    return v.indexed.paint(at, signal, (frame) => {
      if (frame) ctx.drawImage(frame, 0, 0, width, height);
      else ctx.clearRect(0, 0, width, height);
    });
  await seek(v, at);
  signal.throwIfAborted();
  ctx.drawImage(v, 0, 0, width, height);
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
  const target = Math.max(clip.start, Math.min(at, clip.end - 0.01));
  if (v.indexed)
    return v.indexed.paint(target, signal, (frame) =>
      draw(ctx, frame ?? blank, edit, t),
    );
  await position(v, target, edit.layout.mix);
  signal.throwIfAborted();
  draw(ctx, v, edit, t);
}
// Both preview and recording use the decoded media clock. Pause the encoder at cuts.
const transports = new WeakMap<Deck, AbortSignal>();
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
  signal.throwIfAborted();
  transports.set(deck, signal);
  const stop = () => {
    if (transports.get(deck) === signal) deck.forEach((v) => v.pause());
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (!outputGain)
      outputGain = await preview(deck, edit.layout.effects, signal);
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
        v.volume = outputGain ? 1 : n;
        if (v.layers?.mic) v.layers.mic.volume = mix.mic * (outputGain ? 1 : n);
        if (v.layers?.system)
          v.layers.system.volume = mix.system * (outputGain ? 1 : n);
      };
      const mix = edit.layout.mix ?? defaultMix;
      setGain(Math.max(base, start));
      const sourceStart = c.start + Math.max(0, start - base);
      const layers = linked(v);
      // Match offline mixdown: only microphone and system contribute audio
      // for a linked recording. A replacement camera may have its own sound.
      v.muted = !!v.layers;
      for (const { role, player } of layers) player.muted = role === "camera";
      const begin = () => {
        if (rec?.state === "inactive") rec.start(1000);
        else if (rec?.state === "paused") rec.resume();
      };
      if (v.indexed && outputGain) {
        await v.indexed.play(
          sourceStart,
          c.end,
          signal,
          outputGain,
          begin,
          (frame, at) => {
            const t = base + at - c.start;
            if (edit.layout.fade) setGain(t);
            draw(ctx, frame ?? blank, edit, t);
            tick(t);
          },
        );
        if (rec?.state === "recording") rec.pause();
        tick(end);
        base = end;
        continue;
      }
      await position(v, sourceStart, mix);
      signal.throwIfAborted();
      draw(ctx, v, edit, Math.max(start, base));
      begin();
      await Promise.all([
        v.play(),
        ...layers.map(({ role, player }) =>
          trackTime(
            mix,
            role,
            sourceStart,
            player.duration,
            player.sourceId,
          ) === undefined
            ? undefined
            : player.play(),
        ),
      ]);
      await new Promise<void>((resolve, reject) => {
        let raf = 0,
          nudged = false,
          last = performance.now(),
          at = v.currentTime;
        const finish = (error?: Error) => {
          cancelAnimationFrame(raf);
          signal.removeEventListener("abort", abort);
          v.pause();
          layers.forEach(({ player }) => player.pause());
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
          // GStreamer-backed WebKit can be playing with decoded frames but a
          // frozen clock at zero on joined MP4s. Seek once by less than one
          // 48 kHz sample to restart preview. Never adjust a recording clock.
          if (
            !rec &&
            !nudged &&
            at === 0 &&
            !v.paused &&
            !v.seeking &&
            v.readyState >= 3 &&
            performance.now() - last > 500
          ) {
            nudged = true;
            v.currentTime = 0.00001;
          }
          if (at >= c.end || v.ended) {
            tick(end);
            return finish();
          }
          for (const { role, player: x } of layers) {
            const target = trackTime(mix, role, at, x.duration, x.sourceId);
            if (target === undefined) {
              if (!x.paused) x.pause();
            } else if (!x.ended && !x.seeking) {
              if (Math.abs(target - x.currentTime) > (x.paused ? 0.001 : 0.08))
                x.currentTime = target;
              if (x.paused) void x.play().catch(finish);
            }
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
    if (transports.get(deck) === signal) transports.delete(deck);
    pausePreview(deck, signal);
  }
}
export function original(p: Project) {
  const c = p.edit.clips[0],
    s = p.sources[0];
  return (
    p.edit.clips.length === 1 &&
    !c.focus?.length &&
    (!c.cameraLayout || c.cameraLayout === "bubble") &&
    (!c.transition || c.transition === "none") &&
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
  sound?: SoundSettings,
) {
  const { edit } = p,
    total = duration(edit.clips);
  if (format === "WAV") return wav(p, signal, progress, sound);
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
    await route(context, gain, dest, edit.layout.effects, scope.signal);
    for (const v of deck.values())
      if (!v.indexed) context.createMediaElementSource(v).connect(gain);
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
  return context.decodeAudioData(
    await (await previewMedia(await media(s))).arrayBuffer(),
  );
}
// PCM16 stereo at 44.1 kHz, mixed in one-second windows. Long mixes go to
// disk-backed storage. The RIFF header limits the file to 4 GiB.
async function wav(
  p: Project,
  signal: AbortSignal,
  progress: (n: number) => void,
  settings?: SoundSettings,
) {
  const rate = 44100,
    total = duration(p.edit.clips);
  const n = Math.ceil(total * rate);
  if (44 + 4 * n > 0xffffffff)
    throw Error(
      "WAV is limited to 4 GiB, about 6 hours 45 minutes. Export the movie or split the timeline.",
    );
  const head = new ArrayBuffer(44),
    view = new DataView(head);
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
  let mix: SoundSource;
  try {
    mix = await openSound(p, rate, media, settings, {
      signal,
      measuring: (d) => progress(d * 0.3),
    });
  } catch (e) {
    if (signal.aborted) throw e;
    throw Error(
      "Cannot decode audio. " +
        (e instanceof Error ? e.message : "Check that the clips have sound."),
    );
  }
  let sink: Sink | undefined;
  try {
    sink = await openSink("wav-" + crypto.randomUUID(), n * 4 > 64 * 1024 ** 2);
    sink.write(new Uint8Array(head));
    for (let at = 0; at < n;) {
      signal.throwIfAborted();
      const count = Math.min(rate, n - at);
      const [l, r] = await mix.next(count);
      const pcm = new Int16Array(count * 2);
      for (let i = 0; i < count; i++) {
        pcm[2 * i] = Math.trunc(Math.max(-1, Math.min(1, l[i])) * 32767);
        pcm[2 * i + 1] = Math.trunc(Math.max(-1, Math.min(1, r[i])) * 32767);
      }
      sink.write(new Uint8Array(pcm.buffer));
      await sink.drain(32 * 1024 ** 2);
      at += count;
      progress(mix.report ? 0.3 + (0.7 * at) / n : at / n);
    }
    signal.throwIfAborted();
    return new Blob([await sink.finish()], { type: "audio/wav" });
  } catch (e) {
    await sink?.discard();
    throw e;
  } finally {
    mix.close();
  }
}
