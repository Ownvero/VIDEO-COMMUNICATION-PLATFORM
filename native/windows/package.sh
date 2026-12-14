#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
dotnet restore --locked-mode
dotnet build --configuration Release --no-restore
version=$(dotnet msbuild -getProperty:Version)
mkdir -p ../../artifacts
makensis -V2 -WX -DVERSION="$version" installer.nsi
output="Ownvero-$version-windows-x64-setup.exe"
check=$(mktemp -d)
trap 'rm -rf -- "$check"' EXIT
"$(command -v 7z)" e -bd -o"$check" "../../artifacts/$output" >/dev/null
for file in Ownvero.exe Ownvero.exe.config ScreenRecorderLib.dll; do
    cmp "bin/x64/Release/net48/$file" "$check/$file"
done
cmp NOTICES.txt "$check/NOTICES.txt"
echo "PASS  extracted Windows payload matches x64 build and notices"
(cd ../../artifacts && sha256sum "$output" | tee "$output.sha256")
