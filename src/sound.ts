// Connects the timeline mixer to the deterministic sound stages in dsp.ts.
// Loudness normalisation needs the whole programme measured first, so it
// makes one extra audio-only pass (decode and mix, no pictures). The second
// pass rebuilds the same stages from scratch, so its output matches the
// measured signal sample for sample before the gain is applied.

import type { Project, Source } from "./contracts.ts";
import { mixer, type Processor } from "./mixer.ts";
import { loudnessMeter, normalise, type Measurement } from "./audio.ts";
import { tick } from "./pcm.ts";
import { stages, type SoundSettings, type Stage } from "./dsp.ts";

export type SoundReport = {
  measured: number; // LUFS before gain
  reached: number; // LUFS after gain
  peak: number; // dBFS sample peak after gain
  limited: boolean; // gain capped by the peak ceiling or boost limit
};

export type SoundSource = {
  length: number;
  next(count: number): Promise<Float32Array[]>;
  close(): void;
  report?: SoundReport;
};

type Pull = { next(count: number): Promise<Float32Array[]>; close(): void };

// Run stages over a pull source, compensating their combined delay.
export function chain(source: Pull, list: Stage[], gain = 1): Pull {
  const latency = list.reduce((s, x) => s + x.latency, 0);
  let primed = !latency;
  const run = (x: Float32Array[]) => {
    for (const s of list) s.process(x);
    if (gain !== 1)
      for (const c of x) for (let i = 0; i < c.length; i++) c[i] *= gain;
    return x;
  };
  return {
    async next(count) {
      if (!primed) {
        primed = true;
        for (let left = latency; left > 0;) {
          const n = Math.min(left, 48000);
          run(await source.next(n));
          left -= n;
        }
      }
      return run(await source.next(count));
    },
    close: () => source.close(),
  };
}

// Named choices for the export panel. Targets follow common delivery specs:
// -16 LUFS for online and podcast listening, -23 LUFS for EBU R128.
export const soundProfiles: [string, string, SoundSettings | undefined][] = [
  ["original", "Studio mix", undefined],
  ["voice", "Clear voice (-16 LUFS)", { loudness: -16, compress: "gentle" }],
  [
    "clean",
    "Clear voice, less noise (-16 LUFS)",
    { loudness: -16, compress: "gentle", denoise: "light" },
  ],
  [
    "podcast",
    "Podcast, strong clean-up (-16 LUFS)",
    { loudness: -16, compress: "strong", denoise: "strong" },
  ],
  ["broadcast", "Broadcast loudness (-23 LUFS)", { loudness: -23 }],
];
export const profileOf = (s: SoundSettings | undefined) =>
  soundProfiles.find(
    ([, , v]) =>
      v?.loudness === s?.loudness &&
      v?.compress === s?.compress &&
      v?.denoise === s?.denoise,
  )?.[0] ?? "original";

export const describeSound = (s: SoundSettings | undefined) =>
  [
    s?.denoise &&
      (s.denoise === "light"
        ? "light noise reduction"
        : "strong noise reduction"),
    s?.compress &&
      (s.compress === "gentle" ? "gentle compression" : "strong compression"),
    s?.loudness !== undefined && "loudness " + s.loudness + " LUFS",
  ]
    .filter(Boolean)
    .join(", ") || "Studio mix";

// Preview and the default delivery use the exact project mix. A voice
// profile substitutes its compressor for Studio's, and each LUFS target
// replaces the previous automatic trim. Never change the saved project.
export function deliveryMix(p: Project, settings?: SoundSettings): Project {
  const layout = p.edit.layout;
  if (!settings || !layout.effects) return p;
  const effects = { ...layout.effects };
  if (settings.compress) delete effects.compressor;
  if (settings.loudness !== undefined) delete effects.trimDb;
  return { ...p, edit: { ...p.edit, layout: { ...layout, effects } } };
}

export function deliveryGain(m: Measurement, target: number) {
  // No complete, measurable 400 ms block. Protect peaks without boosting.
  const db = Number.isFinite(m.lufs)
    ? normalise(m, target)
    : Math.min(0, -1 - m.peakDb);
  return {
    gain: 10 ** (db / 20),
    report: {
      measured: m.lufs,
      reached: m.lufs + db,
      peak: m.peakDb + db,
      limited: Number.isFinite(m.lufs) && m.lufs + db < target - 0.05,
    },
  };
}

// Open the mix with the chosen processing. Throws if any source cannot be
// decoded, like mixer.probe().
export async function openSound(
  p: Project,
  rate: number,
  media: (s: Source) => Promise<Blob>,
  settings: SoundSettings | undefined,
  options: {
    signal: AbortSignal;
    stream?: boolean;
    processors?: Processor[];
    measuring?: (done: number) => void;
  },
): Promise<SoundSource> {
  const { signal, processors, stream } = options;
  signal.throwIfAborted();
  const project = deliveryMix(p, settings);
  const open = () => mixer(project, rate, media, { stream });
  const first = open();
  const length = first.length;
  let gain = 1,
    report: SoundReport | undefined;
  try {
    await first.probe();
    signal.throwIfAborted();
    if (!settings && !processors) return first;
    if (settings?.loudness !== undefined) {
      const meter = loudnessMeter(rate);
      const pass = chain(first, stages(rate, settings));
      for (let at = 0; at < length;) {
        signal.throwIfAborted();
        const n = Math.min(rate, length - at);
        meter.add(await pass.next(n));
        at += n;
        options.measuring?.(at / length);
        await tick();
      }
      signal.throwIfAborted();
      ({ gain, report } = deliveryGain(meter.result(), settings.loudness));
      pass.close();
    }
  } catch (error) {
    first.close();
    throw error;
  }
  const out = chain(report ? open() : first, stages(rate, settings), gain);
  let position = 0;
  return {
    length,
    report,
    close: out.close,
    async next(count) {
      signal.throwIfAborted();
      const channels = await out.next(count);
      signal.throwIfAborted();
      // Stateful external hooks must run once per emitted sample, never
      // during the measurement pass or on the delay-compensation padding.
      for (const process of processors ?? []) process(channels, position);
      position += count;
      return channels;
    },
  };
}
