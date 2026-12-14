import { test } from "node:test";
import assert from "node:assert/strict";
import { narration, draft, defaults } from "../src/model.ts";
import { suggestChapters } from "../src/smart.ts";
import { guideHtml, guideMarkdown } from "../src/guideDocument.ts";
const cues = (...lines) =>
  lines.map((text, i) => ({ start: i, end: i + 1, text }));

test("Decisions and commitments retain wrapped clauses, suppress repeats and skip common negations", () => {
  const source = cues(
    "We decided to",
    "ship the editor in May.",
    "Mira will send",
    "the report on Friday.",
    "We will not publish yet.",
    "Please don't share this.",
    "We haven't approved distribution.",
    "Mira will send the report on Friday.",
    "We no longer need to publish.",
    "No action items.",
  );
  const before = structuredClone(source);
  const actions = draft(source, "Action items");
  assert.equal(
    actions,
    "# Possible action items\n\n[00:02] Mira will send the report on Friday.",
  );
  const minutes = draft(source.toReversed(), "Meeting notes");
  assert.equal(
    minutes.split("## Possible decisions\n")[1].split("\n\n")[0],
    "[00:00] We decided to ship the editor in May.",
  );
  assert.ok(
    draft(source, "Summary").includes(
      "[00:02] Mira will send the report on Friday.",
    ),
  );
  assert.deepEqual(source, before);
});

test("Cue joining respects speakers, pauses, overlapping voices and sentence endings", () => {
  const lines = cues(
    "Where to",
    "Sam: go now",
    "lowercase",
    "overlap",
    "finish.",
    "more",
  );
  lines[2].start = 2.9;
  lines[3].start = 2.95;
  lines[4].text = "Finish.";
  assert.deepEqual(narration(lines), lines);
});

test("Draft a guide around a narrated transition and omit sensitive illustrations before review", () => {
  const edit = {
    layout: defaults,
    clips: [{ id: "a", source: "screen", start: 0, end: 60 }],
    cues: [
      { start: 0, end: 1, text: "Welcome." },
      { start: 5, end: 6, text: "Here is the form." },
      { start: 7, end: 8, text: "Next, enter the API key:" },
      { start: 8, end: 9, text: '"private test" and click Save.' },
      { start: 20, end: 21, text: "Email sam@example.org." },
    ],
  };
  const steps = suggestChapters(edit);
  assert.deepEqual(
    steps.map((c) => c.time),
    [0, 7, 20],
  );
  assert.equal(steps[0].detail, "Here is the form.");
  assert.equal(steps[1].title, "Next, enter the [redacted] and click Save.");
  assert.ok(steps[1].omitImage && steps[2].omitImage);
  const pictures = [
    "",
    "data:image/jpeg;base64,AA==",
    "data:image/jpeg;base64,BB==",
  ];
  for (const result of [
    guideHtml("Guide", steps, pictures),
    guideMarkdown("Guide", steps),
    draft(edit.cues, "Summary"),
  ])
    assert.doesNotMatch(result, /private test|sam@example|data:image/);
  assert.ok(edit.cues[4].text.includes("sam@example.org"));
});
