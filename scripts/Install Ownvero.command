#!/bin/zsh
set -eu
cd "${0:A:h}"
for runtime in "${commands[node]:-}" /opt/homebrew/bin/node /usr/local/bin/node "$HOME"/.nvm/versions/node/v*/bin/node(NOn); do
  if [[ -x "$runtime" ]] && "$runtime" -e 'const [major,minor]=process.versions.node.split(".").map(Number); process.exit(major > 22 || major === 22 && minor >= 22 ? 0 : 1)'; then
    exec "$runtime" tools/install.mjs "$@"
  fi
done
print -u2 'Install Node.js 22.22 or later before running Ownvero.'
exit 1
