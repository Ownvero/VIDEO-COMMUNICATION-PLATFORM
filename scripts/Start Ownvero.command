#!/bin/zsh
# Local Studio launcher for the prebuilt archive.
set -eu
cd "${0:A:h}"
if [[ ! -f dist/index.html && -f ../dist/index.html ]]; then cd ..; fi
if [[ ! -f dist/index.html || ! -f server/index.mjs ]]; then
  print -u2 "Extract the complete Studio archive or build it first."
  exit 1
fi
# Finder does not automatically load Homebrew or nvm from a login shell.
for runtime in "${commands[node]:-}" /opt/homebrew/bin/node /usr/local/bin/node "$HOME"/.nvm/versions/node/v*/bin/node(NOn); do
  if [[ -x "$runtime" ]] && "$runtime" -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || major === 22 && minor >= 22 ? 0 : 1)' ; then
    export HOST=127.0.0.1 PORT=4173
    print "Studio runs at http://127.0.0.1:4173/ while this window stays open. Press Control-C to stop."
    exec "$runtime" server/index.mjs
  fi
done
print -u2 "Install Node.js 22.22 or newer to run Studio."
exit 1
