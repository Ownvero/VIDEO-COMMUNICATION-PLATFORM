import test from "node:test";
import assert from "node:assert/strict";
import { parseWhisperJson } from "../server/whisper-json.mjs";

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

test("Full JSON output becomes cues with mean token confidence and word timings", () => {
  const { language, cues } = parseWhisperJson(JSON.stringify(output));
  assert.equal(language, "en");
  assert.equal(cues.length, 3);
  const [first, second, third] = cues;
  assert.deepEqual(
    { start: first.start, end: first.end, text: first.text },
    { start: 0, end: 2.15, text: "welcome to the project." },
  );
  // Special tokens such as [_BEG_] and [_TT_107] are excluded from the mean.
  assert.equal(
    first.confidence,
    Math.round(
      ((0.169609 + 0.988255 + 0.964641 + 0.957896 + 0.672975) / 5) * 1000,
    ) / 1000,
  );
  assert.deepEqual(
    first.words.map((w) => [w.text, w.start, w.end, w.confidence]),
    [
      ["welcome", 0, 0.73, 0.17],
      ["to", 0.73, 0.94, 0.988],
      ["the", 0.94, 1.24, 0.965],
      // Punctuation joins the preceding word, keeping the lowest probability.
      ["project.", 1.24, 2.15, 0.673],
    ],
  );
  assert.deepEqual(
    second.words.map((w) => [w.text, w.start, w.end, w.confidence]),
    [
      ["a", 4.16, 4.2, 0.429],
      ["familiar", 4.2, 4.58, 0.041],
      ["editor", 4.58, 5.16, 0.272],
      ["and", 5.16, 5.36, 0.488],
    ],
  );
  assert.equal(second.confidence, 0.346);
  // Speaker turn markers are not interpreted. See docs/transcription.md.
  assert.equal("speakerTurn" in second, false);
  // A cue without token data keeps its text and timing but has no score.
  assert.deepEqual(third, { start: 7, end: 7.3, text: "untimed" });
  assert.equal(JSON.stringify(cues).includes("/private/path"), false);
});

test("Control characters, invalid probabilities and missing word offsets are tolerated", () => {
  const raw = JSON.stringify({
    result: { language: "de" },
    transcription: [
      {
        offsets: { from: 0, to: 1000 },
        text: " Guten Tag",
        tokens: [
          token(" Guten", 0, 400, 0.8),
          { text: " Tag", id: 2, p: 0.6 },
          token(" bad", 0, 1, 7),
        ],
      },
    ],
  }).replace("Guten Tag", "Guten\nTag");
  assert.throws(() => JSON.parse(raw));
  const { language, cues } = parseWhisperJson(raw);
  assert.equal(language, "de");
  assert.equal(cues[0].text, "Guten Tag");
  assert.equal(cues[0].confidence, 0.7);
  assert.equal(cues[0].words, undefined);
});

test("Unrecognised languages and malformed output are rejected or omitted", () => {
  assert.equal(
    parseWhisperJson(
      JSON.stringify({ result: { language: "en --x" }, transcription: [] }),
    ).language,
    undefined,
  );
  assert.throws(() => parseWhisperJson("{"), /Invalid recognition output/);
  assert.throws(() => parseWhisperJson("{}"), /Invalid recognition output/);
  const many = {
    transcription: Array.from({ length: 10 }, (_, i) => ({
      offsets: { from: i * 1000, to: i * 1000 + 500 },
      text: "cue " + i,
    })),
  };
  assert.equal(
    parseWhisperJson(JSON.stringify(many), { maxCues: 4 }).cues.length,
    4,
  );
});
