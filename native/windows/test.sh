#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
data=$(mktemp -d)
trap 'rm -rf -- "$data"' EXIT
for mode in av silent; do
    audio=()
    if [[ $mode == av ]]; then
        audio=(-f lavfi -i sine=frequency=440:sample_rate=48000:duration=4 -c:a aac)
    fi
    ffmpeg -loglevel error -f lavfi -i testsrc2=size=320x180:rate=30:duration=4 "${audio[@]}" \
        -c:v libx264 -threads 2 -g 30 -bf 0 -sc_threshold 0 \
        -movflags +frag_keyframe+empty_moov+default_base_moof "$data/$mode.mp4"
done
dotnet run -c Release --project tests/MediaTests.csproj -- "$data"
for mode in av silent; do
    file="$data/$mode.recovered.mp4"
    ffmpeg -v error -xerror -i "$file" -f null -
    test "$(ffprobe -v error -count_frames -select_streams v:0 -show_entries stream=nb_read_frames -of csv=p=0 "$file")" = 90
    echo "PASS  $mode recovery decoded in FFmpeg, FFprobe counted 90 frames"
done
