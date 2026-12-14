// Stateless band-limited resampling between integer sample rates.
//
// Each output sample is computed from a fixed window of input samples around
// its exact position, so a long signal can be resampled block by block and
// produce exactly the same values as resampling it in one pass. Callers supply
// `taps` input samples of context on both sides of a block.
// Windowed sinc with a Blackman window. https://ccrma.stanford.edu/~jos/resample/

export const taps = 24; // Input samples of context needed on each side.

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a;
}

export type Ratio = { from: number; to: number; up: number; down: number };
export function ratio(from: number, to: number): Ratio {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from <= 0 || to <= 0)
    throw Error("Sample rates must be positive integers.");
  const d = gcd(from, to);
  return { from, to, up: to / d, down: from / d };
}

const tables = new Map<string, Float32Array[]>();
// One filter per output phase. Phase p covers output positions whose input
// position has fractional part p / up.
function filters(r: Ratio) {
  const key = r.up + "/" + r.down;
  let bank = tables.get(key);
  if (bank) return bank;
  const cutoff = 0.97 * Math.min(1, r.up / r.down);
  bank = [];
  for (let p = 0; p < r.up; p++) {
    const frac = p / r.up,
      h = new Float32Array(2 * taps);
    let sum = 0;
    for (let k = 0; k < 2 * taps; k++) {
      // Input index offset relative to floor(position): -taps+1 .. taps.
      const x = k - taps + 1 - frac;
      const w =
        0.42 +
        0.5 * Math.cos((Math.PI * x) / taps) +
        0.08 * Math.cos((2 * Math.PI * x) / taps);
      const s =
        x === 0 ? 1 : Math.sin(Math.PI * cutoff * x) / (Math.PI * cutoff * x);
      h[k] = Math.max(0, w) * s * cutoff;
      sum += h[k];
    }
    for (let k = 0; k < h.length; k++) h[k] /= sum;
    bank.push(h);
  }
  tables.set(key, bank);
  return bank;
}

// Input sample range [first, last) needed to produce output [start, start+count).
export function inputSpan(r: Ratio, start: number, count: number) {
  const first = Math.floor((start * r.down) / r.up) - taps + 1;
  const last = Math.floor(((start + count - 1) * r.down) / r.up) + taps + 1;
  return { first, last };
}

// `input` holds samples from absolute input index `origin`. Samples outside
// the array count as silence.
export function resample(
  r: Ratio,
  input: Float32Array,
  origin: number,
  start: number,
  count: number,
  output = new Float32Array(count),
) {
  if (r.up === r.down) {
    for (let i = 0; i < count; i++) output[i] = input[start + i - origin] ?? 0;
    return output;
  }
  const bank = filters(r);
  for (let n = 0; n < count; n++) {
    const position = (start + n) * r.down;
    const base = Math.floor(position / r.up),
      phase = position - base * r.up;
    const h = bank[phase];
    let value = 0,
      at = base - taps + 1 - origin;
    if (at >= 0 && at + 2 * taps <= input.length)
      for (let k = 0; k < h.length; k++) value += h[k] * input[at + k];
    else
      for (let k = 0; k < h.length; k++, at++)
        if (at >= 0 && at < input.length) value += h[k] * input[at];
    output[n] = value;
  }
  return output;
}
