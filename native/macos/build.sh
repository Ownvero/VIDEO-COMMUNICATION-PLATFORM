#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .build ../../artifacts
# Stage outside cloud-backed Documents folders. File providers may attach
# Finder metadata to .app bundles, which invalidates the code signature.
stage="$(mktemp -d "${TMPDIR:-/tmp}/ownvero-package.XXXXXX")"
resources="$stage/Ownvero.app/Contents/Resources"
bin="$stage/Ownvero.app/Contents/MacOS"
mkdir -p "$bin" "$resources" .build/Ownvero.iconset
node Studio/bundle.mjs "$resources/Studio"
for arch in arm64 x86_64; do
    ./swiftc.sh -target "$arch-apple-macosx15.0" -O -whole-module-optimization \
        App.swift Recorder.swift RecorderView.swift RecordingParts.swift Library.swift MovieEncoder.swift StudioWindow.swift -o ".build/Ownvero-$arch"
done
xcrun lipo -create .build/Ownvero-arm64 .build/Ownvero-x86_64 -output "$bin/Ownvero"
xcrun lipo -info "$bin/Ownvero"
plutil -lint Info.plist entitlements.plist
cp Info.plist "$stage/Ownvero.app/Contents/"
for size in 16 32 128 256 512; do
    for factor in 1 2; do
        suffix=""
        if [ "$factor" = 2 ]; then suffix="@2x"; fi
        n=$((size * factor))
        sips -s format png -z "$n" "$n" ../../public/icon.svg \
            --out ".build/Ownvero.iconset/icon_${size}x${size}${suffix}.png" >/dev/null
    done
done
iconutil -c icns .build/Ownvero.iconset -o "$resources/Ownvero.icns"
identity="${SIGN_IDENTITY:--}"
flags=(--options runtime --sign "$identity")
if [ "$identity" != '-' ]; then flags+=(--timestamp); fi
codesign --force "${flags[@]}" --entitlements entitlements.plist "$stage/Ownvero.app"
codesign --verify --strict --verbose=2 "$stage/Ownvero.app"
ln -s /Applications "$stage/Applications"
echo "Application: $stage/Ownvero.app"
artifact=../../artifacts/Ownvero-macOS-universal.dmg
hdiutil create -ov -fs HFS+ -volname Ownvero -srcfolder "$stage" -format UDZO "$artifact"
if [ "$identity" != '-' ]; then codesign --force --timestamp --sign "$identity" "$artifact"; fi
hdiutil verify "$artifact"
shasum -a 256 "$artifact"

# The drag-to-install DMG remains the default. Explicitly request the Installer
# package when preparing an in-place upgrade in /Applications.
if [[ "${BUILD_PKG:-0}" == 1 ]]; then
    installer=../../artifacts/Ownvero-macOS-universal.pkg
    version="$(plutil -extract CFBundleVersion raw Info.plist)"
    installerFlags=(--identifier com.ownvero.recorder.pkg --version "$version")
    if [[ -n "${INSTALLER_IDENTITY:-}" ]]; then
        if [[ "$identity" == '-' ]]; then
            echo 'Set SIGN_IDENTITY to sign the app before signing an installer.' >&2
            exit 1
        fi
        installerFlags+=(--sign "$INSTALLER_IDENTITY" --timestamp)
    fi
    # Only the app bundle is part of the payload. The DMG shortcut stays out.
    pkgbuild --component "$stage/Ownvero.app" --install-location /Applications \
        "${installerFlags[@]}" "$installer"
    pkgutil --payload-files "$installer" > .build/package-files.txt
    grep -Eq '^(\./)?Ownvero\.app/Contents/MacOS/Ownvero$' .build/package-files.txt
    if [[ -n "${INSTALLER_IDENTITY:-}" ]]; then pkgutil --check-signature "$installer"; fi
    shasum -a 256 "$installer"
fi
