import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  jobs,
  options,
  transcribe,
  wavDuration,
} from "../scripts/transcribe.mjs";
import { parseCues } from "../src/model.ts";

const settings = ["--model", "local model.bin", "--whisper", "whisper-cli"];
test("Transcription requires local files and explicit conversion", async () => {
  assert.equal(options(["--help"]), null);
  assert.throws(() => options(["audio.wav"]), /--model/);
  assert.throws(() => options(["recording.webm", ...settings]), /ffmpeg/);
  assert.throws(
    () => options(["audio.wav", ...settings, "--out", "captions.html"]),
    /caption output/,
  );
  assert.throws(
    () => options(["audio.wav", ...settings, "--language", "en --translate"]),
    /language code/,
  );
  await assert.rejects(
    transcribe(options([".", ...settings, "--ffmpeg", "ffmpeg"])),
    /regular file/,
  );
});

test("Whisper receives paths as arguments with no conversion step for WAV", () => {
  const opts = options(["talk $(date).wav", ...settings]);
  const { steps, result } = jobs(opts, "temp");
  assert.equal(steps.length, 1);
  assert.equal(
    steps[0].args[steps[0].args.indexOf("-f") + 1],
    resolve("talk $(date).wav"),
  );
  assert.equal(
    steps[0].args[steps[0].args.indexOf("-m") + 1],
    resolve("local model.bin"),
  );
  assert.equal(opts.out, resolve("talk $(date).wav.vtt"));
  assert.equal(result, join("temp", "captions.srt"));
});

test("Video conversion allows only local input and passes a private mono WAV to recognition", () => {
  const opts = options([
    "clip.mp4",
    ...settings,
    "--ffmpeg",
    "ffmpeg",
    "--language",
    "fr",
    "--out",
    "clip.fr.srt",
  ]);
  const {
    steps: [convert, recognise],
  } = jobs(opts, "temp");
  const value = (job, name) => job.args[job.args.indexOf(name) + 1];
  assert.equal(value(convert, "-protocol_whitelist"), "file");
  assert.equal(value(convert, "-ac"), "1");
  assert.equal(value(convert, "-ar"), "16000");
  assert.equal(value(convert, "-c:a"), "pcm_s16le");
  assert.equal(value(recognise, "-l"), "fr");
  assert.equal(value(recognise, "-f"), convert.args.at(-1));
});

// Opt in to actual speech inference with local tools and a known voiced fixture.
const { TEST_WHISPER, TEST_MODEL, TEST_SPEECH, TEST_FFMPEG } = process.env;
if (TEST_WHISPER && TEST_MODEL && TEST_SPEECH) {
  test("Local inference produces editable cues and preserves existing outputs", async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "ownvero-test-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const opts = options([
      TEST_SPEECH,
      "--whisper",
      TEST_WHISPER,
      "--model",
      TEST_MODEL,
      "--language",
      "en",
      "--out",
      join(directory, TEST_FFMPEG ? "speech.srt" : "speech.vtt"),
      ...(TEST_FFMPEG ? ["--ffmpeg", TEST_FFMPEG] : []),
    ]);
    const count = await transcribe(opts);
    const raw = await readFile(opts.out, "utf8");
    assert.equal(raw.startsWith("WEBVTT"), !TEST_FFMPEG);
    assert.equal(parseCues(raw, Infinity).length, count);
    assert.ok(count > 0);
    await assert.rejects(transcribe(opts), { code: "EEXIST" });
    assert.equal(await readFile(opts.out, "utf8"), raw);
    opts.out = join(directory, "track.json");
    const summary = await transcribe(opts);
    const track = JSON.parse(await readFile(opts.out, "utf8"));
    assert.equal(track.language, "en");
    assert.equal(track.cues.length, summary.count);
    assert.equal(summary.language, track.language);
    assert.equal(
      summary.uncertain,
      track.cues.filter((c) => c.confidence < 0.6).length,
    );
    assert.ok(
      track.cues.every(
        (c) =>
          c.confidence === undefined ||
          (c.confidence >= 0 && c.confidence <= 1),
      ),
    );
    assert.ok(
      track.cues.some((c) =>
        c.words?.some(
          (w) =>
            w.start >= c.start &&
            w.end <= c.end &&
            w.start < w.end &&
            w.confidence >= 0,
        ),
      ),
    );
    assert.equal(JSON.stringify(track).includes(TEST_MODEL), false);
  });
}

test("WAV duration bounds the final cue even with padded metadata and truncated data", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ownvero-pcm-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "talk.wav");
  const b = Buffer.alloc(56 + 16000);
  b.write("RIFF");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("JUNK", 36);
  b.writeUInt32LE(3, 40);
  b.write("data", 48);
  b.writeUInt32LE(16000, 52);
  await writeFile(path, b);
  assert.equal(await wavDuration(path), 0.5);
  await writeFile(path, b.subarray(0, 56 + 8000));
  assert.equal(await wavDuration(path), 0.25);
});
