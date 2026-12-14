#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .build
node Studio/bundle.mjs
./swiftc.sh -D STUDIO_TEST -D VISUAL -target "$(uname -m)-apple-macosx15.0" \
    RecordingParts.swift Library.swift MovieEncoder.swift StudioWindow.swift Tests/MediaTests.swift Tests/RenderedMovie.swift Tests/StudioTests.swift -o .build/editor-tests
.build/editor-tests
