import test from "node:test";
import assert from "node:assert/strict";
import {
  afterCuts,
  applyChoices,
  chooseGaps,
  chooseMoves,
  compareFrames,
  suggestChapters,
} from "../src/smart.ts";
import {
  arrange,
  split,
  cut,
  defaults,
  duration,
  fadeGain,
  validChapters,
} from "../src/model.ts";
import { guideHtml, guideMarkdown } from "../src/guideDocument.ts";
const edit = {
  layout: defaults,
  clips: [{ id: "a", source: "s", start: 0, end: 12 }],
  cues: [
    { start: 0.2, end: 2, text: "Select the source." },
    { start: 5, end: 6, text: "Mark an important detail." },
    { start: 9, end: 11, text: "Share the recording." },
  ],
};
test("motion analysis rejects global changes, covered areas and compression noise", () => {
  const w = 144,
    h = 88,
    a = new Uint8ClampedArray(w * h * 4),
    b = new Uint8ClampedArray(a.length).fill(1);
  assert.equal(compareFrames(a, b, w, h, []), undefined);
  for (let y = 16; y < 25; y++)
    for (let x = 106; x < 121; x++) b[(x + y * w) * 4] = 240;
  const event = compareFrames(a, b, w, h, []);
  assert.ok(
    Math.abs(event.point.x - 0.79) < 0.06 &&
      Math.abs(event.point.y - 0.23) < 0.06,
  );
  assert.equal(
    compareFrames(a, b, w, h, [{ x: 0.6, y: 0, w: 0.4, h: 0.5 }]),
    undefined,
  );
  assert.ok(compareFrames(a, b.fill(255), w, h, []).scene);
});
test("preserve manual zoom and protected speech, keep a breath and apply a batch without changing its source", () => {
  const original = structuredClone(edit),
    points = [
      { time: 5.2, x: 0.77, y: 0.5, score: 10 },
      { time: 5.3, x: 0.77, y: 0.5, score: 2 },
    ];
  const moves = chooseMoves(points, edit);
  assert.deepEqual(moves, [points[0]]);
  assert.equal(
    chooseMoves(points, {
      ...edit,
      clips: [
        { ...edit.clips[0], focus: [{ at: 4, x: 30, y: 80, scale: 1.5 }] },
      ],
    }).length,
    0,
  );
  const gaps = [
    { start: 2.1, end: 4.5 },
    { start: 5, end: 7 },
    { start: 7, end: 8.5 },
  ];
  const pauses = chooseGaps(
    gaps,
    { ...edit, chapters: [{ time: 7.5, title: "Keep" }] },
    moves,
  );
  assert.equal(pauses.length, 1);
  const chapters = suggestChapters(edit);
  assert.equal(chapters.length, 3);
  const revised = applyChoices(edit, { moves, pauses, chapters, finish: true });
  assert.deepEqual(edit, original);
  assert.ok(Math.abs(duration(revised.clips) - 9.88) < 0.001);
  assert.equal(revised.clips[1].focus.length, 4);
  assert.ok(Math.abs(revised.chapters[1].time - afterCuts(5, pauses)) < 0.001);
  assert.ok(Math.abs(revised.cues[1].start - revised.chapters[1].time) < 0.001);
  assert.equal(
    applyChoices(edit, { moves: [], pauses: [], chapters: [], finish: false }),
    edit,
  );
});
test("chapter boundaries follow cuts, moves and duplicates once without publishing instructions", () => {
  const e = split(
    {
      ...edit,
      chapters: [
        { time: 0, title: "One" },
        { time: 4, title: "Two", detail: "private", omitImage: true },
      ],
    },
    4,
  );
  const [first, last] = e.clips;
  const reordered = arrange(e, [
    last,
    first,
    { ...last, id: "again", from: last.id },
  ]);
  assert.deepEqual(
    reordered.chapters.map((c) => c.time),
    [0, 8, 12],
  );
  assert.ok(reordered.chapters[2].omitImage);
  assert.deepEqual(cut(e, 4, 9).chapters, [{ time: 0, title: "One" }]);
  assert.equal(
    validChapters(
      [
        { time: 2, title: "A" },
        { time: 2, title: "B" },
      ],
      12,
    ),
    false,
  );
  assert.equal(
    validChapters([{ time: 2, title: "A", pin: { x: 5, y: 0 } }], 12),
    false,
  );
  assert.equal(validChapters([{ time: 2, title: "A", still: NaN }], 12), false);
  assert.equal(validChapters(reordered.chapters, 20), true);
});
test("gain ramps respect short durations and work across the entire timeline", () => {
  assert.equal(fadeGain(0.2, 0, 7), 0);
  assert.equal(fadeGain(0.2, 0.1, 7), 0.5);
  assert.equal(fadeGain(0.2, 5, 7), 1);
  assert.equal(fadeGain(2, 0.125, 0.5), 0.5);
  assert.equal(fadeGain(2, 0.25, 0.5), 1);
  assert.equal(fadeGain(0.2, 7, 7), 0);
  assert.equal(fadeGain(undefined, 0, 3), 1);
});
test("exported guide escapes text, rejects remote pictures and contains no hidden fields", () => {
  const list = [
    {
      time: 0,
      title: "<img src=x>",
      detail: "</p><script>bad()</script>",
      notes: "excluded",
    },
  ];
  const doc = guideHtml("A & B", list, []);
  assert.match(doc, /A &amp; B/);
  assert.doesNotMatch(doc, /<script>|<img src=x>|excluded/);
  assert.throws(
    () => guideHtml("Test", list, ["https://example.org/"]),
    /image/,
  );
  assert.doesNotMatch(guideMarkdown("A & B", list), /<script>|excluded/);
});
