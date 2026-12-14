import test from "node:test";
import assert from "node:assert/strict";
import { project, defaultMix } from "../src/model.ts";
import { upgradeProject, upgradeEdit } from "../src/legacyProject.ts";
import { delay, trackTime, remapTiming } from "../src/trackTime.ts";
import { relink, resolveSources } from "../src/relink.ts";
import { spans } from "../src/mixer.ts";

function example() {
  const p = project({
    id: "screen",
    name: "Screen",
    width: 800,
    duration: 4,
    tracks: { mic: "a", system: "sys", camera: "cam" },
  });
  p.sources.push({
    id: "other",
    name: "Other",
    width: 800,
    duration: 4,
    tracks: { mic: "b" },
  });
  for (const id of ["a", "b", "sys", "cam"])
    p.sources.push({ id, width: id === "cam" ? 320 : 0, duration: 4 });
  p.edit.clips.push({ id: "second", source: "other", start: 0, end: 4 });
  p.edit.layout.mix = { ...defaultMix, offsets: { mic: 400, system: -34 } };
  p.edit.offsets = { a: 0.12345, b: -10, cam: 10 };
  p.revision = "before";
  return p;
}

test("v1 timing is source specific, never summed with role timing and does not alter revision", () => {
  const previous = example();
  const p = upgradeProject(previous);
  assert.equal(p.revision, "before");
  assert.deepEqual(previous.edit.offsets, { a: 0.12345, b: -10, cam: 10 });
  assert.equal("offsets" in p.edit, false);
  assert.deepEqual(p.edit.layout.mix.sourceOffsets, {
    a: 123,
    b: -10000,
    cam: 10000,
  });
  const [a, b] = spans(p, 48000);
  assert.deepEqual(
    a.inputs.map((i) => i.delay),
    [0.123, -0.034],
  );
  assert.equal(b.inputs[0].delay, -10);
  const mix = p.edit.layout.mix;
  assert.equal(trackTime(mix, "camera", 9.999, 4, "cam"), undefined);
  assert.equal(trackTime(mix, "camera", 10, 4, "cam"), 0);
  assert.equal(trackTime(mix, "camera", 14, 4, "cam"), undefined);
  assert.equal(delay(mix, "mic", "missing"), 0.4);
  mix.sourceOffsets.a = 0;
  assert.equal(delay(mix, "mic", "a"), 0);
  assert.equal(upgradeProject(p), p);
  assert.deepEqual(
    remapTiming(p.edit.layout, new Map([["cam", "copy"]])).mix.sourceOffsets,
    { a: 0, b: -10000, copy: 10000 },
  );
});

test("v1 migration disambiguates only unique-ID snapshots without overwriting literal names", () => {
  const p = example();
  const long = "A".repeat(80);
  p.versions = ["Take", "take", "Take (2)", long, long].map((name, i) => ({
    name,
    created: i,
    id: "id" + i,
    edit: p.edit,
  }));
  const next = upgradeProject(p);
  assert.deepEqual(
    next.versions.map((v) => v.name),
    ["Take", "take (3)", "Take (2)", long, "A".repeat(76) + " (2)"],
  );
  for (const v of next.versions) {
    assert.equal("id" in v, false);
    assert.deepEqual(
      v.edit.layout.mix.sourceOffsets,
      next.edit.layout.mix.sourceOffsets,
    );
  }
  assert.deepEqual(upgradeProject(next), next);
  p.versions[1].id = p.versions[0].id;
  assert.throws(() => upgradeProject(p), /version ID/);
  for (const v of p.versions) delete v.id;
  assert.throws(() => upgradeProject(p), /already exists/);
});

test("alternate timing rejects wrong types, unrelated IDs, mixed schemas and invalid signed bounds", () => {
  const p = example();
  for (const offsets of [
    null,
    [],
    { a: "1" },
    { a: Infinity },
    { a: 10.001 },
    { a: -11 },
    { screen: 1 },
    { unknown: 0 },
  ])
    assert.throws(
      () => upgradeEdit({ ...p.edit, offsets }, p.sources),
      /track offsets/,
    );
  for (const sourceOffsets of [
    null,
    [],
    { a: 5000.1 },
    { a: 10001 },
    { cam: "1" },
    { other: 123 },
  ]) {
    const e = upgradeProject(p).edit;
    e.layout.mix.sourceOffsets = sourceOffsets;
    assert.throws(() => upgradeEdit(e, p.sources), /track offsets/);
  }
  p.edit.layout.mix.sourceOffsets = { a: 125 };
  assert.throws(() => upgradeProject(p), /track offsets/);
});

test("ordinary relink moves timing on the current cut only, repair moves all affected versions and history", () => {
  const p = upgradeProject(example());
  p.versions = [
    { name: "Original", created: 1, edit: structuredClone(p.edit) },
  ];
  const timing = (e) => e.layout.mix.sourceOffsets;
  const replacement = { id: "new", duration: 4, width: 0 };
  const a = relink(p, [], "a", replacement, false);
  assert.equal(timing(a.project.edit).new, 123);
  assert.equal(timing(a.project.edit).a, undefined);
  assert.equal(timing(a.history[0]).a, 123);
  assert.equal(timing(a.project.versions[0].edit).a, 123);
  const b = relink(
    a.project,
    a.history,
    "new",
    { ...replacement, id: "final" },
    false,
  );
  const next = upgradeProject(b.project);
  const projected = {
    ...next,
    sources: resolveSources(next.sources, next.edit.trackOverrides),
  };
  assert.equal(spans(projected, 48000)[0].inputs[0].delay, 0.123);
  assert.equal(timing(next.edit).final, 123);
  const recovered = relink(p, [p.edit], "a", replacement, true);
  for (const edit of [
    recovered.project.edit,
    recovered.history[0],
    recovered.project.versions[0].edit,
  ]) {
    assert.equal(timing(edit).new, 123);
    assert.equal(timing(edit).a, undefined);
  }
  assert.equal(timing(p.edit).a, 123);
});
