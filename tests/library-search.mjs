import { test } from "node:test";
import assert from "node:assert/strict";
import { librarySearch } from "../src/librarySearch.ts";
import { project } from "../src/model.ts";

const p = project({ name: "Field recording", duration: 18 });
p.title = "Release candidate";
p.tags = ["Training", "July"];
p.notes = "Remember to review the screenshots";
p.edit.chapters = [
  { time: 4, title: "Export", detail: "Share the café clip." },
];
p.edit.cues = [
  { start: 0, end: 1, text: "Good day." },
  { start: 2, end: 4, text: "Visit the café." },
  { start: 5, end: 7, text: "Open the \n   local file" },
  { start: 7, end: 9, text: "named [take 1]." },
  { start: 10, end: 11, text: "Café, café, café." },
];
p.versions = [{ name: "Past", edit: { cues: [{ text: "Deleted draft" }] } }];

test("library search keeps punctuation literal and finds phrases crossing cue boundaries", () => {
  const [hit] = librarySearch("   local  FILE named [take 1]. ")(p);
  assert.equal(hit.at, 5);
  assert.equal(hit.match, "local file named [take 1].");
  assert.deepEqual(librarySearch(".*")(p), []);
  assert.equal(librarySearch("  "), undefined);
});

test("one hit per timed step or cue in edit order, regardless of Unicode composition", () => {
  const find = librarySearch("cafe\u0301");
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(
      find(p).map((h) => [h.kind, h.at, h.match]),
      [
        ["Caption", 2, "café"],
        ["Chapter", 4, "café"],
        ["Caption", 10, "Café"],
      ],
    );
  }
});

test("current library metadata remains searchable without disclosing older drafts", () => {
  for (const [phrase, kind] of [
    ["Training", "Tag"],
    ["Release", "Title"],
    ["screenshots", "Notes"],
    ["Field", "Source"],
    ["Europe", "Folder"],
  ]) {
    const [hit] = librarySearch(phrase)(p, "Europe");
    assert.equal(hit.kind, kind);
    assert.equal(hit.at, undefined);
  }
  assert.deepEqual(librarySearch("Deleted draft")(p), []);
});
