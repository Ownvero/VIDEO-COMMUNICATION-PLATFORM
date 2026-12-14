// Sequential timeline mixdown in fixed windows. Memory depends on the window
// and the open readers, not on the timeline length. Mirrors the established
// WAV semantics: linked microphone and system tracks with their mix gains,
// otherwise the clip's own audio, then master gain and edge fades.
import type { Project, Source } from "./contracts.ts";
import { defaultMix, duration, fadeGain, trackOffset } from "./model.ts";
import { openReader, type PcmReader } from "./pcm.ts";

export type Processor = (channels: Float32Array[], at: number) => void;

type Span = {
  from: number; // timeline samples, inclusive
  to: number; // exclusive
  skip: number; // source sample index = timeline index + skip
  // shift: seconds the input is delayed against the timeline (track offset)
  inputs: { source: Source; gain: number; shift: number }[];
};

export function audioInputs(p: Project, src: Source) {
  const mix = p.edit.layout.mix ?? defaultMix;
  return src.tracks
    ? (
        [
          ["mic", mix.mic],
          ["system", mix.system],
        ] as const
      ).flatMap(([role, gain]) => {
        const s = p.sources.find((s) => s.id === src.tracks![role]);
        return s ? [{ source: s, gain, shift: trackOffset(p.edit, s.id) }] : [];
      })
    : [{ source: src, gain: 1, shift: 0 }];
}

export function spans(p: Project, rate: number): Span[] {
  let offset = 0;
  return p.edit.clips.map((c) => {
    const src = p.sources.find((s) => s.id === c.source);
    if (!src) throw Error("A clip refers to a missing source.");
    const end = offset + c.end - c.start;
    const span = {
      from: Math.round(offset * rate),
      to: Math.round(end * rate),
      skip: Math.round((c.start - offset) * rate),
      inputs: audioInputs(p, src),
    };
    offset = end;
    return span;
  });
}

export type Mixer = {
  rate: number;
  length: number; // timeline samples
  // Opens every audio input once, so a missing or unreadable track is
  // reported before any encoding starts.
  probe(): Promise<void>;
  next(count: number): Promise<Float32Array[]>;
  position: number;
  close(): void;
};

export function mixer(
  p: Project,
  rate: number,
  open: (s: Source) => Promise<Blob>,
  options: { stream?: boolean; processors?: Processor[] } = {},
): Mixer {
  const total = duration(p.edit.clips);
  const length = Math.ceil(total * rate);
  const plan = spans(p, rate);
  if (plan.some((s) => !s.inputs.length))
    throw Error("No audio track on this source.");
  const readers = new Map<string, Promise<PcmReader>>();
  function reader(s: Source) {
    let r = readers.get(s.id);
    if (!r) {
      r = open(s).then((blob) =>
        openReader(blob, s.mime, s.duration, rate, options),
      );
      readers.set(s.id, r);
    }
    return r;
  }
  // Release readers no longer needed. Fully decoded sources are dropped;
  // streaming readers keep their packet index for later clips.
  async function retire(keep: Set<string>, heavyLimit = 0) {
    let heavy = 0;
    for (const [id, r] of [...readers].reverse()) {
      if (keep.has(id)) continue;
      const open = await r.catch(() => undefined);
      if (!open || (open.heavy && ++heavy > heavyLimit)) {
        readers.delete(id);
        open?.close();
      } else if (!open.heavy) open.close();
    }
  }
  const state = {
    rate,
    length,
    position: 0,
    async probe() {
      const all = new Map<string, Source>();
      for (const span of plan)
        for (const { source } of span.inputs) all.set(source.id, source);
      for (const source of all.values()) {
        try {
          await reader(source);
        } catch (e) {
          readers.delete(source.id);
          throw Error(
            "Cannot decode audio from " +
              source.name +
              ". " +
              (e instanceof Error ? e.message : ""),
          );
        }
        await retire(new Set([source.id]), 2);
      }
    },
    async next(count: number) {
      const at = state.position;
      const out = [new Float32Array(count), new Float32Array(count)];
      const active = plan.filter((s) => s.to > at && s.from < at + count);
      await retire(
        new Set(active.flatMap((s) => s.inputs.map((i) => i.source.id))),
        2,
      );
      for (const span of active) {
        const from = Math.max(span.from, at),
          to = Math.min(span.to, at + count);
        for (const { source, gain, shift } of span.inputs) {
          // A delayed track starts later: read earlier source positions and
          // leave silence where the shifted window falls outside the file.
          const want = from + span.skip - Math.round(shift * rate);
          const first = Math.max(want, 0);
          const last = Math.min(
            want + to - from,
            shift ? Math.ceil(source.duration * rate) : Infinity,
          );
          if (last <= first) continue;
          let pcm: Float32Array[];
          try {
            pcm = await (await reader(source)).read(first, last - first);
          } catch (e) {
            throw Error(
              "Cannot decode audio from " +
                source.name +
                ". " +
                (e instanceof Error ? e.message : ""),
            );
          }
          const g = gain * p.edit.layout.gain;
          const lead = from - at + first - want;
          for (let c = 0; c < 2; c++) {
            const o = out[c],
              data = pcm[c];
            for (let i = 0; i < last - first; i++) o[lead + i] += data[i] * g;
          }
        }
      }
      const fade = p.edit.layout.fade;
      if (fade)
        for (let i = 0; i < count; i++) {
          const f = fadeGain(fade, (at + i) / rate, total);
          if (f !== 1) {
            out[0][i] *= f;
            out[1][i] *= f;
          }
        }
      for (const process of options.processors ?? []) process(out, at);
      state.position += count;
      return out;
    },
    close() {
      void retire(new Set());
    },
  };
  return state;
}
