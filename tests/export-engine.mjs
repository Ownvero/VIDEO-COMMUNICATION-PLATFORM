import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ratio, resample, inputSpan, taps } from "../src/resample.ts";
import {
  matroskaAudio,
  mp4Audio,
  audioIndex,
  opusSamples,
} from "../src/demux.ts";
import { MovieWriter } from "../src/movie.ts";
import { WebmWriter } from "../src/matroska.ts";

const ffmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const skip = ffmpeg ? false : "FFmpeg is not installed";

test("windowed resampling equals one pass and keeps a tone's frequency and level", () => {
  const r = ratio(44100, 48000);
  const input = Float32Array.from(
    { length: 44100 },
    (_, i) => 0.5 * Math.sin((2 * Math.PI * 1000 * i) / 44100),
  );
  const whole = resample(r, input, 0, 0, 48000);
  const blocks = new Float32Array(48000);
  for (let start = 0; start < 48000; start += 4801) {
    const count = Math.min(4801, 48000 - start);
    const { first, last } = inputSpan(r, start, count);
    const lo = Math.max(0, first);
    const slice = input.slice(lo, Math.min(input.length, last));
    blocks.set(resample(r, slice, lo, start, count), start);
  }
  assert.deepEqual(blocks, whole);
  // Away from the edges the output is a 1 kHz sine at 48 kHz.
  let error = 0;
  for (let i = 2000; i < 46000; i++)
    error = Math.max(
      error,
      Math.abs(whole[i] - 0.5 * Math.sin((2 * Math.PI * 1000 * i) / 48000)),
    );
  assert.ok(error < 0.002, "max error " + error);
  assert.ok(taps >= 16);
  const same = ratio(48000, 48000);
  assert.deepEqual(resample(same, input, 0, 10, 3), input.subarray(10, 13));
});

function fixtures(dir) {
  const run = (...args) =>
    execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  const tone = [
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=3:sample_rate=48000",
  ];
  const picture = [
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=160x90:rate=30:duration=3",
  ];
  run(
    ...tone,
    ...picture,
    "-ac",
    "2",
    "-c:a",
    "libopus",
    "-c:v",
    "libvpx-vp9",
    "-deadline",
    "realtime",
    "-g",
    "30",
    join(dir, "a.webm"),
  );
  run(
    ...tone,
    ...picture,
    "-ac",
    "2",
    "-c:a",
    "libopus",
    "-c:v",
    "libx264",
    "-profile:v",
    "baseline",
    "-pix_fmt",
    "yuv420p",
    "-g",
    "30",
    join(dir, "b.mp4"),
  );
  run(
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=3:sample_rate=44100",
    "-ac",
    "2",
    "-c:a",
    "aac",
    join(dir, "c.mp4"),
  );
}
function probePackets(file, stream) {
  return JSON.parse(
    execFileSync("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      stream,
      "-show_packets",
      "-show_entries",
      "packet=pts_time,size,flags",
      "-of",
      "json",
      file,
    ]),
  ).packets;
}
const decodeErrors = (file) =>
  spawnSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    file,
    "-f",
    "null",
    "-",
  ]).stderr.toString();

test(
  "packet indexes match FFmpeg for WebM, MP4/Opus and MP4/AAC",
  { skip },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "ownvero-demux-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    fixtures(dir);
    for (const [name, stream, read] of [
      ["a.webm", "a", (b) => matroskaAudio(b)],
      ["a.webm", "v", (b) => matroskaAudio(b, 1)],
      ["b.mp4", "a", (b) => mp4Audio(b)],
      ["b.mp4", "v", (b) => mp4Audio(b, "vide")],
      ["c.mp4", "a", (b) => audioIndex(b, "")],
    ]) {
      const file = join(dir, name);
      const index = await read(new Blob([readFileSync(file)]));
      const packets = probePackets(file, stream);
      assert.equal(index.count, packets.length, name + " " + stream);
      packets.forEach((p, i) => {
        assert.equal(index.sizes[i], Number(p.size));
        assert.equal(
          !!index.keys[i],
          p.flags.startsWith("K"),
          name + " key " + i,
        );
        // FFmpeg presents Matroska Opus with the codec delay subtracted.
        const shift =
          name.endsWith("webm") && stream === "a" ? index.skip / 48000 : 0;
        assert.ok(
          Math.abs(index.times[i] - shift - Number(p.pts_time)) < 0.0011,
        );
      });
    }
    const opus = await matroskaAudio(
      new Blob([readFileSync(join(dir, "a.webm"))]),
    );
    assert.equal(opus.codec, "opus");
    assert.equal(opus.sampleRate, 48000);
    const avc = await mp4Audio(
      new Blob([readFileSync(join(dir, "b.mp4"))]),
      "vide",
    );
    assert.match(avc.codec, /^avc1\.42/);
    assert.equal(avc.description[0], 1);
  },
);

test(
  "real packets remuxed by both writers decode in FFmpeg with exact counts and timing",
  { skip },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "ownvero-mux-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    fixtures(dir);
    const read = (file) => new Blob([readFileSync(join(dir, file))]);
    const slice = async (blob, index, i) =>
      new Uint8Array(
        await blob
          .slice(index.offsets[i], index.offsets[i] + index.sizes[i])
          .arrayBuffer(),
      );
    const head = (priming) => {
      const h = new Uint8Array(19);
      h.set(new TextEncoder().encode("OpusHead"));
      h[8] = 1;
      h[9] = 2;
      new DataView(h.buffer).setUint16(10, priming, true);
      new DataView(h.buffer).setUint32(12, 48000, true);
      return h;
    };
    // WebM: VP9 + Opus.
    const webm = read("a.webm");
    const v = await matroskaAudio(webm, 1),
      a = await matroskaAudio(webm);
    const parts = [];
    const w = new WebmWriter(
      {
        width: 160,
        height: 90,
        codec: "V_VP9",
        sound: { head: head(a.skip), channels: 2, priming: a.skip },
      },
      (b) => parts.push(b),
    );
    const order = [
      ...Array.from({ length: v.count }, (_, i) => ({
        t: v.times[i],
        i,
        video: true,
      })),
      ...Array.from({ length: a.count }, (_, i) => ({
        t: a.times[i],
        i,
        video: false,
      })),
    ].sort((x, y) => x.t - y.t);
    for (const k of order)
      if (k.video)
        w.video(
          await slice(webm, v, k.i),
          Math.round(v.times[k.i] * 1e6),
          !!v.keys[k.i],
        );
      else w.audio(await slice(webm, a, k.i), Math.round(a.times[k.i] * 1e6));
    const { head: before, tail } = w.finish(3000);
    const outWebm = join(dir, "out.webm");
    writeFileSync(outWebm, Buffer.concat([before, ...parts, tail]));
    assert.equal(decodeErrors(outWebm), "");
    assert.equal(probePackets(outWebm, "v").length, v.count);
    assert.equal(probePackets(outWebm, "a").length, a.count);
    const again = await matroskaAudio(new Blob([readFileSync(outWebm)]), 1);
    assert.deepEqual(
      [...again.keys.subarray(0, again.count)],
      [...v.keys.subarray(0, v.count)],
    );
    const duration = JSON.parse(
      execFileSync("ffprobe", [
        "-v",
        "error",
        "-show_format",
        "-of",
        "json",
        outWebm,
      ]),
    ).format.duration;
    assert.equal(Number(duration), 3);

    // MP4: baseline H.264 + Opus, at 30 fps and a 48 kHz timescale.
    const mp4 = read("b.mp4");
    const mv = await mp4Audio(mp4, "vide"),
      ma = await mp4Audio(mp4);
    const out = [];
    const m = new MovieWriter(
      {
        width: 160,
        height: 90,
        avc: mv.description,
        fps: 30,
        rate: 48000,
        sound: { codec: "opus", config: head(312), channels: 2, priming: 312 },
      },
      (b) => out.push(b),
    );
    for (let i = 0, j = 0; i < mv.count || j < ma.count;) {
      if (i < mv.count && (j >= ma.count || mv.times[i] <= ma.times[j])) {
        m.video(await slice(mp4, mv, i), !!mv.keys[i]);
        i++;
      } else {
        m.audio(await slice(mp4, ma, j), 960);
        j++;
      }
    }
    const outMp4 = join(dir, "out.mp4");
    writeFileSync(outMp4, Buffer.concat([m.header(3 * 48000), ...out]));
    assert.equal(decodeErrors(outMp4), "");
    const frames = probePackets(outMp4, "v");
    assert.equal(frames.length, 90);
    assert.ok(Math.abs(Number(frames[89].pts_time) - 89 / 30) < 1e-6);
    const again4 = await mp4Audio(new Blob([readFileSync(outMp4)]));
    assert.equal(again4.count, ma.count);
    assert.equal(again4.codec, "opus");
  },
);

test("movies beyond 4 GiB switch to 64-bit chunk offsets and a large mdat header", () => {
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
  const packet = new Uint8Array(64 * 1024 * 1024);
  const m = new MovieWriter(
    { width: 64, height: 64, avc, fps: 1, rate: 48000 },
    () => {},
  );
  for (let i = 0; i < 65; i++) m.video(packet, i === 0);
  assert.ok(m.size > 2 ** 32);
  const head = Buffer.from(m.header(65 * 48000));
  assert.ok(head.includes(Buffer.from("co64")));
  assert.ok(!head.includes(Buffer.from("stco")));
  const mdat = head.indexOf(Buffer.from("mdat"));
  assert.equal(head.readUInt32BE(mdat - 4), 1);
  assert.equal(Number(head.readBigUInt64BE(mdat + 4)), m.size + 16);
  assert.equal(mdat + 12, head.length);
  // The last chunk offset points at the final packet after the header.
  const co64 = head.indexOf(Buffer.from("co64"));
  const count = head.readUInt32BE(co64 + 8);
  assert.equal(count, 65);
  assert.equal(
    Number(head.readBigUInt64BE(co64 + 12 + 64 * 8)),
    head.length + 64 * packet.length,
  );
});

test("writers reject a stream that does not start with a keyframe or mismatches its timing", () => {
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
  const m = new MovieWriter(
    { width: 64, height: 64, avc, fps: 30, rate: 48000 },
    () => {},
  );
  assert.throws(() => m.video(Uint8Array.of(1), false), /keyframe/);
  const ok = new MovieWriter(
    { width: 64, height: 64, avc, fps: 30, rate: 48000 },
    () => {},
  );
  ok.video(Uint8Array.of(1), true);
  assert.throws(() => ok.header(48000), /frame count/);
  assert.throws(
    () =>
      new MovieWriter(
        {
          width: 64,
          height: 64,
          avc,
          fps: 30,
          rate: 44100,
          sound: {
            codec: "opus",
            config: new Uint8Array(19),
            channels: 2,
            priming: 0,
          },
        },
        () => {},
      ),
    /Opus/,
  );
  const w = new WebmWriter({ width: 64, height: 64, codec: "V_VP9" }, () => {});
  assert.throws(() => w.video(Uint8Array.of(1), 0, false), /keyframe/);
  assert.throws(() => w.audio(Uint8Array.of(1), 0), /audio/);
});

test("opusSamples decodes RFC 6716 frame sizes and frame counts deterministically", () => {
  // Config 12 (hybrid 10 ms = 480), code 0 (1 frame) -> 480
  assert.equal(opusSamples(Uint8Array.of((12 << 3) | 0)), 480);
  // Config 16 (CELT 2.5 ms = 120), code 1 (2 frames) -> 240
  assert.equal(opusSamples(Uint8Array.of((16 << 3) | 1)), 240);
  // Config 31 (CELT 20 ms = 960), code 0 (1 frame) -> 960
  assert.equal(opusSamples(Uint8Array.of((31 << 3) | 0)), 960);
  // Config 3 (SILK 60 ms = 2880), code 3 (3 frames in byte 1) -> 8640
  assert.equal(opusSamples(Uint8Array.of((3 << 3) | 3, 3)), 8640);
  assert.equal(opusSamples(new Uint8Array(0)), undefined);
});

test(
  "MP4 empty edit lists and B-frame composition offsets match FFprobe start times",
  { skip },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "ownvero-elst-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const ff = (...args) =>
      execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
    const base = join(dir, "base.mp4");
    const offsetFile = join(dir, "offset.mp4");
    ff(
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=160x90:r=30:d=2",
      "-f",
      "lavfi",
      "-i",
      "sine=f=440:r=48000:d=2",
      "-c:v",
      "libx264",
      "-profile:v",
      "main",
      "-bf",
      "2",
      "-preset",
      "ultrafast",
      "-c:a",
      "libopus",
      base,
    );
    ff(
      "-itsoffset",
      "0.033333",
      "-i",
      base,
      "-i",
      base,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c",
      "copy",
      offsetFile,
    );
    const blob = new Blob([readFileSync(offsetFile)]);
    const v = await mp4Audio(blob, "vide");
    const a = await mp4Audio(blob, "soun");
    const vPackets = probePackets(offsetFile, "v");
    assert.equal(v.count, vPackets.length);
    const minV = Math.min(...v.times.subarray(0, v.count));
    const probeMinV = Math.min(...vPackets.map((p) => Number(p.pts_time)));
    assert.ok(
      Math.abs(minV - probeMinV) < 0.002,
      `video start ${minV} vs ffprobe ${probeMinV}`,
    );
    assert.ok(minV >= 0.03, `expected ~33 ms empty edit delay, got ${minV}`);
    assert.ok(a.times[0] <= 0.001, `expected audio at 0, got ${a.times[0]}`);
  },
);

test("a stalled WebCodecs queue times out and a closed decoder releases waiters", async (t) => {
  const { drainDecodeQueue } = await import("../src/pcm.ts");
  const queue = { decodeQueueSize: 3, state: "configured" };
  let now = 0;
  t.mock.method(performance, "now", () => (now += 15001));
  await assert.rejects(drainDecodeQueue(queue, 2), /Decoding stalled/);
  queue.state = "closed";
  await drainDecodeQueue(queue, 0);
  queue.state = "configured";
  queue.decodeQueueSize = 2;
  await drainDecodeQueue(queue, 2);
});

test("packet reads reuse a bounded window and release it on close", async () => {
  const { BlobReader } = await import("../src/demux.ts");
  const slices = [];
  class TracedBlob extends Blob {
    slice(start, end) {
      slices.push([start, end]);
      return super.slice(start, end);
    }
  }
  const packet = new BlobReader(new TracedBlob([new Uint8Array(8192)]), 1024);
  await packet.bytes(0, 256);
  await packet.bytes(256, 512);
  await packet.bytes(768, 512);
  await packet.bytes(2048, 1536);
  await assert.rejects(packet.bytes(8192, 1), RangeError);
  packet.release();
  await packet.bytes(2048, 256);
  assert.deepEqual(slices, [
    [0, 1024],
    [768, 1792],
    [2048, 3584],
    [2048, 3072],
  ]);
});
