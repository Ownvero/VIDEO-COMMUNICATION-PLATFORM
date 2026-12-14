#!/usr/bin/env bash
# Reproduces the native Linux recorder checks.
#
#   native/linux/test.sh            unit tests, build, then the headless portal rig
#   UNIT_ONLY=1 native/linux/test.sh
#
# Environment:
#   XDPW=/path/to/xdg-desktop-portal-wlr   backend for the rig (see rig/build-xdpw.sh); without it
#                                          the stock backend is used and, on a GPU-less machine,
#                                          the portal refuses Start, which this script reports.
#   RECORDER_UNDER_TEST=/path/to/ownvero-record  test the installed binary after building source
#   WORK=/dir                              keep artifacts there (default: a new temp directory)
#
# The rig needs: sway, pipewire, wireplumber, pipewire-pulse, pulseaudio-utils,
# xdg-desktop-portal, xdg-desktop-portal-wlr, dbus-daemon, gstreamer1.0-{pipewire,tools,x,libav}
# and plugins-{base,good,bad,ugly}, ffmpeg (ffprobe is the independent verifier) and root for the
# tmpfs disk-space scenarios. It never touches the real desktop session: everything runs under a
# private XDG_RUNTIME_DIR and D-Bus.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
WORK=${WORK:-$(mktemp -d)}
mkdir -p "$WORK"
bin=$WORK/ownvero-record
results=()
failures=0
pass() { results+=("PASS $1: $2"); echo "PASS $1: $2"; }
fail() { results+=("FAIL $1: $2"); echo "FAIL $1: $2"; failures=$((failures + 1)); }
note() { results+=("NOTE $1: $2"); echo "NOTE $1: $2"; }
summary() {
	echo
	echo "== summary ($WORK)"
	printf '%s\n' "${results[@]}"
	[ "$failures" -eq 0 ]
	exit $?
}

echo "== toolchain"
go version
gst-launch-1.0 --version | head -2
ffprobe -version | head -1

echo "== unit and media tests"
(cd "$here" && go vet ./... && go test -count=1 ./...) && pass unit "go vet and go test" || fail unit "go test failed"
(cd "$here" && go build -trimpath -o "$bin" .) && pass build "$bin" || { fail build "go build failed"; summary; }
[ "${UNIT_ONLY:-0}" = 1 ] && summary
if [ -n "${RECORDER_UNDER_TEST:-}" ]; then
	bin=$(realpath -- "$RECORDER_UNDER_TEST") || { fail package "binary missing"; summary; }
	"$bin" --version && pass package "$(sha256sum "$bin" | cut -d' ' -f1)" || { fail package "cannot execute package"; summary; }
fi

for tool in sway pipewire wireplumber pipewire-pulse pactl dbus-daemon gdbus ffprobe ffmpeg python3 \
	"${XDP_LIBEXEC:-/usr/libexec}/xdg-desktop-portal"; do
	command -v "$tool" >/dev/null || { fail rig "missing $tool"; summary; }
done

# ---- helpers ----
vframes() { ffprobe -v error -count_frames -select_streams v:0 -show_entries stream=nb_read_frames -of csv=p=0 "$1"; }
probe() { ffprobe -v error -show_entries stream=index,codec_name,width,height,duration -of compact=p=0 "$1" | tr '\n' ' '; }
decodes() { ffmpeg -nostdin -xerror -v error -i "$1" -map 0 -f null - >/dev/null 2>&1; }
loudness() { ffmpeg -i "$1" -map 0:a:${2:-0} -af volumedetect -f null - 2>&1 | sed -n 's/.*mean_volume: \(.*\) dB/\1/p'; }
journal() { python3 -c 'import json,sys; j=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {}, {"j": j}))' "$1/take.json" "$2"; }
only_take() { ls -d "$1"/take-* 2>/dev/null | head -1; }

. "$here/rig/rig.sh"
trap 'rig_down' EXIT

# ---- stock backend check (expected to fail without a GPU) ----
if [ -z "${XDPW:-}" ]; then
	rig_up "$WORK/rig-stock" || { fail rig "could not start private rig"; summary; }
	"$bin" record --out "$WORK/stock" --duration 3s --min-free 100M --reserve 50M > "$WORK/stock.jsonl" 2> "$WORK/stock.err"
	rc=$?
	if [ $rc = 2 ] && grep -q "Start was refused" "$WORK/stock.err"; then
		note stock-xdpw "portal refused Start (exit 2) and the recorder reported it: $(grep -o 'unable to receive[^"]*' "$WORK/rig-stock/xdpw.log" | head -1)"
		note rig "set XDPW to a backend built with rig/build-xdpw.sh to run the capture scenarios"
		summary
	fi
	rig_down
fi

rig_up "$WORK/rig" || { fail rig "could not start private rig"; summary; }
echo "== rig: $(sway --version), $(pipewire --version | tail -1), xdg-desktop-portal $(dpkg-query -W -f='${Version}' xdg-desktop-portal 2>/dev/null), backend ${XDPW:-stock}"

# ---- capability reporting ----
"$bin" probe --source window > "$WORK/probe.jsonl" 2>&1
rc=$?
grep -q "does not offer window capture" "$WORK/probe.jsonl" && [ $rc = 2 ] \
	&& pass unsupported-source "window capture refused with exit 2: $(grep -o 'AvailableSourceTypes: [a-z, ]*' "$WORK/probe.jsonl" | head -1)" \
	|| fail unsupported-source "rc=$rc $(tail -1 "$WORK/probe.jsonl")"

# ---- basic 8 s recording with microphone and desktop audio ----
"$bin" record --out "$WORK/basic" --duration 8s --mic default --desktop-audio default --keep-segments --full-decode \
	--min-free 200M --reserve 50M > "$WORK/basic.jsonl" 2> "$WORK/basic.err"
rc=$?
t=$(only_take "$WORK/basic")
if [ $rc = 0 ] && [ -f "$t/take.mp4" ]; then
	frames=$(vframes "$t/take.mp4")
	if python3 - "$t" <<'PYTHON'
import hashlib,json,pathlib,sys
take=pathlib.Path(sys.argv[1])
segments=json.loads((take/"take.json").read_text())["segments"]
if not segments or len(segments)!=len(list(take.glob("seg-*.mkv"))):
    sys.exit(1)
for segment in segments:
    digest=hashlib.sha256()
    with (take/segment["file"]).open("rb") as f:
        for chunk in iter(lambda:f.read(131072),b""):
            digest.update(chunk)
    if not segment["closed"] or digest.hexdigest()!=segment["sha256"]:
        sys.exit(1)
PYTHON
	then
		pass integrity "independent SHA-256 and close checks matched every recorded segment"
	else
		fail integrity "missing or inconsistent segment seal"
	fi
	segsum=0
	segbad=0
	for s in "$t"/seg-*.mkv; do
		segsum=$((segsum + $(vframes "$s")))
		decodes "$s" || segbad=$((segbad + 1))
	done
	jframes=$(journal "$t" 'j["result"]["tracks"][0]["samples"]')
	info=$(probe "$t/take.mp4")
	caps=$(grep '"source"' "$WORK/basic.jsonl" | head -1 | grep -o '"source":{[^}]*}')
	echo "   take.mp4: $info"
	echo "   negotiated $caps"
	if [ "$frames" = "$jframes" ] && [ "$frames" = "$segsum" ] && [ $segbad = 0 ] && [ "$frames" -ge 225 ] && [ "$frames" -le 250 ] \
		&& echo "$info" | grep -q "width=1280|height=720" && decodes "$t/take.mp4" && decodes "$t/mic.m4a" && decodes "$t/desktop.m4a"; then
		pass basic "ffprobe counts $frames frames (journal $jframes, segments $segsum, $(ls "$t"/seg-*.mkv | wc -l) segments all decode), 1280x720 h264, outputs decode"
	else
		fail basic "frames=$frames journal=$jframes segments=$segsum bad=$segbad info=$info"
	fi
	mic=$(loudness "$t/mic.m4a")
	desk=$(loudness "$t/desktop.m4a")
	atracks=$(ffprobe -v error -select_streams a -show_entries stream=codec_name,channels -of csv=p=0 "$t/take.mp4" | sort | uniq -c | xargs)
	vdur=$(ffprobe -v error -select_streams v:0 -show_entries stream=duration -of csv=p=0 "$t/take.mp4")
	adur=$(ffprobe -v error -select_streams a:0 -show_entries stream=duration -of csv=p=0 "$t/take.mp4")
	awk -v a="$mic" -v b="$desk" -v v="$vdur" -v d="$adur" 'BEGIN { exit !(a > -40 && b > -40 && (v - d) < 0.1 && (d - v) < 0.1) }' \
		&& [ "$atracks" = "2 aac,2" ] \
		&& pass audio "mic.m4a mean ${mic} dB, desktop.m4a mean ${desk} dB (rig tones); take.mp4 audio: $atracks (count codec,channels), ${adur}s vs video ${vdur}s" \
		|| fail audio "mic=$mic desktop=$desk tracks=[$atracks] audio=${adur}s video=${vdur}s"
else
	fail basic "rc=$rc $(tail -2 "$WORK/basic.err")"
fi

# ---- refusal instead of silent downgrade ----
"$bin" record --out "$WORK/expect" --expect-size 1920x1080 --duration 5s --min-free 100M --reserve 50M > "$WORK/expect.jsonl" 2> "$WORK/expect.err"
rc=$?
[ $rc = 6 ] && grep -q "negotiated 1280x720 but 1920x1080" "$WORK/expect.err" \
	&& pass caps-refusal "exit 6: $(grep -o 'source negotiated[^;(]*' "$WORK/expect.err" | head -1)" \
	|| fail caps-refusal "rc=$rc $(tail -1 "$WORK/expect.err")"

# ---- SIGKILL mid-recording, then recovery ----
"$bin" record --out "$WORK/kill" --mic default --min-free 100M --reserve 50M > "$WORK/kill.jsonl" 2> "$WORK/kill.err" &
rec=$!
sleep 10
child=$(pgrep -P $rec gst-launch-1.0)
kill -9 $child $rec
wait $rec 2>/dev/null
t=$(only_take "$WORK/kill")
state=$(journal "$t" 'j["state"]')
closed=$(journal "$t" 'sum(1 for s in j["segments"] if s["closed"])')
onDisk=$(ls "$t"/seg-*.mkv | wc -l)
segsum=0
for s in "$t"/seg-*.mkv; do
	# An open fragment may have a truncated tail but still contain decodable frames.
	count=$(vframes "$s" 2>/dev/null)
	[[ $count =~ ^[0-9]+$ ]] && segsum=$((segsum + count))
done
echo "   after SIGKILL: state=$state, $closed journaled closed, $onDisk on disk, $segsum frames decodable by ffmpeg"
# Exercise refusal and retry on the same media without filling a shared volume.
"$bin" recover --out "$WORK/kill" --reserve 999999G > "$WORK/kill-space.jsonl" 2> "$WORK/kill-space.err"
rc=$?
if [ "$rc" = 5 ] && [ "$onDisk" -gt 0 ] && [ "$onDisk" = "$(ls "$t"/seg-*.mkv | wc -l)" ] \
	&& [ ! -e "$t/take.mp4" ] && grep -q 'joining needs' "$WORK/kill-space.err"; then
	pass recovery-reserve "exit 5 before promotion, all $onDisk original fragments retained"
else
	fail recovery-reserve "rc=$rc, original fragments $onDisk"
fi
"$bin" recover --out "$WORK/kill" --full-decode --keep-segments > "$WORK/kill-recover.jsonl" 2> "$WORK/kill-recover.err"
rc=$?
if [ $rc = 0 ] && [ -f "$t/take.mp4" ]; then
	frames=$(vframes "$t/take.mp4")
	[ "$state" = recording ] && [ "$closed" -gt 0 ] && [ "$frames" -ge $((closed * 115)) ] && [ "$frames" -le "$segsum" ] && decodes "$t/take.mp4" \
		&& pass sigkill-recovery "state was '$state'; recover joined $frames frames ($(journal "$t" 'j["result"]["segments_joined"]') segments, $(journal "$t" 'len(j["result"].get("segments_skipped") or [])') skipped); $(probe "$t/take.mp4")" \
		|| fail sigkill-recovery "state=$state frames=$frames closed=$closed segsum=$segsum"
else
	fail sigkill-recovery "rc=$rc $(tail -1 "$WORK/kill-recover.err")"
fi

# ---- portal backend killed mid-recording (stream revoked) ----
"$bin" record --out "$WORK/revoke" --min-free 100M --reserve 50M > "$WORK/revoke.jsonl" 2> "$WORK/revoke.err" &
rec=$!
sleep 6
kill "$RIG_XDPW_PID"
for i in $(seq 30); do kill -0 $rec 2>/dev/null || break; sleep 1; done
if kill -0 $rec 2>/dev/null; then
	kill -INT $rec
	fail revocation "recorder kept running after the stream disappeared"
fi
wait $rec
rc=$?
t=$(only_take "$WORK/revoke")
[ $rc = 0 ] && [ "$(journal "$t" 'j["state"]')" = complete ] \
	&& pass revocation "backend killed after 6 s; recorder finalised by itself: $(journal "$t" 'j["issues"][-1]'); $(vframes "$t/take.mp4") frames saved" \
	|| fail revocation "rc=$rc $(tail -1 "$WORK/revoke.err")"
rig_down

# ---- disk space ----
small=$WORK/small
mkdir -p "$small"
if mount -t tmpfs -o size=64m tmpfs "$small" 2>/dev/null; then
	rig_up "$WORK/rig-disk" || { fail rig "could not start private rig"; summary; }
	"$bin" record --out "$small/a" --min-free 100M --reserve 16M > "$WORK/disk1.jsonl" 2> "$WORK/disk1.err"
	rc=$?
	[ $rc = 3 ] && [ -z "$(ls "$small/a" 2>/dev/null)" ] \
		&& pass low-disk-refusal "exit 3 before any portal request: $(grep -o 'refusing to start[^"]*' "$WORK/disk1.err" | head -1)" \
		|| fail low-disk-refusal "rc=$rc"
	"$bin" record --out "$small/b" --min-free 40M --reserve 16M > "$WORK/disk2.jsonl" 2> "$WORK/disk2.err" &
	rec=$!
	sleep 6
	freeMB=$(df -m --output=avail "$small" | tail -1)
	dd if=/dev/zero of="$small/filler" bs=1M count=$((freeMB - 3)) status=none
	for i in $(seq 40); do kill -0 $rec 2>/dev/null || break; sleep 1; done
	kill -0 $rec 2>/dev/null && { kill -INT $rec; fail low-disk-stop "recorder did not stop"; }
	wait $rec
	rc=$?
	t=$(only_take "$small/b")
	segs=$(ls "$t"/seg-*.mkv 2>/dev/null | wc -l)
	if [ $rc = 5 ] && [ "$segs" -gt 0 ] && grep -q "free space fell" "$t/take.json"; then
		pass low-disk-stop "stopped when free space fell, join refused for lack of space (exit 5), $segs segments kept"
		rm "$small/filler"
		"$bin" recover --out "$small/b" --reserve 4M > "$WORK/disk3.jsonl" 2> "$WORK/disk3.err" \
			&& [ -f "$t/take.mp4" ] && decodes "$t/take.mp4" \
			&& pass low-disk-recover "after freeing space recover saved $(vframes "$t/take.mp4") frames" \
			|| fail low-disk-recover "$(tail -1 "$WORK/disk3.err")"
	else
		fail low-disk-stop "rc=$rc segments=$segs $(tail -1 "$WORK/disk2.err")"
	fi
	rig_down
	umount "$small"
else
	"$bin" record --out "$small/a" --min-free 999999G --reserve 16M > "$WORK/disk1.jsonl" 2> "$WORK/disk1.err"
	rc=$?
	[ $rc = 3 ] && [ -z "$(ls "$small/a" 2>/dev/null)" ] \
		&& pass low-disk-refusal "exit 3 before the portal request with minimum free space above device capacity" \
		|| fail low-disk-refusal "rc=$rc"
	note disk "tmpfs mount not permitted, low-disk-stop and low-disk-recover skipped"
fi

# ---- A/V alignment with flash and beep media: one continuous take as the control, then a take
# paused and resumed three times, both measured with rig/sync.py (flash onset vs beep onset; at
# 30 fps each flash onset is quantised to a 33 ms frame). The rig's own media player needs about
# 15 s after it starts before its picture and sound hold a constant offset: recordings started
# sooner showed a 60-100 ms ramp during the first seconds even without any pause, while after a
# 20 s settle a continuous 24 s take held within 2 ms. So the rig settles first.
media=$WORK/flash.mp4
ffmpeg -v error -y -f lavfi -i "color=c=black:s=1280x720:r=30:d=150,drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='lt(mod(t,1),0.1)'" \
	-f lavfi -i "aevalsrc='if(lt(mod(t,1),0.1),0.5*sin(2*PI*1000*t),0)':s=48000:d=150" \
	-c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac -shortest "$media"
field() { python3 -c 'import json,sys; print(json.loads(sys.argv[1]).get(sys.argv[2], 999))' "$1" "$2"; }
RIG_MEDIA=$media rig_up "$WORK/rig-sync" || { fail rig "could not start private rig"; summary; }
sleep 20 # let the rig's player settle (see above)
"$bin" record --out "$WORK/sync-control" --desktop-audio default --duration 14s --min-free 100M --reserve 50M \
	> "$WORK/sync-control.jsonl" 2> "$WORK/sync-control.err"
rc=$?
t=$(only_take "$WORK/sync-control")
control=999
if [ $rc = 0 ] && [ -f "$t/take.mp4" ]; then
	python3 "$here/rig/sync.py" "$t/take.mp4" "$t/desktop.m4a" > "$WORK/sync-control.txt"
	csum=$(tail -1 "$WORK/sync-control.txt")
	control=$(field "$csum" spread_ms)
	if [ "$(field "$csum" matched)" -ge 10 ] && awk -v s="$control" 'BEGIN { exit !(s <= 50) }'; then
		pass sync-control "continuous take, offsets within ${control} ms: $csum"
	else
		fail sync-control "$csum"
	fi
else
	fail sync-control "rc=$rc $(tail -1 "$WORK/sync-control.err")"
fi
"$bin" record --out "$WORK/pause" --mic default --desktop-audio default --keep-segments --full-decode \
	--min-free 100M --reserve 50M > "$WORK/pause.jsonl" 2> "$WORK/pause.err" &
rec=$!
sleep 4.3
for i in 1 2 3; do kill -USR1 $rec; sleep 1.7; kill -USR1 $rec; sleep 3.4; done
kill -INT $rec
wait $rec
rc=$?
t=$(only_take "$WORK/pause")
if [ $rc = 0 ] && [ -f "$t/take.mp4" ]; then
	parts=$(journal "$t" 'len(j["parts"])')
	sessions=$(journal "$t" 'len(j["portal"]["streams"])')
	dur=$(ffprobe -v error -select_streams v:0 -show_entries stream=duration -of csv=p=0 "$t/take.mp4")
	python3 "$here/rig/sync.py" "$t/take.mp4" "$t/desktop.m4a" > "$WORK/sync.txt"
	cat "$WORK/sync.txt"
	sum=$(tail -1 "$WORK/sync.txt")
	spread=$(field "$sum" spread_ms)
	worst=$(field "$sum" max_abs_ms)
	matched=$(field "$sum" matched)
	# 4 parts of about 3.4 s (the first 4.3 s) with the three 1.7 s pauses removed: about 14.5 s.
	if [ "$parts" = 4 ] && [ "$sessions" = 4 ] && awk -v d="$dur" 'BEGIN { exit !(d > 12.5 && d < 15.5) }' \
		&& [ "$matched" -ge 10 ] && awk -v s="$spread" -v w="$worst" 'BEGIN { exit !(s <= 50 && w <= 100) }'; then
		pass pause-resume "4 parts in 4 portal sessions (restore token), video ${dur}s, offsets within ${spread} ms across parts (continuous ${control} ms): $sum"
	else
		fail pause-resume "parts=$parts sessions=$sessions dur=$dur control=${control}ms $sum"
	fi
else
	fail pause-resume "rc=$rc $(tail -1 "$WORK/pause.err")"
fi
rig_down
summary
