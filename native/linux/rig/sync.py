#!/usr/bin/env python3
"""Measure audio/video alignment in a recording of rig flash media (white flash + 1 kHz beep
once per second). Prints one line per matched flash and a JSON summary on the last line.

usage: sync.py MOVIE [AUDIO]   (AUDIO defaults to the movie's first audio track)
Requires ffmpeg on PATH. Uses only the Python standard library.
"""
import array
import json
import subprocess
import sys

FLASH_MIN = 0.03  # rig flashes and beeps last 0.1 s; a flash may be caught in one 30 fps frame
BEEP_MIN = 0.09


def video_onsets(path):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-map", "0:v:0", "-vf", "scale=16:16,format=gray",
                          "-f", "rawvideo", "-"], check=True, capture_output=True).stdout
    times = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts_time",
                            "-of", "csv=p=0", path], check=True, capture_output=True, text=True).stdout.split()
    lumas = [sum(raw[i:i + 256]) / 256 for i in range(0, len(raw), 256)]
    times = [float(t) for t in times]
    lit = [y > 128 for y in lumas]
    # An onset is a lit frame after a dark one, followed by a flash at least FLASH_MIN long.
    # The first frame of the movie, or a flash cut short by a pause, is not a measurable onset.
    onsets, i = [], 1
    while i < len(lit):
        if lit[i] and not lit[i - 1]:
            j = i
            while j < len(lit) and lit[j]:
                j += 1
            end = times[j] if j < len(times) else times[-1] + 1 / 30
            if end - times[i] >= FLASH_MIN:
                onsets.append(times[i])
            i = j
        else:
            i += 1
    return onsets


def audio_onsets(path, stream):
    rate = 48000
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-map", stream, "-ac", "1", "-ar", str(rate),
                          "-f", "s16le", "-"], check=True, capture_output=True).stdout
    samples = array.array("h", raw)
    # A beep onset needs 0.5 s of quiet before it and a beep at least BEEP_MIN long, so a beep
    # cut by the start of the track or by a pause boundary is not measured.
    loud = [i for i, s in enumerate(samples) if abs(s) > 3000]
    bursts = []
    for i in loud:
        if bursts and i - bursts[-1][1] < rate // 2:
            bursts[-1][1] = i
        else:
            bursts.append([i, i])
    return [b[0] / rate for b in bursts if b[0] >= rate // 2 and (b[1] - b[0]) / rate >= BEEP_MIN]


def main():
    movie = sys.argv[1]
    audio = sys.argv[2] if len(sys.argv) > 2 else movie
    v = video_onsets(movie)
    a = audio_onsets(audio, "0:a:0")
    # Match each beep to the nearest flash onset. A part that starts mid-flash adds an onset
    # without a beep, so matching from the audio side avoids pairing it with a neighbour's beep.
    offsets = []
    for ta in a:
        near = [tv for tv in v if abs(ta - tv) < 0.45]
        if near:
            tv = min(near, key=lambda x: abs(ta - x))
            offsets.append(round(ta - tv, 4))
            print(f"flash {tv:8.3f}s beep {ta:8.3f}s offset {1000 * (ta - tv):+7.1f} ms")
    summary = {"flashes": len(v), "beeps": len(a), "matched": len(offsets)}
    if offsets:
        summary.update(min_ms=round(1000 * min(offsets), 1), max_ms=round(1000 * max(offsets), 1),
                       spread_ms=round(1000 * (max(offsets) - min(offsets)), 1),
                       max_abs_ms=round(1000 * max(abs(o) for o in offsets), 1))
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
