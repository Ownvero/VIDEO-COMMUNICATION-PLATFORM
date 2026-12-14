#!/bin/sh
set -eu
cd -P "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo 'Install Node.js 22.22 or later before running Ownvero.' >&2
  exit 1
fi
exec node tools/install.mjs "$@"
