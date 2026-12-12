import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCues,
  subtitles,
  split,
  cut,
  arrange,
  locate,
  project,
  duration,
  draft,
  fmt,
} from "../src/model.ts";
const edit = project({ id: "demo", name: "Test", duration: 10 }).edit;
edit.cues = [
  { start: 1, end: 4, text: "Hello" },
  { start: 7.125, end: 8, text: "Test" },
];
test("clip boundaries, ripple edits and cues", () => {
  const right = split(edit, 3);
  assert.equal(locate(right.clips, 3).index, 1);
  const e = cut(edit, 2, 5);
  assert.equal(duration(e.clips), 7);
  assert.equal(e.cues[1].start, 4.125);
  assert.equal(e.cues[0].end, 2);
  assert.equal(locate(e.clips, 3).at, 6);
  assert.equal(duration(edit.clips), 10);
  const moved = arrange(right, right.clips.toReversed());
  assert.equal(moved.cues.at(-1).start, 8);
});
test("subtitle import, export and clipping", () => {
  for (const srt of [true, false])
    assert.deepEqual(parseCues(subtitles(edit.cues, srt), 10), edit.cues);
  assert.equal(fmt(3661.5, true), "01:01:01.5");
  assert.throws(() => parseCues("invalid", 10));
});
test("drafts carry timestamps and mask common tokens", () => {
  const text = draft(
    [{ start: 2, end: 4, text: "Agreed to change secret=abc" }],
    "Meeting notes",
  );
  assert.match(text, /00:02/);
  assert.doesNotMatch(text, /abc/);
});
