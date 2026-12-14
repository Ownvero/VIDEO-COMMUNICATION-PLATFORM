#!/usr/bin/env bash
# Builds xdg-desktop-portal-wlr 0.7.1 with rig/xdpw-shm-only.patch for the GPU-less test rig.
#
# Stock 0.7.1 refuses Start when the compositor offers no DMA-BUF screencopy format, which is
# always the case for sway's pixman renderer without a DRM render node ("unable to receive a
# valid format from wlr_screencopy"). The patch only skips that DMA-BUF requirement when no GBM
# device exists; xdpw's existing SHM path does the rest. This is a test-rig change, not something
# Ownvero ships or asks users to install.
#
# Usage: rig/build-xdpw.sh WORKDIR   -> prints the path of the built binary.
# Needs deb-src entries for apt-get source and `apt-get build-dep xdg-desktop-portal-wlr`.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$1
mkdir -p "$work"
cd "$work"
if [ ! -d xdg-desktop-portal-wlr-0.7.1 ]; then
	apt-get source --download-only "xdg-desktop-portal-wlr=${XDPW_SOURCE_VERSION:-0.7.1-1build2}" >&2
	# Debian trixie repacks the same 0.7.1 source with xz compression.
	tar xf xdg-desktop-portal-wlr_0.7.1.orig.tar.*
	patch -d xdg-desktop-portal-wlr-0.7.1 -p1 < "$here/xdpw-shm-only.patch" >&2
fi
if [ "${XDPW_EMPTY_CORRUPT:-0}" = 1 ]; then
	patch -d xdg-desktop-portal-wlr-0.7.1 -p1 < "$here/xdpw-empty-corrupt.patch" >&2
fi
cd xdg-desktop-portal-wlr-0.7.1
[ -d build ] || meson setup build -Dsd-bus-provider=libsystemd -Dman-pages=disabled >&2
ninja -C build >&2
echo "$PWD/build/xdg-desktop-portal-wlr"
