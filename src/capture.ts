import { append, inspect, media, save } from "./store.ts";
import { id, project } from "./model.ts";
import type { Project, Source, Tracks } from "./contracts.ts";
export type Mode = "Screen" | "Screen + camera" | "Camera" | "Audio";
export type CaptureOptions = {
  mode: Mode;
  separate: boolean;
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
  separate: false,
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
  if (!("MediaRecorder" in window)) return "";
  const options = audio
    ? ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]
    : mp4
      ? [
          "video/mp4;codecs=avc1.42001f,mp4a.40.2",
          "video/mp4;codecs=avc1,mp4a.40.2",
          "video/mp4",
        ]
      : ["video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];
  return options.find((option) => MediaRecorder.isTypeSupported(option)) ?? "";
}
export function release(stream?: MediaStream | null) {
  stream?.getTracks().forEach((t) => t.stop());
}
async function feed(stream: MediaStream) {
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.srcObject = stream;
  await v.play();
  return v;
}
function compose(
  c: HTMLCanvasElement,
  screen: HTMLVideoElement,
  cam: HTMLVideoElement,
  o: CaptureOptions,
) {
  const ctx = c.getContext("2d", { alpha: false })!;
  const w = c.width,
    h = c.height,
    size = (h * o.size) / 100;
  const x = o.position.endsWith("left") ? h * 0.04 : w - size - h * 0.04;
  const y = o.position.startsWith("Top") ? h * 0.04 : h - size - h * 0.04;
  ctx.drawImage(screen, 0, 0, w, h);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, o.shape === "Circle" ? size / 2 : size * 0.1);
  ctx.clip();
  const edge = Math.min(cam.videoWidth, cam.videoHeight);
  ctx.drawImage(
    cam,
    (cam.videoWidth - edge) / 2,
    (cam.videoHeight - edge) / 2,
    edge,
    edge,
    x,
    y,
    size,
    size,
  );
  ctx.restore();
}
export type Session = {
  preview: MediaStream;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  elapsed: () => number;
  done: Promise<Project>;
  level: () => number;
  warning: string;
};
export async function record(
  o: CaptureOptions,
  onCountdown: (n: number) => void,
  signal: AbortSignal,
): Promise<Session> {
  const audio = o.mode === "Audio",
    display = o.mode.startsWith("Screen"),
    webcam = o.mode.includes("camera") || o.mode === "Camera";
  const mime = mimeFor(audio);
  if (!navigator.mediaDevices || !mime)
    throw Error(
      "Recording requires a supported browser on HTTPS or localhost.",
    );
  if (display && !navigator.mediaDevices.getDisplayMedia)
    throw Error(
      "Screen capture is unavailable here. Choose camera or audio, or use desktop Chrome.",
    );
  const streams: MediaStream[] = [];
  let context: AudioContext | undefined,
    timer = 0;
  const cleanup = () => {
    streams.forEach(release);
    clearInterval(timer);
    if (context && context.state !== "closed") void context.close();
    context = undefined;
  };
  signal.addEventListener("abort", cleanup, { once: true });
  const acquire = async (promise: Promise<MediaStream>) => {
    const stream = await promise;
    streams.push(stream);
    signal.throwIfAborted();
    return stream;
  };
  try {
    const frameRate = { ideal: o.fps, max: o.fps };
    const screen = display
      ? await acquire(
          navigator.mediaDevices.getDisplayMedia({
            video: { height: { max: o.height }, frameRate: { max: o.fps } },
            audio: o.system,
          }),
        )
      : null;
    const mic = o.mic || audio;
    const devices =
      mic || webcam
        ? await acquire(
            navigator.mediaDevices.getUserMedia({
              video: webcam
                ? {
                    deviceId: o.cameraId ? { exact: o.cameraId } : undefined,
                    height: { ideal: display ? 480 : o.height },
                    frameRate,
                  }
                : false,
              audio: mic
                ? {
                    deviceId: o.micId ? { exact: o.micId } : undefined,
                    echoCancellation: true,
                    noiseSuppression: true,
                  }
                : false,
            }),
          )
        : null;
    const inputs = streams.flatMap((s) => s.getTracks());
    const output = new MediaStream();
    streams.push(output);
    const screenTrack = screen?.getVideoTracks()[0];
    if (screen && webcam && devices) {
      const [sv, cv] = await Promise.all([feed(screen), feed(devices)]);
      const c = document.createElement("canvas");
      c.width = sv.videoWidth;
      c.height = sv.videoHeight;
      const draw = () => compose(c, sv, cv, o);
      draw();
      timer = window.setInterval(draw, 1000 / o.fps);
      output.addTrack(c.captureStream(o.fps).getVideoTracks()[0]);
    } else if (!audio)
      output.addTrack(screenTrack ?? devices!.getVideoTracks()[0]);
    const sounds = inputs.filter((t) => t.kind === "audio");
    let level = () => 0;
    if (sounds.length) {
      const ctx = (context = new AudioContext());
      await ctx.resume();
      const dest = ctx.createMediaStreamDestination(),
        meter = ctx.createAnalyser();
      meter.fftSize = 512;
      const samples = new Float32Array(meter.fftSize);
      sounds.forEach((t) =>
        ctx.createMediaStreamSource(new MediaStream([t])).connect(meter),
      );
      meter.connect(dest);
      level = () => {
        meter.getFloatTimeDomainData(samples);
        return Math.min(1, Math.max(...samples.map(Math.abs)) * 3);
      };
      output.addTrack(dest.stream.getAudioTracks()[0]);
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
    const separate = o.separate && !audio && inputs.length > 1;
    const title =
      o.mode +
      " · " +
      new Date().toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
    function channel(stream: MediaStream, name: string) {
      const format = mimeFor(!stream.getVideoTracks().length);
      if (!format)
        throw Error("Separate audio recording is unavailable in this browser.");
      const recorder = new MediaRecorder(stream, {
        mimeType: format,
        videoBitsPerSecond:
          o.height >= 2160 ? 18000000 : o.height >= 1440 ? 10000000 : 6000000,
      });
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
      return { recorder, source };
    }
    const main = channel(
      separate
        ? new MediaStream([screenTrack ?? devices!.getVideoTracks()[0]])
        : output,
      title,
    );
    const channels = [main],
      links: Tracks = {};
    function attach(
      key: keyof Tracks,
      track: MediaStreamTrack | undefined,
      label: string,
    ) {
      if (!track) return;
      const input = channel(new MediaStream([track]), label + " · " + title);
      links[key] = input.source.id;
      channels.push(input);
    }
    if (separate) {
      if (screen) attach("camera", devices?.getVideoTracks()[0], "Camera");
      attach("mic", devices?.getAudioTracks()[0], "Microphone");
      attach("system", screen?.getAudioTracks()[0], "Shared audio");
    }
    const rec = main.recorder;
    let failure: unknown,
      started = performance.now(),
      previous = 0;
    const elapsed = () =>
      previous +
      (rec.state === "recording" ? (performance.now() - started) / 1000 : 0);
    const stop = () => {
      previous = elapsed();
      channels.forEach(({ recorder: r }) => {
        if (r.state !== "inactive") r.stop();
      });
    };
    const flushed = channels.map(
      ({ recorder: r, source }) =>
        new Promise<void>((resolve, reject) => {
          let writes = Promise.resolve();
          r.ondataavailable = (e) => {
            if (!e.data.size || failure) return;
            const t = elapsed();
            writes = writes
              .then(async () => {
                if (failure) return;
                source.duration = t;
                await append(source, e.data);
                if (
                  source.chunks % 8 === 0 &&
                  (await remaining()) < 16 * 1024 * 1024
                )
                  stop();
              })
              .catch((e) => {
                failure = e;
                stop();
              });
          };
          r.onerror = () => {
            failure = Error(
              "Recording failed. Check the library for recoverable tracks.",
            );
            stop();
          };
          r.onstop = async () => {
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
        }),
    );
    inputs.forEach((t) => t.addEventListener("ended", stop, { once: true }));
    try {
      channels.forEach(({ recorder: r }) => r.start(1000));
    } catch (e) {
      stop();
      void Promise.allSettled(flushed);
      throw e;
    }
    const done = Promise.allSettled(flushed).then(async (results) => {
      cleanup();
      const broken = results.find((x) => x.status === "rejected");
      if (broken) throw broken.reason;
      for (const { source } of channels)
        await inspect(await media(source), source);
      const p = project(main.source);
      if (separate) {
        main.source.tracks = links;
        p.sources = channels.map((c) => c.source);
        p.edit.layout.mix = {
          mic: 1,
          system: 1,
          size: o.size,
          square: o.shape === "Square",
          x: o.position.endsWith("left") ? 5 : 95,
          y: o.position.startsWith("Top") ? 5 : 95,
        };
      }
      await save(p);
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
    signal.addEventListener("abort", stop, { once: true });
    started = performance.now();
    return {
      preview: output,
      level,
      elapsed,
      stop,
      done,
      pause: () => {
        if (rec.state === "recording") {
          previous = elapsed();
          channels.forEach(({ recorder: r }) => {
            if (r.state === "recording") r.pause();
          });
        }
      },
      resume: () => {
        if (rec.state === "paused") {
          started = performance.now();
          channels.forEach(({ recorder: r }) => {
            if (r.state === "paused") r.resume();
          });
        }
      },
      warning:
        display && o.system && !screen?.getAudioTracks().length
          ? "No shared audio was supplied by this source."
          : "",
    };
  } catch (e) {
    cleanup();
    throw e;
  }
}
