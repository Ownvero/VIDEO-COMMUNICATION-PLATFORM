import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { alphaCapture, packetCounts } from "../src/demux.ts";
import { opaquePreview, previewMedia } from "../src/previewMedia.ts";

test("VP8 preview repacks every colour and Opus packet at its original timestamp", async () => {
  const file = await readFile("public/walkthrough.webm");
  const blob = new Blob([file], { type: "video/webm" });
  const info = await alphaCapture(blob);
  assert.equal(info.width, 1360);
  assert.equal(info.height, 820);
  const result = await opaquePreview(blob, info);
  const copy = Buffer.from(await result.arrayBuffer());
  assert.equal(await alphaCapture(result), undefined);
  const source = await packetCounts(blob),
    view = await packetCounts(result);
  for (const key of ["video", "audio"]) {
    const a = source[key],
      b = view[key];
    assert.equal(a.count, b.count);
    assert.equal(a.codec, b.codec);
    assert.ok(a.count > 0);
    for (let i = 0; i < a.count; i++) {
      assert.equal(a.times[i], b.times[i]);
      assert.equal(a.keys[i], b.keys[i]);
      assert.deepEqual(
        file.subarray(a.offsets[i], a.offsets[i] + a.sizes[i]),
        copy.subarray(b.offsets[i], b.offsets[i] + b.sizes[i]),
      );
    }
  }
});

test("ordinary media passes through unchanged without whole-file buffering", async () => {
  const file = await readFile("tests/native-fixture.mp4");
  const mp4 = new Blob([file], { type: "video/mp4" });
  assert.equal(await previewMedia(mp4), mp4);
  assert.equal(await alphaCapture(mp4), undefined);
  const blob = new Blob([await readFile("tests/server-colours.webm")], {
    type: "video/webm",
  });
  assert.equal(await previewMedia(blob), blob);
  assert.equal(await alphaCapture(blob), undefined);
});
