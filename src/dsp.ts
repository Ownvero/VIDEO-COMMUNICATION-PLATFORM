// Sequential export stages. Fixed-size stereo windows share Studio's
// dynamics engine. Noise reduction is the only stage with lookahead.
import { dynamics } from "./audio.ts";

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

export function compressor(rate: number, kind: "gentle" | "strong"): Stage {
  return { latency: 0, process: dynamics(rate, {}, kind) };
}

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
  const window = Float64Array.from({ length: size }, (_, i) =>
    Math.sqrt((0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size)) / 2),
  );
  const span = Math.max(4, Math.round((1.5 * rate) / hop / 4)); // frames per sub-window
  const channels = [0, 1].map(() => ({
    input: new Float64Array(size),
    output: new Float64Array(size),
    queue: new Float64Array(hop),
    re: new Float64Array(size),
    im: new Float64Array(size),
    smooth: new Float64Array(bins),
    track: new Float64Array(bins),
    gains: new Float64Array(bins).fill(1),
  }));
  // Shared noise estimate: four sub-windows of running minima.
  const minima = [0, 1, 2, 3].map(() => new Float64Array(bins).fill(Infinity));
  let frames = 0;
  const power = new Float64Array(bins);
  let pending = 0; // samples gathered towards the next hop
  function frame() {
    power.fill(0);
    for (const c of channels) {
      const { re, im } = c;
      for (let i = 0; i < size; i++) {
        re[i] = c.input[i] * window[i];
        im[i] = 0;
      }
      fft(re, im);
      for (let k = 0; k < bins; k++) {
        const p = re[k] ** 2 + im[k] ** 2;
        c.smooth[k] = frames ? 0.8 * c.smooth[k] + 0.2 * p : p;
        // The noise tracker follows faster, so short pauses between words
        // reach the floor; its larger variance is covered by BIAS.
        c.track[k] = frames ? TRACK * c.track[k] + (1 - TRACK) * p : p;
        power[k] += c.track[k] / 2;
      }
    }
    const current = minima[minima.length - 1];
    for (let k = 0; k < bins; k++) current[k] = Math.min(current[k], power[k]);
    if (++frames % span === 0) {
      minima.push(minima.shift()!.fill(Infinity));
    }
    for (const c of channels) {
      const { re, im } = c;
      for (let k = 0; k < bins; k++) {
        let estimate = Infinity;
        for (const m of minima) estimate = Math.min(estimate, m[k]);
        // Minimum statistics underestimate the mean noise power; BIAS was
        // tuned on white noise with gated tones (tests/dsp.mjs).
        const n = Number.isFinite(estimate) ? estimate * BIAS : 0;
        const g = Math.max(
          floor,
          1 - (over * n) / Math.max(c.smooth[k], 1e-20),
        );
        // Open quickly, close slowly, to avoid musical noise.
        c.gains[k] =
          g > c.gains[k]
            ? 0.5 * c.gains[k] + 0.5 * g
            : 0.9 * c.gains[k] + 0.1 * g;
      }
      for (let k = 0; k < bins; k++) {
        re[k] *= c.gains[k];
        im[k] *= c.gains[k];
      }
      for (let k = 1; k < size / 2; k++) {
        re[size - k] = re[k];
        im[size - k] = -im[k];
      }
      fft(re, im, true);
      for (let i = 0; i < size; i++) c.output[i] += re[i] * window[i];
      for (let i = 0; i < hop; i++) c.queue[i] = c.output[i];
      c.output.copyWithin(0, hop);
      c.output.fill(0, size - hop);
    }
  }
  return {
    latency: size,
    process(ch) {
      const n = ch[0].length;
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < 2; c++) {
          // Consume the previous hop before refilling it. Neither the
          // queue nor the FFT scratch space grows with the input length.
          const { input, queue } = channels[c];
          input[size - hop + pending] = ch[c][i];
          ch[c][i] = queue[pending];
        }
        if (++pending === hop) {
          frame();
          for (const c of channels) c.input.copyWithin(0, hop);
          pending = 0;
        }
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
