import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { checkCapture } from "../scripts/check-capture.mjs";
async function trial(name) {
  return JSON.parse(
    await readFile(
      new URL(
        "../docs/evidence/rc2/capture/" + name + ".json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
}
test("a decodable recording can still fail the motion and pulse checks", async () => {
  const result = checkCapture(await trial("2160p60"));
  assert.equal(result.integrity, true);
  assert.equal(result.cadence, false);
  assert.match(result.issues.join(", "), /nominal fps/);
  assert.match(result.issues.join(", "), /pulse pairs/);
  assert.match(result.issues.join(", "), /Pulse drift/);
});
test("recovery reports verify playback without certifying frame rate", async () => {
  const r = await trial("720p30--recover");
  assert.deepEqual(checkCapture(r), {
    scope: "interrupted recovery",
    integrity: true,
    cadence: null,
    issues: [],
  });
  r.archive.streams[0].nb_read_packets = "0";
  assert.equal(checkCapture(r).integrity, false);
});
test("missing measurements cannot grant capture qualification", async () => {
  const r = await trial("720p30");
  r.archive.pulses = undefined;
  assert.equal(checkCapture(r).cadence, false);
  delete r.recording.requests;
  assert.throws(() => checkCapture(r), /Incomplete/);
});

test("check picture counts against both the requested and actual recording times", async () => {
  const report = JSON.parse(
    await readFile(
      new URL(
        "../docs/evidence/rc2/repeat/serial/1080p30.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  assert.equal(checkCapture(report).cadence, true);
  report.saved.seconds += 0.2;
  const result = checkCapture(report);
  assert.equal(result.integrity, true);
  assert.equal(result.cadence, false);
  assert.match(result.issues.join(", "), /nominal fps/);
  // Exercise the opposite boundary. A shorter run at full speed still
  // loses requested pictures even when it fits the one-second tail tolerance.
  report.saved.seconds -= 0.2 + 7 / 30;
  report.saved.video.last -= 233;
  report.saved.audio.last -= 233;
  report.saved.video.count -= 7;
  report.recording.requests -= 7;
  report.archive.streams.find((s) => s.codec_type === "video").nb_read_packets =
    String(report.saved.video.count);
  const short = checkCapture(report);
  assert.equal(short.integrity, true);
  assert.match(short.issues.join(", "), /nominal fps/);
});

test("an interrupted tail allowance cannot hide missing audio at the start", async () => {
  for (const name of ["720p30--recover", "720p30"]) {
    const report = await trial(name);
    const { audio, video } = report.saved;
    const span = audio.last - audio.first;
    for (const offset of [500, 501, 911]) {
      audio.first = video.first + offset;
      audio.last = audio.first + span;
      const result = checkCapture(report);
      assert.equal(result.integrity, offset === 500);
      if (offset > 500) assert.match(result.issues.join(", "), /start more/);
    }
  }
});
