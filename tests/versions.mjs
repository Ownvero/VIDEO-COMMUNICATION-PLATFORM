import test from "node:test";
import assert from "node:assert/strict";
import { project } from "../src/model.ts";
import { nameVersion, validateVersions, manifest } from "../src/versions.ts";

test("snapshots preserve independent edits and never copy media or project notes", () => {
  const p = project({ name: "Demo", id: "screen", duration: 10 });
  p.notes = "Private notes";
  p.edit.layout.masks.push({ x: 0, y: 0, w: 1, h: 1 });
  p.versions = nameVersion(p, "  Release  ");
  p.edit.layout.masks[0].w = 0.2;
  p.edit.clips[0].start = 1;
  const v = p.versions[0];
  assert.deepEqual(Object.keys(v).sort(), ["created", "edit", "name"]);
  assert.equal(v.name, "Release");
  assert.equal(v.edit.clips[0].source, "screen");
  assert.equal(v.edit.clips[0].start, 0);
  assert.equal(v.edit.layout.masks[0].w, 1);
  const renamed = nameVersion(p, "Approved", v);
  assert.deepEqual(renamed, [{ ...v, name: "Approved" }]);
  assert.throws(() => nameVersion(p, "release"), /already exists/);
  assert.throws(() => nameVersion(p, " "), /version name/);
});

test("reject corrupt, excessive and unexportable version records", () => {
  const p = project({ name: "Demo", id: "screen", duration: 10 });
  assert.throws(() => validateVersions([{ name: "One", created: -1 }]), /date/);
  assert.throws(() => validateVersions(Array(51)), /50/);
  p.notes = "🙂".repeat(2000000);
  assert.throws(() => manifest(p), /8 MB/);
});

import { relink, resolveSources, importOverrides } from "../src/relink.ts";

test("a missing source repair rewrites every saved reference without modifying the previous snapshot", () => {
  const source = { id: "s", name: "Screen", width: 320, duration: 5 };
  const p = project(source);
  p.versions = nameVersion(p, "Safe");
  const repaired = relink(
    p,
    [p.edit],
    source.id,
    { ...source, id: "new" },
    true,
  );
  for (const edit of [
    repaired.project.edit,
    repaired.history[0],
    repaired.project.versions[0].edit,
  ])
    assert.equal(edit.clips[0].source, "new");
  assert.equal(p.versions[0].edit.clips[0].source, "s");
  assert.equal(repaired.project.sources.length, 1);
  assert.throws(
    () => relink(p, [], "s", { ...source, width: 0 }, false),
    /video/,
  );
});

test("consecutive microphone changes resolve directly, remap archived IDs and reject forged cross-kind links", () => {
  const p = project({
    id: "screen",
    name: "Call",
    width: 320,
    duration: 2,
    tracks: { mic: "speech", camera: "cam" },
  });
  const mic = { id: "speech", width: 0, duration: 2 };
  p.sources.push(mic, { id: "cam", width: 320, duration: 2 });
  const a = relink(p, [], "speech", { ...mic, id: "draft" }, false);
  const b = relink(
    a.project,
    a.history,
    "draft",
    { ...mic, id: "final" },
    false,
  );
  function track(edit) {
    return resolveSources(b.project.sources, edit.trackOverrides)[0].tracks.mic;
  }
  assert.equal(track(b.project.edit), "final");
  assert.deepEqual(b.history.map(track), ["speech", "draft"]);
  const originals = b.project.sources;
  const copies = originals.map((s) => ({ ...s, id: s.id + "-copy" }));
  copies[0].tracks = { mic: "speech-copy", camera: "cam-copy" };
  const mapped = importOverrides(
    b.project.edit.trackOverrides,
    originals,
    copies,
  );
  assert.deepEqual(mapped, [{ from: "speech-copy", to: "final-copy" }]);
  for (const to of ["cam", "screen", "missing", "speech"])
    assert.throws(
      () => importOverrides([{ from: "speech", to }], originals, copies),
      /Invalid track/,
    );
});
