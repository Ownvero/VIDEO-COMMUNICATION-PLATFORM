import { useEffect, useState, useRef } from "react";
import {
  Check,
  Plus,
  Trash2,
  FileText,
  Download,
  ChevronLeft,
  ChevronRight,
  BookOpen,
  ScanLine,
  Clock,
  MapPin,
} from "lucide-react";
import type { Project, Chapter } from "./contracts.ts";
import { duration, fmt, validChapters, locate, narration } from "./model.ts";
import { suggestChapters } from "./smart.ts";
import { guideHtml, guideMarkdown } from "./guideDocument.ts";
import { load, paint, dimensions } from "./render.ts";
import { download } from "./store.ts";
import { Icon, Modal, errorText, Notice } from "./ui.tsx";
import "./director.css";

type Props = {
  p: Project;
  time: number;
  save: (list: Chapter[], time: number) => void;
  close: () => void;
};
export function Guide({ p, time, save, close }: Props) {
  const { edit } = p,
    total = duration(edit.clips);
  const [list, write] = useState<Chapter[]>(() =>
    edit.chapters?.length ? edit.chapters : suggestChapters(edit),
  );
  const initial = useRef(JSON.stringify(list));
  const [pinMode, aim] = useState(false);
  function sample(step: Chapter) {
    const span = (list[list.indexOf(step) + 1]?.time ?? total) - step.time;
    return (
      step.time +
      Math.min(
        Math.max(0, span - 0.015),
        step.still ?? Math.min(span * 0.35, 0.7),
      )
    );
  }
  function key(step: Chapter) {
    return [sample(step), step.pin?.x, step.pin?.y].join("/");
  }

  const [index, select] = useState(() =>
    Math.max(
      0,
      list.findLastIndex((c) => c.time <= time),
    ),
  );
  const c = list[index];
  const [images, setImages] = useState<Record<string, string>>({}),
    pool = useRef<Record<string, string>>({});
  const [error, warn] = useState(""),
    [rendering, busy] = useState(false);
  const [showOutput, review] = useState(false);
  const currentElement = useRef<HTMLButtonElement>(null);
  const times = list.map(key).join(",");
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      busy(true);
      warn("");
      try {
        const cache: Record<string, string> = {};
        const deck = await load(p.sources, controller.signal);
        const canvas = document.createElement("canvas");
        const [w, h] = dimensions(p.sources[0], edit, 720);
        const scale = Math.min(1, 1120 / w);
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        const g = canvas.getContext("2d", { alpha: false })!;
        const queue = [list[index], ...list.filter((_, i) => i !== index)];
        for (const step of queue) {
          controller.signal.throwIfAborted();
          if (!step) continue;
          const s = p.sources.find(
            (source) =>
              source.id === locate(edit.clips, sample(step)).clip.source,
          )!;
          if (!s.width) continue;
          let uri = pool.current[key(step)];
          if (!uri) {
            await paint(deck, g, edit, sample(step), controller.signal);
            if (step.pin) {
              const x = step.pin.x * canvas.width,
                y = step.pin.y * canvas.height,
                d = Math.max(4, Math.min(canvas.width, canvas.height) / 45);
              g.save();
              g.fillStyle = "#ff573e55";
              g.beginPath();
              g.arc(x, y, 2 * d, 0, Math.PI * 2);
              g.fill();
              g.fillStyle = "#ff563e";
              g.strokeStyle = "white";
              g.lineWidth = d / 4;
              g.beginPath();
              g.arc(x, y, d, 0, Math.PI * 2);
              g.fill();
              g.stroke();
              g.restore();
            }
            controller.signal.throwIfAborted();
            uri = canvas.toDataURL("image/jpeg", 0.89);
            setImages((old) => ({ ...old, [key(step)]: uri }));
          }
          cache[key(step)] = uri;
        }
        pool.current = cache;
        setImages(cache);
      } catch (e) {
        if (!controller.signal.aborted) warn(errorText(e));
      } finally {
        if (!controller.signal.aborted) busy(false);
        controller.abort();
      }
    }, 140);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [times]);
  useEffect(() => {
    aim(false);
    currentElement.current?.scrollIntoView({ block: "nearest" });
  }, [index]);
  function patch(value: Partial<Chapter>) {
    write(list.map((r, i) => (index === i ? { ...r, ...value } : r)));
  }
  const end = list[index + 1]?.time ?? total,
    previous = list[index - 1]?.time;
  const floor = previous === undefined ? 0 : previous + 0.01,
    ceil = end - 0.01;
  const valid = validChapters(list, total);
  const dirty = JSON.stringify(list) !== initial.current;
  const hasPicture = (r: Chapter) =>
    !!p.sources.find((s) => s.id === locate(edit.clips, sample(r)).clip.source)
      ?.width;
  const needsFrames = list.some(
    (r) => hasPicture(r) && !r.omitImage && !images[key(r)],
  );
  function add() {
    if (list.length >= 80) return;
    const start = c ? c.time : 0;
    const at = !c
      ? 0
      : time > start + 0.02 && time < end - 0.02
        ? time
        : (start + end) / 2;
    const next = c ? index + 1 : 0;
    const text =
      narration(edit.cues).find((q) => q.start <= at && q.end > at)?.text ?? "";
    const arr = [...list];
    arr.splice(next, 0, {
      title: text.trim().slice(0, 110) || "Step " + (next + 1),
      ...(text.includes("[redacted]") ? { omitImage: true } : {}),
      time: at,
    });
    write(arr);

    select(next);
  }
  function remove() {
    write(list.filter((_, i) => i !== index));

    select(Math.max(0, index - 1));
  }
  function cancel() {
    if (showOutput) return review(false);
    if (!dirty || confirm("Discard changes to this guide?")) close();
  }
  const saveChanges = () => save(list, c?.time ?? time);
  return (
    <Modal
      title={showOutput ? "Review guide" : "Step-by-step guide"}
      close={cancel}
      wide
    >
      <div className="guideEditor">
        <Notice error={error} />
        {showOutput ? (
          <div className="exportReview">
            <div className="stack tight">
              <strong>{p.title}</strong>
              <small>
                Only the titles, step text, timestamps and selected pictures
                below go into the HTML. Uncheck any picture to leave it out.
                Check for private details before sharing.
              </small>
            </div>
            {list.map((step, i) => (
              <div key={i} className="guideReviewCard">
                <div>
                  <small>
                    {fmt(step.time, true)} · Step {i + 1}
                  </small>
                  <h3>{step.title}</h3>
                  <p>{step.detail}</p>
                </div>
                {hasPicture(step) && (
                  <div className="stack tight">
                    {images[key(step)] && !step.omitImage && (
                      <img
                        src={images[key(step)]}
                        alt={"Step " + (i + 1) + " preview"}
                      />
                    )}
                    {step.omitImage &&
                      (step.title + step.detail).includes("[redacted]") && (
                        <small>
                          Check the picture for sensitive text before including
                          it.
                        </small>
                      )}
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={!step.omitImage}
                        onChange={(e) =>
                          write(
                            list.map((item, j) =>
                              j === i
                                ? { ...item, omitImage: !e.target.checked }
                                : item,
                            ),
                          )
                        }
                      />
                      Include picture {i + 1}
                    </label>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <>
            <section className="guideLayout">
              <div className="stepsList">
                <div className="between">
                  <strong>Steps · {list.length}</strong>
                  <Icon
                    label="Add step"
                    onClick={add}
                    disabled={list.length >= 80 || (!!c && end - c.time < 0.04)}
                  >
                    <Plus />
                  </Icon>
                </div>
                <div className="stepButtons">
                  {list.map((r, i) => (
                    <button
                      key={i}
                      className="guideStep"
                      aria-pressed={index === i}
                      onClick={() => select(i)}
                      ref={index === i ? currentElement : undefined}
                    >
                      {images[key(r)] ? (
                        <img src={images[key(r)]} alt="" />
                      ) : (
                        <span className="stepPlaceholder">{i + 1}</span>
                      )}
                      <span>
                        <small>
                          {i + 1} · {fmt(r.time, true)}
                        </small>
                        <b>{r.title || "Give this step a title"}</b>
                      </span>
                    </button>
                  ))}
                </div>
                {!edit.chapters?.length && list.length > 0 && (
                  <small>
                    Drafted from{" "}
                    {edit.cues.length
                      ? "the timeline and captions"
                      : "timeline positions"}
                    . Check the wording and timing.
                  </small>
                )}
              </div>
              {c ? (
                <div className="stack stepForm">
                  <div className="between">
                    <div className="row">
                      <Icon
                        label="Previous step"
                        onClick={() => select(index - 1)}
                        disabled={index === 0}
                      >
                        <ChevronLeft />
                      </Icon>
                      <strong>
                        Step {index + 1} of {list.length}
                      </strong>
                      <Icon
                        label="Next step"
                        onClick={() => select(index + 1)}
                        disabled={index === list.length - 1}
                      >
                        <ChevronRight />
                      </Icon>
                    </div>
                    <div className="row">
                      {hasPicture(c) && (
                        <button
                          aria-pressed={pinMode}
                          className="pinTool"
                          onClick={() => {
                            if (c.pin) {
                              patch({ pin: undefined });
                              aim(false);
                            } else aim(!pinMode);
                          }}
                        >
                          <MapPin />
                          {c.pin
                            ? "Clear pin"
                            : pinMode
                              ? "Cancel pin"
                              : "Add pin"}
                        </button>
                      )}
                      <Icon label="Remove step" onClick={remove}>
                        <Trash2 />
                      </Icon>
                    </div>
                  </div>
                  {hasPicture(c) && (
                    <div className="stepFrame">
                      {images[key(c)] ? (
                        <img
                          alt="Current guide frame"
                          src={images[key(c)]}
                          style={{ cursor: pinMode ? "crosshair" : "default" }}
                          onClick={(e) => {
                            if (!pinMode) return;
                            const image = e.currentTarget,
                              r = image.getBoundingClientRect();
                            const s = Math.min(
                              r.width / image.naturalWidth,
                              r.height / image.naturalHeight,
                            );
                            const x =
                                0.5 +
                                (e.clientX - r.x - r.width / 2) /
                                  (s * image.naturalWidth),
                              y =
                                0.5 +
                                (e.clientY - r.y - r.height / 2) /
                                  (s * image.naturalHeight);
                            if (x >= 0 && y >= 0 && x <= 1 && y <= 1) {
                              patch({ pin: { x, y } });
                              aim(false);
                            }
                          }}
                        />
                      ) : (
                        <ScanLine />
                      )}
                    </div>
                  )}
                  {hasPicture(c) && (pinMode || c.pin) && (
                    <>
                      {pinMode && (
                        <div className="between">
                          <small>Choose a point or use the sliders.</small>
                          <button
                            onClick={() => {
                              patch({ pin: { x: 0.5, y: 0.5 } });
                              aim(false);
                            }}
                          >
                            Pin at centre
                          </button>
                        </div>
                      )}
                      {(["x", "y"] as const).map((axis) => {
                        const value = Math.round((c.pin?.[axis] ?? 0.5) * 100);
                        const direction = axis === "x" ? "left" : "top";
                        return (
                          <div className="row" key={axis}>
                            <MapPin aria-hidden="true" />
                            <small>{axis === "x" ? "Across" : "Down"}</small>
                            <input
                              type="range"
                              aria-label={"Pin from " + direction}
                              aria-valuetext={value + "% from " + direction}
                              min={0}
                              max={100}
                              step={1}
                              value={value}
                              onChange={(e) => {
                                patch({
                                  pin: {
                                    ...(c.pin ?? { x: 0.5, y: 0.5 }),
                                    [axis]: +e.target.value / 100,
                                  },
                                });
                                aim(false);
                              }}
                            />
                            <output>{value}%</output>
                          </div>
                        );
                      })}
                    </>
                  )}
                  <div className="row">
                    <Clock />
                    <small>Start</small>
                    <input
                      type="range"
                      aria-label="Step position"
                      min={floor}
                      max={Math.max(floor, ceil)}
                      disabled={ceil <= floor}
                      step={0.01}
                      value={c.time}
                      onChange={(e) =>
                        patch({ time: +e.target.value, pin: undefined })
                      }
                    />
                    <time>{fmt(c.time, true)}</time>
                  </div>
                  {hasPicture(c) && (
                    <div className="row">
                      <ScanLine />
                      <small>Still</small>
                      <input
                        type="range"
                        aria-label="Picture position"
                        min={c.time}
                        max={Math.max(c.time, end - 0.015)}
                        step={0.01}
                        value={sample(c)}
                        onChange={(e) =>
                          patch({
                            still: Math.max(0, +e.target.value - c.time),
                            pin: undefined,
                          })
                        }
                      />
                      <time>{fmt(sample(c), true)}</time>
                    </div>
                  )}
                  <label>
                    Step title
                    <input
                      maxLength={120}
                      value={c.title}
                      onChange={(e) => patch({ title: e.target.value })}
                    />
                  </label>
                  <label>
                    Instructions
                    <textarea
                      rows={2}
                      maxLength={1500}
                      value={c.detail || ""}
                      placeholder="Explain what to do and how to check the result"
                      onChange={(e) => patch({ detail: e.target.value })}
                    />
                  </label>
                </div>
              ) : (
                <div className="stack emptySteps">
                  <BookOpen />
                  <strong>No steps</strong>
                  <button onClick={() => write(suggestChapters(edit))}>
                    Draft from timeline
                  </button>
                </div>
              )}
            </section>
            {!valid && (
              <Notice error="Give each step a title and a different time inside the video." />
            )}
          </>
        )}
        <div className="row draftFooter">
          {showOutput ? (
            <>
              <button onClick={() => review(false)}>
                <ChevronLeft />
                Back to guide
              </button>
              <div className="grow" />
              <button
                onClick={() =>
                  download(
                    new Blob([guideMarkdown(p.title, list)], {
                      type: "text/markdown",
                    }),
                    p.title + " guide.md",
                  )
                }
              >
                <FileText />
                Markdown
              </button>
              <button
                className="primary"
                disabled={needsFrames || rendering}
                onClick={() => {
                  try {
                    download(
                      new Blob(
                        [
                          guideHtml(
                            p.title,
                            list,
                            list.map((r) =>
                              r.omitImage ? "" : images[key(r)] || "",
                            ),
                          ),
                        ],
                        { type: "text/html" },
                      ),
                      p.title + " guide.html",
                    );
                  } catch (e) {
                    warn(errorText(e));
                  }
                }}
              >
                <Download />
                Download HTML
              </button>
            </>
          ) : (
            <>
              <button
                disabled={!valid || !list.length}
                onClick={() => review(true)}
              >
                <Download />
                Export guide
              </button>
              <div className="grow" />
              <small>Also saves timeline chapters</small>
              <button
                className="primary"
                onClick={saveChanges}
                disabled={!valid}
              >
                <Check />
                Save guide
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
