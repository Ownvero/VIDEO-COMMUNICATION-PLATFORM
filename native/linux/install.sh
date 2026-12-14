#!/bin/sh
# Installs the recorder from a verified binary package into the user's home.
set -eu
cd "$(dirname "$0")"
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) ;;
  *) echo 'This build requires Linux x86-64.' >&2; exit 1 ;;
esac
case "${1:-}" in
  ""|--upgrade) ;;
  *) echo "Usage: $0 [--upgrade]" >&2; exit 2 ;;
esac
sha256sum --check --quiet SHA256SUMS
bin="${HOME:?}/.local/bin"
dest="$bin/ownvero-record"
mkdir -p "$bin"
if [ -L "$dest" ] || { [ -e "$dest" ] && [ ! -f "$dest" ]; }; then
  echo "Refusing to replace a link or special file at $dest" >&2
  exit 1
fi
if [ -f "$dest" ] && [ "${1:-}" != --upgrade ] && ! cmp -s ./ownvero-record "$dest"; then
  echo "A different file is installed at $dest. Back it up and run $0 --upgrade to replace it." >&2
  exit 1
fi
tmp=$(mktemp "$bin/.ownvero-record.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
install -m 755 ./ownvero-record "$tmp"
"$tmp" --version
mv -fT "$tmp" "$dest"
printf 'Installed %s\nRun "%s" probe to check your Wayland session.\n' "$dest" "$dest"
