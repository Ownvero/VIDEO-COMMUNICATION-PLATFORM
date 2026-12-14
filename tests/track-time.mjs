import test from "node:test";
import assert from "node:assert/strict";
import { trackTime, validOffsets } from "../src/trackTime.ts";
import { quietSpans } from "../src/model.ts";
import { spans } from "../src/mixer.ts";

test("signed millisecond offsets keep independent source clocks across cuts", () => {
  const mix = {
    mic: 0.4,
    system: 1,
    offsets: { camera: 400, mic: -125, system: 50 },
  };
  assert.equal(trackTime(mix, "camera", 0.2, 2), undefined);
  assert.equal(trackTime(mix, "camera", 0.4, 2), 0);
  assert.equal(trackTime(mix, "camera", 2.4, 2), undefined);
  assert.equal(trackTime(mix, "mic", 0.25, 2), 0.375);
  assert.equal(trackTime(mix, "mic", 1.875, 2), undefined);
  const p = {
    sources: [
      { id: "recording", tracks: { mic: "speech", system: "music" } },
      { id: "speech" },
      { id: "music" },
    ],
    edit: {
      layout: { mix },
      clips: [
        { source: "recording", start: 1.5, end: 2 },
        { source: "recording", start: 0, end: 0.5 },
      ],
    },
  };
  const [a, b] = spans(p, 48000);
  assert.deepEqual([a.skip, b.skip], [72000, -24000]);
  assert.deepEqual(
    a.inputs.map((v) => v.delay),
    [-0.125, 0.05],
  );
  assert.deepEqual(a.inputs, b.inputs);
});

test("silence suggestions align the delayed track and reject invalid archive values", () => {
  const samples = new Float32Array(3000);
  samples.fill(1, 500, 1500);
  assert.deepEqual(quietSpans([samples], 1000, 0, 3, [500]), [
    { start: 0.08, end: 0.92 },
    { start: 2.08, end: 2.92 },
  ]);
  assert.ok(validOffsets({ mic: 5000, camera: -5000 }));
  for (const value of [
    null,
    [],
    { screen: 1 },
    { mic: 5001 },
    { system: 0.5 },
    { camera: "1" },
  ])
    assert.equal(validOffsets(value), false);
});
