import { startLive } from "./liveUpload.ts";
import { withDuration } from "./webm.ts";
import { append, inspect, verifiedFragments, save, saveEdit } from "./store.ts";
import { compositor, type Selection, type Board } from "./captureMarkup.ts";
import { id } from "./model.ts";
import {
  automaticFormats,
  CaptureQuality,
  limitRate,
  videoProfile,
  vp9,
} from "./captureQuality.ts";
import { assembleTake } from "./take.ts";
import type { Project, Source, Tracks } from "./contracts.ts";
export type Mode = "Screen" | "Screen + camera" | "Camera" | "Audio";
export type CaptureOptions = {
  mode: Mode;
  codec: "auto" | "vp9";
  adaptive: boolean;
  stagingOwner?: string;
  separate: boolean;
  liveCaptions?: boolean;
  markup: boolean;
  cleanupMic: boolean;
  mic: boolean;
  system: boolean;
  cameraId: string;
  micId: string;
  fps: number;
  height: number;
  countdown: number;
  script: string;
  shape: "Circle" | "Square";
  size: number;
  position: "Top left" | "Top right" | "Bottom left" | "Bottom right";
};
export const initial: CaptureOptions = {
  mode: "Screen",
  codec: "auto",
  adaptive: true,
  separate: false,
  liveCaptions: false,
  markup: false,
  cleanupMic: true,
  mic: false,
  system: false,
  cameraId: "",
  micId: "",
  fps: 30,
  height: 1080,
  countdown: 0,
  script: "",
  shape: "Circle",
  size: 22,
  position: "Bottom right",
};
export function mimeFor(audio = false, mp4 = false) {
  if (typeof MediaRecorder === "undefined") return "";
  const options = audio
    ? ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]
    : mp4
      ? [
          "video/mp4;codecs=avc1.42001f,mp4a.40.2",
          "video/mp4;codecs=avc1,mp4a.40.2",
          "video/mp4",
        ]
      : ["video/webm;codecs=vp8,opus", vp9, "video/webm", "video/mp4"];
  return options.find((option) => MediaRecorder.isTypeSupported(option)) ?? "";
}
// The calibration and recording paths must exercise identical codec,
// bitrate, availability and constructor fallback decisions.
export async function createEncoder(
  stream: MediaStream,
  o: Pick<CaptureOptions, "codec" | "height" | "fps">,
  signal: AbortSignal,
) {
  const video = stream.getVideoTracks()[0];
  const profile = video && videoProfile(video.getSettings(), o.height, o.fps);
  const formats = !video
    ? [mimeFor(true)].filter(Boolean)
    : o.codec === "vp9"
      ? [vp9]
      : await automaticFormats(
          profile,
          (format) => MediaRecorder.isTypeSupported(format),
          navigator.mediaCapabilities?.encodingInfo?.bind(
            navigator.mediaCapabilities,
          ),
        );
  signal.throwIfAborted();
  if (!formats.length)
    throw Error("This browser cannot record the selected tracks.");
  // A supported codec may still reject an actual resolution or keyframe
  // hint. Retry before starting. Never splice codecs in a live stream.
  let recorder: MediaRecorder | undefined;
  let format = "";
  for (const candidate of formats) {
    // Firefox accepts a VP8/Opus declaration for a video-only stream,
    // then waits indefinitely for the missing audio track on stop.
    const formatOnly = candidate.replace(/,opus$/, "");
    const mimeType =
      video &&
      !stream.getAudioTracks().length &&
      MediaRecorder.isTypeSupported(formatOnly)
        ? formatOnly
        : candidate;
    const options = {
      mimeType,
      videoBitsPerSecond: profile?.bitrate,
    };
    try {
      if (video) {
        const indexed = { ...options, videoKeyFrameIntervalDuration: 1000 };
        try {
          recorder = new MediaRecorder(stream, indexed);
        } catch {
          recorder = new MediaRecorder(stream, options);
        }
      } else recorder = new MediaRecorder(stream, options);
      format = mimeType;
      break;
    } catch {
      // Continue to another supported container only in automatic mode.
    }
  }
  if (!recorder)
    throw Error(
      "The video or audio encoder could not start. Choose Automatic or a lower resolution.",
    );
  return {
    recorder,
    format,
    profile,
    video,
    fallback:
      format !== formats[0] && format !== formats[0].replace(/,opus$/, ""),
  };
}
export function supportsVp9() {
  return (
    typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(vp9)
  );
}
export function release(stream?: MediaStream | null) {
  stream?.getTracks().forEach((t) => t.stop());
}
export function micConstraints(o: CaptureOptions) {
  return {
    deviceId: o.micId ? { exact: o.micId } : undefined,
    echoCancellation: o.cleanupMic,
    noiseSuppression: o.cleanupMic,
    autoGainControl: o.cleanupMic,
  };
}
export function permissionError(e: unknown, source: string) {
  if (!(e instanceof DOMException)) return e;
  if (e.name === "NotAllowedError")
    return Error(
      "Permission was declined or the picker was closed. " +
        (source === "screen"
          ? "Choose a window, screen or tab when ready. Check your browser and system screen recording permissions if the picker does not open."
          : "Allow " +
            source +
            " access in browser and system settings, then retry."),
    );
  if (e.name === "NotFoundError" || e.name === "OverconstrainedError")
    return Error(
      "The selected " +
        source +
        " is unavailable. Reconnect it or choose the system default in Recording settings.",
    );
  if (e.name === "NotReadableError")
    return Error(
      "Cannot read the " +
        source +
        ". Check system permissions or close other apps using it.",
    );
  return e;
}
export type Preparation = {
  stream: MediaStream;
  width: number;
  height: number;
  accept: (selection: Selection) => void;
};
function selectFrame(
  stream: MediaStream,
  video: HTMLVideoElement,
  show: (p: Preparation) => void,
  signal: AbortSignal,
) {
  return new Promise<Selection>((resolve, reject) => {
    const track = stream.getVideoTracks()[0];
    function clear() {
      signal.removeEventListener("abort", cancel);
      track.removeEventListener("ended", cancel);
    }
    function cancel() {
      clear();
      reject(Error("The selected input stopped before recording began."));
    }
    if (signal.aborted || track.readyState === "ended") return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    track.addEventListener("ended", cancel, { once: true });
    const width = video.videoWidth,
      height = video.videoHeight;
    if (width < 16 || height < 16) {
      clear();
      return reject(Error("Choose a larger window to record."));
    }
    show({
      stream,
      width,
      height,
      accept: (selection) => {
        clear();
        if (video.videoWidth !== width || video.videoHeight !== height)
          return reject(Error("Source size changed. Choose the area again."));
        resolve(selection);
      },
    });
  });
}
export type Session = {
  preview: MediaStream;
  board?: Board;
  sounds: { name: string; track: MediaStreamTrack; level: () => number }[];
  interrupted: () => string;
  stopReason: () => string;
  staging?: () => string;
  status: () => string;
  qualityWarning: () => string;
  separate: boolean;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  elapsed: () => number;
  bookmark: () => number;
  keepFromHere: () => number;
  done: Promise<Project>;
  level: () => number;
  warning: string;
};
export async function record(
  o: CaptureOptions,
  onCountdown: (n: number) => void,
  signal: AbortSignal,
  prepare?: (p: Preparation) => void,
  status?: (label: string) => void,
): Promise<Session> {
  const audio = o.mode === "Audio",
    display = o.mode.startsWith("Screen"),
    webcam = o.mode.includes("camera") || o.mode === "Camera";
  if (!audio && o.codec === "vp9" && !supportsVp9())
    throw Error(
      "VP9 recording is unavailable. Select Automatic in Recording settings.",
    );
  const mime = !audio && o.codec === "vp9" ? vp9 : mimeFor(audio);
  if (!navigator.mediaDevices || !mime)
    throw Error(
      "Recording requires a supported browser on HTTPS or localhost.",
    );
  if (display && !navigator.mediaDevices.getDisplayMedia)
    throw Error(
      "Screen capture is unavailable here. Choose camera or audio, or use desktop Chrome.",
    );
  const streams: MediaStream[] = [];
  let context: AudioContext | undefined;
  let composed: ReturnType<typeof compositor> | undefined;
  const feeds: HTMLVideoElement[] = [];
  let detach = () => {};
  const cleanup = () => {
    detach();
    streams.forEach(release);
    feeds.forEach((v) => {
      v.pause();
      v.srcObject = null;
    });
    composed?.close();
    if (context && context.state !== "closed") void context.close();
    context = undefined;
  };
  signal.throwIfAborted();
  signal.addEventListener("abort", cleanup, { once: true });
  async function acquire(promise: Promise<MediaStream>, source: string) {
    try {
      const stream = await promise;
      streams.push(stream);
      if (signal.aborted) release(stream);
      signal.throwIfAborted();
      return stream;
    } catch (e) {
      throw permissionError(e, source);
    }
  }
  async function feed(stream: MediaStream) {
    const v = document.createElement("video");
    feeds.push(v);
    v.muted = true;
    v.playsInline = true;
    v.srcObject = stream;
    let timer = 0;
    try {
      await Promise.race([
        v.play(),
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(
            () =>
              reject(
                Error(
                  "No video frames arrived. Reconnect the source and try again.",
                ),
              ),
            10000,
          );
        }),
      ]);
      signal.throwIfAborted();
      return v;
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    const frameRate = { ideal: o.fps, max: o.fps };
    const screen = display
      ? await acquire(
          navigator.mediaDevices.getDisplayMedia({
            video: { height: { max: o.height }, frameRate: { max: o.fps } },
            audio: o.system,
          }),
          "screen",
        )
      : null;
    const mic = o.mic || audio;
    if (webcam || mic)
      status?.(
        webcam && mic
          ? "Waiting for camera and microphone…"
          : webcam
            ? "Waiting for camera…"
            : "Waiting for microphone…",
      );
    const devices =
      mic || webcam
        ? await acquire(
            navigator.mediaDevices.getUserMedia({
              video: webcam
                ? {
                    deviceId: o.cameraId ? { exact: o.cameraId } : undefined,
                    height: { ideal: display ? 480 : o.height, max: o.height },
                    frameRate,
                  }
                : false,
              audio: mic ? micConstraints(o) : false,
            }),
            webcam && mic
              ? "camera and microphone"
              : webcam
                ? "camera"
                : "microphone",
          )
        : null;
    status?.("Preparing inputs…");
    const screenTrack = screen?.getVideoTracks()[0],
      cameraTrack = devices?.getVideoTracks()[0];
    const microphone = devices?.getAudioTracks()[0],
      shared = o.system ? screen?.getAudioTracks()[0] : undefined;
    if (
      (display && !screenTrack) ||
      (webcam && !cameraTrack) ||
      (mic && !microphone)
    )
      throw Error(
        "One of the requested inputs is missing. Check Recording settings and try again.",
      );
    const inputs = [screenTrack, cameraTrack, microphone, shared].filter(
      (track): track is MediaStreamTrack => !!track,
    );
    const separate = o.separate && !audio && inputs.length > 1;
    const output = new MediaStream();
    streams.push(output);
    const mix = {
      mic: 1,
      system: 1,
      size: o.size,
      square: o.shape === "Square",
      x: o.position.endsWith("left") ? 5 : 95,
      y: o.position.startsWith("Top") ? 5 : 95,
    };
    const markup = o.markup && !audio;
    let compositionError: Error | undefined,
      interrupt: (() => void) | undefined;
    let baseTrack = screenTrack ?? cameraTrack;
    if (markup || (screen && webcam)) {
      if (markup && !prepare)
        throw Error("The framing workspace is unavailable.");
      const base = await feed((screen ?? devices)!);
      const cam = screen && webcam ? await feed(devices!) : undefined;
      const framing = markup
        ? await selectFrame((screen ?? devices)!, base, prepare!, signal)
        : undefined;
      signal.throwIfAborted();
      status?.("Preparing recording…");
      composed = compositor(
        base,
        cam,
        framing,
        mix,
        separate,
        o.fps,
        (error) => {
          compositionError = error;
          interrupt?.();
        },
      );
      if (markup && separate) baseTrack = composed.screen!.getVideoTracks()[0];
      output.addTrack(composed.visible.getVideoTracks()[0]);
    } else if (!audio) output.addTrack(baseTrack!);
    const sounds: Session["sounds"] = [];
    let level = () => 0;
    if (microphone || shared) {
      const ctx = (context = new AudioContext());
      await ctx.resume();
      // A single track already has the right media clock. Routing it
      // through a second AudioContext can add buffering, resampling and
      // drift under CPU load. Keep the analyser as a side branch.
      const dest =
        microphone && shared && !separate
          ? ctx.createMediaStreamDestination()
          : null;
      for (const [track, name] of [
        [microphone, "Microphone"],
        [shared, "Shared audio"],
      ] as const) {
        if (!track) continue;
        const meter = ctx.createAnalyser();
        meter.fftSize = 512;
        const samples = new Float32Array(meter.fftSize);
        ctx.createMediaStreamSource(new MediaStream([track])).connect(meter);
        if (dest) meter.connect(dest);
        sounds.push({
          name,
          track,
          level: () => {
            meter.getFloatTimeDomainData(samples);
            let peak = 0;
            for (const n of samples) peak = Math.max(peak, Math.abs(n));
            return Math.min(1, peak * 3);
          },
        });
      }
      level = () => Math.max(...sounds.map((s) => s.level()));
      if (!separate)
        output.addTrack(
          dest?.stream.getAudioTracks()[0] ?? microphone ?? shared!,
        );
    }
    const remaining = async () => {
      const s = await navigator.storage?.estimate?.().catch(() => null);
      return s?.quota ? s.quota - (s.usage || 0) : Infinity;
    };
    if ((await remaining()) < 16 * 1024 * 1024)
      throw Error(
        "Less than 16 MB of browser storage remains. Free space before recording.",
      );
    for (let i = o.countdown; i > 0; i--) {
      onCountdown(i);
      await new Promise((r) => setTimeout(r, 1000));
      signal.throwIfAborted();
    }
    if (inputs.some((t) => t.readyState === "ended"))
      throw Error("The selected input stopped before recording began.");
    signal.throwIfAborted();
    if (compositionError) throw compositionError;
    const title =
      o.mode +
      " · " +
      new Date().toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
    const notices: string[] = [];
    if (display && o.system && !shared)
      notices.push("No shared audio was supplied by this source.");
    async function channel(stream: MediaStream, name: string, label = "") {
      const { recorder, format, profile, video, fallback } =
        await createEncoder(stream, o, signal);
      if (fallback) notices.push("Using a fallback encoder for this take.");
      if (video && profile.framerate < o.fps * 0.95)
        notices.push(
          (label || "Source") +
            " offers up to " +
            Math.round(profile.framerate) +
            " fps.",
        );
      const source: Source = {
        id: id(),
        name,
        mime: format,
        width: 0,
        height: 0,
        chunks: 0,
        duration: 0,
        bytes: 0,
      };
      // Canvas streams have no delivered-frame counter. Their draw clock
      // is under our control. Never throttle an unmetered display just
      // because a static slide produced a sparse sequence of frames.
      const limit =
        !o.adaptive || !video
          ? undefined
          : !inputs.includes(video) && composed
            ? composed.limit
            : "stats" in video && video.stats
              ? (rate: number) => limitRate(video, rate)
              : undefined;
      const quality = new CaptureQuality(stream, format, o.fps, limit);
      return { recorder, source, label, quality };
    }
    const main = await channel(
      separate ? new MediaStream([baseTrack!]) : output,
      title,
    );
    const channels = [main],
      links: Tracks = {};
    if (separate) {
      for (const [key, track, label] of [
        ["camera", screen && cameraTrack, "Camera"],
        ["mic", microphone, "Microphone"],
        ["system", shared, "Shared audio"],
      ] as const) {
        if (!track) continue;
        const input = await channel(
          new MediaStream([track]),
          label + " · " + title,
          label,
        );
        links[key] = input.source.id;
        channels.push(input);
      }
    }
    // Reserve at least four seconds of estimated output for writes and
    // encoder flushes at high resolutions, including separate tracks.
    const reserve = Math.max(
      16 * 1024 * 1024,
      channels.reduce(
        (sum, { recorder: r }) =>
          sum + (r.videoBitsPerSecond || 0) + (r.audioBitsPerSecond || 0),
        0,
      ) / 2,
    );
    if ((await remaining()) < reserve)
      throw Error(
        "Insufficient browser space for this quality. Free space or lower the resolution.",
      );
    signal.throwIfAborted();
    if (inputs.some((t) => t.readyState === "ended"))
      throw Error("The selected input stopped before recording began.");
    if (compositionError) throw compositionError;
    const markers: number[] = [];
    const stagingOwner = !separate ? o.stagingOwner : undefined;
    const live = stagingOwner ? startLive(main.source) : undefined;
    let takeStart = 0;
    const snapshot = () => ({
      main: main.source.id,
      stagingOwner,
      tracks: links,
      mix: separate ? mix : undefined,
      markers,
      takeStart,
    });
    const rec = main.recorder;
    let failure: unknown,
      started = performance.now(),
      previous = 0,
      running = true,
      closing = false,
      reason = "",
      queuedBytes = 0,
      queuedFragments = 0;
    const elapsed = () =>
      previous + (running ? (performance.now() - started) / 1000 : 0);
    const awaitingStop = new Set<() => void>();
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (closing) return;
      closing = true;
      previous = elapsed();
      running = false;
      // A failed device or encoder may never deliver the final stop event.
      // Only fence the encoders. Already accepted disk writes must drain.
      flushTimer = setTimeout(() => {
        if (!awaitingStop.size) return;
        failure ??= Error(
          "The encoder did not finish. Recover the saved fragments in the library.",
        );
        for (const finish of awaitingStop) finish();
      }, 15000);
      channels.forEach(({ recorder: r, quality }) => {
        quality.pause();
        try {
          if (r.state !== "inactive") r.stop();
        } catch (error) {
          failure ??= error;
        }
      });
    };
    const stopEarly = (message: string) => {
      if (!closing) reason = message;
      stop();
    };
    interrupt = () => stopEarly(compositionError!.message);
    const lostInput = () =>
      stopEarly(
        "A recording input stopped. Check the selected devices or shared window before recording again.",
      );
    let remainingRecorders = channels.length;
    let lastFragment = 0;
    const qualityWarning = (final: boolean) => {
      const at = elapsed();
      return channels
        .flatMap(({ label, quality }) => {
          const issue = quality.warning(at, final);
          return issue ? [(label ? label + " · " : "") + issue] : [];
        })
        .join(" ");
    };
    const flushed = channels.map(
      ({ recorder: r, source, quality }) =>
        new Promise<void>((resolve, reject) => {
          let writes = Promise.resolve();
          let failedWrite = false;
          r.ondataavailable = (e) => {
            if (!e.data.size || failedWrite) return;
            const t = elapsed();
            const { data } = e;
            queuedBytes += data.size;
            queuedFragments++;
            // The timeslice is advisory. A backgrounded tab may return one
            // large fragment, and a slow disk must not grow an endless queue.
            // Stop all encoders, then flush already received and final blobs.
            if (queuedBytes > 32 * 1024 * 1024 || queuedFragments > 32)
              stopEarly(
                "Local storage could not keep up. Try a lower resolution or combine the tracks.",
              );
            writes = writes
              .then(async () => {
                if (failedWrite) return;
                source.duration = t;
                await append(source, data, snapshot());
                if (r === rec) {
                  lastFragment = t;
                  live?.push();
                }
                await quality.saved(data, t);
                if (
                  !closing &&
                  r === rec &&
                  source.chunks % 2 === 0 &&
                  (await remaining()) < reserve
                )
                  stopEarly(
                    "Browser storage is almost full. Free space before recording again.",
                  );
              })
              .catch((e) => {
                // This channel cannot safely append across a missing block.
                // Other channels and final encoder buffers are independent.
                failedWrite = true;
                failure ??=
                  e?.name === "QuotaExceededError"
                    ? Error(
                        "Browser storage is full. Free space and recover the saved fragments in the library.",
                      )
                    : e;
                stop();
              })
              .finally(() => {
                queuedBytes -= data.size;
                queuedFragments--;
              });
          };
          r.onerror = () => {
            failure ??= Error(
              "Recording failed. Check the library for recoverable tracks.",
            );
            stop();
          };
          const finish = async () => {
            if (!awaitingStop.delete(finish)) return;
            r.onstop = r.ondataavailable = r.onerror = null;
            // A recorder can stop independently when its stream ends. Never
            // leave the microphone or companion camera recording by itself.
            if (!closing) lostInput();
            // Release devices even if the final disk writes are slow.
            if (--remainingRecorders === 0) {
              clearTimeout(flushTimer);
              cleanup();
            }
            await writes;
            if (failure) reject(failure);
            else if (!source.chunks)
              reject(
                Error(
                  "A track contained no media. Check recovery in the library.",
                ),
              );
            else resolve();
          };
          awaitingStop.add(finish);
          r.onstop = finish;
        }),
    );
    inputs.forEach((t) =>
      t.addEventListener("ended", lostInput, { once: true }),
    );
    try {
      channels.forEach(({ recorder: r, quality }) => {
        quality.resume(0);
        r.start(1000);
      });
    } catch (e) {
      stop();
      void Promise.allSettled(flushed);
      throw e;
    }
    const done = Promise.allSettled(flushed).then(async (results) => {
      const broken = results.find((x) => x.status === "rejected");
      if (broken) throw broken.reason;
      // Give streaming WebM the active recording duration before inspection.
      // A seek to the end can otherwise report the last keyframe, losing
      // up to a second of the timeline and any markers placed in that tail.
      // This is our last chance to compare the stored bytes with the
      // per-fragment checksums before save consumes the recovery journal.
      for (const { source, quality } of channels) {
        // The incremental monitor only supports known streaming layouts.
        // A known split packet must remain recoverable. Let the owner save
        // the original or recover the whole-packet prefix in the library.
        if (quality.monitor?.incomplete)
          throw Error(
            "The recording ended mid-packet. Use Recover in the library to open the intact beginning. Original fragments retained.",
          );
        const bytes = await verifiedFragments({
          source,
          updated: Date.now(),
          integrity: globalThis.crypto?.subtle ? "sha256" : undefined,
        });
        await inspect(await withDuration(bytes, source.duration), source);
      }
      const { p, undo } = assembleTake(
        channels.map((c) => c.source),
        snapshot(),
      );
      if (undo) await saveEdit(p, [undo]);
      else await save(p);
      live?.finish();
      return p;
    });
    // A paused take may have no new fragments for hours. Browser locks are
    // released automatically on tab loss so other tabs can safely offer recovery.
    for (const { source } of channels) {
      void navigator.locks
        ?.request("ownvero-take-" + source.id, () =>
          done.then(
            () => {},
            () => {},
          ),
        )
        .catch(() => {});
    }
    function flush() {
      for (const { recorder: r } of channels) {
        if (r.state === "recording") {
          try {
            r.requestData();
          } catch {
            /* Regular timeslice remains active. */
          }
        }
      }
    }
    const hide = () => {
      if (document.hidden) flush();
    };
    document.addEventListener("visibilitychange", hide);
    detach = () => {
      document.removeEventListener("visibilitychange", hide);
      inputs.forEach((track) => track.removeEventListener("ended", lostInput));
      signal.removeEventListener("abort", stop);
      signal.removeEventListener("abort", cleanup);
    };
    signal.removeEventListener("abort", cleanup);
    signal.addEventListener("abort", stop, { once: true });
    started = performance.now();
    return {
      preview: output,
      board: composed?.board,
      separate,
      sounds,
      stopReason: () => reason,
      staging: live?.status,
      status: () => main.quality.status(),
      qualityWarning: () => qualityWarning(true),
      interrupted: () =>
        reason ||
        (inputs.some((t) => t.muted)
          ? "An input is temporarily unavailable. Check the selected source."
          : running && elapsed() - lastFragment > 5
            ? "No new fragment saved for five seconds. Check your source and storage."
            : qualityWarning(false)),

      level,
      elapsed,
      bookmark: () => {
        const t = elapsed();
        if (
          markers.length < 80 &&
          (!markers.length || t > markers.at(-1)! + 0.15)
        )
          markers.push(t);
        return markers.length;
      },
      keepFromHere: () => {
        takeStart = elapsed();
        markers.length = 0;
        return takeStart;
      },
      stop,
      done,
      pause: () => {
        if (rec.state === "recording") {
          previous = elapsed();
          running = false;
          flush();
          channels.forEach(({ recorder: r, quality }) => {
            quality.pause();
            if (r.state === "recording") r.pause();
          });
        }
      },
      resume: () => {
        if (rec.state === "paused") {
          started = performance.now();
          running = true;
          channels.forEach(({ recorder: r, quality }) => {
            quality.resume(previous);
            if (r.state === "paused") r.resume();
          });
        }
      },
      warning: notices.join(" "),
    };
  } catch (e) {
    cleanup();
    throw e;
  }
}
