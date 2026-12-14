# Headless Wayland test rig: private D-Bus session, sway (headless wlroots backend, pixman
# renderer), PipeWire + WirePlumber + pipewire-pulse, xdg-desktop-portal and
# xdg-desktop-portal-wlr with the chooser disabled, a moving numbered test pattern on the output
# and a 440 Hz tone playing into a null sink so its monitor can be recorded as desktop audio.
#
# Source this file, then call rig_up DIR and rig_down. Requires the packages listed in
# native/linux/README.md. XDPW may point at an alternative xdg-desktop-portal-wlr binary.

rig_pids=()

rig_wait_for() { # path, tries
	local i
	for i in $(seq "${2:-50}"); do [ -e "$1" ] && return 0; sleep 0.1; done
	echo "rig: timed out waiting for $1" >&2
	return 1
}

rig_up() {
	RIG=$1
	mkdir -p "$RIG"
	export XDG_RUNTIME_DIR=$RIG/run XDG_CONFIG_HOME=$RIG/config HOME=$RIG/home
	unset WAYLAND_DISPLAY DISPLAY SWAYSOCK PULSE_RUNTIME_PATH
	export PULSE_SERVER=unix:$XDG_RUNTIME_DIR/pulse/native
	mkdir -m 700 "$XDG_RUNTIME_DIR" || return 1
	mkdir -p "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME/xdg-desktop-portal-wlr" "$HOME"
	chmod 700 "$XDG_RUNTIME_DIR"
	cat > "$XDG_CONFIG_HOME/xdg-desktop-portal-wlr/config" <<-EOF
	[screencast]
	output_name=HEADLESS-1
	chooser_type=none
	max_fps=30
	EOF
	cat > "$RIG/sway.conf" <<-EOF
	output HEADLESS-1 resolution ${RIG_SIZE:-1280x720} position 0,0
	xwayland disable
	default_border none
	EOF
	export DBUS_SESSION_BUS_ADDRESS=unix:path=$XDG_RUNTIME_DIR/bus
	dbus-daemon --session --nofork --nopidfile --address="$DBUS_SESSION_BUS_ADDRESS" > "$RIG/dbus.log" 2>&1 &
	rig_pids+=($!)
	rig_wait_for "$XDG_RUNTIME_DIR/bus" || return 1
	export XDG_CURRENT_DESKTOP=sway XDG_SESSION_TYPE=wayland
	WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_RENDERER=pixman sway -c "$RIG/sway.conf" > "$RIG/sway.log" 2>&1 &
	rig_pids+=($!)
	rig_wait_for "$XDG_RUNTIME_DIR/wayland-1" || return 1
	export WAYLAND_DISPLAY=wayland-1
	pipewire > "$RIG/pipewire.log" 2>&1 &
	rig_pids+=($!)
	rig_wait_for "$XDG_RUNTIME_DIR/pipewire-0" || return 1
	wireplumber > "$RIG/wireplumber.log" 2>&1 &
	rig_pids+=($!)
	pipewire-pulse > "$RIG/pipewire-pulse.log" 2>&1 &
	rig_pids+=($!)
	rig_wait_for "$XDG_RUNTIME_DIR/pulse/native" || return 1
	local i
	for i in $(seq 50); do pactl info >/dev/null 2>&1 && break; sleep 0.1; done
	# A virtual speaker (its .monitor is the "desktop audio") and a virtual microphone.
	pactl load-module module-null-sink sink_name=rig_speaker sink_properties=device.description=RigSpeaker >/dev/null
	pactl set-default-sink rig_speaker
	pactl load-module module-null-sink sink_name=rig_micfeed sink_properties=device.description=RigMicFeed >/dev/null
	pactl load-module module-remap-source master=rig_micfeed.monitor source_name=rig_mic >/dev/null
	pactl set-default-source rig_mic
	"${XDPW:-/usr/libexec/xdg-desktop-portal-wlr}" -l DEBUG > "$RIG/xdpw.log" 2>&1 &
	RIG_XDPW_PID=$!
	rig_pids+=($!)
	# Let the explicit backend claim its name before portal auto-activation can race it.
	gdbus wait --session --timeout 10 org.freedesktop.impl.portal.desktop.wlr || return 1
	"${XDP_LIBEXEC:-/usr/libexec}/xdg-desktop-portal" -r > "$RIG/xdp.log" 2>&1 &
	rig_pids+=($!)
	for i in $(seq 50); do
		gdbus call --session -d org.freedesktop.portal.Desktop -o /org/freedesktop/portal/desktop \
			-m org.freedesktop.DBus.Properties.Get org.freedesktop.portal.ScreenCast version >/dev/null 2>&1 && break
		sleep 0.2
	done
	gdbus call --session -d org.freedesktop.portal.Desktop -o /org/freedesktop/portal/desktop \
		-m org.freedesktop.DBus.Properties.Get org.freedesktop.portal.ScreenCast version >/dev/null || return 1
	if [ -n "${RIG_MEDIA:-}" ]; then
		# Synchronised flash and beep media: picture on the output, sound into the virtual speaker.
		gst-launch-1.0 filesrc location="$RIG_MEDIA" ! decodebin name=d d. ! queue ! videoconvert ! waylandsink \
			d. ! queue ! audioconvert ! audioresample ! pulsesink device=rig_speaker > "$RIG/pattern.log" 2>&1 &
		rig_pids+=($!)
	else
		# Moving ball with the frame number, drawn by a Wayland client on the headless output.
		gst-launch-1.0 videotestsrc pattern=ball is-live=true ! video/x-raw,width=1280,height=720,framerate=30/1 \
			! timeoverlay time-mode=buffer-count font-desc="Sans 48" ! videoconvert ! waylandsink > "$RIG/pattern.log" 2>&1 &
		rig_pids+=($!)
		# Desktop audio: a tone into the virtual speaker.
		gst-launch-1.0 audiotestsrc freq=440 volume=0.3 is-live=true ! pulsesink device=rig_speaker > "$RIG/tone.log" 2>&1 &
		rig_pids+=($!)
	fi
	# Microphone: a different tone into the virtual microphone.
	gst-launch-1.0 audiotestsrc freq=880 volume=0.3 is-live=true ! pulsesink device=rig_micfeed > "$RIG/mic.log" 2>&1 &
	rig_pids+=($!)
	sleep 1
}

rig_down() {
	local p
	for p in "${rig_pids[@]}"; do kill "$p" 2>/dev/null || true; done
	sleep 0.5
	for p in "${rig_pids[@]}"; do kill -9 "$p" 2>/dev/null || true; done
	wait 2>/dev/null
	rig_pids=()
}
