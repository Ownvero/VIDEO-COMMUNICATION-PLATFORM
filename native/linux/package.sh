#!/usr/bin/env bash
# Build a self-contained Linux CLI archive. Runtime portal and codecs are supplied by the OS.
set -euo pipefail
cd "$(dirname "$0")"
version=$(sed -nE 's/^  "version": "([0-9a-zA-Z.-]+)",?$/\1/p' ../../package.json)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?$ ]] || { echo 'Invalid application version' >&2; exit 1; }
name="Ownvero-$version-linux-x64"
out=${OUT:-../../artifacts}
mkdir -p "$out"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
dir=$tmp/$name
mkdir -p "$dir/notices"
go mod download
go mod verify
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -mod=readonly -trimpath -buildvcs=false \
    -ldflags="-s -w -buildid= -X main.version=$version" -o "$dir/ownvero-record" .
cp install.sh "$dir/"
# Keep the runtime manual and licence table without links to the source checkout.
sed -E '/^## Evidence status/,/^## Requirements/{ /^## Requirements/!d; }; /^## Test/,$d; s@\[([^]]+)\]\((\.\./|rig/)[^)]*\)@\1@g' README.md > "$dir/README.md"
cp "$(go env GOROOT)/LICENSE" "$dir/notices/Go.txt"
cp "$(go env GOROOT)/PATENTS" "$dir/notices/Go-PATENTS.txt"
cp "$(go list -m -f '{{.Dir}}' github.com/godbus/dbus/v5)/LICENSE" "$dir/notices/godbus.txt"
cp "$(go list -m -f '{{.Dir}}' golang.org/x/sys)/LICENSE" "$dir/notices/x-sys.txt"
(cd "$dir" && sha256sum README.md install.sh ownvero-record notices/*.txt > SHA256SUMS)
tar --sort=name --mtime=@0 --numeric-owner --owner=0 --group=0 --mode='u+rwX,go+rX,go-w' \
    -C "$tmp" -cf - "$name" | gzip -n > "$tmp/$name.tar.gz"
mv "$tmp/$name.tar.gz" "$out/$name.tar.gz"
(cd "$out" && sha256sum "$name.tar.gz" | tee "$name.tar.gz.sha256")
