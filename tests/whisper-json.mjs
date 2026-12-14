import test from "node:test";
import assert from "node:assert/strict";
import { recognitionDetails, reviewTrack } from "../server/whisperDetails.mjs";

// Shape copied from whisper-cli c331e9ca `-ojf -ml 64 -sow` output. Values are
// trimmed from a real tiny.en run on the synthetic English fixture.
const token = (text, from, to, p, id = 1) => ({
  text,
  timestamps: { from: "", to: "" },
  offsets: { from, to },
  id,
  p,
  t_dtw_start: -1,
  t_dtw: -1,
});
const output = {
  systeminfo: "AVX = 1 |",
  model: { type: "tiny", multilingual: false },
  params: { model: "/private/path/ggml-tiny.en.bin", language: "en" },
  result: { language: "en" },
  transcription: [
    {
      timestamps: { from: "00:00:00,000", to: "00:00:02,150" },
      offsets: { from: 0, to: 2150 },
      text: " welcome to the project.",
      tokens: [
        token("[_BEG_]", 0, 0, 0.958506, 50363),
        token(" welcome", 0, 730, 0.169609),
        token(" to", 730, 940, 0.988255),
        token(" the", 940, 1240, 0.964641),
        token(" project", 1240, 2000, 0.957896),
        token(".", 2000, 2150, 0.672975),
        token("[_TT_107]", 2150, 2150, 0.2, 50470),
      ],
    },
    {
      offsets: { from: 4160, to: 5360 },
      text: " a familiar editor and",
      speaker_turn_next: true,
      tokens: [
        token(" a", 4160, 4200, 0.429),
        token(" famil", 4200, 4400, 0.041),
        token("iar", 4400, 4580, 0.5),
        token(" editor", 4580, 5160, 0.272),
        token(" and", 5160, 5360, 0.488),
      ],
    },
    { offsets: { from: 5360, to: 5360 }, text: " empty span", tokens: [] },
    { offsets: { from: 6000, to: 7000 }, text: "   ", tokens: [] },
    { offsets: { from: 7000, to: 7300 }, text: " untimed", tokens: [] },
  ],
};

const cues = [
  { start: 0, end: 2.15, text: "welcome to the project." },
  { start: 4.16, end: 5.36, text: "a familiar editor and" },
  { start: 7, end: 7.3, text: "untimed" },
];
const review = (output, track = cues) =>
  reviewTrack(track, recognitionDetails(JSON.stringify(output), track));
test("Whisper JSON retains only aligned words and timings without system and model metadata", () => {
  const result = review(output);
  assert.equal(result.language, "en");
  assert.equal(result.cues.length, 3);
  const [first, second, third] = result.cues;
  assert.deepEqual(
    first.words.map((w) => [w.text, w.start, w.end, w.confidence]),
    [
      ["welcome", 0, 0.73, 0.169609],
      ["to", 0.73, 0.94, 0.988255],
      ["the", 0.94, 1.24, 0.964641],
      ["project", 1.24, 2, 0.957896],
    ],
  );
  assert.deepEqual(second.words[1], {
    text: "familiar",
    start: 4.2,
    end: 4.58,
    confidence: (0.041 + 0.5) / 2,
  });
  assert.deepEqual(third, cues[2]);
  assert.equal(JSON.stringify(result).includes("/private/path"), false);
  assert.equal(JSON.stringify(result).includes("speaker"), false);
});
test("Invalid metadata never creates invented word timings or changes SRT cues", () => {
  const raw = structuredClone(output);
  raw.result.language = "../private";
  const tokens = raw.transcription[0].tokens;
  tokens[1].offsets.to = -1;
  tokens[2].offsets.to = 730;
  delete tokens[3].offsets;
  tokens[4].offsets.to = 9000;
  raw.transcription[1].tokens[1].p = 10;
  const result = review(raw);
  assert.equal(result.language, undefined);
  const [first, second] = result.cues;
  assert.deepEqual(
    first.words.map((w) => w.start),
    [undefined, undefined, undefined, 1.24],
  );
  assert.equal(first.words[3].end, 2.15);
  assert.deepEqual(second, cues[1]);
  assert.throws(() => recognitionDetails("{}", cues), /Invalid/);
  assert.throws(() => recognitionDetails("{not json", cues), /Invalid/);
});
test("Literal control characters are recoverable, and excess cues never yield partial confidence", () => {
  const raw = JSON.stringify(output).replace(
    "welcome to the",
    "welcome\nto the",
  );
  assert.throws(() => JSON.parse(raw));
  assert.equal(recognitionDetails(raw, cues).confidence[0].words.length, 4);
  const huge = JSON.stringify({ transcription: Array(3001).fill({}) });
  assert.throws(() => recognitionDetails(huge, cues), /Too many/);
  assert.throws(
    () => recognitionDetails(JSON.stringify(output), Array(3001).fill(cues[0])),
    /Too many/,
  );
});

test("Word timings move with the audio window and stop at the end of the cut", async () => {
  const { appendWindow } = await import("../src/transcriptionWindows.ts");
  const draft = { cues: [], scores: [] };
  appendWindow(
    draft,
    { start: 599, length: 3 },
    {
      captions: "1\n00:00:00,000 --> 00:00:02,150\nwelcome to the project.\n",
      confidence: recognitionDetails(
        JSON.stringify(output),
        cues,
      ).confidence.slice(0, 1),
    },
    600.5,
  );
  assert.equal(draft.cues[0].end, 600.5);
  const [first, , , last] = draft.scores[0].words;
  assert.equal(first.start, 599);
  assert.equal(last.start, 600.24);
  assert.equal(last.end, 600.5);
});

test("The draft rejects malformed confidence records without losing valid caption text", async () => {
  const { appendWindow } = await import("../src/transcriptionWindows.ts");
  for (const bad of [
    { score: -1, words: [] },
    { score: 0.9, words: null },
    { score: 0.5, words: [null] },
    { score: 0.5, words: [{ word: "other", score: 0.7 }] },
    { score: 0.5, words: [{ word: "world", score: 1.1 }] },
  ]) {
    const draft = { cues: [], scores: [] };
    appendWindow(
      draft,
      { start: 0, length: 2 },
      {
        captions: "1\n00:00:00,000 --> 00:00:01,200\nHello world\n",
        confidence: [bad],
      },
      2,
    );
    assert.deepEqual(draft.scores, [null]);
    assert.deepEqual(draft.cues, [{ start: 0, end: 1.2, text: "Hello world" }]);
  }
});
