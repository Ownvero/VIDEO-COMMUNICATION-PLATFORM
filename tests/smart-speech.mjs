import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appendWindow,
  speechRate as rate,
  speechWindows,
} from "../src/transcriptionWindows.ts";
import { validateSpeechAudio } from "../server/transcription.mjs";

function samples(seconds, sample) {
  return {
    rate,
    length: Math.round(seconds * rate),
    position: 0,
    closed: false,
    async next(n) {
      assert.ok(n > 0 && n <= rate);
      const data = new Float32Array(n);
      for (let i = 0; i < n; i++) data[i] = sample(this.position++) / 32767;
      return [data, data];
    },
    close() {
      this.closed = true;
    },
  };
}

test("Long speech windows split in a pause and preserve every PCM sample and timestamp", async () => {
  const sample = (i) =>
    i >= 589 * rate && i < 590 * rate ? 0 : (i % 20000) - 10000;
  const mix = samples(600.001, sample);
  const draft = { cues: [], scores: [] };
  let frame = 0,
    progress = 0;
  for await (const window of speechWindows(
    mix,
    new AbortController().signal,
    (n) => {
      progress = n;
    },
  )) {
    const b = Buffer.from(await window.audio.arrayBuffer());
    validateSpeechAudio(b);
    assert.equal(window.start, frame / rate);
    assert.equal(window.length, (b.length - 44) / 32000);
    if (!frame) assert.ok(window.length > 589 && window.length < 590);
    for (let i = 44; i < b.length; i += 2)
      if (b.readInt16LE(i) !== sample(frame++))
        assert.fail("PCM mismatch at " + (frame - 1));
    appendWindow(
      draft,
      window,
      {
        captions: "1\n00:00:00,000 --> 00:12:00,000\nWords\n",
        ...(window.start ? { confidence: [{ score: 0.8, words: [] }] } : {}),
      },
      600.001,
    );
  }
  assert.equal(frame, mix.length);
  assert.equal(progress, 1);
  assert.equal(mix.closed, true);
  assert.equal(draft.cues.length, 2);
  assert.equal(draft.cues[0].end, draft.cues[1].start);
  assert.equal(draft.cues[1].end, 600.001);
  assert.deepEqual(draft.scores, [null, { score: 0.8, words: [] }]);
});

test("Silent audio never leaves the mixer, including leading sections of long recordings", async () => {
  const signal = new AbortController().signal;
  const quiet = samples(1, () => 32);
  await assert.rejects(speechWindows(quiet, signal, () => {}).next(), /silent/);
  assert.equal(quiet.closed, true);
  const late = samples(610, (i) => (i < 600 * rate ? 0 : 50));
  const results = [];
  for await (const window of speechWindows(late, signal, () => {}))
    results.push(window);
  assert.equal(results.length, 1);
  assert.ok(results[0].start > 599);
  assert.equal(results[0].start + results[0].length, 610);
});

test("Cancelling speech between sections closes the mixer without reading any more source", async () => {
  const abort = new AbortController();
  const mix = samples(900, () => 100);
  const windows = speechWindows(mix, abort.signal, () => {});
  const { value } = await windows.next();
  assert.ok(value.length > 599 && value.length <= 600);
  abort.abort();
  await assert.rejects(windows.next(), { name: "AbortError" });
  assert.equal(mix.closed, true);
  assert.equal(mix.position, 600 * rate);
});
