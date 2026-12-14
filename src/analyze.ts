import { duration, locate, quietSpans } from "./model.ts";
import type { Project, Source } from "./contracts.ts";
import {
  chooseMoves,
  chooseGaps,
  compareFrames,
  type Interest,
  type Gap,
  type Findings,
} from "./smart.ts";
import { decoded, type Deck } from "./render.ts";
import { seek } from "./store.ts";
import { audioInputs } from "./mixer.ts";

// Both the inspector and Smart edit analyse the same source-clock windows.
// Check every channel conservatively, even if a track is currently muted.
export async function silenceReader(p: Project, source: Source) {
  const inputs = audioInputs(p, source);
  if (!inputs.length) return;
  const buffers = await Promise.all(
    inputs.map(({ source }) => decoded(source)),
  );
  const rate = buffers[0].sampleRate;
  if (buffers.some((b) => b.sampleRate !== rate)) return;
  const channels = buffers.flatMap((b) =>
    Array.from({ length: b.numberOfChannels }, (_, k) => b.getChannelData(k)),
  );
  const offsets = buffers.flatMap((b, i) =>
    Array(b.numberOfChannels).fill(Math.round(inputs[i].delay * rate)),
  );
  if (channels.length)
    return (start: number, end: number) =>
      quietSpans(channels, rate, start, end, offsets);
}

export async function inspectTimeline(
  p: Project,
  deck: Deck,
  signal: AbortSignal,
  progress: (n: number) => void,
): Promise<Findings> {
  const { edit } = p,
    total = duration(edit.clips),
    scenes: number[] = [],
    points: Interest[] = [],
    gaps: Gap[] = [];
  let hasAudio = false,
    limited = false,
    frames = 0;
  const source = (id: string) => p.sources.find((s) => s.id === id)!;
  const w = 144,
    h = 88;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const count = Math.min(180, Math.ceil(total * 3));
  let previous: Uint8ClampedArray | undefined,
    last = "";
  for (let i = 0; i < count; i++) {
    signal.throwIfAborted();
    const t = (total * i) / count,
      { clip, at } = locate(edit.clips, t);
    const v = deck.get(clip.source)!;
    if (v.videoWidth) {
      await seek(v, at);
      signal.throwIfAborted();
      ctx.drawImage(v, 0, 0, w, h);
      const now = ctx.getImageData(0, 0, w, h).data;
      if (previous && last === clip.id) {
        const hit = compareFrames(previous, now, w, h, edit.layout.masks);
        if (hit?.scene) scenes.push(t);
        if (hit?.point) points.push({ ...hit.point, time: t });
      }
      last = clip.id;
      previous = now;
      frames++;
    }
    if (i % 4 === 0) progress((0.68 * (i + 1)) / count);
  }
  const ids = [...new Set(edit.clips.map((c) => c.source))];
  for (const [i, id] of ids.entries()) {
    signal.throwIfAborted();
    try {
      const gapsFor = await silenceReader(p, source(id));
      if (!gapsFor) continue;
      hasAudio = true;
      let offset = 0;
      for (const c of edit.clips) {
        if (c.source === id) {
          const a = gapsFor(c.start, c.end);
          if (!a.some((g) => g.start <= c.start + 0.1 && g.end >= c.end - 0.12))
            for (const g of a)
              gaps.push({
                start: g.start - c.start + offset,
                end: g.end - c.start + offset,
              });
        }
        offset += c.end - c.start;
      }
    } catch {
      limited = true;
    }
    progress(0.68 + (0.32 * (i + 1)) / ids.length);
  }
  signal.throwIfAborted();
  const moves = chooseMoves(points, edit);
  return {
    scenes,
    moves,
    pauses: chooseGaps(
      gaps.sort((a, b) => a.start - b.start),
      edit,
      moves,
    ),
    hasAudio,
    frames,
    limited,
  };
}
