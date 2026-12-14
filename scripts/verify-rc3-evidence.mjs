// Offline consistency check for the archived RC3 measurements. This does not
// run a browser or certify a build. Keep negative results visible as well.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkCapture } from "./check-capture.mjs";

const root = resolve(import.meta.dirname, "../docs/evidence/rc3");
const read = (path) => readFileSync(resolve(root, path), "utf8");
const json = (path) => JSON.parse(read(path));
const rows = (name, prefix) =>
  read(name + ".txt")
    .split("\n")
    .filter((line) => line.startsWith(prefix + " "))
    .map((line) => JSON.parse(line.slice(prefix.length + 1)));
const maximum = (values) => {
  assert.ok(values.length && values.every(Number.isFinite));
  return Math.max(...values.map(Math.abs));
};

const sync = rows("sync", "SYNC");
assert.equal(new Set(sync.map((s) => s.label + "/" + s.container)).size, 20);
assert.equal(sync.length, 20);
const error = maximum(sync.map((s) => s.errorMs));
assert.ok(error <= 2.5);
console.log("Deterministic exports", sync.length, "worst error in ms", error);

const timing = [];
for (const [minutes, frames] of [
  [10, 18000],
  [30, 43200],
  [60, 86400],
]) {
  const name = "export-" + minutes + "m";
  assert.deepEqual(rows(name, "BENCH_COMPLETE"), [{ count: 1, passed: true }]);
  const metrics = rows(name, "BENCH");
  assert.equal(metrics.length, 1);
  const [run] = metrics;
  assert.equal(run.durationSec, minutes * 60);
  assert.equal(run.frames, frames);
  assert.equal(run.ffprobe.vFrames, frames);
  assert.equal(run.ffprobe.bytes, run.bytes);
  assert.equal(run.sync.length, 3);
  timing.push(...run.sync);
}
for (const field of ["avDiffMs", "audioErrMs", "videoErrMs"]) {
  const ms = maximum(timing.map((t) => t[field]));
  assert.ok(ms <= 2.5);
  console.log("Long exports", timing.length, "windows", field, ms);
}
assert.deepEqual(rows("export-short", "BENCH_COMPLETE"), [
  { count: 13, passed: true },
]);
assert.equal(rows("export-short", "BENCH").length, 12);
const [recovery] = rows("export-short", "BENCH_RECOVERY");
assert.equal(Object.values(recovery).filter((v) => v === true).length, 9);
const [large] = rows("export-4gib", "BENCH_4GIB");
assert.ok(
  large.co64 && large.lastOffset > 2 ** 32 && large.bytes > large.lastOffset,
);
assert.equal(large.ffmpegDecodedAt.length, 4);
console.log("Large MP4 in bytes", large.bytes);

for (const [folder, log, count] of [
  ["capture/", "loaded-gate.jsonl", 1],
  ["capture/quiet/", "gates.jsonl", 9],
  ["capture/recheck/", "gates.jsonl", 2],
]) {
  const records = read(folder + log)
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.equal(new Set(records.map((r) => r.file)).size, count);
  for (const record of records) {
    const report = json(folder + record.file);
    const result = checkCapture(report);
    assert.deepEqual({ file: record.file, ...result }, record);
    console.log(
      record.file,
      "integrity",
      result.integrity,
      "cadence",
      result.cadence,
    );
  }
}
const tab = json("capture/quiet/tab.json");
assert.ok(tab.issues.length > 0);
console.log("Chromium tab capture issues", tab.issues);
const pause = read("linux.txt").match(/^FAIL pause-resume: .*?(\{.+\})$/m);
assert.ok(pause);
const spread = JSON.parse(pause[1]).spread_ms;
assert.ok(spread >= 50);
console.log("Linux pause and resume spread in ms", spread);

for (const [name, count] of [
  ["reg-close", 211],
  ["pg", 29],
]) {
  const log = read(name + ".txt");
  for (const [key, value] of Object.entries({
    tests: count,
    pass: count,
    fail: 0,
    cancelled: 0,
    skipped: 0,
    todo: 0,
  }))
    assert.ok(
      log.split("\n").includes("ℹ " + key + " " + value),
      name + " " + key,
    );
  console.log(name, count, "passed");
}
for (const [browser, count] of [
  ["chromium", 98],
  ["firefox", 21],
  ["webkit", 21],
]) {
  const log = read(browser + "-close.txt");
  const tests = [...log.matchAll(/^\s*✓\s+\d+ (.*) \([^)]+\)$/gm)];
  assert.equal(tests.length, count, browser);
  assert.equal(new Set(tests.map((m) => m[1])).size, count, browser);
  assert.ok(log.includes("  " + count + " passed ("));
  assert.doesNotMatch(log, /✘|\d+ (failed|skipped|flaky)\b/);
  console.log(browser, count, "passed");
}

const downloads =
  process.argv[2] || resolve(import.meta.dirname, "../artifacts");
const manifest = read("SHA256SUMS");
assert.equal(readFileSync(resolve(downloads, "SHA256SUMS"), "utf8"), manifest);
const checked = new Set();
for (const line of manifest.trim().split("\n")) {
  const [digest, file] = line.split("  ");
  assert.match(file, /^Ownvero-[A-Za-z0-9._-]+$/);
  assert.equal(
    createHash("sha256")
      .update(readFileSync(resolve(downloads, file)))
      .digest("hex"),
    digest,
    file,
  );
  assert.ok(read("package-release.txt").includes(line));
  checked.add(file);
}
assert.equal(checked.size, 5);
console.log(
  "Five tested downloads match. Production HOLD. See docs/remaining-actions.md.",
);
