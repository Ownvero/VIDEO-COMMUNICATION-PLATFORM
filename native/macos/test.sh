#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
./swiftc.sh -target "$(uname -m)-apple-macosx15.0" Library.swift Recorder.swift Tests/MediaTests.swift -o .build/media-tests
.build/media-tests
