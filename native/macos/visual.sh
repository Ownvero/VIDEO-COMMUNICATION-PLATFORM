#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .build
./swiftc.sh -D VISUAL -target "$(uname -m)-apple-macosx15.0" \
    RecordingParts.swift Library.swift Recorder.swift RecorderView.swift Tests/MediaTests.swift Tests/Visual.swift \
    -o .build/visual
.build/visual
