import test from "node:test";
import assert from "node:assert/strict";
import { movie } from "../src/movie.ts";

// Deliberately small, identifiable test packets. These tests inspect the
// container independently from codec and playback tests in the browser.
const avc = Uint8Array.of(
  1,
  66,
  0,
  40,
  255,
  225,
  0,
  2,
  103,
  1,
  1,
  0,
  2,
  104,
  2,
);
const video = [101, 65, 101].map((nal, i) => Uint8Array.of(0, 0, 0, 2, nal, i));
const audio = Array.from({ length: 5 }, (_, i) => Uint8Array.of(90, i));
const source = {
  width: 640,
  height: 360,
  avc,
  video,
  keys: [1, 3],
  ticks: 3001,
  aac: Uint8Array.of(0x12, 0x10),
  audio,
  priming: 1024,
};
function children(body, offset = 0) {
  const boxes = [];
  while (offset < body.length) {
    const size = body.readUInt32BE(offset);
    assert.ok(size >= 8 && offset + size <= body.length);
    boxes.push({
      type: body.toString("ascii", offset + 4, offset + 8),
      body: body.subarray(offset + 8, offset + size),
    });
    offset += size;
  }
  assert.equal(offset, body.length);
  return boxes;
}
function child(body, path) {
  for (const type of path.split(".")) {
    const box = children(body).find((b) => b.type === type);
    assert.ok(box, "missing " + type);
    body = box.body;
  }
  return body;
}
function table(track, name) {
  const data = child(track, "mdia.minf.stbl." + name);
  assert.equal(data.readUInt32BE(), 0);
  return Array.from({ length: data.length / 4 - 1 }, (_, i) =>
    data.readUInt32BE(4 * i + 4),
  );
}
async function inspect(input) {
  const blob = movie(input);
  assert.equal(blob.type, "video/mp4");
  const bytes = Buffer.from(await blob.arrayBuffer());
  const parts = children(bytes);
  assert.deepEqual(
    parts.map((p) => p.type),
    ["ftyp", "moov", "mdat"],
  );
  const moov = parts[1].body;
  const mvhd = child(moov, "mvhd");
  assert.equal(mvhd.readUInt32BE(12), 44100);
  assert.equal(mvhd.readUInt32BE(16), input.ticks);
  const tracks = children(moov)
    .filter((b) => b.type === "trak")
    .map((b) => b.body);
  const offset = bytes.length - parts[2].body.length;
  return { bytes, tracks, offset };
}
test("fast-start MP4 keeps exact timing, keys, codec setup and interleaved sample addresses", async () => {
  const {
    bytes,
    tracks: [v, a],
    offset,
  } = await inspect(source);
  assert.deepEqual(table(v, "stts"), [2, 2, 1470, 1, 61]);
  assert.deepEqual(table(v, "stss"), [2, 1, 3]);
  assert.deepEqual(table(a, "stts"), [1, 5, 1024]);
  assert.equal(child(a, "mdia.mdhd").readUInt32BE(16), 5120);
  const roll = child(a, "mdia.minf.stbl.sgpd");
  assert.equal(roll.readUInt32BE(), 1 << 24);
  assert.equal(roll.toString("ascii", 4, 8), "roll");
  assert.equal(roll.readUInt32BE(8), 2);
  assert.equal(roll.readInt16BE(16), -1);
  assert.deepEqual(table(a, "sbgp"), [0x726f6c6c, 1, audio.length, 1]);
  assert.equal(child(a, "tkhd").readUInt32BE(20), 3001);
  assert.equal(
    child(a, "edts.elst").toString("hex"),
    "000000000000000100000bb90000040000010000",
  );
  const visual = child(v, "mdia.minf.stbl.stsd").subarray(8);
  const entry = child(visual, "avc1");
  assert.equal(entry.readUInt16BE(24), 640);
  assert.equal(entry.readUInt16BE(26), 360);
  assert.deepEqual(child(entry.subarray(78), "avcC"), Buffer.from(avc));
  const sound = child(child(a, "mdia.minf.stbl.stsd").subarray(8), "mp4a");
  assert.equal(sound.readUInt32BE(24), 44100 * 65536);
  assert.ok(
    child(sound.subarray(28), "esds").includes(Buffer.from([5, 2, 18, 16])),
  );
  for (const [track, chunks] of [
    [v, video],
    [a, audio],
  ]) {
    assert.deepEqual(table(track, "stsc"), [1, 1, 1, 1]);
    assert.deepEqual(table(track, "stsz"), [
      0,
      chunks.length,
      ...chunks.map((c) => c.length),
    ]);
    const [count, ...offsets] = table(track, "stco");
    assert.equal(count, chunks.length);
    offsets.forEach((n, i) =>
      assert.deepEqual(
        bytes.subarray(n, n + chunks[i].length),
        Buffer.from(chunks[i]),
      ),
    );
  }
  assert.deepEqual(
    bytes.subarray(offset),
    Buffer.concat([
      audio[0],
      video[0],
      audio[1],
      audio[2],
      video[1],
      audio[3],
      video[2],
      audio[4],
    ]),
  );
});
test("silent single-frame movies and short AAC tails do not extend either track", async () => {
  const { tracks } = await inspect({
    width: 320,
    height: 180,
    avc,
    video: [video[0]],
    keys: [1],
    priming: 0,
    ticks: 7,
  });
  assert.equal(tracks.length, 1);
  assert.deepEqual(table(tracks[0], "stts"), [1, 1, 7]);
  const {
    tracks: [v, a],
  } = await inspect({ ...source, audio: audio.slice(0, 3) });
  assert.equal(child(v, "tkhd").readUInt32BE(20), source.ticks);
  assert.equal(child(a, "tkhd").readUInt32BE(20), 2048);
  assert.equal(child(a, "edts.elst").readUInt32BE(8), 2048);
});
test("MP4 rejects overflows, invalid timing, non-baseline configurations and missing media", () => {
  for (const patch of [
    { width: 65536 },
    { height: 0 },
    { ticks: 3001.2 },
    { ticks: 0x100000000 },
    { ticks: 5000 },
    { avc: Uint8Array.of(1, 100, 0, 40, 255, 225, 0) },
    { keys: [0] },
    { keys: [1, 1] },
    { keys: [1, 4] },
    { keys: [1, 3, 2] },
    { priming: -1 },
    { priming: 5120 },
    { aac: undefined },
    { aac: Uint8Array.of(0x11, 0x90) },
    { audio: [] },
    { video: [...video.slice(0, 2), new Uint8Array()] },
  ])
    assert.throws(() => movie({ ...source, ...patch }), /Cannot create MP4/);
});
