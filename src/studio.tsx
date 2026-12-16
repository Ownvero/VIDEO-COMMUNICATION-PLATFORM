import { RelinkPanel } from "./relinkPanel.tsx";
import { resolveSources } from "./relink.ts";
import { silenceReader } from "./analyze.ts";
import { TrackTiming } from "./trackTiming.tsx";
import { upgradeEdit } from "./legacyProject.ts";
import { Versions } from "./versionsPanel.tsx";
import { SmartEdit } from "./smartEdit.tsx";
import { Guide } from "./guide.tsx";
import { Transcription } from "./transcription.tsx";
import { PreciseExport, StillsExport, useExportPreset } from "./exportJobs.tsx";
import { nativeExport } from "./nativeExport.ts";
import { nativeStudio } from "./runtime.ts";
import { Timeline } from "./timeline.tsx";
import { AudioProcessing } from "./audioProcessing.tsx";
import { Looks, Draw, type Tool } from "./canvasTools.tsx";
import { punchIn } from "./framing.ts";
import {
  cleanFillerCues,
  cutFillerSections,
  findFillers,
} from "./fillers.ts";
import "./editor.css";
import { useState, useEffect, useMemo, useRef } from "react";
import {
  ArrowLeft,
  Sparkles,
  BookOpen,
  BookmarkPlus,
  Columns2,
  EyeOff,
  Magnet,
  History,
  PictureInPicture2,
  Replace,
  Link2,
  MousePointerClick,
  ArrowLeftToLine,
  Redo2,
  Undo2,
  UserSquare2,
  Wand2,
  ZoomIn,
  ZoomOut,
  Scissors,
  Play,
  Pause,
  Trash2,
  Copy,
  Share2,
  Download,
  Plus,
  Image,
  ChevronLeft,
  ChevronRight,
  Subtitles,
  Check,
  SquareDashed,
  FolderOpen,
} from "lucide-react";
import type {
  Project,
  Edit,
  Source,
  Layout,
  Cue,
  Focus,
  CameraLayout,
  CameraShape,
  ClipTransition,
  TitlePosition,
  TitleStyle,
} from "./contracts.ts";
import {
  fmt,
  bytes,
  duration,
  locate,
  split,
  cut,
  arrange,
  clip,
  id,
  subtitles,
  parseCues,
  draft,
  defaults,
  defaultMix,
  focusAt,
  excerpts,
} from "./model.ts";
import { Publish } from "./share.tsx";
import { load, paint, play, render, dimensions, original } from "./render.ts";
import type { Deck, Format } from "./render.ts";
import {
  saveEdit,
  relinkFile,
  importSource,
  get,
  download,
  pack,
  playable,
} from "./store.ts";
import { mimeFor } from "./capture.ts";
import {
  Icon,
  Theme,
  Modal,
  Slider,
  Poster,
  errorText,
  Notice,
  extension,
  useEscapeError,
} from "./ui.tsx";
function Export({
  p,
  archive,
  close,
}: {
  p: Project;
  archive: Project;
  close: () => void;
}) {
  const settings = useExportPreset();
  const wavSound = nativeStudio ? undefined : settings[0].sound;
  const [progress, update] = useState<number>(),
    [format, choose] = useState("");
  const scope = useRef(new AbortController());
  const { error, run } = useEscapeError();
  useEffect(() => () => scope.current.abort(), []);
  const formats: Format[] = [];
  if (nativeStudio) {
    formats.push("MP4");
  } else {
    if (mimeFor().includes("webm")) formats.push("WebM");
    if (mimeFor(false, true)) formats.push("MP4");
  }
  formats.push("WAV");
  if (duration(p.edit.clips) <= 30) formats.push("GIF");
  function start(f: string) {
    run(async () => {
      update(0);
      choose(f);
      try {
        let blob: Blob;
        if (f === "ownvero") blob = await pack(archive);
        else if (f === "SRT" || f === "VTT")
          blob = new Blob([subtitles(p.edit.cues, f === "SRT")], {
            type: "text/plain",
          });
        else if (
          !(f === "WAV" && wavSound) &&
          original(p) &&
          p.sources[0].mime.includes(f.toLowerCase())
        )
          blob = await playable(p.sources[0]);
        else if (nativeStudio && f === "MP4")
          blob = await nativeExport(p, scope.current.signal, update);
        else
          blob = await render(
            p,
            f as Format,
            scope.current.signal,
            update,
            f === "WAV" ? wavSound : undefined,
          );
        if (!scope.current.signal.aborted) {
          download(blob, p.title + "." + f.toLowerCase());
          close();
        }
      } finally {
        update(undefined);
      }
    });
  }
  return (
    <Modal title="Export" close={close}>
      <div className="stack">
        <Notice error={error} />
        {progress !== undefined ? (
          <>
            <p>
              Creating {format} · {Math.round(progress * 100)}%
            </p>
            <progress value={progress} max={1} />
            <button onClick={close}>Cancel export</button>
          </>
        ) : (
          <>
            <p>
              {nativeStudio
                ? "Edited MP4 uses local H.264 up to 1080p and 24 fps for timelines up to 5 minutes. Keep Studio open."
                : "Quick download saves immediately on this device. Keep Studio visible for standard WebM and MP4 exports."}
            </p>
            <div className="row wrap">
              {formats.map((f) => (
                <button key={f} onClick={() => start(f)}>
                  <Download />
                  {f}
                </button>
              ))}
            </div>
            <small>
              WAV requires decodable audio
              {nativeStudio ? "" : " and uses the Sound choice below"}. GIF is
              available for clips up to 30 seconds.
            </small>
            {!nativeStudio && (
              <PreciseExport p={p} started={close} settings={settings} />
            )}
            {!nativeStudio && <StillsExport p={p} />}
            {p.edit.cues.length > 0 && (
              <div className="row">
                <button onClick={() => start("SRT")}>SRT captions</button>
                <button onClick={() => start("VTT")}>VTT captions</button>
              </div>
            )}
            <hr />
            <button onClick={() => start("ownvero")}>
              <FolderOpen />
              Editable project
            </button>
            <small>
              Includes all named versions and originals, even trimmed or masked
              material. Keep this archive private.
            </small>
          </>
        )}
      </div>
    </Modal>
  );
}
type InspectorProps = {
  p: Project;
  update: (changes: Partial<Project>) => void;
  change: (e: Edit) => void;
  jump: (n: number) => void;
  time: number;
};
function Inspector({ p, change, jump, time, update }: InspectorProps) {
  const [tab, select] = useState("Canvas"),
    [q, search] = useState(""),
    [kind, choose] = useState("Summary");
  const { error, run } = useEscapeError();
  const { edit } = p,
    { layout: l, cues } = edit,
    total = duration(edit.clips);
  const layout = (v: Partial<Layout>) =>
    change({ ...edit, layout: { ...l, ...v } });
  const { clip: part, index, at, offset } = locate(edit.clips, time);
  const keys = part.focus ?? [],
    focus = focusAt(keys, at);
  const [question, ask] = useState("");
  const [analysis, setAnalysis] = useState<{
    clip: typeof part;
    mix: Layout["mix"];
    gaps: { start: number; end: number }[];
  }>();
  const [checking, check] = useState(false);
  const setKeys = (focus: Focus[]) =>
    change({
      ...edit,
      clips: edit.clips.map((c, i) => (index === i ? { ...c, focus } : c)),
    });
  const updateClip = (patch: Partial<typeof part>) =>
    change({
      ...edit,
      clips: edit.clips.map((c, i) => (index === i ? { ...c, ...patch } : c)),
    });
  const fillers = useMemo(() => findFillers(cues), [cues]);
  const fillerOnlyCount = fillers.hits.filter((h) => h.fillerOnly).length;
  const hasCamera = p.sources.some((s) => s.tracks?.camera);
  const frame = (patch: Partial<Focus>) =>
    setKeys(
      [
        ...keys.filter((k) => Math.abs(at - k.at) > 0.01),
        { ...focus, ...patch },
      ].sort((a, b) => a.at - b.at),
    );
  const analyse = () =>
    run(async () => {
      check(true);
      try {
        const src = p.sources.find((s) => s.id === part.source)!;
        const gapsFor = await silenceReader(p, src);
        if (!gapsFor) throw Error("No audio track to analyse.");
        setAnalysis({
          clip: part,
          mix: l.mix,
          gaps: gapsFor(part.start, part.end),
        });
      } finally {
        check(false);
      }
    });
  const setCues = (c: Cue[]) => change({ ...edit, cues: c });
  const file = useRef<HTMLInputElement>(null);
  return (
    <aside className="inspector stack" aria-label="Inspector">
      <div className="tabs">
        {["Canvas", "Captions", "Notes"].map((n) => (
          <button aria-pressed={n === tab} onClick={() => select(n)} key={n}>
            {n}
          </button>
        ))}
      </div>
      <Notice error={error} />
      {tab === "Canvas" ? (
        <>
          <Looks l={l} apply={layout} />
          <label>
            Aspect ratio
            <select
              value={l.ratio}
              onChange={(e) => layout({ ratio: +e.target.value })}
            >
              <option value={0}>Original</option>
              <option value={16 / 9}>Landscape · 16:9</option>
              <option value={9 / 16}>Portrait · 9:16</option>
              <option value={1}>Square · 1:1</option>
              <option value={4 / 3}>Standard · 4:3</option>
            </select>
          </label>
          <div className="stack tight">
            <span>Background</span>
            <div className="row swatches">
              {["#21212a", "#fcf4df", "#ff745d", "#8f90ee", "#70cab1"].map(
                (color) => (
                  <button
                    key={color}
                    title={color}
                    aria-label={"Background " + color}
                    style={{ background: color }}
                    aria-pressed={!l.gradient && color === l.background}
                    onClick={() =>
                      layout({
                        gradient: undefined,
                        background: color,
                        padding: l.padding || 7,
                      })
                    }
                  />
                ),
              )}
              <input
                aria-label="Custom colour"
                type="color"
                value={l.background}
                onChange={(e) =>
                  layout({
                    gradient: undefined,
                    background: e.target.value,
                    padding: l.padding || 7,
                  })
                }
              />
            </div>
          </div>
          <Slider
            name="Padding"
            value={l.padding}
            min={0}
            max={30}
            suffix="%"
            change={(padding) => layout({ padding })}
          />
          <Slider
            name="Corners"
            value={l.radius}
            min={0}
            max={80}
            change={(radius) => layout({ radius })}
          />
          <label className="check">
            <input
              type="checkbox"
              checked={!!l.border}
              onChange={(e) => layout({ border: e.target.checked })}
            />
            Frame border
          </label>
          <label>
            Text overlay
            <input
              placeholder="Add a headline"
              value={l.title}
              maxLength={140}
              onChange={(e) => layout({ title: e.target.value })}
            />
          </label>
          {!!l.title.trim() && (
            <div className="row fields">
              <label>
                Title style
                <select
                  value={l.titleStyle ?? "Classic"}
                  onChange={(e) =>
                    layout({ titleStyle: e.target.value as TitleStyle })
                  }
                >
                  <option value="Classic">Classic</option>
                  <option value="Minimal">Minimal</option>
                  <option value="Highlight">Highlight</option>
                  <option value="Paper">Paper</option>
                </select>
              </label>
              <label>
                Title position
                <select
                  value={l.titlePosition ?? "top"}
                  onChange={(e) =>
                    layout({ titlePosition: e.target.value as TitlePosition })
                  }
                >
                  <option value="top">Top</option>
                  <option value="center">Center</option>
                  <option value="bottom">Bottom</option>
                </select>
              </label>
            </div>
          )}
          <div className="stack tight">
            <strong>Clip {index + 1} scene</strong>
            <label>
              Clip transition
              <select
                value={part.transition ?? "none"}
                onChange={(e) =>
                  updateClip({
                    transition:
                      e.target.value === "none"
                        ? undefined
                        : (e.target.value as ClipTransition),
                  })
                }
              >
                <option value="none">None</option>
                <option value="fade">Fade in</option>
                <option value="zoom">Zoom in</option>
                <option value="slide">Slide in</option>
              </select>
            </label>
            {hasCamera && (
              <>
                <span>Scene camera layout</span>
                <div className="sceneGrid">
                  {(
                    [
                      ["bubble", "Bubble", PictureInPicture2],
                      ["split", "Split screen", Columns2],
                      ["full", "Full camera", UserSquare2],
                      ["hidden", "Hide camera", EyeOff],
                    ] as const
                  ).map(([value, name, Glyph]) => (
                    <button
                      key={value}
                      aria-pressed={(part.cameraLayout ?? "bubble") === value}
                      onClick={() =>
                        updateClip({
                          cameraLayout:
                            value === "bubble"
                              ? undefined
                              : (value as CameraLayout),
                        })
                      }
                    >
                      <Glyph />
                      {name}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          {p.sources.some((s) => s.tracks) && (
            <>
              <hr />
              <strong>Linked tracks</strong>
              <TrackTiming
                sources={p.sources}
                mix={l.mix}
                apply={(mix) => {
                  setAnalysis(undefined);
                  layout({ mix });
                }}
              />
              {(["mic", "system"] as const).map(
                (key) =>
                  p.sources.some((s) => s.tracks?.[key]) && (
                    <Slider
                      key={key}
                      name={
                        key === "mic"
                          ? "Microphone level"
                          : "Shared audio level"
                      }
                      value={(l.mix ?? defaultMix)[key] * 100}
                      min={0}
                      max={100}
                      suffix="%"
                      change={(v) =>
                        layout({
                          mix: { ...(l.mix ?? defaultMix), [key]: v / 100 },
                        })
                      }
                    />
                  ),
              )}
              {hasCamera && (
                <>
                  {(["size", "x", "y"] as const).map((key, i) => (
                    <Slider
                      key={key}
                      name={
                        [
                          "Camera size",
                          "Horizontal position",
                          "Vertical position",
                        ][i]
                      }
                      value={(l.mix ?? defaultMix)[key]}
                      min={0}
                      max={key === "size" ? 60 : 100}
                      suffix="%"
                      change={(v) =>
                        layout({ mix: { ...(l.mix ?? defaultMix), [key]: v } })
                      }
                    />
                  ))}
                  <label>
                    Camera shape
                    <select
                      value={
                        (l.mix ?? defaultMix).shape ??
                        ((l.mix ?? defaultMix).square ? "square" : "circle")
                      }
                      onChange={(e) => {
                        const shape = e.target.value as CameraShape;
                        layout({
                          mix: {
                            ...(l.mix ?? defaultMix),
                            shape,
                            square: shape === "square",
                          },
                        });
                      }}
                    >
                      <option value="circle">Circle</option>
                      <option value="rounded">Rounded</option>
                      <option value="square">Square</option>
                    </select>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!!(l.mix ?? defaultMix).mirror}
                      onChange={(e) =>
                        layout({
                          mix: {
                            ...(l.mix ?? defaultMix),
                            mirror: e.target.checked,
                          },
                        })
                      }
                    />
                    Mirror camera
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={(l.mix ?? defaultMix).shadow !== false}
                      onChange={(e) =>
                        layout({
                          mix: {
                            ...(l.mix ?? defaultMix),
                            shadow: e.target.checked,
                          },
                        })
                      }
                    />
                    Camera shadow
                  </label>
                </>
              )}
            </>
          )}
          <Slider
            name="Volume"
            value={l.gain * 100}
            min={0}
            max={100}
            suffix="%"
            change={(v) => layout({ gain: v / 100 })}
          />
          <Slider
            name="Fade in and out"
            min={0}
            max={2}
            step={0.05}
            suffix="s"
            value={l.fade ?? 0}
            change={(fade) => layout({ fade })}
          />
          {!nativeStudio && (
            <AudioProcessing p={p} apply={(effects) => layout({ effects })} />
          )}
          <details>
            <summary>Zoom keyframes</summary>
            <div className="stack tight">
              <small>
                Set a keyframe at the playhead. Add another at a different time
                for a smooth move.
              </small>
              {(["scale", "x", "y"] as const).map((k, i) => (
                <Slider
                  key={k}
                  name={["Magnification", "Focus across", "Focus down"][i]}
                  value={focus[k]}
                  min={k === "scale" ? 1 : 0}
                  max={k === "scale" ? 4 : 100}
                  step={k === "scale" ? 0.05 : 1}
                  suffix={k === "scale" ? "×" : "%"}
                  change={(v) => frame({ [k]: v })}
                />
              ))}
              <div className="zoomQuick">
                {[1.5, 2, 2.5].map((scale) => (
                  <button
                    key={scale}
                    disabled={keys.length >= 996}
                    onClick={() => {
                      const next = punchIn(
                        part,
                        at,
                        { x: focus.x / 100, y: focus.y / 100 },
                        scale,
                      );
                      if (next) setKeys(next);
                      else
                        run(async () => {
                          throw Error(
                            "Leave at least 0.4s between zoom keyframes.",
                          );
                        });
                    }}
                  >
                    Quick {scale}×
                  </button>
                ))}
              </div>
              <button onClick={() => frame({})} disabled={keys.length >= 1000}>
                Set keyframe at {fmt(time, true)}
              </button>
              {keys
                .filter((k) => k.at >= part.start && k.at <= part.end)
                .map((k) => (
                  <div className="between" key={k.at}>
                    <button
                      className="text"
                      onClick={() => jump(offset + k.at - part.start)}
                    >
                      {fmt(offset + k.at - part.start, true)} ·{" "}
                      {+k.scale.toFixed(2)}×
                    </button>
                    <Icon
                      label="Remove keyframe"
                      onClick={() => setKeys(keys.filter((a) => a !== k))}
                    >
                      <Trash2 />
                    </Icon>
                  </div>
                ))}
              {!!keys.length && (
                <button onClick={() => setKeys([])}>Clear clip zoom</button>
              )}
            </div>
          </details>
          <details>
            <summary>Silence detection</summary>
            <div className="stack tight">
              <small>
                Check this clip for pauses longer than 0.65 seconds. Review each
                suggestion before cutting.
              </small>
              <button disabled={checking} onClick={analyse}>
                {checking ? "Checking audio…" : "Find quiet sections"}
              </button>
              {analysis?.clip === part &&
                analysis.mix === l.mix &&
                (analysis.gaps.length ? (
                  analysis.gaps.map((g) => {
                    const a = g.start - part.start + offset,
                      b = g.end - part.start + offset;
                    return (
                      <div className="between" key={a}>
                        <button
                          className="text"
                          onClick={() => jump(Math.max(0, a - 0.4))}
                        >
                          {fmt(a, true)} · {(b - a).toFixed(1)}s
                        </button>
                        <button onClick={() => change(cut(edit, a, b))}>
                          Cut
                        </button>
                      </div>
                    );
                  })
                ) : (
                  <small>No quiet sections found.</small>
                ))}
            </div>
          </details>
          <hr />
          <button
            disabled={l.masks.length >= 100}
            onClick={() =>
              layout({
                masks: [...l.masks, { x: 0.1, y: 0.1, w: 0.3, h: 0.2 }],
              })
            }
          >
            <SquareDashed />
            Add privacy mask
          </button>
          {l.masks.length > 0 && (
            <small>
              Applied to every clip. Review all frames before sharing. Audio and
              transcripts are separate.
            </small>
          )}
          {l.masks.map((m, i) => (
            <div className="stack tight mask" key={i}>
              <div className="between">
                <strong>Mask {i + 1}</strong>
                <Icon
                  label="Remove mask"
                  onClick={() =>
                    layout({ masks: l.masks.filter((_, j) => i !== j) })
                  }
                >
                  <Trash2 />
                </Icon>
              </div>
              {(["x", "y", "w", "h"] as const).map((key, j) => (
                <Slider
                  key={key}
                  name={["Left", "Top", "Width", "Height"][j]}
                  value={m[key] * 100}
                  min={j < 2 ? 0 : 1}
                  max={j < 2 ? 99 : 100}
                  suffix="%"
                  change={(v) =>
                    layout({
                      masks: l.masks.map((a, k) =>
                        k === i ? { ...a, [key]: v / 100 } : a,
                      ),
                    })
                  }
                />
              ))}
            </div>
          ))}
          <button
            className="text"
            onClick={() => {
              if (
                !l.masks.length ||
                confirm("Reset canvas and remove all masks?")
              )
                change({ ...edit, layout: { ...defaults, mix: l.mix } });
            }}
          >
            Reset canvas
          </button>
        </>
      ) : tab === "Captions" ? (
        <>
          <Transcription
            p={p}
            time={time}
            setCues={(c) => {
              search("");
              setCues(c);
            }}
          />
          {fillers.total > 0 && (
            <div className="fillerBar">
              <strong>
                <Wand2 /> {fillers.total}{" "}
                {fillers.total === 1 ? "filler word" : "filler words"} found
              </strong>
              <small>
                Removes hesitation words (um, uh, like, repeated words). Undo
                restores everything.
              </small>
              <div className="row">
                <button onClick={() => setCues(cleanFillerCues(cues))}>
                  Clean text
                </button>
                {fillerOnlyCount > 0 && (
                  <button onClick={() => change(cutFillerSections(edit))}>
                    Cut {fillerOnlyCount}{" "}
                    {fillerOnlyCount === 1 ? "pause" : "pauses"}
                  </button>
                )}
              </div>
            </div>
          )}
          <input
            hidden
            ref={file}
            type="file"
            accept=".srt,.vtt"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f)
                run(async () => {
                  if (f.size > 2e6) throw Error("Choose subtitles under 2 MB.");
                  const next = parseCues(await f.text(), total);
                  if (!cues.length || confirm("Replace existing captions?"))
                    setCues(next);
                });
            }}
          />
          <button onClick={() => file.current?.click()}>
            <Subtitles />
            Import SRT or VTT
          </button>
          <button
            onClick={() => {
              if (time < total)
                setCues(
                  [
                    ...cues,
                    {
                      start: time,
                      end: Math.min(time + 2, total),
                      text: "Caption",
                    },
                  ].sort((a, b) => a.start - b.start),
                );
            }}
            disabled={time >= total}
          >
            <Plus />
            Caption at playhead
          </button>
          <label className="check">
            <input
              type="checkbox"
              checked={l.captions}
              onChange={(e) => layout({ captions: e.target.checked })}
            />
            Burn into video
          </label>
          {l.captions && (
            <>
              <label>
                Caption style
                <select
                  value={l.captionStyle ?? "Classic"}
                  onChange={(e) =>
                    layout({
                      captionStyle: e.target.value as Layout["captionStyle"],
                    })
                  }
                >
                  <option>Classic</option>
                  <option>Highlight</option>
                  <option>Paper</option>
                  <option>Modern</option>
                  <option>Karaoke</option>
                </select>
              </label>
              <label>
                Caption position
                <select
                  value={l.captionPosition ?? "bottom"}
                  onChange={(e) =>
                    layout({
                      captionPosition: e.target.value as "bottom" | "top",
                    })
                  }
                >
                  <option value="bottom">Bottom</option>
                  <option value="top">Top</option>
                </select>
              </label>
              <Slider
                name="Caption size"
                value={Math.round((l.captionScale ?? 1) * 100)}
                min={75}
                max={140}
                step={5}
                suffix="%"
                change={(v) => layout({ captionScale: v / 100 })}
              />
            </>
          )}
          {!!cues.length && (
            <input
              placeholder="Search transcript"
              aria-label="Search transcript"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
          )}
          {cues.map((c, i) => {
            if (!c.text.toLowerCase().includes(q.toLowerCase())) return null;
            const editCue = (v: Partial<Cue>) =>
              setCues(cues.map((a, k) => (i === k ? { ...a, ...v } : a)));
            return (
              <div key={i} className="stack tight mask">
                <div className="between">
                  <button className="text" onClick={() => jump(c.start)}>
                    {fmt(c.start, true)}
                  </button>
                  <Icon
                    label="Delete caption"
                    onClick={() => setCues(cues.filter((_, k) => i !== k))}
                  >
                    <Trash2 />
                  </Icon>
                </div>
                <textarea
                  aria-label="Caption text"
                  value={c.text}
                  onChange={(e) => editCue({ text: e.target.value })}
                />
                <div className="row">
                  {(["start", "end"] as const).map((k) => (
                    <label key={k}>
                      {k} (s)
                      <input
                        type="number"
                        min={0}
                        step={0.01}
                        max={total}
                        key={c[k]}
                        defaultValue={+c[k].toFixed(3)}
                        onBlur={(e) => {
                          const v = +e.target.value;
                          if (
                            v >= 0 &&
                            v <= total &&
                            (k === "start" ? v < c.end : v > c.start)
                          )
                            editCue({ [k]: v });
                          else e.target.value = String(c[k]);
                        }}
                      />
                    </label>
                  ))}
                </div>
                <button
                  className="text"
                  onClick={() => change(cut(edit, c.start, c.end))}
                  disabled={c.start === 0 && c.end >= total}
                >
                  Cut this section
                </button>
              </div>
            );
          })}
        </>
      ) : (
        <>
          <label>
            Tags
            <input
              placeholder="Demo, onboarding"
              defaultValue={p.tags.join(", ")}
              onBlur={(e) =>
                update({
                  tags: [
                    ...new Set(
                      e.target.value
                        .split(",")
                        .map((x) => x.trim())
                        .filter(Boolean),
                    ),
                  ],
                })
              }
            />
          </label>
          {cues.length > 0 && (
            <div className="stack tight">
              <label>
                Find an answer
                <input
                  type="search"
                  value={question}
                  onChange={(e) => ask(e.target.value)}
                  placeholder="What did we decide?"
                />
              </label>
              {question && (
                <small>Transcript excerpts ranked by matching words</small>
              )}
              {question && !excerpts(cues, question).length && (
                <small>No matching evidence.</small>
              )}
              {question &&
                excerpts(cues, question).map((c, i) => (
                  <button
                    className="excerpt"
                    key={i}
                    onClick={() => jump(c.start)}
                  >
                    {fmt(c.start)} · {c.text}
                  </button>
                ))}
            </div>
          )}
          <label>
            Draft from transcript
            <select value={kind} onChange={(e) => choose(e.target.value)}>
              {[
                "Summary",
                "Meeting notes",
                "Action items",
                "Procedure",
                "Bug report",
                "Agent instructions",
              ].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          <button
            disabled={!cues.length}
            onClick={() =>
              update({
                notes: [p.notes, draft(cues, kind)]
                  .filter(Boolean)
                  .join("\n\n"),
              })
            }
          >
            Append draft
          </button>
          <small>
            {cues.length
              ? "Local rules select transcript excerpts. Review inferences and sensitive data."
              : "Import or add captions to generate a draft."}
          </small>
          <label>
            Private notes
            <textarea
              rows={12}
              value={p.notes}
              onChange={(e) => update({ notes: e.target.value })}
            />
          </label>
          <button
            disabled={!p.notes}
            onClick={() =>
              download(
                new Blob([p.notes], { type: "text/plain" }),
                p.title + ".txt",
              )
            }
          >
            Save notes
          </button>
        </>
      )}
    </aside>
  );
}
export function Studio({
  initial,
  back,
  smart = false,
  initialTime = 0,
}: {
  initial: Project;
  smart?: boolean;
  initialTime?: number;
  back: () => void;
}) {
  const [stored, set] = useState(initial),
    [relink, chooseSource] = useState<Source>(),
    [history, past] = useState<Edit[]>([]),
    [future, ahead] = useState<Edit[]>([]);
  const [time, clock] = useState(() =>
      Number.isFinite(initialTime)
        ? Math.max(0, Math.min(duration(initial.edit.clips), initialTime))
        : 0,
    ),
    [isPlaying, playing] = useState(false),
    [snap, magnet] = useState(true),
    [tool, draw] = useState<Tool>(""),
    [zoom, magnify] = useState(1),
    [deck, ready] = useState<Deck>();
  const [panel, show] = useState(smart ? "Smart edit" : ""),
    [status, report] = useState("Saved locally"),
    [busy, loading] = useState(false);
  // Keep original bindings on disk. Every playback, export, transcript and
  // guide sees only this cut's effective links.
  const sources = useMemo(
    () => resolveSources(stored.sources, stored.edit.trackOverrides),
    [stored.sources, stored.edit.trackOverrides],
  );
  const p = useMemo(() => ({ ...stored, sources }), [stored, sources]);
  const canvas = useRef<HTMLCanvasElement>(null),
    file = useRef<HTMLInputElement>(null),
    transport = useRef<AbortController | null>(null);
  const { error, set: warn, run } = useEscapeError();
  const { edit } = p,
    { clips } = edit,
    total = duration(clips),
    { index, offset, clip: current } = locate(clips, time);
  const [width, height] = dimensions(p.sources[0], edit, 1080);
  const source = (id: string) => p.sources.find((s) => s.id === id)!;
  useEffect(() => {
    void get<Edit[]>("history", p.id)
      .then((h) => {
        if (h) past(h.map((edit) => upgradeEdit(edit, stored.sources)));
      })
      .catch((e) => warn(errorText(e)));
  }, []);
  useEffect(() => {
    const scope = new AbortController();
    ready(undefined);
    load(p.sources, scope.signal)
      .then((d) => {
        if (!scope.signal.aborted) ready(d);
      })
      .catch((e) => {
        if (!scope.signal.aborted) warn(errorText(e));
      });
    return () => {
      scope.abort();
      transport.current?.abort();
    };
  }, [p.sources]);
  useEffect(() => {
    if (isPlaying || !deck) return;
    const scope = new AbortController();
    paint(
      deck,
      canvas.current!.getContext("2d")!,
      edit,
      time,
      scope.signal,
    ).catch((e) => {
      if (!scope.signal.aborted) warn(errorText(e));
    });
    return () => scope.abort();
  }, [deck, time, edit, isPlaying]);
  function pause() {
    transport.current?.abort();
    draw("");
    playing(false);
  }
  function jump(n: number) {
    pause();
    clock(Math.max(0, Math.min(total, n)));
  }
  function toggle() {
    draw("");
    if (isPlaying) {
      pause();
      return;
    }
    if (!deck) return;
    const scope = (transport.current = new AbortController());
    playing(true);
    play(
      deck,
      canvas.current!.getContext("2d")!,
      edit,
      time >= total - 0.01 ? 0 : time,
      scope.signal,
      clock,
    )
      .catch((e) => {
        if (!scope.signal.aborted) warn(errorText(e));
      })
      .finally(() => {
        if (!scope.signal.aborted) playing(false);
      });
  }
  const revision = useRef(0);
  const persisted = useRef(initial);
  const writing = useRef(Promise.resolve());
  function update(changes: Partial<Project>, stack = history) {
    const next = { ...stored, ...changes, updated: Date.now(), revision: id() };
    const token = ++revision.current;
    set(next);
    report("Saving…");
    // Always compare with the last committed revision, including after
    // a transient write failure or a fast burst of keystrokes.
    writing.current = writing.current.then(async () => {
      if (revision.current !== token) return; // superseded before write
      try {
        await saveEdit(next, stack, persisted.current);
        persisted.current = next;
        if (revision.current === token) report("Saved locally");
      } catch (e) {
        report("Save failed");
        warn(errorText(e));
      }
    });
  }
  function change(
    next: Edit,
    at = time,
    sources = stored.sources,
    stack = [...history.slice(-39), edit],
    redo: Edit[] = [],
  ) {
    if (next === edit) return;
    pause();
    clock(Math.max(0, Math.min(duration(next.clips), at)));
    past(stack);
    ahead(redo);
    update({ edit: next, sources }, stack);
  }
  function undo() {
    if (history.length)
      change(history.at(-1)!, time, stored.sources, history.slice(0, -1), [
        edit,
        ...future,
      ]);
  }
  function redo() {
    if (future.length)
      change(
        future[0],
        time,
        stored.sources,
        [...history, edit],
        future.slice(1),
      );
  }
  function markChapter() {
    const list = edit.chapters ?? [];
    if (
      time >= total ||
      list.length >= 80 ||
      list.some((c) => Math.abs(c.time - time) < 0.04)
    )
      return;
    const title =
      edit.cues
        .find((c) => c.start <= time && time < c.end)
        ?.text.trim()
        .slice(0, 110) || "Step " + (list.length + 1);
    change({
      ...edit,
      chapters: [...list, { title, time }].sort((a, b) => a.time - b.time),
    });
  }
  function remove() {
    if (clips.length > 1)
      change(
        arrange(
          edit,
          clips.filter((_, i) => i !== index),
        ),
        offset,
      );
  }
  function move(dir: number) {
    const arr = [...clips];
    arr.splice(index, 1);
    arr.splice(index + dir, 0, current);
    change(arrange(edit, arr), duration(arr.slice(0, index + dir)) + 0.001);
  }
  function add(s: Source, insert = false) {
    const arr = [...clips],
      pos = insert ? index + 1 : clips.length;
    arr.splice(pos, 0, clip(s));
    change(
      arrange(edit, arr),
      duration(arr.slice(0, pos)) + 0.001,
      p.sources.includes(s) ? stored.sources : [...stored.sources, s],
    );
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.key === "Escape") draw("");
      if (
        panel ||
        document.querySelector("dialog[open]") ||
        busy ||
        (e.target as HTMLElement).matches(
          "input,textarea,select,[contenteditable]",
        )
      )
        return;
      if (e.key === "m" && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        markChapter();
        return;
      }
      if (e.code === "Space") {
        if ((e.target as HTMLElement).closest("button")) return;
        e.preventDefault();
        toggle();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (e.key === "s" && !e.metaKey && !e.ctrlKey && !e.altKey)
        change(split(edit, time));
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight")
        jump(
          time + (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 1 : 1 / 30),
        );
      else if (e.key === "Delete" || e.key === "Backspace") remove();
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });
  const selected = source(current.source);
  return (
    <div className="studio">
      <header className="row">
        <h1 className="srOnly">Studio · {p.title}</h1>
        <Icon
          label="Back to library"
          onClick={() => {
            if (
              status === "Saved locally" ||
              confirm("Edits may be unsaved. Leave Studio?")
            )
              back();
          }}
        >
          <ArrowLeft />
        </Icon>
        <img src="/icon.svg" alt="Ownvero" width="26" />
        <input
          className="title"
          aria-label="Project title"
          maxLength={140}
          value={p.title}
          onBlur={() => {
            if (!p.title.trim()) update({ title: "Untitled video" });
          }}
          onChange={(e) => update({ title: e.target.value })}
        />
        <small className="saved">
          <Check />
          {status}
        </small>
        <div className="grow" />
        <Icon label="Undo" disabled={!history.length} onClick={undo}>
          <Undo2 />
        </Icon>
        <Icon label="Redo" disabled={!future.length} onClick={redo}>
          <Redo2 />
        </Icon>
        <Icon
          label="Edit history"
          title="Edit history and named versions"
          onClick={() => {
            pause();
            show("History");
          }}
        >
          <History />
        </Icon>
        <Theme />
        <button
          aria-label="Smart edit"
          className="smartLaunch"
          disabled={busy}
          onClick={() => {
            pause();
            show("Smart edit");
          }}
        >
          <Sparkles />
          <span>Smart edit</span>
        </button>
        <button
          className="guideLaunch"
          aria-label="Guide"
          onClick={() => {
            pause();
            show("Guide");
          }}
        >
          <BookOpen />
          <span>Guide</span>
        </button>
        <button
          onClick={() => {
            pause();
            show("Export");
          }}
        >
          <Download />
          Export
        </button>
        {!nativeStudio && !extension && (
          <button
            className="primary"
            onClick={() => {
              pause();
              show("Share");
            }}
          >
            <Share2 />
            Share
          </button>
        )}
      </header>
      {error && (
        <div className="studioError between">
          <Notice error={error} />
          <button onClick={() => warn("")}>Dismiss</button>
        </div>
      )}
      <div className="desk">
        <aside className="media stack" aria-label="Project media">
          <div className="between">
            <h2>Media</h2>
            <Icon
              label="Import clip"
              disabled={busy}
              onClick={() => file.current?.click()}
            >
              <Plus />
            </Icon>
          </div>
          <input
            ref={file}
            type="file"
            accept="video/*,audio/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) {
                pause();
                loading(true);
                run(async () => {
                  try {
                    add(await importSource(f));
                  } finally {
                    loading(false);
                  }
                });
              }
            }}
          />
          {busy && <small>Reading file…</small>}
          {p.sources.map((s) => (
            <div className="asset" key={s.id}>
              <div className="thumb">
                <Poster source={s.id} />
                <time>{fmt(s.duration)}</time>
              </div>
              <strong title={s.name}>{s.name}</strong>
              <small>
                {s.width ? s.width + " × " + s.height : "Audio"} ·{" "}
                {bytes(s.bytes)}
              </small>
              {deck?.get(s.id)?.opaquePreview && (
                <small>
                  This browser previews VP8 without transparency. The original
                  keeps the alpha channel. Check opaque areas before sharing.
                </small>
              )}
              {s.tracks && (
                <small>Linked to {Object.keys(s.tracks).join(", ")}</small>
              )}
              <button className="text" onClick={() => add(s, true)}>
                <Plus />
                Insert after clip
              </button>
              <button
                className="text"
                onClick={() =>
                  change(
                    arrange(
                      edit,
                      clips.map((c) => (c === current ? clip(s) : c)),
                    ),
                    offset + 0.001,
                  )
                }
              >
                <Replace />
                Replace selected clip
              </button>
              <button
                className="text"
                disabled={busy || status !== "Saved locally"}
                onClick={() => {
                  pause();
                  chooseSource(
                    stored.sources.find((source) => source.id === s.id),
                  );
                }}
              >
                <Link2 />
                Relink source
              </button>
            </div>
          ))}
          {!!edit.chapters?.length && (
            <div className="chapterNav">
              <div className="between">
                <strong>Chapters</strong>
                <button
                  className="text"
                  onClick={() => {
                    pause();
                    show("Guide");
                  }}
                >
                  Edit guide
                </button>
              </div>
              {edit.chapters.map((c, i) => (
                <button
                  key={i}
                  title={c.title}
                  aria-current={
                    time >= c.time &&
                    time < (edit.chapters![i + 1]?.time ?? total)
                      ? "step"
                      : undefined
                  }
                  onClick={() => jump(c.time)}
                >
                  <time>{fmt(c.time)}</time>
                  <span>{c.title}</span>
                </button>
              ))}
            </div>
          )}
          <small>
            Imports stay on this device. Select a clip on the timeline to edit
            it.
          </small>
        </aside>
        <main className="stage" aria-label="Preview">
          <div className="canvasWrap">
            <canvas
              aria-label="Video preview"
              ref={canvas}
              width={width}
              height={height}
              onClick={toggle}
            />
            {tool && (
              <Draw
                {...{ tool, edit, time, selected, canvas, change, warn }}
                exit={() => draw("")}
              />
            )}
          </div>
          <div className="row transport">
            <Icon label="Go to start" onClick={() => jump(0)}>
              <ArrowLeftToLine />
            </Icon>
            <Icon
              className="play"
              label={isPlaying ? "Pause" : "Play"}
              disabled={!deck}
              onClick={toggle}
            >
              {isPlaying ? <Pause /> : <Play fill="currentColor" />}
            </Icon>
            <time>
              {fmt(time, true)} <span>/ {fmt(total, true)}</span>
            </time>
            <Icon
              label="Draw privacy mask"
              disabled={
                !deck || !selected.width || edit.layout.masks.length >= 100
              }
              aria-pressed={tool === "mask"}
              onClick={() => {
                pause();
                draw(tool === "mask" ? "" : "mask");
              }}
            >
              <SquareDashed />
            </Icon>
            <Icon
              label="Zoom to a point"
              disabled={!deck || !selected.width}
              aria-pressed={tool === "focus"}
              onClick={() => {
                pause();
                draw(tool === "focus" ? "" : "focus");
              }}
            >
              <MousePointerClick />
            </Icon>
            <Icon
              label="Save current frame"
              disabled={!deck}
              onClick={() =>
                canvas.current!.toBlob(
                  (b) =>
                    b && download(b, p.title + " " + fmt(time, true) + ".png"),
                )
              }
            >
              <Image />
            </Icon>
          </div>
        </main>
        <Inspector {...{ p, update, change, jump, time }} />
      </div>
      <section className="timeline" aria-label="Timeline">
        <div className="row toolbar">
          <button
            disabled={
              Math.min(
                time - offset,
                offset + current.end - current.start - time,
              ) < 0.05
            }
            onClick={() => change(split(edit, time))}
          >
            <Scissors />
            Split
          </button>
          <Icon
            label="Duplicate clip"
            onClick={() => {
              const a = [...clips];
              a.splice(index + 1, 0, {
                ...current,
                id: id(),
                from: current.id,
              } as typeof current);
              change(
                arrange(edit, a),
                offset + current.end - current.start + 0.001,
              );
            }}
          >
            <Copy />
          </Icon>
          <Icon
            label="Delete clip"
            onClick={remove}
            disabled={clips.length === 1}
          >
            <Trash2 />
          </Icon>
          <Icon
            label="Move clip left"
            onClick={() => move(-1)}
            disabled={!index}
          >
            <ChevronLeft />
          </Icon>
          <Icon
            label="Move clip right"
            onClick={() => move(1)}
            disabled={index === clips.length - 1}
          >
            <ChevronRight />
          </Icon>
          <Icon
            label="Mark chapter"
            title="Mark chapter at playhead (M)"
            disabled={
              time >= total ||
              (edit.chapters?.length ?? 0) >= 80 ||
              edit.chapters?.some((c) => Math.abs(c.time - time) < 0.04)
            }
            onClick={markChapter}
          >
            <BookmarkPlus />
          </Icon>
          <div className="trim row">
            {(["start", "end"] as const).map((k) => (
              <label key={k}>
                {k === "start" ? "In" : "Out"}
                <input
                  aria-label={k === "start" ? "Trim start" : "Trim end"}
                  type="number"
                  step=".01"
                  min={0}
                  max={selected.duration}
                  key={current.id + current[k]}
                  defaultValue={+current[k].toFixed(3)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                  onBlur={(e) => {
                    const v = +e.target.value;
                    if (
                      v >= 0 &&
                      v <= selected.duration + 0.0005 &&
                      (k === "start"
                        ? v < current.end - 0.04
                        : v > current.start + 0.04) &&
                      Math.abs(current[k] - v) > 0.0005
                    )
                      change(
                        arrange(
                          edit,
                          clips.map((c, i) =>
                            index === i
                              ? { ...c, [k]: Math.min(v, selected.duration) }
                              : c,
                          ),
                        ),
                        offset + 0.001,
                      );
                    else e.target.value = String(+current[k].toFixed(3));
                  }}
                />
              </label>
            ))}
          </div>
          <div className="grow" />
          <Icon
            label="Snap to playhead and captions"
            aria-pressed={snap}
            onClick={() => magnet(!snap)}
          >
            <Magnet />
          </Icon>
          <Icon
            label="Zoom out timeline"
            onClick={() => magnify(zoom / 2)}
            disabled={zoom === 1}
          >
            <ZoomOut />
          </Icon>
          <Icon
            label="Zoom in timeline"
            onClick={() => magnify(zoom * 2)}
            disabled={zoom >= 16}
          >
            <ZoomIn />
          </Icon>
        </div>
        <Timeline
          {...{ edit, time, zoom, deck, snap, jump, change, pause }}
          sources={p.sources}
          playing={isPlaying}
        />
      </section>
      {relink && (
        <RelinkPanel
          source={relink}
          used={clips.some(
            (c) =>
              c.source === relink.id ||
              Object.values(source(c.source).tracks ?? {}).includes(relink.id),
          )}
          close={() => chooseSource(undefined)}
          apply={async (file, repair) => {
            const result = await relinkFile(
              stored,
              history,
              relink,
              file,
              repair,
            );
            persisted.current = result.project;
            set(result.project);
            past(result.history);
            ahead([]);
            warn("");
          }}
        />
      )}
      {panel === "History" && (
        <Modal title="Edit history" close={() => show("")}>
          <div className="stack tight">
            <Versions
              p={p}
              status={status}
              save={(versions) => update({ versions })}
              restore={(entry) => {
                change(entry);
                show("");
              }}
            />
            <hr />
            <h3>Recent edits</h3>
            <small>
              Restore a previous timeline and canvas. Notes and imported files
              stay as they are. You can undo the restore.
            </small>
            {history
              .slice()
              .reverse()
              .map((entry, i) => (
                <button
                  key={i}
                  className="historyRow"
                  onClick={() => {
                    change(entry);
                    show("");
                  }}
                >
                  <History />{" "}
                  <b>
                    {i + 1} {i ? "edits" : "edit"} ago
                  </b>{" "}
                  <span>
                    {fmt(duration(entry.clips), true)} · {entry.clips.length}{" "}
                    {entry.clips.length === 1 ? "clip" : "clips"} ·{" "}
                    {entry.cues.length}{" "}
                    {entry.cues.length === 1 ? "caption" : "captions"} ·{" "}
                    {entry.layout.masks.length}{" "}
                    {entry.layout.masks.length === 1 ? "mask" : "masks"}
                  </span>
                </button>
              ))}
          </div>
        </Modal>
      )}
      {panel === "Smart edit" && (
        <SmartEdit
          p={p}
          close={() => show("")}
          apply={(e, t) => {
            change(e, t);
            show("");
          }}
        />
      )}
      {panel === "Guide" && (
        <Guide
          p={p}
          time={time}
          close={() => show("")}
          save={(chapters, at) => {
            change({ ...edit, chapters }, at);
            show("");
          }}
        />
      )}
      {panel === "Export" && (
        <Export p={p} archive={stored} close={() => show("")} />
      )}
      {panel === "Share" && <Publish p={p} close={() => show("")} />}
    </div>
  );
}
