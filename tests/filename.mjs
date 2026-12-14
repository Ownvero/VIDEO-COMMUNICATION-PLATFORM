import { test } from "node:test";
import assert from "node:assert/strict";
import { safeFileName } from "../src/filename.ts";

test("download names drop spaces and controls Chromium rejects but keep scripts and extensions", () => {
  assert.equal(safeFileName("Camera 12:41 AM.webm"), "Camera 12-41 AM.webm");
  assert.equal(safeFileName("a​⁦b\u0007.mp4"), "ab.mp4");
  assert.equal(safeFileName("Résumé 東京 / review?.srt"), "Résumé 東京 - review-.srt");
  assert.equal(safeFileName(".webm"), "Ownvero export.webm");
  assert.equal(safeFileName("  ..hidden. .png"), "hidden.png");
  assert.equal(safeFileName(""), "Ownvero export");
  assert.equal(safeFileName("Notes"), "Notes");
});
