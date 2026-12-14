import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WebmMonitor } from "../src/webmMonitor.ts";
import { CaptureQuality } from "../src/captureQuality.ts";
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

test("Sustained encoder pressure reduces rate only when delivered frames outrun saved packets", async () => {
  // Repeat the three real VP8 blocks at 8 fps for six seconds.
  const stream = new Blob([
    ...segment,
    info,
    tracks,
    ...Array.from({ length: 16 }, (_, i) => [
      ...cluster,
      element(0xe7, Uint8Array.of((i * 375) >> 8, (i * 375) & 255)),
      finite.subarray(275, 564),
    ]).flat(),
  ]);
  for (const delivered of [48, 180]) {
    const track = {
      stats: { deliveredFrames: 0 },
      getSettings: () => ({ frameRate: 30 }),
    };
    const rates = [];
    const health = new CaptureQuality(
      {
        getVideoTracks: () => [track],
        getAudioTracks: () => [],
      },
      "video/webm;codecs=vp8,opus",
      30,
      async (rate) => {
        rates.push(rate);
        return rate;
      },
    );
    health.resume(0);
    track.stats.deliveredFrames = delivered;
    await health.saved(stream, 6);
    health.pause();
    assert.deepEqual(rates, delivered === 48 ? [] : [24]);
    assert.match(health.status(), /8\.0 fps saved/);
    if (delivered === 180) {
      assert.match(health.warning(6), /24 fps/);
      assert.match(
        health.warning(6, true),
        /Fewer frames were saved than supplied/,
      );
    } else {
      // Paused camera frames should never be counted as encoder losses.
      track.stats.deliveredFrames = 5000;
      health.resume(6);
      health.pause();
      assert.doesNotMatch(health.warning(6, true), /saved than supplied/);
    }
  }
});

test("An unsupported container disables the counter without discarding the recording", async () => {
  const stream = {
    getVideoTracks: () => [{ getSettings: () => ({}) }],
    getAudioTracks: () => [],
  };
  const health = new CaptureQuality(stream, "video/webm", 30);
  await health.saved(new Blob([finite]), 1);
  assert.match(health.status(), /Frame count unavailable/);
  assert.equal(health.warning(1, true), "");
});

test("Firefox's empty index and zero duration allow live counts without authorising recovery edits", async () => {
  const recording = new Blob([
    ...segment,
    hex("114d9b740100000000000000"),
    element(0x1549a966, [hex("2ad7b1830f4240"), hex("4489880000000000000000")]),
    tracks,
    ...cluster,
    finite.subarray(272, 564),
  ]);
  const monitor = new WebmMonitor({ diagnostics: true });
  await monitor.append(recording);
  assert.equal(monitor.video.count, 3);
  await assert.rejects(
    new WebmMonitor().append(recording),
    /Unsupported streaming WebM/,
  );
});

test("Opus timing counts only whole packets and flags cumulative losses even with no large gap", async () => {
  const track = element(
    0x1654ae6b,
    element(0xae, hex("d781038381028686415f4f505553")),
  );
  const start = new Blob([...segment, info, track, ...cluster, hex("e78100")]);
  const packet = (time) =>
    element(0xa3, [
      Uint8Array.of(0x83, time >> 8, time & 255, 0x80),
      hex("f8fffe"), // one 20 ms Opus silence packet
    ]);
  for (const interval of [20, 22, 18]) {
    const health = new CaptureQuality(
      {
        getVideoTracks: () => [],
        getAudioTracks: () => [{}],
      },
      "audio/webm;codecs=opus",
      30,
    );
    const data = new Blob([
      start,
      ...Array.from({ length: 300 }, (_, i) => packet(i * interval)),
    ]);
    await health.saved(data.slice(0, -2), 6);
    assert.equal(health.monitor.audio.count, 299);
    assert.equal(health.monitor.audioClockDeltaMs, 298 * (interval - 20));
    await health.saved(data.slice(-2, -1), 6);
    assert.equal(health.monitor.audio.count, 299);
    await health.saved(data.slice(-1), 6);
    assert.equal(health.monitor.audioClockDeltaMs, 299 * (interval - 20));
    assert.equal(health.monitor.audio.maxGap, interval);
    if (interval === 20) assert.equal(health.warning(6, true), "");
    else assert.match(health.warning(6), /sound and its timestamps/);
    const recovery = new WebmMonitor();
    await recovery.append(data);
    assert.equal(recovery.completeBytes, data.size);
    assert.equal(recovery.audioClockDeltaMs, undefined);
  }
});

test("A 28 fps take requested at 30 warns at completion even without input counters", async () => {
  const health = new CaptureQuality(
    {
      getVideoTracks: () => [{ getSettings: () => ({ frameRate: 30 }) }],
      getAudioTracks: () => [],
    },
    "video/webm",
    30,
  );
  const media = new Blob([
    ...segment,
    info,
    tracks,
    ...Array.from({ length: 56 }, (_, i) => [
      ...cluster,
      element(0xe7, Uint8Array.of((i * 107) >> 8, (i * 107) & 255)),
      finite.subarray(275, 564),
    ]).flat(),
  ]);
  await health.saved(media, 6);
  assert.match(health.warning(6, true), /28\.0 fps on average/);
});

test("Temporary audio clock jumps remain visible alongside frame loss when the endpoint offset cancels", async () => {
  const health = new CaptureQuality(
    {
      getVideoTracks: () => [{ getSettings: () => ({ frameRate: 30 }) }],
      getAudioTracks: () => [{}],
    },
    "video/webm;codecs=vp8,opus",
    30,
  );
  const opus = element(
    0x1654ae6b,
    element(0xae, hex("d781038381028686415f4f505553")),
  );
  // Two seconds of +3 ms and two seconds of -3 ms drift cancel exactly.
  const packets = Array.from({ length: 300 }, (_, i) => {
    const time = i * 20 + Math.max(0, Math.min(i, 200 - i)) * 3;
    return element(0xa3, [
      Uint8Array.of(0x83, time >> 8, time & 255, 0x80),
      hex("f8fffe"),
    ]);
  });
  await health.saved(
    new Blob([...segment, info, opus, ...cluster, hex("e78100"), ...packets]),
    6,
  );
  assert.equal(health.monitor.audioClockDeltaMs, 0);
  assert.equal(health.monitor.peakAudioClockDeltaMs, 300);
  assert.match(health.warning(6, true), /sound and its timestamps/);
  assert.match(health.warning(6, true), /frozen picture/);
});

test("Delayed first audio packet is visible even when every subsequent timestamp agrees", async () => {
  const both = element(0x1654ae6b, [
    tracks.subarray(5),
    element(0xae, hex("d781038381028686415f4f505553")),
  ]);
  for (const delay of [-501, -500, 0, 500, 501, 911]) {
    const quality = new CaptureQuality(
      {
        getVideoTracks: () => [{ getSettings: () => ({ frameRate: 8 }) }],
        getAudioTracks: () => [{}],
      },
      "video/webm;codecs=vp8,opus",
      8,
    );
    // Non-zero cluster clock tests a common shifted time origin as well.
    const packets = Array.from({ length: 300 }, (_, i) => {
      const at = delay + i * 20;
      return element(0xa3, [
        Uint8Array.of(0x83, at >> 8, at & 255, 0x80),
        hex("f8fffe"),
      ]);
    });
    await quality.saved(
      new Blob([
        ...segment,
        info,
        both,
        ...cluster,
        hex("e78203e8"),
        finite.subarray(275, 564),
        ...packets,
      ]),
      7,
    );
    assert.equal(quality.monitor.audioClockDeltaMs, 0);
    assert.equal(
      quality.monitor.audio.first - quality.monitor.video.first,
      delay,
    );
    for (const final of [false, true]) {
      const message = quality.warning(7, final);
      assert.equal(message.includes("sound starts"), delay > 500);
      assert.equal(message.includes("picture starts"), delay < -500);
    }
  }
});
