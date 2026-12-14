import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WebmMonitor } from "../src/webmMonitor.ts";
import { element } from "../src/matroska.ts";

// Use the same real Chromium video and live-container transformation as tests/webm.mjs.
const finite = readFileSync(new URL("./server-colours.webm", import.meta.url));
const hex = (s) => Buffer.from(s, "hex");
const unknown = hex("01ffffffffffffff");
const segment = [finite.subarray(0, 40), unknown];
const info = element(0x1549a966, [
  finite.subarray(163, 170),
  finite.subarray(177, 195),
]);
const tracks = finite.subarray(195, 260);
const cluster = [finite.subarray(260, 264), unknown];
const original = new Blob([
  ...segment,
  info,
  tracks,
  ...cluster,
  finite.subarray(272, 564),
]);

test("Live WebM block counting survives every byte boundary and matches one-pass parsing", async () => {
  const monitor = new WebmMonitor();
  const complete = new WebmMonitor();
  await complete.append(original);
  assert.equal(complete.completeBytes, original.size);
  assert.ok(complete.video.count > 1);
  assert.equal(complete.audio.count, 0);
  assert.ok(complete.video.last > complete.video.first);
  for (let i = 0; i < original.size; i++) {
    await monitor.append(original.slice(i, i + 1));
    assert.ok(monitor.completeBytes <= i + 1);
    if (monitor.completeBytes) {
      const valid = new WebmMonitor();
      await valid.append(original.slice(0, monitor.completeBytes));
      assert.deepEqual(valid.video, monitor.video);
      assert.equal(valid.incomplete, false);
    }
  }
  assert.equal(monitor.incomplete, false);
  assert.equal(monitor.completeBytes, original.size);
  assert.deepEqual(monitor.video, complete.video);
});

test("Trimming live audio never cuts a group or counts an incomplete packet", async () => {
  const audio = element(0x1654ae6b, element(0xae, hex("d78103838102")));
  const scale = element(0x1549a966, hex("2ad7b18307a120"));
  const first = new Blob([
    ...segment,
    scale,
    audio,
    ...cluster,
    hex("e78114a38583fff68001"),
  ]);
  const group = new Blob([
    element(0xa0, [
      element(0xa1, [hex("83001e00"), new Uint8Array(2 ** 20)]),
      hex("fb81ff"),
    ]),
  ]);
  const monitor = new WebmMonitor();
  await monitor.append(first);
  assert.equal(monitor.completeBytes, first.size);
  assert.equal(monitor.audio.first, 5);
  await monitor.append(group.slice(0, -1));
  assert.equal(monitor.completeBytes, first.size);
  assert.equal(monitor.audio.count, 1);
  assert.equal(monitor.incomplete, true);
  await monitor.append(group.slice(-1));
  assert.equal(monitor.completeBytes, first.size + group.size);
  assert.deepEqual(monitor.audio, { first: 5, last: 25, maxGap: 20, count: 2 });
  assert.equal(monitor.video.count, 0);
});

test("Invalid, indexed, finite and laced inputs are never declared safe to trim", async () => {
  for (const b of [
    new Blob([finite]),
    new Blob([hex("00")]),
    new Blob([...segment, hex("114d9b7480")]),
    new Blob([
      ...segment,
      info,
      tracks,
      ...cluster,
      hex("e78100a3858100008601"),
    ]),
    new Blob([
      ...segment,
      info,
      tracks,
      ...cluster,
      hex("e78100a3858200008001"),
    ]),
  ]) {
    const monitor = new WebmMonitor();
    await assert.rejects(monitor.append(b), /Unsupported streaming WebM/);
    assert.equal(monitor.completeBytes, 0);
  }
});
