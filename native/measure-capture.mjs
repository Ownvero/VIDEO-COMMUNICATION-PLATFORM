// Generate an offline, numbered 16:9 target or measure a real recording of it.
// The decoder samples the counter after compression. Container sample counts
// alone cannot distinguish repeated output frames from distinct source images.
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { comparePulses, pulseFilters } from "../scripts/capture-pulses.mjs";

const [mode, file, duration, rate, height = "720"] = process.argv.slice(2);
const seconds = Number(duration),
  fps = Number(rate),
  size = Number(height);
if (
  !["make", "check"].includes(mode) ||
  !file ||
  !Number.isInteger(seconds) ||
  seconds < 5 ||
  seconds > 14400 ||
  ![30, 60].includes(fps) ||
  ![720, 1080, 2160].includes(size)
) {
  throw Error(
    "Usage: node native/measure-capture.mjs make|check recording.mp4 seconds(5..14400) fps(30|60) [height(720|1080|2160)]",
  );
}
const path = resolve(file);
const width = (size * 16) / 9,
  total = fps * seconds;
const columns = 32,
  rows = 18,
  grid = columns * rows;
const start = fps === 30 ? 10 : 11;

async function ffmpeg(args, cwd, onBytes) {
  const proc = spawn(
    "ffmpeg",
    ["-v", "error", "-xerror", "-n", "-filter_complex_threads", "1", ...args],
    { cwd, stdio: ["ignore", "pipe", "pipe"] },
  );
  // Some FFmpeg builds exit 0 on an existing destination despite -n.
  // Only errors are logged, so treat any such diagnostic as a failed run.
  let diagnostic = "";
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (message) => {
    if (diagnostic.length < 4096) diagnostic += message.slice(0, 4096);
  });
  const done = new Promise((accept, reject) => {
    proc.once("error", reject);
    proc.once("close", (code) =>
      code === 0 && !diagnostic
        ? accept()
        : reject(Error(diagnostic.trim() || "FFmpeg failed with exit " + code)),
    );
  });
  if (onBytes) proc.stdout.on("data", onBytes);
  else proc.stdout.resume();
  await done;
}

async function make() {
  const filters = [];
  // Four rate bits, twenty source index bits, a modulo-13 check and end marker.
  const value = (term, bit) => "mod(floor(" + term + "/" + 2 ** bit + "),2)";
  for (let i = 0; i < columns; i++) {
    const on =
      i < 4
        ? value(start, i)
        : i < 24
          ? value("n", i - 4)
          : i < 28
            ? value("mod(n,13)", i - 24)
            : value(5, i - 28);
    // A moving bar makes the playback speed visible from across the room.
    filters.push(
      `drawbox=x=iw*${i}/32:y=ih*7/9:w=iw/32:h=ih/9:c=0x518ce4:t=fill:enable='eq(mod(n,32),${i})'`,
      "drawbox=x=iw*" +
        i +
        "/32:y=ih/6:w=iw/32:h=ih/18:c=white:t=fill:enable='" +
        on +
        "'",
    );
  }
  // A small marker and tone start one second in and recur every second.
  filters.push(
    "drawbox=x=iw*7/16:y=ih*5/9:w=iw/8:h=ih/9:c=white:t=fill:enable='gte(n," +
      fps +
      ")*lt(mod(n," +
      fps +
      ")," +
      fps / 10 +
      ")'",
  );
  await ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "color=black:size=" +
      width +
      "x" +
      size +
      ":rate=" +
      fps +
      ":duration=" +
      seconds,
    "-f",
    "lavfi",
    "-i",
    "aevalsrc=exprs='0.10*sin(2*PI*660*t)*gte(t,1)*lt(mod(t,1),0.1)':s=48000:d=" +
      seconds,
    "-vf",
    filters.join(","),
    "-c:v",
    "libx264",
    "-threads",
    "2",
    "-preset",
    "veryfast",
    "-crf",
    "14",
    "-g",
    String(fps),
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    path,
  ]);
}

function readCounter(bytes, offset) {
  let word = 0;
  for (let i = 0; i < columns; i++) {
    const intensity = bytes[offset + 3 * columns + i];
    if (intensity > 70 && intensity < 185) return null;
    if (intensity >= 185) word |= 1 << i;
  }
  const index = (word >>> 4) & 0xfffff;
  return (word & 15) === start &&
    word >>> 28 === 5 &&
    ((word >>> 24) & 15) === index % 13 &&
    index < total
    ? index
    : null;
}

async function times(filename, field) {
  const f = await open(filename);
  const values = [];
  let previous = -Infinity;
  try {
    for await (const line of f.readLines()) {
      const match = field.exec(line);
      if (!match) continue;
      const time = Number(match[1]);
      if (!Number.isFinite(time)) throw Error("Invalid pulse time");
      if (time - previous > 0.25) values.push(time);
      previous = time;
    }
  } finally {
    await f.close();
  }
  return values;
}

async function check(dir) {
  const [picture] = JSON.parse(
    execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name,width,height,avg_frame_rate",
        "-of",
        "json",
        path,
      ],
      { encoding: "utf8" },
    ),
  ).streams;
  if (!picture) throw Error("No picture stream");
  let pending = Buffer.alloc(0),
    latest = -1,
    repeated = 0,
    interiorRepeats = 0,
    reversed = 0,
    decoded = 0,
    distinct = 0;
  const seen = new Uint8Array(total);
  const onBytes = (bytes) => {
    if (pending.length) bytes = Buffer.concat([pending, bytes]);
    let i = 0;
    for (; i + grid <= bytes.length; i += grid) {
      decoded++;
      const index = readCounter(bytes, i);
      if (index === null) continue;
      if (index < latest) reversed++;
      if (seen[index]) {
        repeated++;
        // Playback can legitimately hold the first and last frames while
        // the operator starts or stops the recorder.
        if (index > 0 && index < total - 1) interiorRepeats++;
      } else {
        seen[index] = 1;
        distinct++;
      }
      latest = index;
    }
    pending = bytes.subarray(i);
  };
  // Use one decode pass. FFmpeg's raw output is tiny even for a two-hour take.
  const filters = [
    "[0:v:0]split[v][marker]",
    "[v]scale=32:18:flags=area,format=gray[counter]",
    "[marker]crop=iw/8:ih/9:iw*7/16:ih*5/9," + pulseFilters[1] + ",nullsink",
    "[0:a:0]" + pulseFilters[3] + ",anullsink",
  ].join(";");
  await ffmpeg(
    [
      "-threads",
      "2",
      "-i",
      path,
      "-filter_complex",
      filters,
      "-map",
      "[counter]",
      "-fps_mode",
      "passthrough",
      "-c:v",
      "rawvideo",
      "-pix_fmt",
      "gray",
      "-f",
      "rawvideo",
      "pipe:1",
    ],
    dir,
    onBytes,
  );
  if (pending.length) throw Error("Incomplete raw frame");
  const flashes = await times(join(dir, "flashes.txt"), /pts_time:\s*(\S+)/);
  const tones = await times(join(dir, "tones.txt"), /lavfi\.silence_end=(\S+)/);
  // Remove only the common recording pre-roll. Extra or missing markers fail.
  const origin = (flashes[0] ?? 1) - 1;
  const relative = (t) => t - origin;
  const av = comparePulses(flashes.map(relative), tones.map(relative), seconds);
  const sampleSecond = Math.min(3600, seconds - 1);
  const driftMs =
    av.paired === seconds - 1 &&
    flashes.length === av.paired &&
    tones.length === av.paired
      ? Math.round(
          (tones[sampleSecond - 1] -
            flashes[sampleSecond - 1] -
            (tones[0] - flashes[0])) *
            1e6,
        ) / 1000
      : null;
  // A recording played too slowly can still contain every unique picture
  // and have identical video and audio clocks. Measure the marker span too.
  const span = flashes.at(-1) - flashes[0];
  const measuredFps =
    flashes.length === seconds - 1 && span > 0
      ? (fps * (seconds - 2)) / span
      : null;
  const loss = (100 * (total - distinct)) / total;
  const issues = [];
  if (picture.width !== width || picture.height !== size)
    issues.push("Encoded dimensions differ from the target");
  if (!seen[0] || !seen[total - 1])
    issues.push("First or last source frame missing");
  if (reversed) issues.push("Out-of-order frames");
  if (loss >= 1) issues.push("At least 1% of source frames missing");
  if (100 * interiorRepeats >= total)
    issues.push("At least 1% extra repeated frames");
  if (measuredFps === null || Math.abs(measuredFps - fps) > fps / 100)
    issues.push("Source rate unmeasured or outside 1% of nominal");
  if (driftMs === null) issues.push("Missing or ambiguous pulse pairs");
  if (av.maxAbsoluteMs === null || av.maxAbsoluteMs >= 50)
    issues.push("Peak offset unmeasured or at least 50 ms");
  if (
    driftMs === null ||
    Math.abs(driftMs) >= 50 ||
    av.changeMs === null ||
    Math.abs(av.changeMs) >= 50
  )
    issues.push("Drift unmeasured or at least 50 ms");
  const pass = !issues.length;
  console.log(
    JSON.stringify(
      {
        seconds,
        fps,
        picture,
        sourceFpsFromFlashSpan: measuredFps,
        expected: total,
        decoded,
        distinct,
        repeated,
        interiorRepeats,
        reversed,
        unreadableOrOutsideTarget: decoded - distinct - repeated,
        missing: total - distinct,
        missingPercent: loss,
        ...av,
        driftAtSecond: sampleSecond,
        driftMs,
        issues,
        pass,
      },
      null,
      2,
    ),
  );
  if (!pass) process.exitCode = 1;
}

if (mode === "make") await make();
else {
  const dir = await mkdtemp(join(tmpdir(), "ownvero-target-"));
  try {
    await check(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
