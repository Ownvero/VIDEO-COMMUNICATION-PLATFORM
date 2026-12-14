import test from "node:test";
import { assembleTake, interruptedTakes } from "../src/take.ts";
import assert from "node:assert/strict";
import {
  rectangle,
  pixelArea,
  pixelMask,
  full,
  cameraPosition,
} from "../src/captureMarkup.ts";

test("Reverse drags clamp to frame and crops only include fully selected pixels", () => {
  const box = rectangle({ x: 1.4, y: 1.3 }, { x: 0.137, y: 0.185 });
  const result = pixelArea(box, 641, 359);
  assert.equal(result.x, 88);
  assert.equal(result.y, 67);
  assert.ok(result.w % 2 === 0 && result.h % 2 === 0);
  assert.ok(result.x + result.w <= 641 && result.y + result.h <= 359);
  assert.deepEqual(pixelArea(full, 640, 360), { x: 0, y: 0, w: 640, h: 360 });
  assert.throws(
    () => pixelArea({ ...full, h: 0.001 }, 1920, 1080),
    /16 pixels/,
  );
  assert.throws(() => pixelArea({ ...full, y: NaN }, 640, 360));
});
test("Privacy masks round outward and remain anchored to the source when reframed", () => {
  const box = { x: 0.19, y: 0.251, w: 0.15, h: 0.32 };
  const crop = pixelArea({ x: 0.25, y: 0.2, w: 0.5, h: 0.6 }, 1280, 720);
  const mask = pixelMask(box, crop, 1280, 720);
  assert.ok(mask.x < 0);
  assert.ok(mask.x + crop.x <= box.x * 1280 && mask.y + crop.y <= box.y * 720);
  assert.ok(mask.x + crop.x + mask.w >= (box.x + box.w) * 1280);
  assert.ok(mask.y + crop.y + mask.h >= (box.y + box.h) * 720);
});
test("Camera centres translate into Studio mix coordinates without crossing canvas edges", () => {
  for (const [w, h] of [
    [1280, 720],
    [720, 1280],
    [800, 800],
  ]) {
    assert.deepEqual(cameraPosition({ x: 0.5, y: 0.5 }, 20, w, h), {
      x: 50,
      y: 50,
    });
    assert.deepEqual(cameraPosition({ x: 0, y: 1 }, 50, w, h), {
      x: 0,
      y: 100,
    });
  }
});

test("Fragment recovery groups by take ID and preserves only available links and valid markers", () => {
  const take = {
    main: "a",
    tracks: { mic: "b", camera: "c" },
    mix: { mic: 1, system: 0, size: 40, x: 5, y: 95, square: true },
    takeStart: 1,
    markers: [1.5, 8],
  };
  const source = (id) => ({ name: "same title", id, duration: 3 });
  const main = { take, source: source("a") };
  const mic = { take, source: source("b") };
  const legacy = { source: source("d") };
  const orphan = { take: { ...take, main: "missing" }, source: source("c") };
  assert.deepEqual(interruptedTakes([mic, legacy, main, orphan]), [
    [main, mic],
    [legacy],
    [orphan],
  ]);
  const { p, undo } = assembleTake([main.source, mic.source], take);
  assert.deepEqual(p.sources[0].tracks, { mic: "b" });
  assert.deepEqual(p.edit.layout.mix, take.mix);
  assert.equal(p.edit.clips[0].start, 1);
  assert.equal(undo.clips[0].start, 0);
  assert.deepEqual(p.edit.chapters, [{ time: 0.5, title: "Step 1" }]);
  assert.equal(assembleTake([mic.source], take).p.edit.clips[0].start, 0);
  assert.equal(assembleTake([legacy.source]).p.edit.clips[0].start, 0);
});
