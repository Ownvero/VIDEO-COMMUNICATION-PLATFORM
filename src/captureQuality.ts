import { WebmMonitor } from "./webmMonitor.ts";

export const vp9 = "video/webm;codecs=vp9,opus";
const vp8 = "video/webm;codecs=vp8,opus";

export function videoProfile(
  settings: MediaTrackSettings,
  height: number,
  fps: number,
) {
  const h = settings.height || height;
  const w = settings.width || Math.round((h * 16) / 9);
  const framerate = Math.min(fps, settings.frameRate || fps);
  // Scale separately for a small camera feed or crop, and give 60 fps
  // motion more bits without doubling the user's disk and I/O budget.
  const pixels = w * h;
  const mbps =
    pixels <= 640 * 480
      ? 1.8
      : pixels <= 1280 * 720
        ? 4.5
        : pixels <= 1920 * 1080
          ? 7
          : pixels <= 2560 * 1440
            ? 12
            : 22;
  return {
    width: w,
    height: h,
    framerate,
    bitrate: Math.round(mbps * 1e6 * (framerate > 30 ? 1.6 : 1)),
  };
}

type Profile = ReturnType<typeof videoProfile>;
type Probe = (
  config: MediaEncodingConfiguration,
) => Promise<MediaCapabilitiesInfo>;

// MediaRecorder owns the hardware encoder. A browser's power-efficiency
// estimate is a selection hint, never evidence that a GPU was actually used.
// Chromium exposes only the WebRTC hint. Keep recording support authoritative.
export async function automaticFormats(
  profile: Profile,
  supported: (mime: string) => boolean,
  probe?: Probe,
) {
  const candidates = [vp9, vp8].filter(supported);
  const generic = ["video/webm", "video/mp4"].filter(supported);
  if (!probe || candidates.length < 2) return [...candidates, ...generic];
  async function score(mime: string) {
    for (const type of ["record", "webrtc"] as const) {
      const contentType =
        type === "record"
          ? mime.split(",")[0]
          : mime === vp9
            ? "video/VP9"
            : "video/VP8";
      try {
        const info = await probe!({ type, video: { ...profile, contentType } });
        if (info.supported)
          return Number(info.smooth) * 2 + Number(info.powerEfficient);
        if (type === "record") return -1;
      } catch {
        /* Use a less specific hint, then recorder support alone. */
      }
    }
    return 0;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const scores = await Promise.race([
      Promise.all(candidates.map(score)),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 250);
      }),
    ]);
    if (scores && scores[1] > scores[0]) candidates.reverse();
    return [...candidates, ...generic];
  } finally {
    clearTimeout(timer);
  }
}

type TrackWithStats = MediaStreamTrack & {
  stats?: { deliveredFrames: number };
};
function delivered(track?: TrackWithStats) {
  try {
    return track?.stats?.deliveredFrames;
  } catch {
    return undefined;
  }
}

export function reducedRate(rate: number) {
  return rate > 30 ? 30 : rate > 24 ? 24 : rate > 15 ? 15 : undefined;
}

export async function limitRate(track: MediaStreamTrack, rate: number) {
  // A new constraint set replaces the existing one. Preserve source,
  // resolution, privacy and device choices throughout the active take.
  const before = track.getConstraints();
  await track.applyConstraints({
    ...before,
    frameRate: { ideal: rate, max: rate },
  });
  const actual = track.getSettings().frameRate;
  if (!actual || actual > rate + 0.5) throw Error("Frame rate limit ignored");
  return actual;
}

export class CaptureQuality {
  monitor?: WebmMonitor;
  private track?: MediaStreamTrack;
  private audio: boolean;
  private rate: number;
  private originalRate: number;
  private limit?: (rate: number) => Promise<number>;
  private initial = 0;
  private supplied = 0;
  private observing = false;
  private started = 0;
  private count = 0;
  private previous = 0;
  private suppliedAt = 0;
  private at = 0;
  private low = false;
  private changes = "";
  private label: string;
  private savedRate = 0;
  private video: boolean;

  constructor(
    stream: MediaStream,
    mime: string,
    fps: number,
    limit?: (rate: number) => Promise<number>,
  ) {
    this.track = stream.getVideoTracks()[0];
    this.video = !!this.track;
    this.audio = !!stream.getAudioTracks().length;
    this.rate = this.originalRate = Math.min(
      fps,
      this.track?.getSettings().frameRate || fps,
    );
    this.limit = limit;
    this.label = mime.startsWith("video/webm;codecs=vp9")
      ? "VP9"
      : mime.startsWith("video/webm;codecs=vp8")
        ? "VP8"
        : mime.startsWith("video/mp4")
          ? "MP4"
          : "WebM";
    if (/^(audio|video)\/webm(?:;|$)/i.test(mime))
      this.monitor = new WebmMonitor({ diagnostics: true });
  }

  // Device counters continue while paused. Sample only active intervals.
  resume(t: number) {
    this.started = t;
    this.at = t;
    this.initial = delivered(this.track) ?? 0;
    this.observing = true;
    this.previous = this.monitor?.video.last ?? 0;
    this.count = this.monitor?.video.count ?? 0;
    this.suppliedAt = this.supplied;
  }
  private input() {
    return (
      this.supplied +
      (this.observing
        ? Math.max(0, (delivered(this.track) ?? 0) - this.initial)
        : 0)
    );
  }
  pause() {
    this.supplied = this.input();
    this.observing = false;
  }

  // Diagnostics are best effort. A codec/layout unsupported by the monitor
  // must never stop encoding, mutate a chunk, or prevent writing the next one.
  async saved(blob: Blob, t: number) {
    if (!this.monitor) return;
    try {
      await this.monitor.append(blob);
    } catch {
      this.monitor = undefined;
      return;
    }
    if (!this.video || !this.observing) return;
    const { count, first, last } = this.monitor.video;
    const span = (last - (this.count ? this.previous : first)) / 1000;
    if (span < 2.5 || t - this.at < 2.5) return;
    const input = this.input();
    const sourceRate = (input - this.suppliedAt) / (t - this.at);
    this.savedRate = (count - (this.count || 1)) / span;
    this.low = this.savedRate < this.rate * 0.85;
    this.suppliedAt = input;
    this.count = count;
    this.previous = last;
    this.at = t;
    const next = reducedRate(this.rate);
    // A static screen legitimately supplies very few frames. Change rate
    // only with evidence of excess input, or a paced canvas compositor.
    if (
      !this.limit ||
      !next ||
      !this.low ||
      t - this.started < 4 ||
      (sourceRate < this.savedRate * 1.2 && delivered(this.track) !== undefined)
    )
      return;
    const apply = this.limit;
    this.limit = undefined;
    void apply(next).then(
      (actual) => {
        this.rate = actual;
        this.changes =
          "Frame rate limited to " +
          Math.round(actual) +
          " fps to reduce load.";
        this.limit = apply;
      },
      () => {
        this.changes =
          "Could not reduce frame rate. Close other apps or try a lower resolution.";
      },
    );
  }

  status() {
    if (!this.video) return "";
    if (!this.monitor) return this.label + " · Frame count unavailable";
    return (
      this.label +
      (this.savedRate ? " · " + this.savedRate.toFixed(1) + " fps saved" : "")
    );
  }

  warning(t: number, final = false) {
    const m = this.monitor;
    if (!m) return this.changes;
    if (final && m.incomplete)
      return "The final media fragment may be incomplete. Review the end of this take.";
    // A missing sound interval can coincide with a slow picture. Preserve
    // both observations, including when separate tracks fail differently.
    const issues: string[] = [];
    const { audio } = m;
    if (t >= 5 && this.audio) {
      // Startup silence is outside the span of the first and last packets.
      // Compare against the first picture so a shifted container origin
      // alone cannot cause a sync warning.
      if (
        this.video &&
        audio.count &&
        m.video.count &&
        Math.abs(audio.first - m.video.first) > 500
      )
        issues.push(
          audio.first > m.video.first
            ? "The sound starts more than half a second after the picture. Check the beginning before sharing."
            : "The picture starts more than half a second after the sound. Check the beginning before sharing.",
        );
      if (audio.maxGap > 500 || (final && t - audio.last / 1000 > 1))
        issues.push(
          "There may be a gap in the recorded sound. Check your audio before sharing.",
        );
      else if ((m.peakAudioClockDeltaMs ?? 0) > 250)
        issues.push(
          "The recorded sound and its timestamps differ by over a quarter second. Check for missing sound or sync changes before sharing.",
        );
    }
    const picture = this.video
      ? this.pictureWarning(m, t, final)
      : this.changes;
    if (picture) issues.push(picture);
    return issues.join(" ");
  }

  private pictureWarning(m: WebmMonitor, t: number, final: boolean) {
    const { video } = m;
    if (t >= 5 && (video.maxGap > 1000 || (final && t - video.last / 1000 > 1)))
      return "Video frames are over a second apart. Check for a still screen or a frozen picture.";
    if (final && t >= 5) {
      const supplied = this.input();
      const short = supplied - video.count >= Math.max(3, supplied * 0.01);
      if (short || video.count / t < this.originalRate * 0.95)
        return (
          "Saved " +
          (video.count / t).toFixed(1) +
          " fps on average." +
          (short
            ? " Fewer frames were saved than supplied."
            : " Still screens can produce fewer frames.") +
          " Review motion before sharing. " +
          this.changes
        );
    }
    if (this.changes) return this.changes;
    if (!final && this.low)
      return "Fewer frames than requested. If the picture is moving, close other apps.";
    return "";
  }
}

// A lower setting is a suggestion to re-test. Estimate a pixel budget
// from this machine's observed output, leaving 10% for other activity.
export function suggestProfile(height: number, fps: number, measured: number) {
  const budget = height * height * measured * 0.9;
  const reducedFps = Math.min(30, fps);
  for (const h of [2160, 1440, 1080, 720]) {
    if (h > height || (h === height && fps === reducedFps)) continue;
    if (h * h * reducedFps <= budget) return { height: h, fps: reducedFps };
  }
  if (height > 720 || fps > 24) return { height: 720, fps: 24 };
}
