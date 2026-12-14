import { useEffect, useRef, useState } from "react";
import { createEncoder, release, type CaptureOptions } from "./capture.ts";
import { suggestProfile } from "./captureQuality.ts";
import { WebmMonitor } from "./webmMonitor.ts";
import { errorText } from "./ui.tsx";

type Profile = Pick<CaptureOptions, "codec" | "height" | "fps">;
const durationMs = 5000;

// No device grants, local files or project journal. Generate motion at
// absolute deadlines and count only complete packets emitted by the encoder.
async function measure(
  canvas: HTMLCanvasElement,
  profile: Profile,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const { height, fps } = profile;
  canvas.width = Math.round((height * 16) / 9);
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx || !canvas.captureStream) {
    canvas.width = canvas.height = 0;
    throw Error("This browser cannot test the video encoder.");
  }
  let stream: MediaStream | undefined, recorder: MediaRecorder | undefined;
  let timer = 0,
    watchdog = 0;
  let stop = () => {};
  let disposed = false;
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    clearTimeout(watchdog);
    try {
      if (recorder) {
        recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
        if (recorder.state !== "inactive") recorder.stop();
      }
    } finally {
      release(stream);
      canvas.width = canvas.height = 0;
    }
  };
  const cancel = () => {
    stop();
    cleanup();
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const manual =
      typeof CanvasCaptureMediaStreamTrack !== "undefined" &&
      typeof CanvasCaptureMediaStreamTrack.prototype.requestFrame ===
        "function";
    stream = canvas.captureStream(manual ? 0 : fps);
    const [track] = stream.getVideoTracks();
    const { recorder: r, format } = await createEncoder(
      stream,
      profile,
      signal,
    );
    recorder = r;
    signal.throwIfAborted();
    if (!format.startsWith("video/webm"))
      throw Error(
        "This encoder cannot report frame counts. Review a short take in Studio.",
      );
    const monitor = new WebmMonitor({ diagnostics: true });
    let started = 0,
      elapsed = 0,
      next = 0,
      requested = 0;
    let reads = Promise.resolve();
    await new Promise<void>((resolve, reject) => {
      stop = () => reject(signal.reason);
      r.ondataavailable = ({ data }) => {
        if (!data.size) return;
        reads = reads.then(() => monitor.append(data)).catch(reject);
      };
      r.onerror = () =>
        reject(Error("Encoder test failed. Try a lower resolution."));
      r.onstop = () => {
        if (!elapsed) reject(Error("The encoder stopped early."));
        else void reads.then(resolve, reject);
      };
      watchdog = window.setTimeout(
        () => reject(Error("Encoder test timed out. Try a lower resolution.")),
        durationMs + 5000,
      );
      const draw = () => {
        try {
          const t = performance.now() - started;
          if (t >= durationMs) {
            elapsed = t;
            r.stop();
            return;
          }
          const slot = Math.floor((t * fps) / 1000);
          if (slot >= next) {
            const w = canvas.width;
            ctx.fillStyle = "#18182e";
            ctx.fillRect(0, 0, w, height);
            ctx.fillStyle = "#484665";
            for (let i = 0; i < 9; i++)
              ctx.fillRect(
                w * 0.11,
                height * (0.17 + i * 0.083),
                w * (0.12 + 0.04 * ((i + slot) % 9)),
                height * 0.022,
              );
            ctx.fillStyle = "#ff745b";
            ctx.beginPath();
            ctx.arc(
              w * (0.75 + 0.095 * Math.cos(t / 320)),
              height * (0.5 + 0.17 * Math.sin(t / 320)),
              height * 0.06,
              0,
              Math.PI * 2,
            );
            ctx.fill();
            ctx.fillStyle = "#fff";
            ctx.font = "bold " + Math.floor(height * 0.092) + "px monospace";
            ctx.fillText((t / 1000).toFixed(2) + " s", w * 0.6, height * 0.54);
            if (manual) (track as CanvasCaptureMediaStreamTrack).requestFrame();
            requested++;
            next = slot + 1;
          }
          timer = window.setTimeout(
            draw,
            Math.max(
              1,
              Math.min(durationMs, (next * 1000) / fps) -
                (performance.now() - started),
            ),
          );
        } catch (e) {
          reject(e);
        }
      };
      r.start(1000);
      started = performance.now();
      draw();
    });
    if (!monitor.video.count || monitor.incomplete)
      throw Error(
        "Could not read a complete test recording. Try a lower resolution.",
      );
    const { count, last } = monitor.video;
    const measured = (count * 1000) / elapsed;
    const behind =
      measured < fps * 0.95 || count < requested * 0.99 || elapsed - last > 250;
    return {
      count,
      requested,
      measured,
      behind,
      codec: format.includes("vp9")
        ? "VP9"
        : format.includes("vp8")
          ? "VP8"
          : "WebM",
      suggestion: behind ? suggestProfile(height, fps, measured) : undefined,
    };
  } finally {
    signal.removeEventListener("abort", cancel);
    cleanup();
  }
}

export function CaptureProbe({
  profile,
  change,
  disabled,
  running,
  busy,
}: {
  profile: Profile;
  change: (p: Partial<CaptureOptions>) => void;
  disabled: boolean;
  running: boolean;
  busy: (value: boolean) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const owner = useRef<AbortController | null>(null);
  const [result, set] = useState<Awaited<ReturnType<typeof measure>>>();
  const [error, warn] = useState("");
  function cancel() {
    owner.current?.abort();
    owner.current = null;
    busy(false);
  }
  useEffect(() => {
    const hide = () => {
      if (document.hidden && owner.current) cancel();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", cancel);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", cancel);
      cancel();
    };
  }, []);
  async function test() {
    if (owner.current || disabled) return;
    const controller = (owner.current = new AbortController());
    busy(true);
    warn("");
    set(undefined);
    try {
      const report = await measure(canvas.current!, profile, controller.signal);
      if (!controller.signal.aborted) set(report);
    } catch (e) {
      if (!controller.signal.aborted) warn(errorText(e));
    } finally {
      if (owner.current === controller) {
        owner.current = null;
        busy(false);
      }
    }
  }
  const lower = result?.suggestion;
  return (
    <div className="recordFeature profileCheck">
      <button disabled={disabled && !running} onClick={running ? cancel : test}>
        {running ? "Cancel quality test" : "Test recording quality"}
      </button>
      <small>
        {disabled
          ? "Stop the device preview to test recording quality."
          : "Five seconds of generated motion. No access to your screen, camera or microphone. Nothing is saved."}
      </small>
      <canvas
        width="0"
        height="0"
        ref={canvas}
        hidden={!running}
        aria-hidden="true"
      />
      <div role="status">
        {running && (
          <small>
            Testing {profile.height}p at {profile.fps} fps…
          </small>
        )}
        {error && <small>{error}</small>}
        {result && (
          <>
            <strong>
              {result.measured.toFixed(1)} fps encoded · {result.codec}
            </strong>
            <small>
              {result.count} frames encoded from {result.requested} requests.{" "}
              {result.behind
                ? lower
                  ? "Try a lighter setting and test again."
                  : "Close other apps and test again."
                : "A real screen, camera or extra tracks can still slow recording."}
            </small>
          </>
        )}
      </div>
      {lower && (
        <button onClick={() => change(lower)}>
          Use {lower.height}p at {lower.fps} fps
        </button>
      )}
    </div>
  );
}
