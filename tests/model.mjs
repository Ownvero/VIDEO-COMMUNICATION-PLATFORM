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
import { focusAt, quietSpans, excerpts } from "../src/model.ts";
test("eased, bounded animation keeps source time through a split", () => {
  const a = { at: 0, scale: 1, x: 0, y: 50 },
    b = { at: 2, scale: 3, x: 100, y: 50 };
  const e = split(
    { ...edit, clips: [{ ...edit.clips[0], focus: [a, b] }] },
    0.8,
  );
  assert.deepEqual(focusAt(e.clips[1].focus, 1), {
    at: 1,
    scale: 2,
    x: 50,
    y: 50,
  });
  assert.equal(focusAt([a, b], 0.5).x, 15.625);
  assert.equal(focusAt([a, b], 5).x, 100);
});
test("silence candidates require every channel and retain speech margins", () => {
  const a = new Float32Array(3000),
    b = a.slice();
  b.fill(1, 1000, 2000);
  const gaps = quietSpans([a, b], 1000, 0, 3);
  assert.deepEqual(gaps, [
    { start: 0.08, end: 0.92 },
    { start: 2.08, end: 2.92 },
  ]);
});
test("transcript lookup only returns cited matches", () => {
  assert.deepEqual(excerpts(edit.cues, "where is the test?"), [edit.cues[1]]);
  assert.deepEqual(excerpts(edit.cues, "missing"), []);
  assert.doesNotMatch(
    draft([{ start: 1, end: 2, text: "password=abc" }], "Summary"),
    /abc/,
  );
});

test("Summaries cover distinct subjects, decisions and follow-ups with redacted source timestamps", () => {
  const cues = [
    "Welcome to our call.",
    "We decided to use local storage.",
    "Camera setup and lighting.",
    "Please review release notes by Friday.",
    "Camera setup and lighting.",
    "I’ll contact sam+reviews@example.org about local storage.",
    "Audio levels and playback.",
    "The demo gained traction.",
    "Archive exports and backups.",
    "There was disagreement about the date.",
    "Closing remarks.",
    "Camera setup and lighting.",
  ].map((text, start) => ({ start, end: start + 1, text }));
  const summary = draft(cues, "Summary");
  assert.equal(summary, draft(cues, "Summary"));
  const cited = summary.split("## Transcript highlights\n")[1].split("\n");
  assert.ok(cited.length <= 6);
  assert.equal(new Set(cited.map((c) => c.slice(8))).size, cited.length);
  assert.deepEqual(cited, cited.toSorted());
  assert.match(summary, /\[00:01\] We decided/);
  assert.match(summary, /\[00:03\] Please review/);
  assert.doesNotMatch(summary, /sam\+reviews/);
  const actions = draft(cues, "Action items");
  assert.match(actions, /\[00:05\] I’ll contact \[redacted\]/);
  assert.match(actions, /\[00:03\] Please review/);
  assert.doesNotMatch(actions, /traction|disagreement|sam\+reviews/);
  const decisions = draft(cues, "Meeting notes")
    .split("## Possible decisions\n")[1]
    .split("\n\n")[0];
  assert.equal(decisions, "[00:01] We decided to use local storage.");
  assert.equal(draft([], "Summary"), "No timed transcript available.");
});
