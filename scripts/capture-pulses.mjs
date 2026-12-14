// FFmpeg metadata from the synthetic screen's white flash and the onset of
// each audio pulse, on their actual decoded presentation clocks.
import { open } from "node:fs/promises";
import { join } from "node:path";

export const pulseFilters = [
  "-vf",
  "scale=32:18:flags=fast_bilinear,signalstats,metadata=mode=select:key=lavfi.signalstats.YAVG:value=160:function=greater,metadata=mode=print:key=lavfi.signalstats.YAVG:file=flashes.txt",
  "-af",
  "silencedetect=noise=-45dB:d=0.4,ametadata=mode=print:key=lavfi.silence_end:file=tones.txt",
];

async function pulses(path, pattern) {
  const file = await open(path);
  const onsets = [];
  try {
    let previous = -Infinity;
    for await (const line of file.readLines()) {
      const match = pattern.exec(line);
      if (!match) continue;
      const pts = Number.parseFloat(match[1]);
      if (!Number.isFinite(pts)) throw Error("Invalid decoded pulse timestamp");
      if (pts - previous > 0.25) onsets.push(pts);
      previous = pts;
    }
  } finally {
    await file.close();
  }
  return onsets;
}

export function comparePulses(flashes, tones, duration) {
  // The source clock can run slowly under load. Match corresponding
  // decoded events in time order, not rounded wall-clock second buckets
  // (a pair at 1.49 and 1.51 seconds would otherwise be missed). Keep
  // deficits against wall time visible. A periodic test cannot distinguish
  // whole-cycle offsets or certify a physical device.
  const periods = Math.max(0, Math.floor(duration - 0.25));
  const interior = (t) => t >= 0.5 && t < duration - 0.25;
  const video = flashes.filter(interior),
    audio = tones.filter(interior);
  const offsets = [];
  let i = 0,
    j = 0;
  while (i < video.length && j < audio.length) {
    const dt = audio[j] - video[i];
    if (dt > 0.5) i++;
    else if (dt < -0.5) j++;
    else {
      offsets.push(dt * 1000);
      i++;
      j++;
    }
  }
  const missingFlash = Math.max(0, periods - video.length);
  const missingTone = Math.max(0, periods - audio.length);
  const ms = (n) => Math.round(n * 100) / 100;
  const absolute = offsets.map(Math.abs).sort((a, b) => a - b);
  return {
    periods,
    paired: offsets.length,
    unmatchedFlashes: video.length - offsets.length,
    unmatchedTones: audio.length - offsets.length,
    missingFlash,
    missingTone,
    firstAudioMinusVideoMs: offsets.length ? ms(offsets[0]) : null,
    lastAudioMinusVideoMs: offsets.length ? ms(offsets.at(-1)) : null,
    changeMs: offsets.length > 1 ? ms(offsets.at(-1) - offsets[0]) : null,
    p95AbsoluteMs: offsets.length
      ? ms(absolute[Math.ceil(absolute.length * 0.95) - 1])
      : null,
    maxAbsoluteMs: offsets.length ? ms(absolute.at(-1)) : null,
  };
}
export async function measurePulses(dir, duration) {
  const flashes = await pulses(join(dir, "flashes.txt"), /pts_time:\s*(\S+)/);
  const tones = await pulses(
    join(dir, "tones.txt"),
    /lavfi\.silence_end=(\S+)/,
  );
  return comparePulses(flashes, tones, duration);
}
