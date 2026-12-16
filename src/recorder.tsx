import { stagingAccount } from "./liveUpload.ts";
import { nativeStudio } from "./runtime.ts";
import { useEffect, useRef, useState } from "react";
import {
  AudioLines,
  BookmarkPlus,
  RotateCcw,
  Sparkles,
  ArrowUpRight,
  Camera,
  ChevronDown,
  Layers,
  Mic,
  MicOff,
  Monitor,
  Pause,
  Play,
  SlidersHorizontal,
  Square,
  Subtitles,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  record,
  release,
  initial,
  micConstraints,
  supportsVp9,
  mimeFor,
  permissionError,
  type Preparation,
} from "./capture.ts";
import { CaptureProbe } from "./captureProbe.tsx";
import { FloatingControls } from "./floating.tsx";
import { PrepareFrame, LiveTools } from "./recordingTools.tsx";
import {
  browserSpeechSupported,
  startBrowserSpeech,
  type LiveCaptionSession,
} from "./liveCaptions.ts";
import "./recording.css";
import type { CaptureOptions, Session, Mode } from "./capture.ts";
import { duration, fmt } from "./model.ts";
import { save } from "./store.ts";
import type { Cue, Project } from "./contracts.ts";
import {
  Icon,
  extension,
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
  const [testing, busy] = useState(false);
  const [calibrating, calibrate] = useState(false);
  const [checking, check] = useState(false);
  const accountRequest = useRef<AbortController | null>(null);
  useEffect(() => () => accountRequest.current?.abort(), []);
  function stage(enable: boolean) {
    if (!enable) {
      change({ stagingOwner: undefined });
      return;
    }
    const request = (accountRequest.current = new AbortController());
    run(async () => {
      check(true);
      try {
        const owner = await stagingAccount();
        if (!request.signal.aborted) change({ stagingOwner: owner });
      } finally {
        check(false);
      }
    });
  }
  const camera = o.mode.toLowerCase().includes("camera"),
    mic = o.mic || o.mode === "Audio";
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLMeterElement>(null);
  const inventory = useRef(0);
  async function listDevices() {
    const request = ++inventory.current;
    const list = await navigator.mediaDevices.enumerateDevices();
    if (request === inventory.current) set(list);
  }
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media?.enumerateDevices) return;
    const refresh = () => run(listDevices);
    refresh();
    media.addEventListener("devicechange", refresh);
    return () => {
      inventory.current++;
      media.removeEventListener("devicechange", refresh);
    };
  }, []);
  useEffect(() => {
    if (!stream) return;
    if (video.current) video.current.srcObject = stream;
    const stopped = () => preview(undefined);
    const tracks = stream.getTracks();
    tracks.forEach((track) => track.addEventListener("ended", stopped));
    if (tracks.some((track) => track.readyState === "ended")) stopped();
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
      tracks.forEach((track) => track.removeEventListener("ended", stopped));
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
    if (testing) return;
    busy(true);
    run(async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia)
          throw Error(
            "Device preview needs a supported browser over HTTPS or localhost.",
          );
        const input = await navigator.mediaDevices.getUserMedia({
          video: camera
            ? { deviceId: o.cameraId ? { exact: o.cameraId } : undefined }
            : false,
          audio: mic ? micConstraints(o) : false,
        });
        if (!mounted.current) {
          release(input);
          return;
        }
        preview(input);
        await listDevices();
      } catch (e) {
        throw permissionError(
          e,
          camera && mic
            ? "camera and microphone"
            : camera
              ? "camera"
              : "microphone",
        );
      } finally {
        busy(false);
      }
    });
  }
  function select(
    kind: "audioinput" | "videoinput",
    key: "cameraId" | "micId",
  ) {
    return (
      <select
        aria-label={key === "cameraId" ? "Camera device" : "Microphone device"}
        disabled={testing}
        value={o[key]}
        onChange={(e) => {
          preview(undefined);
          change({ [key]: e.target.value });
        }}
      >
        <option value="">System default</option>
        {o[key] &&
          !devices.some((d) => d.kind === kind && d.deviceId === o[key]) && (
            <option value={o[key]} disabled>
              Selected device unavailable
            </option>
          )}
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
      <div className="stack recordPreferences">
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
                      Up to {n}p{n === 2160 ? " (4K)" : ""}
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
        {o.mode !== "Audio" && (supportsVp9() || o.codec === "vp9") && (
          <div className="recordFeature">
            <label>
              Video codec
              <select
                value={o.codec}
                aria-describedby="codecHelp"
                onChange={(e) =>
                  change({ codec: e.target.value as CaptureOptions["codec"] })
                }
              >
                <option value="auto">Automatic</option>
                <option value="vp9" disabled={!supportsVp9()}>
                  VP9 · WebM
                </option>
              </select>
            </label>
            <small id="codecHelp">
              Automatic checks browser support and power efficiency. Test a
              short take before a long recording.
            </small>
          </div>
        )}
        {o.mode !== "Audio" && (
          <CaptureProbe
            key={[o.height, o.fps, o.codec].join("-")}
            profile={o}
            change={change}
            disabled={testing || !!stream}
            running={calibrating}
            busy={calibrate}
          />
        )}
        {o.mode !== "Audio" && (
          <div className="recordFeature">
            <label className="check">
              <input
                type="checkbox"
                checked={o.adaptive}
                onChange={(e) => change({ adaptive: e.target.checked })}
              />
              Reduce fps under load
            </label>
            <small>
              Allow a lower frame rate when the encoder falls behind. Resolution
              stays the same.
            </small>
          </div>
        )}
        {o.mode !== "Audio" && (
          <div className="recordFeature">
            <label className="check">
              <input
                type="checkbox"
                checked={o.markup}
                onChange={(e) => change({ markup: e.target.checked })}
              />
              Frame, mask and draw
            </label>
            <small>
              Choose a region and cover private details before recording. Draw
              and highlight live in the preview.
            </small>
          </div>
        )}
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
        {mic && (
          <label className="check">
            <input
              type="checkbox"
              disabled={testing}
              checked={o.cleanupMic}
              onChange={(e) => {
                preview(undefined);
                change({ cleanupMic: e.target.checked });
              }}
            />
            Request noise reduction and echo cancellation
          </label>
        )}
        {!!(camera || mic) && (
          <button onClick={test} disabled={testing || calibrating}>
            {testing
              ? "Waiting for permission…"
              : stream
                ? "Stop preview"
                : "Test selected devices"}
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
          (mic ||
            (o.mode.startsWith("Screen") && o.system) ||
            o.mode === "Screen + camera") && (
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
        {mic && browserSpeechSupported() && (
          <div className="recordFeature">
            <label className="check">
              <input
                type="checkbox"
                checked={!!o.liveCaptions}
                onChange={(e) => change({ liveCaptions: e.target.checked })}
              />
              Live browser captions (free)
            </label>
            <small>
              Automatically transcribes your microphone into timed Studio
              captions while recording.
            </small>
          </div>
        )}
        <label>
          Speaker notes
          <textarea
            placeholder="Add a script to read while recording"
            value={o.script}
            onChange={(e) => change({ script: e.target.value })}
          />
        </label>
        {o.markup && o.mode !== "Audio" && (
          <small>
            Keep Ownvero visible while recording. Choose a different tab or
            window to avoid capturing this preview.
          </small>
        )}
        {!extension && !nativeStudio && (
          <div className="recordFeature">
            <label className="check">
              <input
                type="checkbox"
                checked={!!o.stagingOwner}
                disabled={checking || o.separate}
                onChange={(e) => stage(e.target.checked)}
              />
              Upload to this server while recording
            </label>
            <small>
              {checking ? (
                "Checking account…"
              ) : o.separate ? (
                "Combine tracks to use private uploads."
              ) : (
                <>
                  Send the original, including retakes, to{" "}
                  {o.stagingOwner ?? "your workspace"} for this recording only.
                  No link is created until you share. Offline fragments upload
                  when you reconnect.
                </>
              )}
            </small>
          </div>
        )}
        <button className="primary" disabled={checking} onClick={close}>
          Done
        </button>
      </div>
    </Modal>
  );
}
function Sound({
  source,
  change,
}: {
  source: Session["sounds"][number];
  change: () => void;
}) {
  const meter = useRef<HTMLMeterElement>(null);
  const muted = !source.track.enabled;
  useEffect(() => {
    const timer = setInterval(() => {
      if (meter.current)
        meter.current.value = source.track.enabled ? source.level() : 0;
    }, 80);
    return () => clearInterval(timer);
  }, [source]);
  const Symbol =
    source.name === "Microphone"
      ? muted
        ? MicOff
        : Mic
      : muted
        ? VolumeX
        : Volume2;
  return (
    <div className="captureSound">
      <Icon
        label={(muted ? "Unmute " : "Mute ") + source.name.toLowerCase()}
        onClick={change}
      >
        <Symbol />
      </Icon>
      <div>
        <small>
          {source.name}
          {muted ? " · Muted" : ""}
        </small>
        <meter aria-label={source.name + " level"} ref={meter} max={1} />
      </div>
    </div>
  );
}

function AudioPreview({
  session,
  paused,
}: {
  session: Session;
  paused: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current!.getContext("2d")!;
    const samples = Array<number>(96).fill(0);
    const interval = setInterval(() => {
      if (paused) return;
      samples.shift();
      samples.push(session.level());
      ctx.clearRect(0, 0, 960, 220);
      samples.forEach((value, i) => {
        ctx.fillStyle = i > 85 ? "#ff624d" : "#cfccd7";
        const h = Math.max(4, value * 208);
        ctx.beginPath();
        ctx.roundRect(i * 10, 110 - h / 2, 6, h, 3);
        ctx.fill();
      });
    }, 60);
    return () => clearInterval(interval);
  }, [paused, session]);
  return (
    <canvas
      ref={canvas}
      width={960}
      height={220}
      aria-label="Live audio levels"
      className="voiceHistory"
    />
  );
}

function Active({
  session,
  script,
  liveCaptions = false,
  onCues,
}: {
  session: Session;
  script: string;
  liveCaptions?: boolean;
  onCues?: (cues: Cue[]) => void;
}) {
  const [marks, count] = useState(0),
    [from, begin] = useState(0);
  const [time, show] = useState(0),
    [paused, pause] = useState(false),
    [scroll, auto] = useState(false),
    [speed, rate] = useState(20),
    [stopped, stop] = useState(false),
    [warning, warn] = useState(""),
    [interim, setInterim] = useState(""),
    [quality, updateQuality] = useState(session.status()),
    [staging, report] = useState(session.staging?.()),
    [resolution, setResolution] = useState("");
  const video = useRef<HTMLVideoElement>(null),
    notes = useRef<HTMLDivElement>(null),
    speech = useRef<LiveCaptionSession | null>(null);
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!liveCaptions || !browserSpeechSupported()) return;
    try {
      const s = startBrowserSpeech({
        clock: () => session.elapsed(),
        onCue: () => onCues?.(s.cues()),
        onInterim: setInterim,
      });
      speech.current = s;
      return () => {
        s.stop();
        onCues?.(s.cues());
        speech.current = null;
      };
    } catch {
      return;
    }
  }, [session, liveCaptions]);
  function mute(source: Session["sounds"][number]) {
    source.track.enabled = !source.track.enabled;
    redraw((value) => value + 1);
  }
  const toggle = () => {
    if (stopped) return;
    if (paused) {
      session.resume();
      speech.current?.resume();
    } else {
      session.pause();
      speech.current?.pause();
    }
    pause(!paused);
  };
  function finish() {
    if (speech.current) {
      speech.current.stop();
      onCues?.(speech.current.cues());
    }
    session.stop();
    stop(true);
  }
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    if (video.current) video.current.srcObject = session.preview;
    return () => d.close();
  }, [session]);
  useEffect(() => {
    const interval = window.setInterval(() => {
      show(session.elapsed());
      warn([session.interrupted(), session.warning].filter(Boolean).join(" "));
      updateQuality(session.status());
      report(session.staging?.());
      if (notes.current && scroll && !paused && !stopped)
        notes.current.scrollTop += speed / 10;
    }, 100);
    const handler = (e: KeyboardEvent) => {
      if (e.repeat || !e.altKey) return;
      if (e.code === "KeyB" && !stopped && !paused) {
        e.preventDefault();
        count(session.bookmark());
      }
      if (e.code === "KeyP") {
        e.preventDefault();
        toggle();
      }
      if (e.code === "KeyS") {
        e.preventDefault();
        finish();
      }
      if (e.code === "KeyM") {
        const mic = dialog.current?.querySelector<HTMLButtonElement>(
          'button[aria-label$=" microphone"]',
        );
        if (mic) {
          e.preventDefault();
          mic.click();
        }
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
  }, [paused, scroll, speed, stopped, session]);
  const preview = (
    <video
      ref={video}
      muted
      playsInline
      autoPlay
      onLoadedMetadata={(e) => {
        const v = e.currentTarget;
        setResolution(v.videoWidth + " × " + v.videoHeight);
      }}
    />
  );
  return (
    <dialog
      ref={dialog}
      aria-label="Recording in progress"
      className="activeCapture recordSession"
      onCancel={(e) => e.preventDefault()}
    >
      <div className={"recorderDeck" + (script ? " withScript" : "")}>
        <div className="recordSpace">
          <div className="between wrap">
            <div className="row">
              <h2>
                <span className="recordDot" />
                {stopped ? "Saving" : paused ? "Paused" : "Recording"}
              </h2>
              <time>{fmt(Math.max(0, time - from), true)}</time>
              <FloatingControls
                session={session}
                time={Math.max(0, time - from)}
                paused={paused}
                stopped={stopped}
                toggle={toggle}
                finish={finish}
                mute={mute}
                mark={() => count(session.bookmark())}
                marks={marks}
                warning={warning || session.warning}
              />
              {from > 0 && <small>Retake · original retained</small>}
            </div>
            <small>
              {resolution}
              {quality && <span className="captureQuality"> · {quality}</span>}
              {session.separate ? " · Separate tracks" : ""}
              {staging && (
                <>
                  {" "}
                  · <span>{staging}</span>
                </>
              )}
            </small>
          </div>
          {(warning || session.warning) && (
            <p className="hint" role="status">
              {warning || session.warning}
            </p>
          )}
          {session.board ? (
            <LiveTools board={session.board}>{preview}</LiveTools>
          ) : session.preview.getVideoTracks().length ? (
            preview
          ) : (
            <AudioPreview session={session} paused={paused} />
          )}
          {interim && (
            <p className="hint" role="status">
              <Subtitles /> {interim}
            </p>
          )}
          <div className="captureActions">
            <div className="row wrap">
              {session.sounds.map((s) => (
                <Sound key={s.name} source={s} change={() => mute(s)} />
              ))}
              {!session.sounds.length && (
                <small>
                  <VolumeX /> No audio
                </small>
              )}
            </div>
            <div className="row">
              <button
                disabled={paused || stopped || marks >= 80}
                aria-label="Mark chapter"
                title="Mark chapter (Alt B)"
                onClick={() => count(session.bookmark())}
              >
                <BookmarkPlus />{" "}
                {marks || <span className="markerLabel">Mark</span>}
              </button>
              <Icon
                label="Start over from here"
                disabled={stopped || time < 0.2}
                onClick={() => {
                  if (
                    confirm(
                      "Keep recording from here? Studio will trim the earlier take and reset chapter marks. Undo in Studio restores the original recording. The full source stays in your editable archive.",
                    )
                  ) {
                    const startAt = session.keepFromHere();
                    begin(startAt);
                    speech.current?.reset(startAt);
                    onCues?.([]);
                    count(0);
                  }
                }}
              >
                <RotateCcw />
              </Icon>
              <button disabled={stopped} onClick={toggle}>
                {paused ? <Play /> : <Pause />}
                {paused ? "Resume" : "Pause"}
                <kbd>⌥ P</kbd>
              </button>
              <button disabled={stopped} className="primary" onClick={finish}>
                <Square fill="currentColor" />
                Stop<kbd>⌥ S</kbd>
              </button>
            </div>
          </div>
        </div>
        {script && (
          <aside className="readAlong">
            <h3>Speaker notes</h3>
            <div className="notes" tabIndex={0} ref={notes}>
              {script}
            </div>
            <div className="between">
              <button onClick={() => auto(!scroll)}>
                {scroll ? "Stop scrolling" : "Scroll script"}
              </button>
              <select
                aria-label="Script speed"
                value={speed}
                onChange={(e) => rate(+e.target.value)}
              >
                <option value={10}>Slow</option>
                <option value={20}>Normal</option>
                <option value={40}>Fast</option>
              </select>
            </div>
          </aside>
        )}
      </div>
    </dialog>
  );
}
export function Recorder({
  tour,
  complete,
  refresh,
}: {
  tour: () => void;
  complete: (p: Project) => void;
  refresh: () => void;
}) {
  const [o, set] = useState(initial),
    [settings, open] = useState(false),
    [busy, wait] = useState(""),
    [session, active] = useState<Session>(),
    [saved, showSaved] = useState<{
      project: Project;
      reason: string;
      early: boolean;
    }>(),
    [setup, prepare] = useState<Preparation>(),
    [error, warn] = useState("");
  const scope = useRef<AbortController | null>(null);
  const capturedCues = useRef<Cue[]>([]);
  const change = (v: Partial<CaptureOptions>) =>
    set((old) => ({
      ...old,
      ...v,
      ...((v.separate ?? old.separate) ? { stagingOwner: undefined } : {}),
    }));
  const display = o.mode.startsWith("Screen");
  const unavailable = !navigator.mediaDevices
    ? "For recording, open Ownvero on HTTPS or localhost. You can still import a file."
    : !mimeFor(o.mode === "Audio") &&
        !(o.mode !== "Audio" && o.codec === "vp9" && supportsVp9())
      ? "This browser cannot record in this mode. Import a file or record with desktop Chrome."
      : display && !navigator.mediaDevices.getDisplayMedia
        ? "Screen capture is unavailable here. Choose Camera or Audio, or import a file."
        : "";
  function cancel() {
    scope.current?.abort();
    scope.current = null;
    wait("");
    prepare(undefined);
  }
  async function start() {
    if (scope.current) return;
    warn("");
    wait("Waiting for permission…");
    const controller = (scope.current = new AbortController());
    change({ stagingOwner: undefined });
    try {
      const s = await record(
        o,
        (n) => wait("Starting in " + n + "…"),
        controller.signal,
        (p) => {
          if (!controller.signal.aborted) {
            wait("");
            prepare(p);
          }
        },
        (message) => {
          if (!controller.signal.aborted) {
            prepare(undefined);
            wait(message);
          }
        },
      );
      if (controller.signal.aborted) {
        s.stop();
        void s.done.catch(() => {});
        return;
      }
      capturedCues.current = [];
      active(s);
      wait("");
      let p = await s.done;
      if (capturedCues.current.length) {
        const total = duration(p.edit.clips);
        const cues = capturedCues.current
          .map((c) => ({
            ...c,
            start: Math.max(0, Math.min(c.start, total)),
            end: Math.max(0, Math.min(c.end, total)),
          }))
          .filter((c) => c.end > c.start && c.text.trim());
        if (cues.length) {
          p = {
            ...p,
            edit: {
              ...p.edit,
              cues,
              layout: { ...p.edit.layout, captions: true },
            },
          };
          await save(p);
        }
      }
      active(undefined);
      const early = s.stopReason();
      const reason = [early, s.qualityWarning()].filter(Boolean).join(" ");
      if (reason) showSaved({ project: p, reason, early: !!early });
      else complete(p);
    } catch (e) {
      if (!controller.signal.aborted) warn(errorText(e));
      refresh();
    } finally {
      if (scope.current === controller) {
        scope.current = null;
        active(undefined);
        prepare(undefined);
        wait("");
      }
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
          {typeof MediaRecorder !== "undefined" && navigator.mediaDevices && (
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
                  aria-pressed={o.mic}
                  onClick={() => change({ mic: !o.mic })}
                >
                  {o.mic ? <Mic /> : <MicOff />}
                  <span>
                    Microphone{" "}
                    <span aria-hidden="true">{o.mic ? "on" : "off"}</span>
                  </span>
                </button>
              )}
              {o.mode === "Screen + camera" && (
                <button
                  aria-pressed={o.separate}
                  title="Keep screen and camera as editable tracks for split-screen and layout switching in Studio"
                  onClick={() => change({ separate: !o.separate })}
                >
                  <Layers />
                  <span>Separate tracks</span>
                </button>
              )}
              <Icon label="Recording settings" onClick={() => open(true)}>
                <SlidersHorizontal />
              </Icon>
            </div>
          )}
          {unavailable ? (
            <p className="captureUnavailable" role="status">
              {unavailable}
            </p>
          ) : (
            <div className="row">
              <button className="recordButton" onClick={start}>
                <span />
                Start recording
              </button>
              <small>
                {o.mode !== "Audio" && o.height + "p · " + o.fps + " fps"}
                {o.mode === "Audio" && "Microphone"}
                {o.mode !== "Audio" && o.codec === "vp9" && " · VP9"}
                {o.countdown > 0 && " · " + o.countdown + "s delay"}
                {o.mode !== "Audio" && o.markup && " · Markup"}
                {o.liveCaptions && (o.mic || o.mode === "Audio") && " · Live captions"}
                {o.stagingOwner && (
                  <>
                    {" "}
                    · <span>Private staging upload</span>
                  </>
                )}
              </small>
            </div>
          )}
        </div>
        <button
          className="tourLaunch"
          aria-describedby="walkthroughDuration"
          onClick={tour}
        >
          <span>
            <Sparkles />
          </span>
          <span>
            <strong>Try Smart edit</strong>
            <small id="walkthroughDuration" aria-hidden="true">
              16-second walkthrough
            </small>
          </span>
          <ArrowUpRight />
        </button>
      </section>
      <Notice error={error} />
      {settings && <Options o={o} change={change} close={() => open(false)} />}
      {busy && (
        <Modal title={busy} close={cancel}>
          <p>
            Choose only content you have permission to record.{" "}
            {display &&
              o.system &&
              "Select a source that offers audio, then enable sound in the picker."}
          </p>
          <button className="cancelSetup" onClick={cancel}>
            Cancel recording
          </button>
        </Modal>
      )}
      {setup && <PrepareFrame setup={setup} cancel={cancel} />}
      {session && (
        <Active
          session={session}
          script={o.script}
          liveCaptions={!!o.liveCaptions && (o.mic || o.mode === "Audio")}
          onCues={(cues) => {
            capturedCues.current = cues;
          }}
        />
      )}
      {saved && (
        <Modal
          title={
            saved.early ? "Recording saved early" : "Check recording quality"
          }
          close={() => {
            showSaved(undefined);
            refresh();
          }}
        >
          <p>{saved.reason}</p>
          <p>
            Your recording is in the library.
            {saved.early && " Review the end before sharing."}
          </p>
          <button className="primary" onClick={() => complete(saved.project)}>
            Open in Studio
          </button>
        </Modal>
      )}
    </>
  );
}
