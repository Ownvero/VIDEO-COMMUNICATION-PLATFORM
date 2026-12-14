import type { PcmReader } from "./pcm.ts";

// Preserve the peak of every channel over the same 20 ms blocks used by
// quietSpans. Apply track offsets on the native sample clock, before binning.
// A one-hour track retains 180,000 floats instead of a decoded hour of PCM.
export const peaksPerSecond = 50;
export async function trackPeaks(
  reader: PcmReader,
  seconds: number,
  delay: number,
  signal?: AbortSignal,
  progress?: (n: number) => void,
  ranges?: { start: number; end: number }[],
) {
  try {
    const rate = reader.rate;
    if (
      !Number.isFinite(seconds) ||
      seconds < 0 ||
      seconds > 86400 ||
      !Number.isSafeInteger(rate) ||
      rate < peaksPerSecond ||
      rate > 384000 ||
      !Number.isFinite(delay) ||
      Math.abs(delay) > 5
    )
      throw Error("Check the audio duration, sample rate and track offset.");
    const shift = Math.round(rate * delay);
    const length = Math.round(rate * seconds);
    const peaks = new Float32Array(
      Math.max(0, Math.floor(((length + shift) * peaksPerSecond) / rate)),
    );
    // Skip whole seconds removed from the timeline. Mark uninspected
    // windows as occupied, so a caller cannot mistake them for silence.
    const active = new Uint8Array(Math.ceil(peaks.length / peaksPerSecond));
    if (!ranges) active.fill(1);
    else
      for (const range of ranges)
        active.fill(
          1,
          Math.max(0, Math.floor(range.start)),
          Math.max(0, Math.ceil(range.end)),
        );
    const sample = (bin: number) =>
      Math.max(0, Math.round((bin * rate) / peaksPerSecond) - shift);
    for (let start = 0; start < peaks.length; start += peaksPerSecond) {
      signal?.throwIfAborted();
      const end = Math.min(peaks.length, start + peaksPerSecond);
      if (!active[start / peaksPerSecond]) {
        peaks.fill(1, start, end);
        continue;
      }
      const first = sample(start);
      const count = sample(end) - first;
      if (!count) continue;
      const channels = await reader.read(first, count);
      signal?.throwIfAborted();
      if (!channels.length || channels.some((data) => data.length !== count))
        throw Error("Incomplete audio block during pause analysis.");
      for (let bin = start; bin < end; bin++) {
        const from = sample(bin) - first;
        const to = sample(bin + 1) - first;
        let peak = 0;
        for (const data of channels)
          for (let i = from; i < to; i++)
            peak = Math.max(peak, Math.abs(data[i]));
        // Never classify non-finite samples as silence.
        peaks[bin] = Number.isFinite(peak) ? peak : 1;
      }
      progress?.(end / peaks.length);
    }
    return peaks;
  } finally {
    reader.close();
  }
}
