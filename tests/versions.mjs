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
