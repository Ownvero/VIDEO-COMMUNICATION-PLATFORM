import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { withDuration } from "../src/webm.ts";

const finite = readFileSync(new URL("./server-colours.webm", import.meta.url));
const hex = (value) => Buffer.from(value, "hex");
const bytes = async (blob) => Buffer.from(await blob.arrayBuffer());
const video = (parts) =>
  new Blob(parts, { type: "video/webm;codecs=vp8,opus" });

// Convert the fixed Chrome fixture to MediaRecorder's streaming layout.
// Omit SeekHead (48..158), Duration (170..177) and Cues (564..end).
// Keep the original Tracks and cluster data, including encoded frames.
const unknown = hex("01ffffffffffffff");
const segment = Buffer.concat([finite.subarray(0, 40), unknown]);
const infoId = finite.subarray(158, 162);
const timestampScale = finite.subarray(163, 170);
const apps = finite.subarray(177, 195);
const tracks = finite.subarray(195, 260);
const cluster = Buffer.concat([
  finite.subarray(260, 264),
  unknown,
  finite.subarray(272, 564),
]);
const suffix = Buffer.concat([tracks, cluster]);
const info = Buffer.concat([timestampScale, apps]);
function live(fields = info, before = Buffer.alloc(0), tail = suffix) {
  assert(fields.length < 127);
  return video([
    segment,
    before,
    infoId,
    Buffer.from([128 + fields.length]),
    fields,
    tail,
  ]);
}

test("live WebM receives one Float64 Duration without touching tracks or media", async () => {
  const original = live();
  const fixed = await withDuration(original, 0.3125);
  assert.equal(fixed.size, original.size + 11);
  assert.equal(fixed.type, original.type);
  const data = await bytes(fixed);
  const durationAt = 53 + info.length;
  assert.deepEqual(data.subarray(0, 52), Buffer.concat([segment, infoId]));
  assert.equal(data[52], 128 + info.length + 11);
  assert.deepEqual(data.subarray(53, durationAt), info);
  assert.deepEqual(data.subarray(durationAt, durationAt + 3), hex("448988"));
  assert.equal(data.readDoubleBE(durationAt + 3), 312.5);
  assert.deepEqual(data.subarray(durationAt + 11), suffix);
  assert.equal(await withDuration(fixed, 20), fixed);
  assert.equal((await bytes(original))[52], 128 + info.length);
});

test("audio MIME, default scale, explicit half-millisecond ticks and long recordings", async () => {
  for (const [fields, ticks] of [
    [apps, 7200500],
    [Buffer.concat([hex("2ad7b18307a120"), apps]), 14401000],
  ]) {
    const audio = new Blob([live(fields)], { type: "audio/webm;codecs=opus" });
    const fixed = await withDuration(audio, 7200.5);
    const data = await bytes(fixed);
    assert.equal(fixed.type, audio.type);
    assert.deepEqual(data.subarray(53, 53 + fields.length), fields);
    assert.equal(data.readDoubleBE(56 + fields.length), ticks);
  }
});

test("an Info size of 127 is encoded in two bytes to avoid the reserved unknown marker", async () => {
  const fields = Buffer.concat([info, hex("ecd9"), Buffer.alloc(89)]);
  const original = live(fields);
  const fixed = await withDuration(original, 1);
  const data = await bytes(fixed);
  assert.equal(fixed.size, original.size + 12);
  assert.equal(data.readUInt16BE(52), 0x407f);
  assert.deepEqual(data.subarray(54 + 127), suffix);
});

test("invalid, indexed, checksummed and already finite files remain identical", async () => {
  const blob = live();
  const broken = await bytes(blob);
  broken[25] = 0;
  const cases = [
    video([finite]),
    video([broken]),
    video([new Uint8Array(64)]),
    new Blob([blob], { type: "video/mp4" }),
    live(info, hex("114d9b7480")), // SeekHead
    live(info, hex("1c53bb6b80")), // Cues
    live(info, hex("bf8400000000")), // segment CRC
    live(Buffer.concat([info, hex("bf8400000000")])),
    live(Buffer.concat([info, hex("4489843f800000")])),
    live(Buffer.concat([timestampScale, info])),
    live(Buffer.concat([hex("2ad7b18100"), apps])),
    live(Buffer.concat([info, hex("4d80fe")])),
    live(info, undefined, cluster),
    live(info, undefined, tracks),
    live(info, undefined, Buffer.concat([tracks, finite.subarray(260)])), // trailing Cues
    live(info, undefined, Buffer.concat([hex("1654ae6b82bf80"), cluster])),
    live(
      info,
      undefined,
      Buffer.concat([tracks, hex("1f43b675ffe78100a7880102030405060708")]),
    ),
    live(info, undefined, Buffer.concat([tracks, hex("1f43b675ffe7ff")])),
  ];
  for (const item of cases) assert.equal(await withDuration(item, 1), item);
  for (const invalid of [0, -1, NaN, Infinity, Number.MAX_VALUE])
    assert.equal(await withDuration(blob, invalid), blob);
  for (let length = 0; length < 270; length++) {
    const truncated = blob.slice(0, length, blob.type);
    assert.equal(await withDuration(truncated, 1), truncated);
  }
});

test("only 32 KiB read even with many clusters", async () => {
  const recording = video([live(), ...Array(1000).fill(cluster)]);
  const reads = [];
  const slice = recording.slice.bind(recording);
  recording.arrayBuffer = async () => assert.fail("Read the entire recording");
  recording.slice = (...args) => {
    const part = slice(...args);
    const read = part.arrayBuffer.bind(part);
    part.arrayBuffer = async () => {
      reads.push(part.size);
      return read();
    };
    return part;
  };
  const fixed = await withDuration(recording, 312);
  assert.deepEqual(reads, [32 * 1024]);
  assert.equal(fixed.size, recording.size + 11);
  assert.deepEqual(await bytes(fixed.slice(-cluster.length)), cluster);
});
