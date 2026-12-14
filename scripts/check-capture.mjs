// Audit a generated moving pattern. Timing here applies to capture, never
// to deterministic edit/export (which has its own tighter 2.5 ms gate).
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

export function checkCapture(report) {
  const { requested: q, recording: r, saved: s, archive, timing } = report;
  const issues = [];
  const fail = (message) => issues.push(message);
  const positive = (n) => Number.isFinite(n) && n > 0;
  const count = (n) => Number.isSafeInteger(n) && n > 0;
  if (
    !q ||
    ![24, 30, 60].includes(q.fps) ||
    ![720, 1080, 1440, 2160].includes(q.height) ||
    !count(q.seconds) ||
    q.seconds < 5 ||
    typeof q.recover !== "boolean" ||
    !count(r?.requests) ||
    !Number.isSafeInteger(r.missed) ||
    r.missed < 0 ||
    !positive(s?.seconds) ||
    !count(s?.video?.count) ||
    !count(s?.audio?.count)
  )
    throw Error("Incomplete or invalid capture counters");
  const stream = (type) => archive?.streams?.find((t) => t.codec_type === type);
  const picture = stream("video");
  const audio = stream("audio");
  if (
    !q.probe ||
    archive?.decoded !== true ||
    !count(s.bytes) ||
    !count(s.chunks) ||
    Number(picture?.nb_read_packets) !== s.video.count ||
    Number(audio?.nb_read_packets) !== s.audio.count
  )
    fail("Full decode and matching packet counts required");
  if (
    s.height !== q.height ||
    s.width !== (q.height * 16) / 9 ||
    picture?.width !== s.width ||
    picture?.height !== s.height
  )
    fail("Wrong encoded dimensions");
  const minimum = q.seconds - (q.recover ? 2.5 : 1);
  if (!(s.seconds >= minimum && timing?.studioReplayDurationSeconds >= minimum))
    fail("Short saved project or replay");
  for (const track of ["video", "audio"]) {
    const { first, last } = s[track];
    if (
      !Number.isFinite(first) ||
      !Number.isFinite(last) ||
      last - first < minimum * 1000
    )
      fail("Missing " + track + " tail");
  }
  // Recovery can lose a final fragment. That allowance must never hide
  // a missing beginning, even in an otherwise decodable short project.
  if (Math.abs(s.audio.first - s.video.first) > 500)
    fail("Audio and picture start more than 500 ms apart");
  const integrity = issues.length === 0;
  if (q.recover)
    return { scope: "interrupted recovery", integrity, cadence: null, issues };
  // Shortfall and cadence have different denominators. Neither preview
  // quality nor loss calculated solely from requested frames covers a
  // generator that missed its own drawing deadlines.
  if (s.trailingBytes !== 0) fail("Incomplete final block");
  if (100 * r.missed >= r.requests + r.missed)
    fail("Source missed at least 1% of deadlines");
  if (100 * (r.requests - s.video.count) >= r.requests)
    fail("At least 1% of requested frames missing");
  // Check both clocks so neither a late stop nor a truncated endpoint
  // can conceal a shortfall against the requested run.
  if (100 * s.video.count < 99 * q.fps * Math.max(q.seconds, s.seconds))
    fail("Below 99% of nominal fps");
  const p = archive?.pulses;
  if (
    !count(p?.periods) ||
    p.periods !== Math.floor(s.seconds - 0.25) ||
    p.paired !== p.periods ||
    p.missingFlash !== 0 ||
    p.missingTone !== 0 ||
    p.unmatchedFlashes !== 0 ||
    p.unmatchedTones !== 0
  )
    fail("Missing or ambiguous decoded pulse pairs");
  if (!Number.isFinite(p?.changeMs) || Math.abs(p.changeMs) >= 50)
    fail("Pulse drift unmeasured or at least 50 ms");
  if (!(
    Number.isFinite(p?.maxAbsoluteMs) &&
    p.maxAbsoluteMs >= 0 &&
    p.maxAbsoluteMs < 50
  ))
    fail("Peak pulse offset unmeasured or at least 50 ms");
  return {
    scope: "synthetic capture",
    integrity,
    cadence: issues.length === 0,
    issues,
  };
}

if (import.meta.main) {
  const files = process.argv.slice(2);
  if (!files.length)
    throw Error("Pass one or more JSON reports from scripts/soak.mjs --probe.");
  for (const path of files) {
    try {
      const result = checkCapture(JSON.parse(await readFile(path, "utf8")));
      console.log(JSON.stringify({ file: basename(path), ...result }));
      if (result.issues.length) process.exitCode = 1;
    } catch (error) {
      console.error(basename(path), error.message);
      process.exitCode = 1;
    }
  }
}
