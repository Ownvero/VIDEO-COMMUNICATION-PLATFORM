// These tests use generated media. They do not open or qualify any device.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const tool = fileURLToPath(new URL("./measure-capture.mjs", import.meta.url));

function run(command, args, code = 0) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  assert.equal(result.status, code, result.stderr + result.stdout);
  return result.stdout;
}

test("Count distinct decoded pictures and reject footage loss and audio errors", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ownvero-measure-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, "target file.mp4");
  const make = [tool, "make", target, "5", "30", "720"];
  run(process.execPath, make);
  run(process.execPath, make, 1); // Never overwrite an existing target.
  function check(input, expected, height = "720") {
    const report = JSON.parse(
      run(
        process.execPath,
        [tool, "check", input, "5", "30", height],
        expected ? 0 : 1,
      ),
    );
    assert.equal(report.pass, expected);
    return report;
  }
  function convert(name, args) {
    const output = join(dir, name + ".mp4");
    run("ffmpeg", [
      "-v",
      "error",
      "-xerror",
      "-n",
      "-i",
      target,
      ...args,
      output,
    ]);
    return output;
  }

  const original = check(target, true);
  assert.equal(original.distinct, 150);
  assert.equal(original.decoded, 150);
  assert.equal(original.paired, 4);
  assert.ok(original.maxAbsoluteMs < 5);
  assert.ok(
    check(target, false, "1080").issues.some((i) => i.includes("dimensions")),
  );

  // Starting before playback and stopping after it can legitimately add
  // held endpoint frames. Their common delay must not change clock offsets.
  const held = check(
    convert("bookends", [
      "-vf",
      "tpad=start=30:stop=30:start_mode=clone:stop_mode=clone",
      "-af",
      "adelay=1000:all=1,apad=pad_dur=1",
      "-c:v",
      "libx264",
      "-threads",
      "2",
      "-c:a",
      "aac",
    ]),
    true,
  );
  assert.equal(held.decoded, 210);
  assert.equal(held.repeated, 60);
  assert.equal(held.interiorRepeats, 0);

  // A nominal 30 fps file with 150 samples can contain only 75 unique images.
  const repeated = check(
    convert("held", [
      "-vf",
      "fps=15,fps=30",
      "-c:v",
      "libx264",
      "-threads",
      "2",
      "-c:a",
      "copy",
    ]),
    false,
  );
  assert.equal(repeated.decoded, 150);
  assert.equal(repeated.distinct, 75);
  assert.equal(repeated.repeated, 75);

  const delayed = check(
    convert("late", ["-c:v", "copy", "-af", "adelay=120:all=1", "-c:a", "aac"]),
    false,
  );
  assert.equal(delayed.paired, 4);
  assert.ok(delayed.maxAbsoluteMs > 105 && delayed.maxAbsoluteMs < 135);

  const drifted = check(
    convert("drifting", [
      "-c:v",
      "copy",
      "-af",
      "asetrate=46560,aresample=48000",
      "-c:a",
      "aac",
    ]),
    false,
  );
  assert.ok(drifted.driftMs > 80);
  const missing = check(
    convert("muted", ["-c:v", "copy", "-af", "volume=0", "-c:a", "aac"]),
    false,
  );
  assert.equal(missing.paired, 0);
  assert.equal(missing.driftMs, null);
});
