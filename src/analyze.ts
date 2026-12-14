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
import { decoded, sampleFrame, type Deck } from "./render.ts";
import { media } from "./store.ts";
import { audioIndex } from "./demux.ts";
import { StreamReader, smallSource, type PcmReader } from "./pcm.ts";
import { trackPeaks, peaksPerSecond } from "./smartPeaks.ts";
import { audioInputs } from "./mixer.ts";

function large(source: Source) {
  return (
    source.duration > smallSource.seconds || source.bytes > smallSource.bytes
  );
}

async function analysisReader(source: Source): Promise<PcmReader> {
  if (!large(source)) {
    const audio = await decoded(source);
    return {
      rate: audio.sampleRate,
      heavy: true,
      async read(first, count) {
        return Array.from({ length: audio.numberOfChannels }, (_, i) =>
          audio.getChannelData(i).subarray(first, first + count),
        );
      },
      close() {},
    };
  }
  const blob = await media(source);
  const index = await audioIndex(blob, source.mime);
  if (!globalThis.AudioDecoder || ![1, 2].includes(index.channels))
    throw Error(
      "Long pause analysis needs a streaming mono or stereo decoder.",
    );
  return new StreamReader(blob, index, index.sampleRate);
}

// Both the inspector and Smart edit analyse the same source-clock windows.
// Check every channel conservatively, even if a track is currently muted.
export async function silenceReader(
  p: Project,
  source: Source,
  signal?: AbortSignal,
  progress?: (n: number) => void,
) {
  const inputs = audioInputs(p, source);
  if (!inputs.length) return;
  if (inputs.some(({ source }) => large(source))) {
    // Decode linked tracks sequentially and retain peaks only. Never sum
    // channels, since a phase cancellation can otherwise erase speech.
    const peaks: Float32Array[] = [];
    const ranges = p.edit.clips.filter((c) => c.source === source.id);
    for (const [i, { source, delay }] of inputs.entries()) {
      signal?.throwIfAborted();
      peaks.push(
        await trackPeaks(
          await analysisReader(source),
          source.duration,
          delay,
          signal,
          (n) => progress?.((i + n) / inputs.length),
          ranges,
        ),
      );
    }
    return (start: number, end: number) =>
      quietSpans(peaks, peaksPerSecond, start, end);
  }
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
    if (v.videoWidth || v.indexed) {
      await sampleFrame(v, at, ctx, signal);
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
      const gapsFor = await silenceReader(p, source(id), signal, (n) =>
        progress(0.68 + (0.32 * (i + n)) / ids.length),
      );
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
      signal.throwIfAborted();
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
      scenes,
    ),
    hasAudio,
    frames,
    limited,
  };
}
