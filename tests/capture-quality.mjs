import { test } from "node:test";
import assert from "node:assert/strict";
import {
  automaticFormats,
  videoProfile,
  suggestProfile,
  reducedRate,
  limitRate,
  vp9,
} from "../src/captureQuality.ts";
import { comparePulses } from "../scripts/capture-pulses.mjs";
const vp8 = "video/webm;codecs=vp8,opus";
test("Automatic recording honours smooth, power-efficient hints and falls back to supported WebM", async () => {
  const profile = videoProfile({}, 720, 30);
  const supportsAll = () => true;
  assert.equal((await automaticFormats(profile, supportsAll))[0], vp9);
  assert.equal(
    (
      await automaticFormats(profile, supportsAll, async ({ video, type }) => {
        if (type === "record") throw Error("No record probe");
        return {
          supported: true,
          smooth: true,
          powerEfficient: video.contentType === "video/VP8",
        };
      })
    )[0],
    vp8,
  );
  assert.equal(
    (
      await automaticFormats(profile, supportsAll, async () => {
        throw Error("No probe");
      })
    )[0],
    vp9,
  );
  assert.deepEqual(await automaticFormats(profile, (m) => m === "video/mp4"), [
    "video/mp4",
  ]);
  assert.deepEqual(await automaticFormats(profile, (m) => m !== vp9), [
    vp8,
    "video/webm",
    "video/mp4",
  ]);
});
test("Bitrate follows the actual camera and scales from 720p30 to UHD60", () => {
  assert.equal(videoProfile({}, 2160, 60).width, 3840);
  assert.equal(videoProfile({}, 2160, 60).bitrate, 35200000);
  assert.equal(videoProfile({}, 720, 30).bitrate, 4500000);
  assert.deepEqual(
    videoProfile({ width: 640, height: 480, frameRate: 20 }, 2160, 60),
    { width: 640, height: 480, framerate: 20, bitrate: 1800000 },
  );
});
test("Rate changes retain capture source constraints and reject ignored limits", async () => {
  assert.deepEqual([60, 30, 24, 15].map(reducedRate), [30, 24, 15, undefined]);
  const before = { height: { max: 1080 }, deviceId: { exact: "camera" } };
  const track = {
    getConstraints: () => before,
    applyConstraints: async (value) => {
      assert.deepEqual(value, { ...before, frameRate: { ideal: 30, max: 30 } });
    },
    getSettings: () => ({ frameRate: 30 }),
  };
  assert.equal(await limitRate(track, 30), 30);
  await assert.rejects(
    limitRate({ ...track, getSettings: () => ({ frameRate: 60 }) }, 30),
    /ignored/,
  );
});
test("Decoded pulse comparison reports unmatched events, drift and signed offsets", () => {
  assert.deepEqual(
    comparePulses([0, 1.01, 2.015, 3.02, 4.1], [1.03, 3.01, 4.1, 4.3], 4.8),
    {
      periods: 4,
      paired: 3,
      unmatchedFlashes: 1,
      unmatchedTones: 1,
      missingFlash: 0,
      missingTone: 0,
      firstAudioMinusVideoMs: 20,
      lastAudioMinusVideoMs: 0,
      changeMs: -20,
      p95AbsoluteMs: 20,
      maxAbsoluteMs: 20,
    },
  );
});

test("Calibration suggests a lower pixel budget only when one is available", () => {
  assert.deepEqual(suggestProfile(2160, 60, 45), { height: 2160, fps: 30 });
  assert.deepEqual(suggestProfile(2160, 60, 10), { height: 1080, fps: 30 });
  assert.deepEqual(suggestProfile(1080, 30, 17), { height: 720, fps: 30 });
  assert.deepEqual(suggestProfile(720, 30, 12), { height: 720, fps: 24 });
  assert.equal(suggestProfile(720, 24, 10), undefined);
});
