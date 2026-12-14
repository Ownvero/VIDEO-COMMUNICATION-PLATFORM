import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { GIFEncoder, applyPalette, quantize } from "../src/gif.ts";

test("GIF writer preserves flat colour, validates dimensions and finalizes once", () => {
  const gif = GIFEncoder();
  assert.throws(() => gif.bytes());
  assert.throws(() => gif.finish());
  const rgba = Uint8ClampedArray.from([255, 124, 38, 255]);
  const palette = quantize(rgba, 128),
    pixels = applyPalette(rgba, palette);
  assert.equal(palette.colors[pixels[0] * 3 + 1], 124);
  assert.throws(() => gif.writeFrame(pixels, 2, 1, { palette, delay: 100 }));
  gif.writeFrame(pixels, 1, 1, { palette, delay: 100 });
  gif.finish();
  const data = gif.bytes();
  assert.equal(Buffer.from(data.subarray(0, 6)).toString(), "GIF89a");
  assert.equal(data.at(-1), 59);
  gif.finish();
  assert.deepEqual(gif.bytes(), data);
});

test("128-colour frames keep dark and mid-blue controls distinct", () => {
  const data = Uint8ClampedArray.from([0, 0, 14, 255, 0, 0, 115, 255]);
  const indices = applyPalette(data, quantize(data, 128));
  assert.notEqual(indices[0], indices[1]);
});

// High entropy traverses each LZW code width and forces repeated clear codes.
if (process.env.TEST_GIF_BROWSER)
  test("Chromium decodes every quantized pixel and timing across GIF dictionary resets", async (t) => {
    const { chromium } = await import("playwright");
    const server = createServer((req, res) => res.end("GIF test")).listen(
      0,
      "127.0.0.1",
    );
    t.after(() => server.close());
    await once(server, "listening");
    const browser = await chromium.launch({ executablePath: process.env.OWNVERO_CHROMIUM || undefined });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto("http://127.0.0.1:" + server.address().port);
    const gif = GIFEncoder();
    let seed = 1;
    const expected = [];
    for (const size of [128, 256]) {
      const rgba = new Uint8ClampedArray(256 * 128 * 4);
      for (let i = 0; i < rgba.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        rgba[i] = i % 4 === 3 ? 255 : seed >>> 24;
      }
      const palette = quantize(rgba, size),
        indices = applyPalette(rgba, palette);
      gif.writeFrame(indices, 256, 128, { palette, delay: 100 });
      const output = Buffer.alloc(rgba.length, 255);
      indices.forEach((code, i) =>
        output.set(palette.colors.subarray(code * 3, code * 3 + 3), i * 4),
      );
      expected.push(output.toString("base64"));
    }
    gif.finish();
    const decoded = await page.evaluate(async (base64) => {
      const data = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const decoder = new ImageDecoder({ type: "image/gif", data });
      await decoder.tracks.ready;
      const result = [];
      for (let i = 0; i < decoder.tracks.selectedTrack.frameCount; i++) {
        const { image } = await decoder.decode({ frameIndex: i });
        const canvas = new OffscreenCanvas(
          image.displayWidth,
          image.displayHeight,
        );
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let str = "";
        for (const b of rgba) str += String.fromCharCode(b);
        result.push([btoa(str), image.duration]);
        image.close();
      }
      decoder.close();
      return result;
    }, Buffer.from(gif.bytes()).toString("base64"));
    assert.equal(decoded.length, 2);
    decoded.forEach(([pixels, delay], i) => {
      assert.ok(pixels === expected[i]);
      assert.equal(delay, 100000);
    });
  });
