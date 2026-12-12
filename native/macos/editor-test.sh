#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .build
node Studio/bundle.mjs
./swiftc.sh -D STUDIO_TEST -target "$(uname -m)-apple-macosx15.0" \
    Library.swift StudioWindow.swift Tests/StudioTests.swift -o .build/editor-tests
.build/editor-tests
