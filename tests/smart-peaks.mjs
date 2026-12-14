import { test } from "node:test";
import assert from "node:assert/strict";
import { trackPeaks, peaksPerSecond } from "../src/smartPeaks.ts";
import { quietSpans } from "../src/model.ts";
import { chooseGaps } from "../src/smart.ts";

function reader(samples) {
  return {
    rate: 1000,
    closed: false,
    async read(start, count) {
      assert.ok(start >= 0 && count <= this.rate, "at most a second of PCM");
      return samples.map((values) => values.subarray(start, start + count));
    },
    close() {
      this.closed = true;
    },
  };
}

test("Peak envelopes preserve quiet windows across native samples, opposed channels and signed offsets", async () => {
  const a = new Float32Array(4000);
  const b = new Float32Array(4000);
  a.fill(0.5, 900, 2041);
  b.fill(-0.5, 900, 2041);
  b[2999] = -0.09;
  for (const ms of [-123, 0, 143]) {
    const pcm = reader([a, b]);
    const peaks = await trackPeaks(pcm, 4, ms / 1000);
    assert.equal(pcm.closed, true);
    assert.equal(peaks.length, Math.floor((4000 + ms) / 20));
    const limit = peaks.length / peaksPerSecond;
    assert.deepEqual(
      quietSpans([peaks], peaksPerSecond, 0, limit),
      quietSpans([a, b], pcm.rate, 0, limit, [ms, ms]),
    );
    assert.ok(peaks[Math.floor((2999 + ms) / 20)] > 0.08);
  }
});

test("An interrupted or incomplete scan releases its reader and returns no suggestions", async () => {
  const abort = new AbortController();
  const pcm = reader([new Float32Array(7000)]);
  await assert.rejects(
    trackPeaks(pcm, 7, 0, abort.signal, () => abort.abort()),
    { name: "AbortError" },
  );
  assert.equal(pcm.closed, true);
  const short = reader([new Float32Array(300)]);
  await assert.rejects(trackPeaks(short, 1, 0), /Incomplete/);
  assert.equal(short.closed, true);
});

test("A Smart edit never cuts through a manual focus, scene change or clip boundary", () => {
  const edit = {
    clips: [
      {
        id: "a",
        source: "s",
        start: 10,
        end: 24,
        focus: [{ at: 12 }, { at: 16 }],
      },
      { id: "b", source: "s", start: 8, end: 11 },
    ],
    cues: [],
  };
  const gaps = [3, 7, 10, 11, 13].map((start) => ({ start, end: start + 2 }));
  assert.deepEqual(chooseGaps(gaps, edit, [], [8]), [
    { start: 10.14, end: 11.86 },
  ]);
});

test("Trimmed-away seconds are never decoded or proposed as quiet", async () => {
  const pcm = reader([new Float32Array(20000)]);
  const read = pcm.read.bind(pcm);
  const positions = [];
  pcm.read = async (start, count) => {
    positions.push(start);
    return read(start, count);
  };
  const peaks = await trackPeaks(pcm, 20, 0, undefined, undefined, [
    { start: 3.25, end: 4.1 },
    { start: 18, end: 19 },
  ]);
  assert.deepEqual(positions, [3000, 4000, 18000]);
  assert.deepEqual(quietSpans([peaks], peaksPerSecond, 0, 20), [
    { start: 3.08, end: 4.92 },
    { start: 18.08, end: 18.92 },
  ]);
});
