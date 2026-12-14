import type { Mixer } from "./mixer.ts";
import { parseCues } from "./model.ts";
import type { Cue } from "./contracts.ts";

export const speechRate = 16000;
export const maxSpeechSeconds = 90 * 60;
const capacity = 600 * speechRate;
const header = 44;

// One contiguous RIFF chunk with no recorder metadata or source names.
function wave(buffer: ArrayBuffer, samples: number) {
  const b = new DataView(buffer);
  const text = (i: number, s: string) => {
    for (const c of s) b.setUint8(i++, c.charCodeAt(0));
  };
  text(0, "RIFF");
  b.setUint32(4, header + samples * 2 - 8, true);
  text(8, "WAVEfmt ");
  b.setUint32(16, 16, true);
  b.setUint16(20, 1, true);
  b.setUint16(22, 1, true);
  b.setUint32(24, speechRate, true);
  b.setUint32(28, speechRate * 2, true);
  b.setUint16(32, 2, true);
  b.setUint16(34, 16, true);
  text(36, "data");
  b.setUint32(40, samples * 2, true);
  // Blob snapshots the bytes so the same buffer can serve the next request.
  return new Blob([new Uint8Array(buffer, 0, header + samples * 2)], {
    type: "audio/wav",
  });
}

// Search backwards through the last 20 s of a full buffer. Prefer a pause
// of at least 400 ms. With continuous speech, use the quietest 100 ms.
// Leave at least five seconds for the final fragment, even at 600.001 s.
function boundary(b: DataView, remaining: number) {
  const block = speechRate / 10;
  const last = Math.min(capacity, remaining - 5 * speechRate);
  let best = last,
    lowest = Infinity,
    silent = 0;
  for (let end = last; end >= capacity - 20 * speechRate; end -= block) {
    let peak = 0;
    for (let i = end - block; i < end; i++)
      peak = Math.max(peak, Math.abs(b.getInt16(header + i * 2, true)));
    silent = peak <= 32 ? silent + 1 : 0;
    if (silent === 4) return end + block;
    if (peak < lowest) {
      best = end - block / 2;
      lowest = peak;
    }
  }
  return best;
}

// Bound memory to one ten-minute PCM buffer, the current WAV and a one-second
// mix window. The caller consumes each result before the mixer advances.
export async function* speechWindows(
  mix: Mixer,
  signal: AbortSignal,
  progress: (n: number) => void,
) {
  try {
    if (
      mix.rate !== speechRate ||
      mix.length < speechRate / 4 ||
      mix.length > speechRate * maxSpeechSeconds
    )
      throw Error("Choose a cut between a quarter second and 90 minutes.");
    const buffer = new ArrayBuffer(header + Math.min(capacity, mix.length) * 2);
    const b = new DataView(buffer);
    let offset = 0,
      sent = false;
    while (offset < mix.length) {
      const remaining = mix.length - offset;
      const limit = offset + Math.min(capacity, remaining);
      while (mix.position < limit) {
        signal.throwIfAborted();
        const at = mix.position;
        const [left, right] = await mix.next(Math.min(speechRate, limit - at));
        signal.throwIfAborted();
        for (let i = 0; i < left.length; i++) {
          const v = Math.max(-1, Math.min(1, (left[i] + right[i]) / 2));
          b.setInt16(
            header + 2 * (at - offset + i),
            Math.round(v * 32767),
            true,
          );
        }
        progress(mix.position / mix.length);
      }
      const samples = remaining > capacity ? boundary(b, remaining) : remaining;
      for (let i = 0; i < samples; i++) {
        if (Math.abs(b.getInt16(header + 2 * i, true)) <= 32) continue;
        sent = true;
        yield {
          audio: wave(buffer, samples),
          start: offset / speechRate,
          length: samples / speechRate,
        };
        signal.throwIfAborted();
        break;
      }
      offset += samples;
      if (offset < mix.position)
        new Uint8Array(buffer).copyWithin(header, header + 2 * samples);
    }
    if (!sent)
      throw Error(
        "The edited audio is silent or too quiet. Check your mix and volume.",
      );
  } finally {
    mix.close();
  }
}

export type Scores = {
  score: number;
  words: { word: string; score: number; start?: number; end?: number }[];
};

const probability = (x: number) => Number.isFinite(x) && x >= 0 && x <= 1;
function validScores(record: Scores | null, text: string): record is Scores {
  if (
    !record ||
    !probability(record.score) ||
    !Array.isArray(record.words) ||
    record.words.length > 1024
  )
    return false;
  let start = 0;
  for (const entry of record.words) {
    if (
      !entry ||
      typeof entry.word !== "string" ||
      !entry.word ||
      !probability(entry.score)
    )
      return false;
    const index = text.indexOf(entry.word, start);
    if (index < 0) return false;
    start = index + entry.word.length;
  }
  return true;
}

export function appendWindow(
  draft: { cues: Cue[]; scores: (Scores | null)[] },
  window: { start: number; length: number },
  result: { captions: string; confidence?: (Scores | null)[] },
  total: number,
) {
  if (typeof result.captions !== "string" || result.captions.length > 1024 ** 2)
    throw Error("Unexpected result from the local service.");
  const cues = parseCues(
    result.captions,
    Math.min(window.length, total - window.start),
  );
  if (draft.cues.length + cues.length > 3000)
    throw Error("Too many captions. Try a shorter cut.");
  const confidence = result.confidence;
  for (const [i, cue] of cues.entries()) {
    draft.cues.push({
      text: cue.text,
      start: window.start + cue.start,
      end: Math.min(total, window.start + cue.end),
    });
    const record = confidence?.length === cues.length ? confidence[i] : null;
    if (!validScores(record, cue.text)) {
      draft.scores.push(null);
      continue;
    }
    draft.scores.push({
      score: record.score,
      words: record.words.map(({ word, score, start, end }) => {
        if (
          start === undefined ||
          !Number.isFinite(start) ||
          end === undefined ||
          start < cue.start ||
          !Number.isFinite(end) ||
          !(start < Math.min(end, cue.end))
        )
          return { word, score };
        return {
          word,
          score,
          start: window.start + start,
          end: Math.min(total, window.start + Math.min(end, cue.end)),
        };
      }),
    });
  }
}
