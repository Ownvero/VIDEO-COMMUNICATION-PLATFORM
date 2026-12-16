import { delay } from "./trackTime.ts";
import { useRef, useState, useEffect, memo } from "react";
import type { PointerEvent } from "react";
import type { Source, Clip, Edit } from "./contracts.ts";
import { arrange, duration, fmt, locate } from "./model.ts";
import { decoded } from "./render.ts";
import type { Player } from "./render.ts";
import type { Deck } from "./render.ts";
import { event, seek } from "./store.ts";

const filmstripSamples = 12;
async function frames(
  player: Player,
  s: Source,
  signal: AbortSignal,
  show: (images: string[]) => void,
) {
  const v = document.createElement("video"),
    canvas = document.createElement("canvas");
  canvas.width = 144;
  canvas.height = 80;
  const ctx = canvas.getContext("2d")!,
    urls: string[] = [];
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  // Never seek the playback element or disturb its sequential decoder.
  const reader = player.indexed?.thumbnails();
  try {
    if (!reader) {
      v.src = player.src;
      await event(v, "loadeddata");
    }
    const scale = Math.max(canvas.width / s.width, canvas.height / s.height);
    const w = s.width * scale,
      h = s.height * scale;
    for (let i = 0; i < filmstripSamples; i++) {
      signal.throwIfAborted();
      const at = ((i + 0.5) / filmstripSamples) * s.duration;
      if (!reader) await seek(v, at);
      const picture = reader ? await reader.at(at) : v;
      signal.throwIfAborted();
      if (picture)
        ctx.drawImage(
          picture,
          (canvas.width - w) / 2,
          (canvas.height - h) / 2,
          w,
          h,
        );
      else ctx.clearRect(0, 0, canvas.width, canvas.height);
      urls.push(canvas.toDataURL("image/jpeg", 0.69));
      // A dozen seeks can be slow. Paint early samples in their actual
      // timeline slots, without stretching them over undecoded pictures.
      if (i === 1 || i === 5) show(urls.slice());
    }
    return urls;
  } finally {
    if (reader) reader.close();
    else {
      v.removeAttribute("src");
      v.load();
    }
  }
}
async function envelope(s: Source) {
  if (s.bytes >= 50 * 1024 ** 2 || s.duration > 300) return "";
  const b = await decoded(s),
    samples = b.getChannelData(0),
    step = samples.length / 640;
  let path = "";
  for (let i = 0; i < 640; i++) {
    let peak = 0;
    for (
      let j = Math.floor(i * step);
      j < (i + 1) * step;
      j += Math.max(1, Math.floor(step / 500))
    )
      peak = Math.max(peak, Math.abs(samples[j] || 0));
    const y = Math.round(Math.sqrt(peak) * 95) / 10;
    path +=
      "M" +
      i +
      " " +
      (10 - y).toFixed(1) +
      "v" +
      Math.max(0.4, 2 * y).toFixed(1);
  }
  return path;
}
const Film = memo(function Film({
  clipNumber,
  clip: c,
  s,
  images,
  path,
  trackDuration,
  trackDelay,
}: {
  clipNumber: number;
  clip: Clip;
  s: Source;
  images?: string[];
  path?: string;
  trackDuration: number;
  trackDelay: number;
}) {
  const [count, set] = useState(1);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const watch = new ResizeObserver(([entry]) =>
      set(Math.min(128, Math.max(1, Math.ceil(entry.contentRect.width / 84)))),
    );
    watch.observe(strip.current!);
    return () => watch.disconnect();
  }, []);
  return (
    <>
      <div className="strip" ref={strip}>
        {images &&
          Array.from({ length: count }, (_, i) => {
            const at = c.start + ((i + 0.5) * (c.end - c.start)) / count;
            const sample = Math.min(
              filmstripSamples - 1,
              Math.floor((at / s.duration) * filmstripSamples),
            );
            const src = images[sample];
            return src ? (
              <img key={i} src={src} alt="" draggable={false} />
            ) : (
              <span className="filmSlot" aria-hidden="true" key={i} />
            );
          })}
        <b>
          Clip {clipNumber}
          <span aria-hidden="true" id={"film-" + clipNumber}>
            {" · "}
            {s.name} · {fmt(c.end - c.start, true)}
            {c.cameraLayout && c.cameraLayout !== "bubble" && (
              <span className="clipBadge">
                {c.cameraLayout === "split"
                  ? "Split"
                  : c.cameraLayout === "full"
                    ? "Full cam"
                    : "No cam"}
              </span>
            )}
            {c.transition && c.transition !== "none" && (
              <span className="clipBadge">
                {c.transition[0].toUpperCase() + c.transition.slice(1)}
              </span>
            )}
          </span>
        </b>
      </div>
      <div className="wave">
        {path && (
          <svg
            preserveAspectRatio="none"
            viewBox={
              (640 * (c.start - trackDelay)) / trackDuration +
              " 0 " +
              (640 * (c.end - c.start)) / trackDuration +
              " 20"
            }
          >
            <path d={path} stroke="currentColor" strokeWidth=".85" />
          </svg>
        )}
      </div>
    </>
  );
});
type Props = {
  edit: Edit;
  time: number;
  sources: Source[];
  deck?: Deck;
  zoom: number;
  snap: boolean;
  jump: (n: number) => void;
  change: (e: Edit, n: number) => void;
  pause: () => void;
  playing: boolean;
};
type Edge = "start" | "end";
type Drag = {
  edge: Edge;
  origin: number;
  px: number;
  value: number;
  pointer: number;
  id: string;
};
export function Timeline({
  edit,
  time,
  sources,
  deck,
  zoom,
  snap,
  jump,
  change,
  pause,
  playing,
}: Props) {
  const { clips, cues } = edit,
    total = duration(clips),
    { index, offset, clip } = locate(clips, time);
  const [strips, images] = useState<Record<string, string[]>>({}),
    [paths, wave] = useState<Record<string, string>>({});
  const ruler = useRef<HTMLDivElement>(null),
    [drag, trim] = useState<Drag>(),
    [over, mark] = useState(-1);
  const get = (id: string) => sources.find((s) => s.id === id)!;
  function waveform(s: Source) {
    const role = s.tracks?.mic
      ? "mic"
      : s.tracks?.system
        ? "system"
        : undefined;
    return {
      path: paths[role ? s.tracks![role]! : s.id],
      trackDuration: role ? get(s.tracks![role]!).duration : s.duration,
      trackDelay: role ? delay(edit.layout.mix, role, s.tracks![role]) : 0,
    };
  }
  const visible = [...new Set(clips.map((c) => c.source))].sort().join(",");
  useEffect(() => {
    if (!deck) return;
    const scope = new AbortController();
    // Decode one source at a time. All splits share the same strip and waveform.
    void (async () => {
      for (const id of visible.split(",")) {
        if (scope.signal.aborted) return;
        const s = get(id),
          v = deck.get(id);
        // An audio overview should not wait for a series of video seeks.
        // Bound concurrency to this clip's one audio and one video reader.
        const audio = s.tracks?.mic ?? s.tracks?.system ?? id;
        const waveform =
          paths[audio] === undefined
            ? envelope(get(audio))
                .catch(() => "")
                .then((path) => {
                  if (!scope.signal.aborted)
                    wave((old) => ({ ...old, [audio]: path }));
                })
            : undefined;
        if (s.width && v && strips[id]?.length !== filmstripSamples) {
          const show = (result: string[]) => {
            if (scope.signal.aborted) return;
            images((old) =>
              (old[id]?.length ?? 0) >= result.length
                ? old
                : { ...old, [id]: result },
            );
          };
          await frames(v, s, scope.signal, show)
            .then(show)
            .catch(() => {});
          if (scope.signal.aborted) return;
        }
        await waveform;
      }
    })();
    return () => scope.abort();
  }, [visible, deck]);
  useEffect(() => {
    const viewport = ruler.current!.parentElement!;
    const pos = (time / total) * ruler.current!.clientWidth;
    if (
      zoom > 1 &&
      !drag &&
      (pos < viewport.scrollLeft ||
        pos > viewport.scrollLeft + viewport.clientWidth - 40)
    )
      viewport.scrollLeft = pos - viewport.clientWidth * (playing ? 0.08 : 0.5);
  }, [zoom, time, total]);
  function begin(e: PointerEvent<HTMLButtonElement>, edge: Edge) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    pause();
    e.currentTarget.setPointerCapture(e.pointerId);
    trim({
      pointer: e.pointerId,
      id: clip.id,
      edge,
      origin: e.clientX,
      px: ruler.current!.getBoundingClientRect().width / total,
      value: clip[edge],
    });
  }
  function next(e: PointerEvent, drag: Drag) {
    const { edge, origin, px } = drag;
    let v = clip[edge] + (e.clientX - origin) / px;
    if (snap && !e.altKey) {
      const target = [
        time,
        ...(edit.chapters ?? []).map((c) => c.time),
        ...cues.flatMap((c) => [c.start, c.end]),
      ]
        .map((t) => clip.start + t - offset)
        .reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
      if (Math.abs(target - v) * px < 7) v = target;
    }
    return edge === "start"
      ? Math.max(0, Math.min(clip.end - 0.05, v))
      : Math.min(get(clip.source).duration, Math.max(clip.start + 0.05, v));
  }
  function commit(edge: Edge, value: number) {
    if (Math.abs(value - clip[edge]) < 0.0001) return;
    const revised = { ...clip, [edge]: value };
    change(
      arrange(
        edit,
        clips.map((c) => (c === clip ? revised : c)),
      ),
      offset +
        (edge === "start"
          ? 0.001
          : Math.max(0.001, revised.end - revised.start - 0.01)),
    );
  }
  function reorder(from: number, to: number) {
    if (from === to || !clips[from]) return;
    const order = clips.slice();
    order.splice(to, 0, ...order.splice(from, 1));
    change(arrange(edit, order), duration(order.slice(0, to)) + 0.001);
  }
  // Measure the timeline itself. A viewport resize or inspector change can
  // leave a paused player with more timestamps than will fit.
  const [viewportWidth, resize] = useState(window.innerWidth);
  useEffect(() => {
    const viewport = ruler.current!.parentElement!;
    const observer = new ResizeObserver(([entry]) =>
      resize(entry.contentRect.width),
    );
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);
  const labelSpace = total >= 3600 ? 95 : 76;
  const ticks =
    zoom * Math.max(2, Math.min(8, Math.floor(viewportWidth / labelSpace)));
  return (
    <div className="tracks">
      <div style={{ width: zoom * 100 + "%" }} className="ruler" ref={ruler}>
        <div className="between ticks">
          {Array.from({ length: ticks + 1 }, (_, i) => (
            <time key={i}>{fmt((total * i) / ticks, total / ticks < 1)}</time>
          ))}
        </div>
        <input
          aria-label="Playhead"
          type="range"
          min={0}
          max={total}
          step={0.001}
          value={time}
          onChange={(e) => jump(+e.target.value)}
        />
        <div className="clips">
          {clips.map((c, i) => (
            <div
              key={c.id}
              className={"segment" + (over === i ? " target" : "")}
              style={{ width: (100 * (c.end - c.start)) / total + "%" }}
            >
              <button
                className="clip"
                aria-describedby={"film-" + (i + 1)}
                aria-pressed={index === i}
                draggable={clips.length > 1}
                onDragStart={(e) => {
                  pause();
                  e.dataTransfer.setData("application/x-ownvero-clip", c.id);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(e) => {
                  if (
                    e.dataTransfer.types.includes("application/x-ownvero-clip")
                  ) {
                    e.preventDefault();
                    mark(i);
                  }
                }}
                onDragEnd={() => mark(-1)}
                onDrop={(e) => {
                  e.preventDefault();
                  mark(-1);
                  reorder(
                    clips.findIndex(
                      (item) =>
                        item.id ===
                        e.dataTransfer.getData("application/x-ownvero-clip"),
                    ),
                    i,
                  );
                }}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  jump(
                    duration(clips.slice(0, i)) +
                      (c.end - c.start) *
                        (e.detail ? (e.clientX - r.left) / r.width : 0.01),
                  );
                }}
              >
                <Film
                  clipNumber={i + 1}
                  clip={c}
                  s={get(c.source)}
                  images={strips[c.source]}
                  {...waveform(get(c.source))}
                />
              </button>
              {i === index &&
                (["start", "end"] as const).map((edge) => (
                  <button
                    key={edge}
                    title={
                      "Drag to trim " + edge + " · arrow keys step one frame"
                    }
                    aria-label={"Drag trim " + edge}
                    className={"handle " + edge}
                    onPointerDown={(e) => begin(e, edge)}
                    onPointerMove={(e) => {
                      if (
                        drag &&
                        drag.pointer === e.pointerId &&
                        drag.id === c.id
                      )
                        trim({ ...drag, value: next(e, drag) });
                    }}
                    onLostPointerCapture={() => trim(undefined)}
                    onPointerUp={(e) => {
                      if (
                        drag &&
                        drag.id === c.id &&
                        drag.pointer === e.pointerId &&
                        Math.abs(e.clientX - drag.origin) > 1
                      )
                        commit(edge, next(e, drag));
                      trim(undefined);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                        e.stopPropagation();
                        e.preventDefault();
                        const v =
                          c[edge] + (e.key === "ArrowRight" ? 1 : -1) / 30;
                        if (
                          v >= 0 &&
                          v <= get(c.source).duration &&
                          (edge === "start"
                            ? v < c.end - 0.05
                            : v > c.start + 0.05)
                        )
                          commit(edge, v);
                      }
                    }}
                  />
                ))}
            </div>
          ))}
          {drag && (
            <div
              className={"trimGhost " + drag.edge}
              style={{
                left: (100 * (offset + drag.value - clip.start)) / total + "%",
              }}
            >
              <b>{fmt(drag.value, true)}</b>
            </div>
          )}
        </div>
        <div className="cueTrack">
          {cues.map((c, i) => (
            <button
              key={i}
              title={c.text}
              onClick={() => jump(c.start)}
              style={{
                left: (100 * c.start) / total + "%",
                width: (100 * (c.end - c.start)) / total + "%",
              }}
            >
              {c.text}
            </button>
          ))}
        </div>
        {!!edit.chapters?.length && (
          <div className="chapterTrack">
            {edit.chapters.map((c, i) => (
              <button
                key={i}
                onClick={() => jump(c.time)}
                title={c.title}
                aria-label={"Jump to step " + (i + 1)}
                style={{
                  left: (100 * c.time) / total + "%",
                  width:
                    (100 * ((edit.chapters![i + 1]?.time ?? total) - c.time)) /
                      total +
                    "%",
                }}
              >
                <b>{i + 1}</b>
                {c.title}
              </button>
            ))}
          </div>
        )}
        <div className="cursor" style={{ left: (100 * time) / total + "%" }} />
      </div>
    </div>
  );
}
