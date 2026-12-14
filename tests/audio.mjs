import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  dynamics,
  loudnessMeter,
  normalise,
  validEffects,
} from "../src/audio.ts";

const rate = 48000;
function stereo(count, sample) {
  return [0, 1].map((c) =>
    Float32Array.from({ length: count }, (_, i) => sample(i, c)),
  );
}
const sine = (t, f) => Math.sin(2 * Math.PI * f * t);

test("BS.1770 stereo reference, absolute gate and short programme", () => {
  const m = loudnessMeter(rate);
  const tone = stereo(rate, (i) => sine(i / rate, 1000) / 10);
  m.add(tone.map((c) => c.subarray(0, 19199)));
  assert.equal(m.result().lufs, -Infinity);
  m.add(tone.map((c) => c.subarray(19199)));
  assert.ok(Math.abs(m.result().lufs + 20) < 0.05);
  assert.ok(Math.abs(m.result().peakDb + 20) < 0.001);
  const quiet = loudnessMeter(rate);
  quiet.add(stereo(rate, (i) => sine(i / rate, 1000) * 0.0002));
  assert.equal(quiet.result().lufs, -Infinity);
  assert.throws(() => normalise(quiet.result(), -16), /No measurable/);
});

test("normalisation hits target, protects sample headroom and bounds gain", () => {
  const tone = stereo(rate, (i) => sine(i / rate, 400) / 10);
  const initial = loudnessMeter(rate),
    after = loudnessMeter(rate);
  initial.add(tone);
  dynamics(rate, { trimDb: normalise(initial.result(), -16) })(tone);
  after.add(tone);
  assert.ok(Math.abs(after.result().lufs + 16) < 0.001);
  assert.equal(normalise({ lufs: -26, peakDb: -3 }, -16), 2);
  assert.equal(normalise({ lufs: -26, peakDb: 1 }, -16), -2);
  assert.equal(normalise({ lufs: -60, peakDb: -50 }, -16), 24);
});

test("gate suppresses background in gaps and opens for speech on either side", () => {
  const channels = stereo(rate, (i, c) =>
    i > 1000 && i < 9000 && c === 1 ? 0.2 : 0.001,
  );
  dynamics(rate, { gate: -45 })(channels);
  assert.ok(channels[0][0] < 0.00007);
  assert.ok(channels[1][2000] > 0.199);
  assert.ok(channels[0][2000] > 0.00099);
  assert.ok(channels[1].at(-1) < 0.00007);
});

test("compression is 3:1 in steady state and stereo linked", () => {
  const channels = stereo(rate, (_, c) => (c ? 1 : 0.25));
  dynamics(rate, { compressor: -18 })(channels);
  assert.ok(Math.abs(20 * Math.log10(channels[1].at(-1)) + 12) < 0.001);
  assert.equal(channels[1].at(-1), 4 * channels[0].at(-1));
});

test("arbitrary window boundaries preserve samples and integrated loudness", () => {
  const raw = stereo(
    rate * 2,
    (i, c) => sine(i / rate, c ? 880 : 440) * (i % 23000 < 5000 ? 0.8 : 0.001),
  );
  const fx = { compressor: -17, gate: -42, trimDb: 4 };
  const processed = structuredClone(raw);
  dynamics(rate, fx)(processed);
  const whole = loudnessMeter(rate);
  whole.add(processed);
  for (const n of [128, 7351, 44100]) {
    const apply = dynamics(rate, fx),
      meter = loudnessMeter(rate);
    const chunks = structuredClone(raw);
    for (let i = 0; i < raw[0].length; i += n) {
      const window = chunks.map((c) => c.subarray(i, i + n));
      apply(window);
      meter.add(window);
    }
    assert.deepEqual(chunks, processed);
    assert.deepEqual(meter.result(), whole.result());
  }
});

test("reject malformed project audio settings", () => {
  for (const fx of [
    null,
    [],
    1,
    { gate: "1" },
    { compressor: NaN },
    { compressor: -42 },
    { gate: -24 },
    { trimDb: 25 },
    { trimDb: -61 },
  ]) {
    assert.equal(validEffects(fx), false);
    assert.throws(() => dynamics(rate, fx), /Invalid/);
  }
});

const skip =
  spawnSync("ffmpeg", ["-version"]).status !== 0 && "Requires FFmpeg";
for (const rate of [44100, 48000]) {
  test(
    "compare mixed-frequency, relative-gated " +
      rate +
      " Hz audio with FFmpeg ebur128",
    { skip },
    (t) => {
      const samples = stereo(
        rate * 6,
        (i, c) =>
          sine(i / rate, c ? 5500 : 75) *
          (i < rate ? 0 : i < 2 * rate ? 0.002 : i < 4 * rate ? 0.09 : 0.04),
      );
      const interleaved = new Float32Array(samples[0].length * 2);
      samples.forEach((channel, c) =>
        channel.forEach((v, i) => (interleaved[2 * i + c] = v)),
      );
      const ff = spawnSync(
        "ffmpeg",
        [
          "-hide_banner",
          "-f",
          "f32le",
          "-ar",
          String(rate),
          "-ac",
          "2",
          "-i",
          "-",
          "-af",
          "ebur128=peak=sample",
          "-f",
          "null",
          "-",
        ],
        { input: Buffer.from(interleaved.buffer), encoding: "utf8" },
      );
      assert.equal(ff.status, 0, ff.stderr);
      const summary = ff.stderr.split("Summary:").at(-1);
      const lufs = Number(summary.match(/I:\s+([-\d.]+) LUFS/)[1]);
      const peak = Number(summary.match(/Peak:\s+([-\d.]+) dBFS/)[1]);
      const meter = loudnessMeter(rate);
      meter.add(samples);
      const result = meter.result();
      t.diagnostic(
        JSON.stringify({ rate, measured: result, ffmpeg: { lufs, peak } }),
      );
      assert.ok(Math.abs(result.lufs - lufs) < 0.1);
      assert.ok(Math.abs(result.peakDb - peak) < 0.06);
    },
  );
}

test("a joined Mac recording keeps every edit even when loadeddata reports one second", async () => {
  const { readFileSync } = await import("node:fs");
  const { editedDuration } = await import("../src/demux.ts");
  const bytes = readFileSync(new URL("native-fixture.mp4", import.meta.url));
  const file = new Blob([bytes], { type: "video/mp4" });
  assert.equal(await editedDuration(file, 1), 2);
  assert.equal(await editedDuration(file, 2), 2);
  assert.equal(await editedDuration(file, 1.8), 1.8);
  const mvhd = bytes.indexOf("mvhd");
  bytes.writeUInt32BE(6000, mvhd + 20);
  // Reject a header duration with no corresponding set of edits.
  assert.equal(
    await editedDuration(new Blob([bytes], { type: "video/mp4" }), 1),
    1,
  );
});
