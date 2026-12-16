import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanFillerCues,
  cleanFillerText,
  cutFillerSections,
  findFillers,
} from "../src/fillers.ts";
import { defaults, duration } from "../src/model.ts";
import { punchIn } from "../src/framing.ts";

test("cleanFillerText strips hesitation fillers and collapses repeated words", () => {
  assert.equal(
    cleanFillerText("Um, we basically need to to check the, uh, timeline."),
    "We need to check the timeline.",
  );
  assert.equal(
    cleanFillerText("You know, it is literally ready."),
    "It is ready.",
  );
  assert.equal(cleanFillerText("Um..."), "");
});

test("findFillers counts hits and identifies filler-only cues", () => {
  const cues = [
    { start: 0, end: 1.5, text: "Welcome to Ownvero." },
    { start: 1.5, end: 2.2, text: "Um, uh..." },
    { start: 2.2, end: 5.0, text: "So basically click click Split." },
  ];
  const result = findFillers(cues);
  assert.equal(result.total, 4);
  assert.equal(result.hits.length, 2);
  assert.equal(result.hits[0].fillerOnly, true);
  assert.equal(result.hits[1].fillerOnly, false);

  const cleaned = cleanFillerCues(cues);
  assert.equal(cleaned.length, 2);
  assert.equal(cleaned[1].text, "So click Split.");
});

test("cutFillerSections removes filler-only intervals from the timeline and cleans text", () => {
  const edit = {
    clips: [{ id: "c1", source: "s1", start: 0, end: 6 }],
    layout: structuredClone(defaults),
    cues: [
      { start: 0.2, end: 1.8, text: "Hello everyone." },
      { start: 2.0, end: 3.0, text: "Umm..." },
      { start: 3.2, end: 5.5, text: "Uh, here is the the demo." },
    ],
  };
  const next = cutFillerSections(edit);
  assert.ok(Math.abs(duration(next.clips) - 5) < 1e-6);
  assert.equal(next.cues.length, 2);
  assert.equal(next.cues[0].text, "Hello everyone.");
  assert.equal(next.cues[1].text, "Here is the demo.");
  assert.ok(Math.abs(next.cues[1].start - 2.2) < 1e-6);
});

test("punchIn honours custom magnification presets", () => {
  const clip = { id: "c1", source: "s1", start: 0, end: 6 };
  const keys = punchIn(clip, 2.5, { x: 0.5, y: 0.5 }, 1.5);
  assert.equal(keys?.length, 4);
  assert.equal(keys?.[1].scale, 1.5);
  assert.equal(keys?.[2].scale, 1.5);
});
