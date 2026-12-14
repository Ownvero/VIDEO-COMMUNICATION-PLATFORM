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


def video_onsets(path):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-map", "0:v:0", "-vf", "scale=16:16,format=gray",
                          "-f", "rawvideo", "-"], check=True, capture_output=True).stdout
    times = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts_time",
                            "-of", "csv=p=0", path], check=True, capture_output=True, text=True).stdout.split()
    lumas = [sum(raw[i:i + 256]) / 256 for i in range(0, len(raw), 256)]
    onsets, lit = [], False
    for t, y in zip(times, lumas):
        if y > 128 and not lit:
            onsets.append(float(t))
        lit = y > 128
    return onsets


def audio_onsets(path, stream):
    rate = 48000
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-map", stream, "-ac", "1", "-ar", str(rate),
                          "-f", "s16le", "-"], check=True, capture_output=True).stdout
    samples = array.array("h", raw)
    onsets, quiet = [], rate  # require 0.5 s of quiet before a new onset
    for i, s in enumerate(samples):
        if abs(s) > 3000:
            if quiet >= rate // 2:
                onsets.append(i / rate)
            quiet = 0
        else:
            quiet += 1
    return onsets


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
                       spread_ms=round(1000 * (max(offsets) - min(offsets)), 1))
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
