// Connects the timeline mixer to the deterministic sound stages in dsp.ts.
// Loudness normalisation needs the whole programme measured first, so it
// makes one extra audio-only pass (decode and mix, no pictures). The second
// pass rebuilds the same stages from scratch, so its output matches the
// measured signal sample for sample before the gain is applied.

import type { Project, Source } from "./contracts.ts";
import { mixer } from "./mixer.ts";
import {
  LoudnessMeter,
  normalisation,
  stages,
  type SoundSettings,
  type Stage,
} from "./dsp.ts";

export type SoundReport = {
  measured: number; // LUFS before gain
  reached: number; // LUFS after gain
  peak: number; // dBFS sample peak after gain
  limited: boolean; // target not reached because of the peak ceiling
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
        for (let left = latency; left > 0; ) {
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
  ["original", "Original sound", undefined],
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
  ["broadcast", "Broadcast loudness (EBU R128, -23 LUFS)", { loudness: -23 }],
];
export const profileOf = (s: SoundSettings | undefined) =>
  soundProfiles.find(
    ([, , v]) => JSON.stringify(v ?? null) === JSON.stringify(s ?? null),
  )?.[0] ?? "original";

export const describeSound = (s: SoundSettings | undefined) =>
  [
    s?.denoise && (s.denoise === "light" ? "light noise reduction" : "strong noise reduction"),
    s?.compress && (s.compress === "gentle" ? "gentle compression" : "strong compression"),
    s?.loudness !== undefined && "loudness " + s.loudness + " LUFS",
  ]
    .filter(Boolean)
    .join(", ") || "original sound";

const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity);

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
    measuring?: (done: number) => void;
  },
): Promise<SoundSource> {
  const open = () => mixer(p, rate, media, { stream: options.stream });
  const first = open();
  try {
    await first.probe();
  } catch (e) {
    first.close();
    throw e;
  }
  const length = first.length;
  if (!settings || (!settings.denoise && !settings.compress && settings.loudness === undefined))
    return { length, next: (n) => first.next(n), close: () => first.close() };

  let gain = 1,
    report: SoundReport | undefined;
  if (settings.loudness !== undefined) {
    const meter = new LoudnessMeter(rate);
    const pass = chain(first, stages(rate, settings));
    try {
      for (let at = 0; at < length; ) {
        options.signal.throwIfAborted();
        const n = Math.min(rate, length - at);
        meter.add(await pass.next(n));
        at += n;
        options.measuring?.(at / length);
      }
    } finally {
      pass.close();
    }
    const measured = meter.integrated();
    const n = normalisation(measured, meter.peak, settings.loudness);
    gain = n.gain;
    report = {
      measured,
      reached: n.reached,
      peak: db(meter.peak * gain),
      limited: n.limited,
    };
  }
  const source = settings.loudness !== undefined ? open() : first;
  const out = chain(source, stages(rate, settings), gain);
  return { length, next: out.next, close: out.close, report };
}
