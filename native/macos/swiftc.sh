#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .build
# Some in-place CLT upgrades leave two copies of SwiftBridging. Hide only the
# duplicate in this compiler process without touching the system SDK.
includes="$(dirname "$(xcrun --find swiftc)")/../include/swift"
if grep -q 'module SwiftBridging' "$includes"/module.modulemap 2>/dev/null &&
   grep -q 'module SwiftBridging' "$includes"/bridging.modulemap 2>/dev/null; then
    : > .build/empty.modulemap
    printf '{"version":0,"roots":[{"type":"file","name":"%s/module.modulemap","external-contents":"%s/.build/empty.modulemap"}]}\n' \
        "$(cd "$includes" && pwd -P)" "$PWD" > .build/overlay.yaml
    set -- -vfsoverlay "$PWD/.build/overlay.yaml" "$@"
fi
exec xcrun swiftc "$@"
