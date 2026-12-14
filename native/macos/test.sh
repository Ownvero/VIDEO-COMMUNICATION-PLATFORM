#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
./test-parts.sh
./swiftc.sh -target "$(uname -m)-apple-macosx15.0" RecordingParts.swift Library.swift Recorder.swift Tests/MediaTests.swift -o .build/media-tests
.build/media-tests
