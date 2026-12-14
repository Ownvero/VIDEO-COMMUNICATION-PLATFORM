// Deterministic sound processing for exports: loudness measurement and
// normalisation (ITU-R BS.1770-4 / EBU R128 gating), a stereo-linked
// compressor and spectral noise reduction. All stages run on sequential
// windows with bounded state, so they work on recordings of any length.
// https://www.itu.int/rec/R-REC-BS.1770
// https://tech.ebu.ch/publications/r128

export type SoundSettings = {
  loudness?: number; // target LUFS, e.g. -16
  compress?: "gentle" | "strong";
  denoise?: "light" | "strong";
};

// A stage transforms stereo windows in place. `latency` samples of delay
// are compensated by the caller, which drops the first `latency` outputs.
export type Stage = {
  latency: number;
  process(channels: Float32Array[]): void;
};

// ---------------------------------------------------------------- K-weighting

type Biquad = { b0: number; b1: number; b2: number; a1: number; a2: number };
// Coefficients for any sample rate, as derived for BS.1770 by libebur128.
export function kWeighting(rate: number): Biquad[] {
  let f0 = 1681.974450955533,
    G = 3.999843853973347,
    Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / rate);
  const Vh = Math.pow(10, G / 20),
    Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const shelf = {
    b0: (Vh + (Vb * K) / Q + K * K) / a0,
    b1: (2 * (K * K - Vh)) / a0,
    b2: (Vh - (Vb * K) / Q + K * K) / a0,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / Q + K * K) / a0,
  };
  f0 = 38.13547087602444;
  Q = 0.5003270373238773;
  K = Math.tan((Math.PI * f0) / rate);
  a0 = 1 + K / Q + K * K;
  const highpass = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / Q + K * K) / a0,
  };
  return [shelf, highpass];
}

// Streaming integrated loudness and sample peak.
export class LoudnessMeter {
  private filters: Biquad[];
  private state = [new Float64Array(4), new Float64Array(4), new Float64Array(4), new Float64Array(4)];
  private step: number; // samples per 100 ms
  private filled = 0;
  private sum = 0;
  private energies: number[] = []; // mean square per 100 ms (L + R)
  peak = 0;
  constructor(rate: number) {
    this.filters = kWeighting(rate);
    this.step = Math.round(rate / 10);
  }
  add(channels: Float32Array[]) {
    const n = channels[0].length;
    for (let i = 0; i < n; i++) {
      let energy = 0;
      for (let c = 0; c < 2; c++) {
        let x = channels[Math.min(c, channels.length - 1)][i];
        const a = Math.abs(x);
        if (a > this.peak) this.peak = a;
        for (let f = 0; f < 2; f++) {
          const q = this.filters[f],
            s = this.state[c * 2 + f];
          // Direct form II transposed.
          const y = q.b0 * x + s[0];
          s[0] = q.b1 * x - q.a1 * y + s[1];
          s[1] = q.b2 * x - q.a2 * y;
          x = y;
        }
        energy += x * x;
      }
      this.sum += energy;
      if (++this.filled === this.step) {
        this.energies.push(this.sum / this.step);
        this.sum = 0;
        this.filled = 0;
      }
    }
  }
  // Integrated loudness in LUFS, or -Infinity for silence.
  integrated() {
    const blocks: number[] = [];
    for (let i = 3; i < this.energies.length; i++)
      blocks.push(
        (this.energies[i] + this.energies[i - 1] + this.energies[i - 2] + this.energies[i - 3]) / 4,
      );
    const lufs = (z: number) => -0.691 + 10 * Math.log10(z);
    const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
    const absolute = blocks.filter((z) => lufs(z) > -70);
    if (!absolute.length) return -Infinity;
    const relative = lufs(mean(absolute)) - 10;
    const gated = absolute.filter((z) => lufs(z) > relative);
    return lufs(mean(gated));
  }
}

// Gain that reaches the target without sample peaks above the ceiling.
export function normalisation(
  measured: number,
  peak: number,
  target: number,
  ceiling = -1,
) {
  if (!Number.isFinite(measured) || peak <= 0)
    return { gain: 1, reached: measured, limited: false };
  const wanted = target - measured;
  const room = ceiling - 20 * Math.log10(peak);
  const db = Math.min(wanted, room);
  return {
    gain: Math.pow(10, db / 20),
    reached: measured + db,
    limited: room < wanted - 0.05,
  };
}

export function gainStage(gain: number): Stage {
  return {
    latency: 0,
    process(ch) {
      if (gain === 1) return;
      for (const c of ch) for (let i = 0; i < c.length; i++) c[i] *= gain;
    },
  };
}

// ---------------------------------------------------------------- Compressor

const compressors = {
  gentle: { threshold: -24, ratio: 2, knee: 6, attack: 0.01, release: 0.15 },
  strong: { threshold: -30, ratio: 4, knee: 6, attack: 0.005, release: 0.12 },
};
export function compressor(rate: number, kind: "gentle" | "strong"): Stage {
  const { threshold: T, ratio: R, knee: W, attack, release } = compressors[kind];
  const a = Math.exp(-1 / (attack * rate)),
    r = Math.exp(-1 / (release * rate));
  let reduction = 0; // dB, >= 0
  const curve = (x: number) => {
    const over = x - T;
    if (2 * over < -W) return 0;
    if (2 * Math.abs(over) <= W) return ((1 / R - 1) * (over + W / 2) ** 2) / (2 * W) * -1;
    return over - over / R;
  };
  return {
    latency: 0,
    process([L, Rt]) {
      for (let i = 0; i < L.length; i++) {
        const level = Math.max(Math.abs(L[i]), Math.abs(Rt[i]));
        const db = level > 1e-9 ? 20 * Math.log10(level) : -180;
        const target = curve(db);
        reduction =
          target > reduction
            ? a * reduction + (1 - a) * target
            : r * reduction + (1 - r) * target;
        const g = Math.pow(10, -reduction / 20);
        L[i] *= g;
        Rt[i] *= g;
      }
    },
  };
}

// ---------------------------------------------------------------- FFT

function fft(re: Float64Array, im: Float64Array, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(angle),
      wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1,
        ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k],
          ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
  if (inverse)
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
}

// ---------------------------------------------------------------- Noise

// Spectral gating with a minimum-statistics noise estimate: the noise floor
// of each band is the lowest smoothed power seen over the last ~1.5 s, so
// steady hum and hiss are reduced while speech passes. Weighted overlap-add
// with a square-root Hann window at 75% overlap reconstructs exactly when
// every gain is 1 (the periodic Hann sums to 2 at this overlap). The output
// starts one hop behind so that any window size can be served at once:
// the delay is exactly `size` samples whatever the caller's window.
const noise = {
  light: { reduction: 10, over: 1.5 },
  strong: { reduction: 18, over: 2.5 },
};
const TRACK = 0.5,
  BIAS = 4;
export function denoiser(rate: number, kind: "light" | "strong"): Stage {
  const size = rate > 32000 ? 2048 : 1024,
    hop = size / 4,
    bins = size / 2 + 1;
  const { reduction, over } = noise[kind];
  const floor = Math.pow(10, -reduction / 20);
  const window = Float64Array.from(
    { length: size },
    (_, i) => Math.sqrt((0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size)) / 2),
  );
  const span = Math.max(4, Math.round((1.5 * rate) / hop / 4)); // frames per sub-window
  const channels = [0, 1].map(() => ({
    input: new Float64Array(size),
    output: new Float64Array(size),
    smooth: new Float64Array(bins),
    track: new Float64Array(bins),
    gains: new Float64Array(bins).fill(1),
  }));
  // Shared noise estimate: four sub-windows of running minima.
  const minima = [0, 1, 2, 3].map(() => new Float64Array(bins).fill(Infinity));
  let frames = 0;
  const re = new Float64Array(size),
    im = new Float64Array(size);
  let pending = 0; // samples gathered towards the next hop
  const queue: number[][] = [0, 1].map(() => new Array<number>(hop).fill(0));
  function frame() {
    const power = new Float64Array(bins);
    const spectra = channels.map((c) => {
      for (let i = 0; i < size; i++) {
        re[i] = c.input[i] * window[i];
        im[i] = 0;
      }
      fft(re, im);
      const s = { re: re.slice(0, bins), im: im.slice(0, bins) };
      for (let k = 0; k < bins; k++) {
        const p = s.re[k] ** 2 + s.im[k] ** 2;
        c.smooth[k] = frames ? 0.8 * c.smooth[k] + 0.2 * p : p;
        // The noise tracker follows faster, so short pauses between words
        // reach the floor; its larger variance is covered by BIAS.
        c.track[k] = frames ? TRACK * c.track[k] + (1 - TRACK) * p : p;
        power[k] += c.track[k] / 2;
      }
      return s;
    });
    const current = minima[minima.length - 1];
    for (let k = 0; k < bins; k++) current[k] = Math.min(current[k], power[k]);
    if (++frames % span === 0) {
      minima.shift();
      minima.push(new Float64Array(bins).fill(Infinity));
    }
    channels.forEach((c, ci) => {
      const s = spectra[ci];
      for (let k = 0; k < bins; k++) {
        let estimate = Infinity;
        for (const m of minima) estimate = Math.min(estimate, m[k]);
        // Minimum statistics underestimate the mean noise power; BIAS was
        // tuned on white noise with gated tones (tests/dsp.mjs).
        const n = Number.isFinite(estimate) ? estimate * BIAS : 0;
        const g = Math.max(floor, 1 - (over * n) / Math.max(c.smooth[k], 1e-20));
        // Open quickly, close slowly, to avoid musical noise.
        c.gains[k] = g > c.gains[k] ? 0.5 * c.gains[k] + 0.5 * g : 0.9 * c.gains[k] + 0.1 * g;
      }
      for (let k = 0; k < bins; k++) {
        re[k] = s.re[k] * c.gains[k];
        im[k] = s.im[k] * c.gains[k];
      }
      for (let k = 1; k < size / 2; k++) {
        re[size - k] = re[k];
        im[size - k] = -im[k];
      }
      fft(re, im, true);
      for (let i = 0; i < size; i++) c.output[i] += re[i] * window[i];
      for (let i = 0; i < hop; i++) queue[ci].push(c.output[i]);
      c.output.copyWithin(0, hop);
      c.output.fill(0, size - hop);
    });
  }
  return {
    latency: size,
    process(ch) {
      const n = ch[0].length;
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < 2; c++) {
          const buf = channels[c].input;
          buf[size - hop + pending] = ch[c][i];
        }
        if (++pending === hop) {
          frame();
          for (const c of channels) c.input.copyWithin(0, hop);
          pending = 0;
        }
      }
      // Emit exactly n samples. The queue starts with one hop of silence,
      // so it always holds at least n samples here.
      for (let c = 0; c < 2; c++) {
        const q = queue[c];
        for (let i = 0; i < n; i++) ch[c][i] = q[i];
        q.splice(0, n);
      }
    },
  };
}

export function stages(rate: number, s: SoundSettings | undefined): Stage[] {
  const out: Stage[] = [];
  if (s?.denoise) out.push(denoiser(rate, s.denoise));
  if (s?.compress) out.push(compressor(rate, s.compress));
  return out;
}
