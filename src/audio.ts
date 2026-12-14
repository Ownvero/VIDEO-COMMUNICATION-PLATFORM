// The same stereo post-mix chain runs on sequential PCM windows and in the
// browser audio worklet. All thresholds and gains are in dB relative to 1.
export type Effects = {
  gate?: number;
  compressor?: number;
  trimDb?: number;
};

export function validEffects(fx: Effects) {
  const within = (v: number | undefined, min: number, max: number) =>
    v === undefined || (Number.isFinite(v) && v >= min && v <= max);
  return (
    !!fx &&
    typeof fx === "object" &&
    !Array.isArray(fx) &&
    within(fx.gate, -70, -25) &&
    within(fx.compressor, -36, -6) &&
    within(fx.trimDb, -60, 24)
  );
}

const amplitude = (db: number) => 10 ** (db / 20);
export const decibels = (a: number) => 20 * Math.log10(a);

// The delivery profiles use a soft knee 6 dB wide. Studio's adjustable
// threshold retains its original hard knee, ratio and timing.
const profiles = {
  gentle: { threshold: -24, ratio: 2, attack: 0.01, release: 0.15 },
  strong: { threshold: -30, ratio: 4, attack: 0.005, release: 0.12 },
};

// Zero lookahead. A linked detector keeps the stereo image intact. The gate
// attenuates quiet intervals by 24 dB, with hysteresis to avoid chatter. A
// compressor follows it. Keep state across arbitrary processing windows.
export function dynamics(
  rate: number,
  fx: Effects,
  profile?: keyof typeof profiles,
) {
  if (!validEffects(fx)) throw Error("Invalid audio settings.");
  const threshold = fx.gate === undefined ? 0 : amplitude(fx.gate);
  const knee = fx.compressor === undefined ? 0 : amplitude(fx.compressor);
  const trim = amplitude(fx.trimDb ?? 0);
  const pole = (seconds: number) => Math.exp(-1 / (seconds * rate));
  const floor = amplitude(-24);
  const open = pole(0.0005),
    close = pole(0.05);
  const soft = profile && profiles[profile];
  const attack = pole(soft?.attack ?? 0.005),
    release = pole(soft?.release ?? 0.12);
  const hold = Math.round(rate * 0.08);
  let remaining = 0,
    gate = threshold ? floor : 1,
    reduction = 0,
    compression = 1;
  return ([left, right]: Float32Array[]) => {
    for (let i = 0; i < left.length; i++) {
      const peak = Math.max(Math.abs(left[i]), Math.abs(right[i]));
      if (threshold) {
        if (peak >= (remaining ? threshold * 0.7 : threshold)) remaining = hold;
        if (remaining > 0) {
          remaining--;
          gate = 1 + (gate - 1) * open;
        } else gate = floor + (gate - floor) * close;
      }
      if (soft) {
        const over = decibels(peak * gate) - soft.threshold;
        const curve = over < -3 ? 0 : over > 3 ? over : (over + 3) ** 2 / 12;
        const target = (1 - 1 / soft.ratio) * curve;
        reduction =
          target +
          (reduction - target) * (target > reduction ? attack : release);
        compression = amplitude(-reduction);
      } else if (knee) {
        const level = peak * gate;
        const target = level > knee ? (knee / level) ** (2 / 3) : 1;
        compression =
          target +
          (compression - target) * (target < compression ? attack : release);
      }
      const scale = gate * compression * trim;
      left[i] *= scale;
      right[i] *= scale;
    }
  };
}

// BS.1770-4 Annex 1 K-weighting. Use the bilinear transform for each stage
// (as in libebur128) to match the standard's 48 kHz coefficients while also
// supporting WAV export at 44.1 kHz. State belongs to one channel only.
function weighting(rate: number) {
  function biquad(b0: number, b1: number, b2: number, a1: number, a2: number) {
    let z1 = 0,
      z2 = 0;
    return (x: number) => {
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      return y;
    };
  }
  const k = Math.tan((Math.PI * 1681.974450955533) / rate);
  const q = k / 0.7071752369554196;
  const den = 1 + q + k * k;
  const high = amplitude(3.999843853973347);
  const mid = high ** 0.4996667741545416;
  const shelf = biquad(
    (high + mid * q + k * k) / den,
    (2 * (k * k - high)) / den,
    (high - mid * q + k * k) / den,
    (2 * (k * k - 1)) / den,
    (1 - q + k * k) / den,
  );
  const h = Math.tan((Math.PI * 38.13547087602444) / rate);
  const r = h / 0.5003270373238773;
  const d = 1 + r + h * h;
  const cut = biquad(1, -2, 1, (2 * (h * h - 1)) / d, (1 - r + h * h) / d);
  return (x: number) => cut(shelf(x));
}

export type Measurement = { lufs: number; peakDb: number };

// Integrated loudness of a stereo programme, plus sample peak (not true peak).
// Four consecutive 100 ms sums form a 400 ms block, advanced by 100 ms.
// Keep the actual energy and count in 0.01 LU bins to bound storage even
// for long recordings. Only relative gate placement is quantised.
export function loudnessMeter(rate: number) {
  if (rate !== 48000 && rate !== 44100)
    throw Error("Measure loudness at 44.1 or 48 kHz.");
  const left = weighting(rate),
    right = weighting(rate);
  const hop = rate / 10;
  const ring = new Float64Array(4);
  const energy = new Float64Array(11001);
  const counts = new Uint32Array(energy.length);
  const loudness = (mean: number) => -0.691 + 10 * Math.log10(mean);
  let peak = 0,
    samples = 0,
    sum = 0,
    hops = 0;
  let accepted = 0,
    total = 0;
  return {
    add([l, r]: Float32Array[]) {
      if (l.length !== r.length) throw Error("Mismatched stereo windows.");
      for (let i = 0; i < l.length; i++) {
        peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
        const a = left(l[i]),
          b = right(r[i]);
        sum += a * a + b * b;
        if (++samples !== hop) continue;
        ring[hops++ % 4] = sum;
        samples = sum = 0;
        if (hops < 4) continue;
        const block = (ring[0] + ring[1] + ring[2] + ring[3]) / (4 * hop);
        const lu = loudness(block);
        if (lu < -70) continue;
        const index = Math.min(energy.length - 1, Math.floor((lu + 70) * 100));
        energy[index] += block;
        counts[index]++;
        total += block;
        accepted++;
      }
      if (!Number.isFinite(peak)) throw Error("Invalid audio samples.");
    },
    result(): Measurement {
      if (!accepted) return { lufs: -Infinity, peakDb: decibels(peak) };
      const relative = loudness(total / accepted) - 10;
      const first = Math.max(0, Math.round((relative + 70) * 100));
      let sum = 0,
        blocks = 0;
      for (let i = first; i < energy.length; i++) {
        sum += energy[i];
        blocks += counts[i];
      }
      return { lufs: loudness(sum / blocks), peakDb: decibels(peak) };
    },
  };
}

// Normalisation is a nondestructive edit. Reserve 1 dB of sample headroom
// and never increase near-silence by more than 24 dB.
export function normalise({ lufs, peakDb }: Measurement, target: number) {
  if (![lufs, peakDb, target].every(Number.isFinite))
    throw Error("No measurable programme loudness.");
  return Math.max(-60, Math.min(target - lufs, -1 - peakDb, 24));
}
