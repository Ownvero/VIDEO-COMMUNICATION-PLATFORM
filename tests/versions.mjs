import test from "node:test";
import assert from "node:assert/strict";
import {
  addVersion,
  maxVersions,
  restorable,
  setOffset,
  trackOffset,
  validOffsets,
  defaults,
} from "../src/model.ts";
import { audioInputs, spans } from "../src/mixer.ts";

const edit = () => ({
  clips: [{ id: "c1", source: "main", start: 0, end: 4 }],
  layout: { ...defaults },
  cues: [],
});

test("track offsets are clamped, rounded to milliseconds and removed at zero", () => {
  let e = setOffset(edit(), "mic", 0.12345);
  assert.deepEqual(e.offsets, { mic: 0.123 });
  e = setOffset(e, "cam", 99);
  assert.equal(trackOffset(e, "cam"), 10);
  e = setOffset(setOffset(e, "mic", 0), "cam", 0);
  assert.equal("offsets" in e, false);
  assert.equal(trackOffset(e, "mic"), 0);
  assert.equal(trackOffset({ ...edit(), offsets: { mic: NaN } }, "mic"), 0);
});

test("offset validation rejects unknown tracks and out-of-range values", () => {
  const ids = new Set(["mic"]);
  assert.equal(validOffsets(undefined, ids), true);
  assert.equal(validOffsets({ mic: -2.5 }, ids), true);
  assert.equal(validOffsets({ other: 1 }, ids), false);
  assert.equal(validOffsets({ mic: 11 }, ids), false);
  assert.equal(validOffsets({ mic: "1" }, ids), false);
  assert.equal(validOffsets([1], ids), false);
});

test("versions copy the edit, name it plainly and keep the newest", () => {
  const e = edit();
  const [v] = addVersion(undefined, "  First\n cut  ", e, 5);
  assert.equal(v.name, "First cut");
  assert.equal(v.created, 5);
  e.clips[0].end = 1;
  assert.equal(v.edit.clips[0].end, 4, "snapshot is independent of later edits");
  let list = [];
  for (let i = 0; i < maxVersions + 3; i++) list = addVersion(list, "v" + i, e);
  assert.equal(list.length, maxVersions);
  assert.equal(list[0].name, "v3");
  assert.equal(addVersion([], "", e)[0].name, "Version");
});

test("a version is restorable only while its sources exist", () => {
  const [v] = addVersion([], "a", edit());
  assert.equal(restorable(v, [{ id: "main" }]), true);
  assert.equal(restorable(v, [{ id: "other" }]), false);
});

test("mix inputs carry linked track offsets", () => {
  const p = {
    sources: [
      { id: "main", tracks: { mic: "m", system: "s" }, duration: 4 },
      { id: "m", duration: 4 },
      { id: "s", duration: 4 },
    ],
    edit: { ...edit(), offsets: { s: 0.25 } },
  };
  const inputs = audioInputs(p, p.sources[0]);
  assert.deepEqual(
    inputs.map((i) => [i.source.id, i.shift]),
    [
      ["m", 0],
      ["s", 0.25],
    ],
  );
  assert.equal(spans(p, 48000)[0].inputs[1].shift, 0.25);
});
