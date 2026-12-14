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
