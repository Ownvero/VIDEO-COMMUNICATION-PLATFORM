import { useEffect, useRef, useState } from "react";
import {
  AudioLines,
  Camera,
  ChevronDown,
  Mic,
  MicOff,
  Monitor,
  Pause,
  Play,
  SlidersHorizontal,
  Square,
  Video,
  Volume2,
  VolumeX,
  StopCircle,
} from "lucide-react";
import { record, release, initial } from "./capture.ts";
import type { CaptureOptions, Session, Mode } from "./capture.ts";
import { fmt } from "./model.ts";
import type { Project } from "./contracts.ts";
import {
  Icon,
  Modal,
  Notice,
  Slider,
  errorText,
  useEscapeError,
} from "./ui.tsx";
const modes: Mode[] = ["Screen", "Screen + camera", "Camera", "Audio"];
function Options({
  o,
  change,
  close,
}: {
  o: CaptureOptions;
  change: (v: Partial<CaptureOptions>) => void;
  close: () => void;
}) {
  const [devices, set] = useState<MediaDeviceInfo[]>([]),
    [stream, preview] = useState<MediaStream>();
  const { error, run } = useEscapeError();
  const camera = o.mode.toLowerCase().includes("camera"),
    mic = o.mic || o.mode === "Audio";
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLMeterElement>(null);
  useEffect(() => {
    if (navigator.mediaDevices?.enumerateDevices)
      run(async () => set(await navigator.mediaDevices.enumerateDevices()));
  }, []);
  useEffect(() => {
    if (!stream) return;
    if (video.current) video.current.srcObject = stream;
    const ctx = stream.getAudioTracks().length ? new AudioContext() : null;
    const analyser = ctx?.createAnalyser(),
      samples = new Uint8Array(256);
    if (analyser) ctx!.createMediaStreamSource(stream).connect(analyser);
    const timer = setInterval(() => {
      if (analyser && audio.current) {
        analyser.getByteFrequencyData(samples);
        audio.current.value = Math.max(...samples);
      }
    }, 100);
    return () => {
      clearInterval(timer);
      release(stream);
      void ctx?.close();
    };
  }, [stream]);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  function test() {
    if (stream) {
      preview(undefined);
      return;
    }
    run(async () => {
      const input = await navigator.mediaDevices.getUserMedia({
        video: camera ? { deviceId: o.cameraId || undefined } : false,
        audio: mic ? { deviceId: o.micId || undefined } : false,
      });
      if (!mounted.current) {
        release(input);
        return;
      }
      preview(input);
      set(await navigator.mediaDevices.enumerateDevices());
    });
  }
  function select(
    kind: "audioinput" | "videoinput",
    key: "cameraId" | "micId",
  ) {
    return (
      <select
        aria-label={key === "cameraId" ? "Camera device" : "Microphone device"}
        value={o[key]}
        onChange={(e) => {
          preview(undefined);
          change({ [key]: e.target.value });
        }}
      >
        <option value="">System default</option>
        {devices
          .filter(
            (d) => d.kind === kind && d.deviceId && d.deviceId !== "default",
          )
          .map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || "Device " + (i + 1)}
            </option>
          ))}
      </select>
    );
  }
  return (
    <Modal title="Recording settings" close={close}>
      <div className="stack">
        <Notice error={error} />
        <div className="row fields">
          {o.mode !== "Audio" && (
            <>
              <label>
                Resolution
                <select
                  value={o.height}
                  onChange={(e) => change({ height: +e.target.value })}
                >
                  {[720, 1080, 1440, 2160].map((n) => (
                    <option key={n} value={n}>
                      Up to {n}p
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Frame rate
                <select
                  value={o.fps}
                  onChange={(e) => change({ fps: +e.target.value })}
                >
                  {[24, 30, 60].map((n) => (
                    <option key={n} value={n}>
                      {n} fps
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label>
            Countdown
            <select
              value={o.countdown}
              onChange={(e) => change({ countdown: +e.target.value })}
            >
              {[0, 3, 5, 10].map((n) => (
                <option key={n} value={n}>
                  {n ? n + " sec" : "Off"}
                </option>
              ))}
            </select>
          </label>
        </div>
        {o.mode.startsWith("Screen") && (
          <>
            <label className="check">
              <input
                type="checkbox"
                checked={o.system}
                onChange={(e) => change({ system: e.target.checked })}
              />
              Request shared audio
            </label>
            <small>
              Available sources and sound depend on the system picker. Recording
              resolution depends on your device.
            </small>
          </>
        )}
        {camera && <label>Camera{select("videoinput", "cameraId")}</label>}
        {mic && <label>Microphone{select("audioinput", "micId")}</label>}
        {!!(camera || mic) && (
          <button onClick={test}>
            {stream ? "Stop preview" : "Test selected devices"}
          </button>
        )}
        {stream && camera && <video ref={video} autoPlay muted playsInline />}
        {stream && mic && (
          <meter aria-label="Microphone level" ref={audio} max={255} />
        )}
        {o.mode === "Screen + camera" && (
          <>
            <div className="row fields">
              <label>
                Camera shape
                <select
                  value={o.shape}
                  onChange={(e) =>
                    change({ shape: e.target.value as CaptureOptions["shape"] })
                  }
                >
                  <option>Circle</option>
                  <option>Square</option>
                </select>
              </label>
              <label>
                Camera position
                <select
                  value={o.position}
                  onChange={(e) =>
                    change({
                      position: e.target.value as CaptureOptions["position"],
                    })
                  }
                >
                  {["Top left", "Top right", "Bottom left", "Bottom right"].map(
                    (v) => (
                      <option key={v}>{v}</option>
                    ),
                  )}
                </select>
              </label>
            </div>
            <Slider
              name="Camera size"
              min={10}
              max={50}
              suffix="%"
              value={o.size}
              change={(size) => change({ size })}
            />
            <small>
              {o.separate
                ? "Reposition the camera in Studio after recording."
                : "Camera is composited into the video. Keep this tab visible for smooth capture."}
            </small>
          </>
        )}
        {o.mode !== "Audio" &&
          (mic || o.system || o.mode === "Screen + camera") && (
            <>
              <label className="check">
                <input
                  type="checkbox"
                  checked={o.separate}
                  onChange={(e) => change({ separate: e.target.checked })}
                />
                Record separate tracks
              </label>
              <small>
                Keep each selected input as a local source for editing. Uses
                more encoders and disk space.
              </small>
            </>
          )}
        <label>
          Speaker notes
          <textarea
            placeholder="Add a script to read while recording"
            value={o.script}
            onChange={(e) => change({ script: e.target.value })}
          />
        </label>
        <button className="primary" onClick={close}>
          Done
        </button>
      </div>
    </Modal>
  );
}
function Active({ session, script }: { session: Session; script: string }) {
  const [time, show] = useState(0),
    [paused, pause] = useState(false),
    [scroll, auto] = useState(false),
    [stopped, stop] = useState(false);
  const video = useRef<HTMLVideoElement>(null),
    meter = useRef<HTMLMeterElement>(null),
    notes = useRef<HTMLDivElement>(null);
  const toggle = () => {
    paused ? session.resume() : session.pause();
    pause(!paused);
  };
  useEffect(() => {
    if (video.current) video.current.srcObject = session.preview;
    const interval = window.setInterval(() => {
      show(session.elapsed());
      if (meter.current) meter.current.value = session.level();
      if (notes.current && scroll && !paused) notes.current.scrollTop += 2;
    }, 100);
    const handler = (e: KeyboardEvent) => {
      if (e.altKey && e.code === "KeyP") {
        e.preventDefault();
        toggle();
      }
      if (e.altKey && e.code === "KeyS") {
        e.preventDefault();
        session.stop();
        stop(true);
      }
    };
    const leave = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("keydown", handler);
    window.addEventListener("beforeunload", leave);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("keydown", handler);
      window.removeEventListener("beforeunload", leave);
    };
  }, [paused, scroll]);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label="Recording in progress"
      className="activeCapture"
      onCancel={(e) => e.preventDefault()}
    >
      <div className="stack">
        <div className="between">
          <h2>
            <span className="recordDot" />
            {stopped ? "Saving" : paused ? "Paused" : "Recording"}
          </h2>
          <time>{fmt(time, true)}</time>
        </div>
        {session.warning && <p className="hint">{session.warning}</p>}
        {!!session.preview.getVideoTracks().length && (
          <video ref={video} muted playsInline autoPlay />
        )}
        {!!session.preview.getAudioTracks().length && (
          <meter aria-label="Audio level" ref={meter} max="1" />
        )}
        {script && (
          <>
            <div className="notes" ref={notes}>
              {script}
            </div>
            <button onClick={() => auto(!scroll)}>
              {scroll ? "Stop scrolling" : "Scroll script"}
            </button>
          </>
        )}
        <div className="row fields">
          <button disabled={stopped} onClick={toggle}>
            {paused ? <Play /> : <Pause />}
            {paused ? "Resume" : "Pause"} <kbd>⌥ P</kbd>
          </button>
          <button
            disabled={stopped}
            className="primary"
            onClick={() => {
              session.stop();
              stop(true);
            }}
          >
            <Square fill="currentColor" />
            Stop <kbd>⌥ S</kbd>
          </button>
        </div>
      </div>
    </dialog>
  );
}
export function Recorder({
  complete,
  refresh,
}: {
  complete: (p: Project) => void;
  refresh: () => void;
}) {
  const [o, set] = useState(initial),
    [settings, open] = useState(false),
    [busy, wait] = useState(""),
    [session, active] = useState<Session>(),
    [error, warn] = useState("");
  const scope = useRef<AbortController | null>(null);
  const change = (v: Partial<CaptureOptions>) => set({ ...o, ...v });
  const display = o.mode.startsWith("Screen");
  async function start() {
    warn("");
    wait("Waiting for permission…");
    const controller = (scope.current = new AbortController());
    try {
      const s = await record(
        o,
        (n) => wait("Starting in " + n + "…"),
        controller.signal,
      );
      active(s);
      wait("");
      const p = await s.done;
      active(undefined);
      complete(p);
    } catch (e) {
      if (!controller.signal.aborted) warn(errorText(e));
      refresh();
    } finally {
      active(undefined);
      wait("");
    }
  }
  useEffect(
    () => () => {
      scope.current?.abort();
    },
    [],
  );
  return (
    <>
      <section className="recorder" aria-label="Recorder">
        <div className="recordControls">
          <h2>New recording</h2>
          <div className="row inputs">
            <label className="mode">
              {display ? (
                <Monitor />
              ) : o.mode === "Camera" ? (
                <Camera />
              ) : (
                <AudioLines />
              )}
              <select
                aria-label="Recording mode"
                value={o.mode}
                onChange={(e) => change({ mode: e.target.value as Mode })}
              >
                {modes.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
              <ChevronDown />
            </label>
            {o.mode !== "Audio" && (
              <button
                aria-label="Microphone"
                aria-pressed={o.mic}
                onClick={() => change({ mic: !o.mic })}
              >
                {o.mic ? <Mic /> : <MicOff />}Mic {o.mic ? "on" : "off"}
              </button>
            )}
            <Icon label="Recording settings" onClick={() => open(true)}>
              <SlidersHorizontal />
            </Icon>
          </div>
          <div className="row">
            <button className="recordButton" onClick={start}>
              <span />
              Start recording
            </button>
            <small>
              {o.mode !== "Audio" && o.height + "p · " + o.fps + " fps"}
              {o.countdown > 0 && " · " + o.countdown + "s delay"}
            </small>
          </div>
        </div>
      </section>
      <Notice error={error} />
      {settings && <Options o={o} change={change} close={() => open(false)} />}
      {busy && (
        <Modal
          title={busy}
          close={() => {
            scope.current?.abort();
            wait("");
          }}
        >
          <p>Choose only content you have permission to record.</p>
        </Modal>
      )}
      {session && <Active session={session} script={o.script} />}
    </>
  );
}
