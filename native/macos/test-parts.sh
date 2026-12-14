#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .build
if [[ $(uname -s) == Darwin ]]; then
    ./swiftc.sh RecordingParts.swift Tests/PartTests.swift -o .build/part-tests
else
    swiftc RecordingParts.swift Tests/PartTests.swift -o .build/part-tests
fi
.build/part-tests
