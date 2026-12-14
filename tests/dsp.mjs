// Sound processing checks. Loudness is cross-checked against FFmpeg's
// ebur128 filter, an independent BS.1770 implementation.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compressor, denoiser, stages } from "../src/dsp.ts";
import { loudnessMeter } from "../src/audio.ts";
import {
  chain,
  describeSound,
  deliveryGain,
  deliveryMix,
  profileOf,
  openSound,
} from "../src/sound.ts";

let ffmpeg = true;
try {
  execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
} catch {
  ffmpeg = false;
}

// Deterministic pseudo-random numbers.
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32 - 0.5;
  };
}

// Speech-like test programme: tone and noise bursts with pauses.
function programme(rate, seconds, level = 0.3, seed = 7) {
  const n = Math.round(rate * seconds);
  const l = new Float32Array(n),
    r = new Float32Array(n);
  const rnd = random(seed);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const on = Math.floor(t * 2) % 3 !== 2; // 1 s on, 0.5 s off
    const env = on ? 1 : 0.02;
    const v =
      env *
      level *
      (0.6 * Math.sin(2 * Math.PI * 220 * t) +
        0.3 * Math.sin(2 * Math.PI * 1800 * t) +
        0.4 * rnd());
    l[i] = v;
    r[i] = v * 0.7 + 0.05 * level * rnd();
  }
  return [l, r];
}

function wav(path, [l, r], rate) {
  const n = l.length;
  const b = Buffer.alloc(44 + n * 8);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(3, 20); // IEEE float
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 8, 28);
  b.writeUInt16LE(8, 32);
  b.writeUInt16LE(32, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 8, 40);
  for (let i = 0; i < n; i++) {
    b.writeFloatLE(l[i], 44 + 8 * i);
    b.writeFloatLE(r[i], 48 + 8 * i);
  }
  writeFileSync(path, b);
}

function measureWithFfmpeg(path) {
  const result = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-nostats",
      "-i",
      path,
      "-af",
      "ebur128=peak=sample",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const r = result.stderr;
  const summary = r.slice(r.lastIndexOf("Summary:"));
  return {
    integrated: Number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)[1]),
    peak: Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(summary)[1]),
  };
}

function measure(channels, rate, windowSize = 4800) {
  const m = loudnessMeter(rate);
  for (let at = 0; at < channels[0].length; at += windowSize)
    m.add(channels.map((c) => c.subarray(at, at + windowSize)));
  return m.result();
}

const dir = mkdtempSync(join(tmpdir(), "ownvero-dsp-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));

for (const rate of [44100, 48000]) {
  test(
    `integrated loudness matches FFmpeg ebur128 at ${rate} Hz`,
    { skip: !ffmpeg && "ffmpeg not installed" },
    () => {
      for (const level of [0.05, 0.3, 0.9]) {
        const sig = programme(rate, 12, level, rate + level * 100);
        const path = join(dir, `p-${rate}-${level}.wav`);
        wav(path, sig, rate);
        const ff = measureWithFfmpeg(path);
        const ours = measure(sig, rate);
        // FFmpeg prints one decimal.
        assert.ok(
          Math.abs(ours.lufs - ff.integrated) <= 0.1,
          `ours ${ours.lufs.toFixed(2)} vs ffmpeg ${ff.integrated}`,
        );
        assert.ok(
          Math.abs(ours.peakDb - ff.peak) <= 0.1,
          `peak ${ours.peakDb} vs ${ff.peak}`,
        );
      }
    },
  );
}

test("a 0 dBFS 997 Hz sine in one channel reads -3.01 LUFS", () => {
  // BS.1770-4 calibration: a full-scale 1 kHz sine on one channel is -3.01 LKFS.
  const rate = 48000,
    n = rate * 5;
  const l = new Float32Array(n),
    r = new Float32Array(n);
  for (let i = 0; i < n; i++) l[i] = Math.sin((2 * Math.PI * 997 * i) / rate);
  const v = measure([l, r], rate).lufs;
  assert.ok(Math.abs(v - -3.01) < 0.05, String(v));
});

test("silence measures as -Infinity and normalisation leaves it alone", () => {
  const m = measure(
    [new Float32Array(48000 * 3), new Float32Array(48000 * 3)],
    48000,
  );
  assert.equal(m.lufs, -Infinity);
  assert.equal(deliveryGain(m, -16).gain, 1);
});

test("measurement does not depend on the window size", () => {
  const sig = programme(48000, 6);
  const a = measure(sig, 48000, 4800).lufs;
  const b = measure(sig, 48000, 1237).lufs;
  assert.equal(a, b);
});

test(
  "normalised output reaches the target, verified by FFmpeg",
  { skip: !ffmpeg && "ffmpeg not installed" },
  () => {
    const rate = 48000;
    for (const [level, target] of [
      [0.03, -16],
      [0.5, -23],
      [0.2, -14],
    ]) {
      const sig = programme(rate, 10, level, 99);
      const m = measure(sig, rate);
      const n = deliveryGain(m, target);
      const out = sig.map((c) => c.map((x) => x * n.gain));
      const path = join(dir, `n-${level}.wav`);
      wav(path, out, rate);
      const ff = measureWithFfmpeg(path);
      assert.ok(ff.peak <= -0.95, "peak ceiling " + ff.peak);
      if (n.report.limited) assert.ok(ff.integrated < target);
      else
        assert.ok(
          Math.abs(ff.integrated - target) <= 0.15,
          `${ff.integrated} vs ${target}`,
        );
    }
  },
);

test("normalisation reports when the peak ceiling prevents the target", () => {
  const n = deliveryGain({ lufs: -30, peakDb: 20 * Math.log10(0.9) }, -10);
  assert.equal(n.report.limited, true);
  assert.ok(Math.abs(20 * Math.log10(0.9 * n.gain) - -1) < 1e-9);
});

function rms(x, from = 0, to = x.length) {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / (to - from));
}
const dB = (x) => 20 * Math.log10(x);
function sine(rate, seconds, amp, hz = 1000) {
  const n = rate * seconds;
  const l = new Float32Array(n);
  for (let i = 0; i < n; i++)
    l[i] = amp * Math.sin((2 * Math.PI * hz * i) / rate);
  return [l, l.slice()];
}

test("compressor reduces loud passages and leaves quiet ones untouched", () => {
  const rate = 48000;
  const loud = sine(rate, 2, 0.5);
  const quiet = sine(rate, 2, 0.003);
  const loudIn = rms(loud[0]),
    quietIn = rms(quiet[0]);
  compressor(rate, "strong").process(loud);
  compressor(rate, "strong").process(quiet);
  const loudCut = dB(loudIn) - dB(rms(loud[0], rate));
  const quietCut = dB(quietIn) - dB(rms(quiet[0], rate));
  assert.ok(loudCut > 10 && loudCut < 22, "loud reduction " + loudCut);
  assert.ok(Math.abs(quietCut) < 0.01, "quiet change " + quietCut);
  // Stereo link: both channels receive the same gain.
  assert.deepEqual(loud[0], loud[1]);
});

function pull(signal) {
  let at = 0;
  return {
    async next(n) {
      const out = signal.map((c) => {
        const o = new Float32Array(n);
        o.set(c.subarray(at, at + n));
        return o;
      });
      at += n;
      return out;
    },
    close() {},
  };
}
async function collect(source, length, windowSize) {
  const out = [new Float32Array(length), new Float32Array(length)];
  for (let at = 0; at < length; at += windowSize) {
    const n = Math.min(windowSize, length - at);
    const x = await source.next(n);
    out[0].set(x[0], at);
    out[1].set(x[1], at);
  }
  return out;
}

test("noise reduction keeps speech-band tones and lowers steady hiss", async () => {
  const rate = 48000,
    seconds = 8,
    n = rate * seconds;
  const rnd = random(3);
  const noise = [new Float32Array(n), new Float32Array(n)];
  const tone = [new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    noise[0][i] = 0.02 * rnd();
    noise[1][i] = 0.02 * rnd();
    // Syllable-like 440 Hz bursts from 4 s on (250 ms on, 150 ms off),
    // after the estimate has settled. A sustained tone would be treated as
    // hum, which is the intended behaviour for stationary sounds.
    const t = i / rate;
    const v =
      t >= 4 && (t - 4) % 0.4 < 0.25
        ? 0.2 * Math.sin(2 * Math.PI * 440 * t)
        : 0;
    tone[0][i] = v;
    tone[1][i] = v;
  }
  const mixed = noise.map((c, k) => c.map((x, i) => x + tone[k][i]));
  const out = await collect(
    chain(pull(mixed), [denoiser(rate, "strong")]),
    n,
    4800,
  );
  // Noise alone (1-3.5 s): at least 10 dB quieter.
  const before = dB(rms(mixed[0], rate, 3.5 * rate)),
    after = dB(rms(out[0], rate, 3.5 * rate));
  assert.ok(
    before - after > 10,
    `noise only ${before.toFixed(1)} -> ${after.toFixed(1)}`,
  );
  // Tone region: level within 1 dB of the clean tone.
  const clean = dB(rms(tone[0], 5 * rate, 8 * rate)),
    kept = dB(rms(out[0], 5 * rate, 8 * rate));
  assert.ok(
    Math.abs(clean - kept) < 1,
    `tone ${clean.toFixed(2)} vs ${kept.toFixed(2)}`,
  );
});

test("stage delay is compensated and output is independent of window size", async () => {
  const rate = 48000;
  const sig = programme(rate, 3, 0.3, 5);
  const n = sig[0].length;
  const settings = { denoise: "light", compress: "gentle" };
  const a = await collect(chain(pull(sig), stages(rate, settings)), n, 48000);
  const b = await collect(chain(pull(sig), stages(rate, settings)), n, 997);
  assert.deepEqual(a[0], b[0]);
  assert.deepEqual(a[1], b[1]);
  // The output should still correlate at zero lag when gains vary.
  const d = denoiser(rate, "light");
  const id = await collect(
    chain(pull(sig), [{ latency: d.latency, process: (x) => d.process(x) }]),
    n,
    4800,
  );
  // Correlate at lags -2..2; the peak must be at 0.
  const corr = (lag) => {
    let s = 0;
    for (let i = rate; i < n - rate; i++) s += sig[0][i] * id[0][i + lag];
    return s;
  };
  const lags = [-2, -1, 0, 1, 2].map(corr);
  assert.equal(lags.indexOf(Math.max(...lags)), 2);
});

test("sound settings are described in plain words", () => {
  assert.equal(describeSound(undefined), "Studio mix");
  assert.equal(
    describeSound({ loudness: -16, compress: "gentle", denoise: "light" }),
    "light noise reduction, gentle compression, loudness -16 LUFS",
  );
});

test("profiles override only their own controls, leaving the Studio edit intact", () => {
  const effects = Object.freeze({ gate: -42, compressor: -20, trimDb: 5 });
  const project = { edit: { layout: { effects } } };
  assert.equal(deliveryMix(project), project);
  const broadcast = deliveryMix(project, { loudness: -23 });
  assert.deepEqual(broadcast.edit.layout.effects, {
    gate: -42,
    compressor: -20,
  });
  const voice = deliveryMix(project, { compress: "gentle", loudness: -16 });
  assert.deepEqual(voice.edit.layout.effects, { gate: -42 });
  assert.deepEqual(project.edit.layout.effects, {
    gate: -42,
    compressor: -20,
    trimDb: 5,
  });
  assert.equal(profileOf({ compress: "gentle", loudness: -16 }), "voice");
  assert.equal(profileOf({ compress: "unknown" }), "original");
  assert.equal(
    deliveryGain({ lufs: -60, peakDb: -54 }, -16).gain,
    10 ** (24 / 20),
  );
  assert.equal(
    deliveryGain({ lufs: -Infinity, peakDb: 3 }, -16).report.peak,
    -1,
  );
});

test("denoising preserves first and final stereo impulses across partial hops", async () => {
  for (const rate of [44100, 48000]) {
    for (const n of [333, rate + 37]) {
      const sig = [new Float32Array(n), new Float32Array(n)];
      sig[0][0] = 1;
      sig[1][n - 1] = -1;
      const [left, right] = await collect(
        chain(pull(sig), [denoiser(rate, "strong")]),
        n,
        137,
      );
      assert.ok(left[0] > 0.1 && right[n - 1] < -0.1);
      assert.equal(left.indexOf(Math.max(...left)), 0);
      assert.equal(right.indexOf(Math.min(...right)), n - 1);
    }
  }
});

test("cancelled sound processing does not open decoder sources", async () => {
  const signal = AbortSignal.abort();
  let called = false;
  await assert.rejects(
    openSound(
      {},
      48000,
      () => {
        called = true;
      },
      { loudness: -16 },
      { signal },
    ),
    { name: "AbortError" },
  );
  assert.equal(called, false);
});
