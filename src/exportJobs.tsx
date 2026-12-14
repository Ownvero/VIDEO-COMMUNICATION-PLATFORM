import { useEffect, useState, useSyncExternalStore } from "react";
import { Download, X, RotateCcw } from "lucide-react";
import type { Project } from "./contracts.ts";
import { bytes, fmt } from "./model.ts";
import { defaultPreset, plan, type Plan, type Preset } from "./exporter.ts";
import * as jobs from "./jobs.ts";
import { get } from "./store.ts";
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
    return {
      ...defaultPreset,
      ...JSON.parse(localStorage.getItem(presetKey) || "{}"),
    };
  } catch {
    return defaultPreset;
  }
}

// The Sound choice also applies to the quick WAV export.
export const rememberedSound = () => remembered().sound;

const silent = () =>
  confirm(
    "One or more clips have missing or unreadable sound. Export the entire movie without audio? Cancel to keep the timeline unchanged and fix the sound first.",
  );

// Frame-accurate export settings inside the Export dialog.
export function PreciseExport({
  p,
  started,
}: {
  p: Project;
  started: () => void;
}) {
  const [preset, choose] = useState<Preset>(remembered);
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
  const change = (v: Partial<Preset>) => {
    const next = { ...preset, ...v };
    localStorage.setItem(presetKey, JSON.stringify(next));
    choose(next);
  };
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
                sound: soundProfiles.find(([k]) => k === e.target.value)?.[2],
              })
            }
          >
            {soundProfiles.map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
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
              (result.hardware ? " hardware" : " software") +
              " encoder · " +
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
        Renders every frame in the background, with no length limit. You can
        keep editing; the export uses the timeline as it is now. The file is
        checked by decoding it again before it is saved. Loudness settings
        read the whole mix once before rendering.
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
                Saved · {j.report.width}×{j.report.height} ·{" "}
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
                          " dBFS" +
                          (j.report.loudness.limited
                            ? ". Held below the target to keep peaks under -1 dBFS."
                            : "")
                        : "The mix is silent; no loudness change applied."}
                    </li>
                  )}
                </ul>
              </details>
              <button onClick={() => jobs.save(j.id)}>
                <Download />
                Save again
              </button>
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
                  jobs.start(project, j.preset, silent);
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
