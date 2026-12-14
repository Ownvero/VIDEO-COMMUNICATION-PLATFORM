import { resolveSources } from "./relink.ts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Download, X, RotateCcw, FileArchive, Images } from "lucide-react";
import type { Project } from "./contracts.ts";
import { bytes, fmt, maskDraft } from "./model.ts";
import { defaultPreset, plan, type Plan, type Preset } from "./exporter.ts";
import * as jobs from "./jobs.ts";
import {
  exportStills,
  exportBundle,
  stillTimes,
  maxStills,
  type StillOptions,
  type BundleInfo,
} from "./stills.ts";
import "./stills.css";
import { download, get } from "./store.ts";
import { profileOf, soundProfiles } from "./sound.ts";

const sizes = [
  [0, "Source size"],
  [720, "720p"],
  [1080, "1080p"],
  [1440, "1440p"],
  [2160, "4K (2160p)"],
] as const;
const presetKey = "ownvero.exportPreset";
function remembered(): Preset {
  try {
    const saved = JSON.parse(localStorage.getItem(presetKey) || "{}");
    const sound = soundProfiles.find(
      ([key]) => key === profileOf(saved?.sound),
    )?.[2];
    return { ...defaultPreset, ...saved, sound };
  } catch {
    return defaultPreset;
  }
}

const silent = () =>
  confirm(
    "One or more clips have missing or unreadable sound. Export the entire movie without audio? Cancel to keep the timeline unchanged and fix the sound first.",
  );

// The movie and WAV buttons share a snapshot for this dialog. Preferences
// from another tab must not change the sound between selection and download.
export function useExportPreset() {
  const [preset, choose] = useState<Preset>(remembered);
  const change = (v: Partial<Preset>) => {
    const next = { ...preset, ...v };
    try {
      localStorage.setItem(presetKey, JSON.stringify(next));
    } catch {
      // Storage may be full or unavailable. Keep this dialog usable.
    }
    choose(next);
  };
  return [preset, change] as const;
}

// Frame-accurate export settings inside the Export dialog.
export function PreciseExport({
  p,
  started,
  settings,
}: {
  p: Project;
  started: () => void;
  settings: ReturnType<typeof useExportPreset>;
}) {
  const [preset, change] = settings;
  const [result, set] = useState<Plan | string>();
  useEffect(() => {
    let alive = true;
    set(undefined);
    plan(p, preset).then(
      (r) => alive && set(r),
      (e) => alive && set(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      alive = false;
    };
  }, [p.edit, preset]);
  const ready = typeof result === "object";
  return (
    <div className="stack tight precise">
      <strong>Frame-accurate movie</strong>
      <div className="row wrap">
        <label>
          Format
          <select
            aria-label="Movie format"
            value={preset.container}
            onChange={(e) =>
              change({ container: e.target.value as Preset["container"] })
            }
          >
            <option value="mp4">MP4 (H.264)</option>
            <option value="webm">WebM (VP9)</option>
          </select>
        </label>
        <label>
          Size
          <select
            aria-label="Movie size"
            value={preset.height}
            onChange={(e) => change({ height: Number(e.target.value) })}
          >
            {sizes.map(([h, name]) => (
              <option key={h} value={h}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Frame rate
          <select
            aria-label="Frame rate"
            value={preset.fps}
            onChange={(e) =>
              change({ fps: Number(e.target.value) as Preset["fps"] })
            }
          >
            {[24, 30, 60].map((f) => (
              <option key={f} value={f}>
                {f} fps
              </option>
            ))}
          </select>
        </label>
        <label>
          Quality
          <select
            aria-label="Quality"
            value={preset.quality}
            onChange={(e) =>
              change({ quality: e.target.value as Preset["quality"] })
            }
          >
            <option value="high">High</option>
            <option value="balanced">Balanced</option>
            <option value="light">Lightweight</option>
          </select>
        </label>
        <label>
          Sound
          <select
            aria-label="Sound"
            value={profileOf(preset.sound)}
            onChange={(e) =>
              change({
                sound: soundProfiles.find(
                  ([key]) => key === e.target.value,
                )?.[2],
              })
            }
          >
            {soundProfiles.map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {preset.sound && (
        <small>
          Precise movies and WAV use a loudness scan
          {preset.sound.compress ? " and replace Studio compression" : ""}.
          {preset.sound.denoise
            ? " Noise reduction may soften sustained music."
            : ""}{" "}
          Your Studio mix stays unchanged.
        </small>
      )}
      <small aria-live="polite" className="plan">
        {result === undefined
          ? "Checking this browser's encoders…"
          : typeof result === "string"
            ? result
            : result.width +
              "×" +
              result.height +
              " · " +
              (result.video.codec.startsWith("avc")
                ? "H.264"
                : result.video.codec.startsWith("vp8")
                  ? "VP8"
                  : "VP9") +
              (result.hardware
                ? " · hardware preferred"
                : " · browser-selected encoder") +
              " · " +
              (result.sound === "aac"
                ? "AAC sound"
                : result.sound === "opus"
                  ? "Opus sound"
                  : "no sound encoder") +
              " · about " +
              bytes(result.estimate)}
        {ready && result.sound === "opus" && preset.container === "mp4"
          ? ". This browser has no AAC encoder, so the MP4 carries Opus sound. Some older players, including QuickTime on older macOS, cannot play it. Choose WebM, or export on a browser with AAC."
          : ""}
      </small>
      <button
        disabled={!ready}
        onClick={() => {
          jobs.start(p, preset, silent);
          started();
        }}
      >
        <Download />
        {preset.container === "mp4" ? "Precise MP4" : "Precise WebM"}
      </button>
      <small>
        Keep this tab open while you edit. Export uses the current timeline and
        checks the file before downloading. If the tab closes, you can restart
        the export from its saved timeline.
      </small>
    </div>
  );
}

// Progress, results and recovery for background exports.
export function ExportJobs({ open }: { open?: (project: Project) => void }) {
  const list = useSyncExternalStore(jobs.subscribe, jobs.list);
  useEffect(() => {
    void jobs.recover();
  }, []);
  if (!list.length) return null;
  return (
    <aside className="exportJobs" aria-label="Exports">
      {list.map((j) => (
        <div
          key={j.id}
          className={"exportJob " + j.state}
          role="group"
          aria-label={"Export " + j.name}
        >
          <div className="between">
            <strong title={j.name}>{j.name}</strong>
            {j.state !== "running" && (
              <button
                className="icon"
                aria-label="Dismiss"
                onClick={() => jobs.dismiss(j.id)}
              >
                <X />
              </button>
            )}
          </div>
          <small>{jobs.presetLabel(j.preset)}</small>
          {j.state === "running" && (
            <>
              <progress
                value={j.progress}
                max={1}
                aria-label="Export progress"
              />
              <div className="between">
                <small>
                  {Math.floor(j.progress * 100)}%
                  {j.eta !== undefined
                    ? " · about " + fmt(Math.ceil(j.eta)) + " left"
                    : ""}
                </small>
                <button onClick={() => jobs.cancel(j.id)}>Cancel export</button>
              </div>
            </>
          )}
          {j.state === "done" && j.report && (
            <>
              <small>
                Verified · {j.report.width}×{j.report.height} ·{" "}
                {fmt(j.report.seconds)} · {bytes(j.report.bytes)} · rendered in{" "}
                {fmt(Math.ceil(j.report.elapsed))}
              </small>
              <details>
                <summary>Checks passed</summary>
                <ul>
                  {j.report.checks.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                  <li>
                    {j.report.video} · {j.report.audio} sound
                    {j.report.sound ? " · " + j.report.sound : ""}
                  </li>
                  {j.report.loudness && (
                    <li>
                      {Number.isFinite(j.report.loudness.measured)
                        ? "Loudness " +
                          j.report.loudness.reached.toFixed(1) +
                          " LUFS (was " +
                          j.report.loudness.measured.toFixed(1) +
                          "), sample peak " +
                          j.report.loudness.peak.toFixed(1) +
                          " dBFS, estimated before encoding." +
                          (j.report.loudness.limited
                            ? " Gain limited for sample peaks or the 24 dB boost cap."
                            : "")
                        : "No measurable loudness. Very short or quiet clips receive no boost."}
                    </li>
                  )}
                </ul>
              </details>
              <button onClick={() => jobs.save(j.id)}>
                <Download />
                Save again
              </button>
              {j.blob && j.bundle && (
                <BundleButton
                  movie={j.blob}
                  title={j.title}
                  name={j.name}
                  info={j.bundle}
                />
              )}
            </>
          )}
          {(j.state === "failed" ||
            j.state === "interrupted" ||
            j.state === "cancelled") && (
            <>
              <small className={j.state === "cancelled" ? "" : "error"}>
                {j.state === "cancelled"
                  ? "Cancelled. Nothing was saved."
                  : j.error}
              </small>
              <button
                onClick={async () => {
                  const project = await get<Project>("projects", j.projectId);
                  if (!project || project.trashed) {
                    alert("The project for this export no longer exists.");
                    return;
                  }
                  jobs.dismiss(j.id);
                  const retry = j.original ?? {
                    ...project,
                    sources: resolveSources(
                      project.sources,
                      project.edit.trackOverrides,
                    ),
                  };
                  jobs.start(retry, j.preset, silent);
                  open?.(project);
                }}
              >
                <RotateCcw />
                Export again
              </button>
            </>
          )}
        </div>
      ))}
    </aside>
  );
}

// Use the same cancellation and failure handling for both archive actions.
// An unmounted dialog/card cannot start a late download.
function useArchive() {
  const scope = useRef<AbortController | undefined>(undefined);
  const [progress, update] = useState<number>();
  const [message, say] = useState<string>();
  useEffect(() => () => scope.current?.abort(), []);
  async function run(
    name: string,
    create: (opts: {
      signal: AbortSignal;
      progress: (done: number) => void;
    }) => Promise<{ blob: Blob; message?: string }>,
  ) {
    if (scope.current) return;
    const controller = new AbortController();
    scope.current = controller;
    say(undefined);
    update(0);
    try {
      let shown = 0;
      const result = await create({
        signal: controller.signal,
        progress(done) {
          const now = performance.now();
          if (now - shown > 150 || done === 1) {
            shown = now;
            update(done);
          }
        },
      });
      controller.signal.throwIfAborted();
      download(result.blob, name);
      say(result.message);
    } catch (e) {
      say(
        controller.signal.aborted
          ? "Cancelled. Nothing was saved."
          : e instanceof Error
            ? e.message
            : String(e),
      );
    } finally {
      update(undefined);
      scope.current = undefined;
    }
  }
  return { progress, message, say, run, cancel: () => scope.current?.abort() };
}

function BundleButton({
  movie,
  title,
  name,
  info,
}: {
  movie: Blob;
  title: string;
  name: string;
  info: BundleInfo;
}) {
  const { progress, message, run, cancel } = useArchive();
  const contents = [
    info.cues.length ? "captions" : "",
    info.chapters.length ? "chapters" : "",
  ]
    .filter(Boolean)
    .join(" and ");
  return (
    <>
      {progress === undefined ? (
        <button
          onClick={() => {
            if (
              info.sensitive &&
              !confirm(
                "These captions or chapter titles may include private details. Include the original text in this local ZIP?",
              )
            )
              return;
            void run(title + ".zip", async (opts) => ({
              blob: await exportBundle(movie, name, info, opts),
            }));
          }}
        >
          <FileArchive /> Save with {contents} (ZIP)
        </button>
      ) : (
        <>
          <progress value={progress} max={1} aria-label="Bundle progress" />
          <button onClick={cancel}>Cancel bundle</button>
        </>
      )}
      {message && <small role="status">{message}</small>}
    </>
  );
}
const stillKey = "ownvero.stillOptions";
const intervals = [
  [1, "Every second"],
  [5, "Every 5 seconds"],
  [10, "Every 10 seconds"],
  [30, "Every 30 seconds"],
  [60, "Every minute"],
  [0, "One per chapter"],
] as const;

// Still-image sequence inside the Export dialog. Runs while the dialog is
// open; closing it cancels and discards the partial archive.
export function StillsExport({ p }: { p: Project }) {
  const [options, choose] = useState<StillOptions>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(stillKey) || "{}");
      return {
        every:
          intervals.some(([v]) => v === saved.every) &&
          (saved.every || p.edit.chapters?.length)
            ? saved.every
            : 10,
        format: saved.format === "jpeg" ? "jpeg" : "png",
        height: sizes.some(([v]) => v === saved.height) ? saved.height : 0,
      };
    } catch {
      return { every: 10, format: "png", height: 0 };
    }
  });
  const { progress, message, say, run, cancel } = useArchive();
  const change = (v: Partial<StillOptions>) => {
    const next = { ...options, ...v };
    try {
      localStorage.setItem(stillKey, JSON.stringify(next));
    } catch {
      // Storage disabled. Keep the setting for this dialog.
    }
    say(undefined);
    choose(next);
  };
  const count = stillTimes(p, options.every).length;
  const chapters = p.edit.chapters?.length ?? 0;
  function start() {
    if (
      options.every === 0 &&
      p.edit.chapters?.some(
        ({ title, omitImage }) => !omitImage && maskDraft(title) !== title,
      ) &&
      !confirm(
        "Chapter titles may include private details. Include those titles in the image filenames?",
      )
    )
      return;
    void run(p.title + " images.zip", async (opts) => {
      const { blob, report } = await exportStills(p, options, opts);
      return {
        blob,
        message:
          report.images +
          (report.images === 1 ? " image" : " images") +
          " · " +
          report.width +
          "×" +
          report.height +
          " · " +
          bytes(report.bytes) +
          ". " +
          report.checks.join(". ") +
          ".",
      };
    });
  }
  return (
    <div className="stack tight stills">
      <strong>Still images</strong>
      <div className="row wrap">
        <label>
          Take
          <select
            aria-label="Image interval"
            value={options.every}
            disabled={progress !== undefined}
            onChange={(e) => change({ every: +e.target.value })}
          >
            {intervals.map(([v, label]) => (
              <option key={v} value={v} disabled={v === 0 && !chapters}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Format
          <select
            aria-label="Image format"
            value={options.format}
            disabled={progress !== undefined}
            onChange={(e) =>
              change({ format: e.target.value as StillOptions["format"] })
            }
          >
            <option value="png">PNG (exact)</option>
            <option value="jpeg">JPEG (smaller)</option>
          </select>
        </label>
        <label>
          Size
          <select
            aria-label="Image size"
            value={options.height}
            disabled={progress !== undefined}
            onChange={(e) => change({ height: +e.target.value })}
          >
            {sizes.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {progress !== undefined ? (
        <div className="row">
          <progress value={progress} max={1} aria-label="Image progress" />
          <button onClick={cancel}>Cancel images</button>
        </div>
      ) : (
        <button disabled={!count || count > maxStills} onClick={start}>
          <Images />
          {count > maxStills
            ? "Choose a longer interval"
            : !count
              ? "No pictures available"
              : (count === 1 ? "1 image" : count + " images") + " (ZIP)"}
        </button>
      )}
      {message && <small role="status">{message}</small>}
      <small>
        {count > maxStills && "Up to " + maxStills + " images per ZIP. "}
        {options.every === 0
          ? "Includes the guide’s selected frames, skipping hidden pictures. "
          : "Uses the movie timeline, including frames hidden in the guide. "}
        Masks and zoom match the precise movie. Keep this dialog open until the
        download starts.
      </small>
    </div>
  );
}
