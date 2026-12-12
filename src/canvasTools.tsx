import { useState } from "react";
import type { PointerEvent, RefObject } from "react";
import { Bookmark, BookmarkCheck } from "lucide-react";
import type { Layout, Edit, Source } from "./contracts.ts";
import { focusAt, locate } from "./model.ts";
import { geometry, sourcePoint, design, punchIn, styles } from "./framing.ts";
import { Icon } from "./ui.tsx";

export function Looks({
  l,
  apply,
}: {
  l: Layout;
  apply: (v: Partial<Layout>) => void;
}) {
  const [preset, set] = useState<ReturnType<typeof design>|undefined>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("ownvero.look") || "null");
      if (
        saved &&
        /^#[a-f0-9]{6}$/i.test(saved.background) &&
        (!saved.gradient || /^#[a-f0-9]{6}$/i.test(saved.gradient)) &&
        [saved.padding, saved.radius, saved.ratio].every(Number.isFinite)
      )
        return design(saved);
    } catch {}
  });
  const [error, report] = useState(false);
  const match = preset && JSON.stringify(preset) === JSON.stringify(design(l));
  return (
    <div className="stack tight looks">
      <div className="between">
        <strong>Canvas style</strong>
        <Icon
          label={
            match
              ? "Style saved"
              : preset
                ? "Replace saved style"
                : "Save canvas style"
          }
          disabled={match}
          onClick={() => {
            try {
              const v = design(l);
              localStorage.setItem("ownvero.look", JSON.stringify(v));
              set(v);
              report(false);
            } catch {
              report(true);
            }
          }}
        >
          {match ? <BookmarkCheck /> : <Bookmark />}
        </Icon>
      </div>
      <div className="paletteGrid">
        {styles.map(({ name, ...look }) => (
          <button
            key={name}
            aria-label={name + " style"}
            aria-pressed={
              l.gradient === look.gradient && l.background === look.background
            }
            style={{
              background:
                "linear-gradient(35deg," +
                look.background +
                "," +
                look.gradient +
                ")",
            }}
            onClick={() => apply(look)}
          >
            <span>{name}</span>
          </button>
        ))}
      </div>
      {preset && (
        <button className="text" onClick={() => apply(preset)}>
          Apply saved style
        </button>
      )}
      {error && (
        <small role="alert">This browser could not save a style.</small>
      )}
    </div>
  );
}
export type Tool = "mask" | "focus" | "";
type Point = { x: number; y: number };
type Drawing = { x: number; y: number; to: Point; pointer: number };
type Props = {
  tool: Tool;
  edit: Edit;
  time: number;
  selected: Source;
  canvas: RefObject<HTMLCanvasElement | null>;
  change: (e: Edit, t?: number) => void;
  exit: () => void;
  warn: (s: string) => void;
};
export function Draw({
  tool,
  edit,
  time,
  selected,
  canvas,
  change,
  exit,
  warn,
}: Props) {
  const [start, set] = useState<Drawing>();
  const { clip, at, offset } = locate(edit.clips, time);
  const layout = edit.layout;
  function coords(e: { clientX: number; clientY: number }) {
    const c = canvas.current!,
      r = c.getBoundingClientRect();
    const k = Math.min(r.width / c.width, r.height / c.height);
    const w = c.width * k,
      h = c.height * k;
    const frame = geometry(
      w,
      h,
      selected.width,
      selected.height,
      layout,
      focusAt(clip.focus, at),
    );
    const x = e.clientX - r.x - (r.width - w) / 2,
      y = e.clientY - r.y - (r.height - h) / 2;
    return {
      point: sourcePoint(frame, x, y),
      inside:
        x >= frame.x &&
        y >= frame.y &&
        x <= frame.x + frame.sw &&
        y <= frame.y + frame.sh,
    };
  }
  function finish(e: PointerEvent) {
    if (!start || e.pointerId !== start.pointer) return;
    const a = coords({ clientX: start.x, clientY: start.y }).point,
      b = coords(e).point;
    set(undefined);
    if (tool === "mask") {
      const m = {
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        w: Math.abs(a.x - b.x),
        h: Math.abs(a.y - b.y),
      };
      if (m.w < 0.003 || m.h < 0.003) return;
      change({ ...edit, layout: { ...layout, masks: [...layout.masks, m] } });
    } else {
      const focus = punchIn(clip, at, b);
      if (!focus)
        warn(
          "Choose at least 0.4 seconds of free space between zoom keyframes or move to a longer clip.",
        );
      else {
        const peak = focus.find(
          (k) => !clip.focus?.includes(k) && k.scale === 2,
        )!;
        change(
          {
            ...edit,
            clips: edit.clips.map((c) => (c === clip ? { ...c, focus } : c)),
          },
          offset + peak.at - clip.start,
        );
      }
    }
    exit();
  }
  return (
    <>
      <div
        className="drawLayer"
        aria-label="Preview drawing area"
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary || !coords(e).inside) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          set({
            x: e.clientX,
            y: e.clientY,
            pointer: e.pointerId,
            to: { x: e.clientX, y: e.clientY },
          });
        }}
        onPointerMove={(e) => {
          if (start?.pointer === e.pointerId)
            set({ ...start, to: { x: e.clientX, y: e.clientY } });
        }}
        onLostPointerCapture={() => set(undefined)}
        onPointerUp={finish}
      >
        {start && tool === "mask" && (
          <div
            className="privacyDrawing"
            style={{
              left: Math.min(start.x, start.to.x),
              top: Math.min(start.y, start.to.y),
              width: Math.abs(start.x - start.to.x),
              height: Math.abs(start.y - start.to.y),
            }}
          />
        )}
      </div>
      <button className="drawTip" onClick={exit}>
        {tool === "mask"
          ? "Drag to mask the same area in every clip"
          : "Click a detail for a smooth 2× zoom"}{" "}
        · Cancel
      </button>
    </>
  );
}
