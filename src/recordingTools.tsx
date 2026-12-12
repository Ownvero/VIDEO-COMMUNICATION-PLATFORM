import { useState, useRef, useEffect } from "react";
import type { ReactNode, PointerEvent, CSSProperties } from "react";
import {
  ArrowUpRight,
  Camera,
  Crop,
  Eraser,
  Highlighter,
  MousePointer2,
  PenLine,
  ScanLine,
  Shield,
  Square,
  Undo2,
} from "lucide-react";
import type { Preparation } from "./capture.ts";
import {
  cameraPosition,
  full,
  pixelArea,
  rectangle,
  unit,
} from "./captureMarkup.ts";
import type { Point, Mark, Tool, Board, Selection } from "./captureMarkup.ts";
import { Icon, Modal, Notice, Slider } from "./ui.tsx";
import type { Box } from "./contracts.ts";

function relative(e: PointerEvent<HTMLDivElement>): Point {
  const rect = e.currentTarget.getBoundingClientRect();
  return {
    x: unit((e.clientX - rect.left) / rect.width),
    y: unit((e.clientY - rect.top) / rect.height),
  };
}

type Gesture = {
  start: (p: Point) => void;
  move: (p: Point) => void;
  end: (p: Point) => void;
  cancel: () => void;
};
function Surface({
  children,
  events,
  label,
}: {
  children: ReactNode;
  events: Gesture;
  label: string;
}) {
  const [cursor, show] = useState<Point>();
  const active = useRef<number | "keyboard" | null>(null);
  function cancel() {
    if (active.current !== null) events.cancel();
    active.current = null;
    show(undefined);
  }
  return (
    <div
      className="inkSurface"
      role="group"
      tabIndex={0}
      aria-label={label}
      aria-description="Use arrow keys to move, Shift for small steps. Press Enter to begin and finish, or Escape to cancel."
      onBlur={cancel}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary || active.current !== null) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.focus({ preventScroll: true });
        active.current = e.pointerId;
        show(undefined);
        events.start(relative(e));
      }}
      onPointerMove={(e) => {
        if (active.current === e.pointerId) events.move(relative(e));
      }}
      onPointerUp={(e) => {
        if (active.current !== e.pointerId) return;
        active.current = null;
        events.end(relative(e));
      }}
      onLostPointerCapture={(e) => {
        if (active.current === e.pointerId) cancel();
      }}
      onKeyDown={(e) => {
        if (typeof active.current === "number") return;
        const p = cursor ?? { x: 0.5, y: 0.5 };
        const step = e.shiftKey ? 0.005 : 0.04;
        if (e.key.startsWith("Arrow")) {
          e.preventDefault();
          const next = {
            x: unit(
              p.x +
                (e.key === "ArrowLeft"
                  ? -step
                  : e.key === "ArrowRight"
                    ? step
                    : 0),
            ),
            y: unit(
              p.y +
                (e.key === "ArrowUp"
                  ? -step
                  : e.key === "ArrowDown"
                    ? step
                    : 0),
            ),
          };
          show(next);
          if (active.current === "keyboard") events.move(next);
        } else if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          if (e.repeat) return;
          if (active.current === "keyboard") {
            active.current = null;
            events.end(p);
          } else {
            show(p);
            active.current = "keyboard";
            events.start(p);
          }
        } else if (e.key === "Escape" && active.current !== null) {
          e.preventDefault();
          cancel();
        }
      }}
    >
      {children}
      {cursor && (
        <span
          className="inkCursor"
          style={{ left: cursor.x * 100 + "%", top: cursor.y * 100 + "%" }}
        />
      )}
    </div>
  );
}
export const frameStyle = (width: number, height: number): CSSProperties => ({
  aspectRatio: width + "/" + height,
  width: "min(100%, " + (width / height) * 48 + "dvh)",
});
function bounds(b: Box): CSSProperties {
  return {
    left: b.x * 100 + "%",
    top: b.y * 100 + "%",
    width: b.w * 100 + "%",
    height: b.h * 100 + "%",
  };
}
export function PrepareFrame({
  setup,
  cancel,
}: {
  setup: Preparation;
  cancel: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const { width, height } = setup;
  useEffect(() => {
    ref.current!.srcObject = setup.stream;
  }, [setup]);
  const [tool, choose] = useState<"Crop" | "Mask">("Crop");
  const [selection, change] = useState<Selection>({ area: full, masks: [] });
  const [draft, setDraft] = useState<Box>();
  const [error, warn] = useState("");
  const start = useRef<Point>({ x: 0, y: 0 });
  const { area, masks } = selection;
  const size = pixelArea(area, width, height);
  const events: Gesture = {
    start: (p) => {
      start.current = p;
      warn("");
    },
    move: (p) => setDraft(rectangle(start.current, p)),
    end: (p) => {
      setDraft(undefined);
      const b = rectangle(start.current, p);
      if (tool === "Crop") {
        try {
          pixelArea(b, width, height);
          change({ ...selection, area: b });
        } catch {
          warn(
            "Drag a larger recording area. The previous area is still selected.",
          );
        }
      } else if (b.w * width >= 2 && b.h * height >= 2) {
        if (masks.length >= 64)
          return warn("Undo a mask before adding another.");
        change({ ...selection, masks: [...masks, b] });
      } else warn("Drag across the entire private area to cover it.");
    },
    cancel: () => setDraft(undefined),
  };
  return (
    <Modal title="Frame your recording" close={cancel} wide>
      <div className="frameSetup">
        <div className="between wrap">
          <div className="tabs">
            <button
              aria-pressed={tool === "Crop"}
              onClick={() => choose("Crop")}
            >
              <Crop />
              Crop
            </button>
            <button
              aria-pressed={tool === "Mask"}
              onClick={() => choose("Mask")}
              disabled={masks.length >= 64}
            >
              <Shield />
              Privacy mask
            </button>
          </div>
          <div className="row">
            <button
              disabled={area === full}
              onClick={() => {
                change({ ...selection, area: full });
                warn("");
              }}
            >
              Full frame
            </button>
            <Icon
              label="Undo mask"
              disabled={!masks.length}
              onClick={() => {
                change({ ...selection, masks: masks.slice(0, -1) });
                warn("");
              }}
            >
              <Undo2 />
            </Icon>
          </div>
        </div>
        <div className="captureFrame" style={frameStyle(width, height)}>
          <video muted ref={ref} playsInline autoPlay />
          <Surface events={events} label="Frame selection">
            {masks.map((mask, i) => (
              <span key={i} className="captureMask" style={bounds(mask)} />
            ))}
            {tool === "Mask" && draft && (
              <span className="captureMask" style={bounds(draft)} />
            )}
            <span
              className="captureCrop"
              style={bounds(tool === "Crop" && draft ? draft : area)}
            />
          </Surface>
        </div>
        <div className="between wrap">
          <small>
            {tool === "Crop"
              ? "Drag to keep a region, or leave the full frame."
              : "Drag to block a private region. Masks stay fixed in place."}
          </small>
          <strong>
            {size.w} × {size.h} · {masks.length}{" "}
            {masks.length === 1 ? "mask" : "masks"}
          </strong>
        </div>
        <Notice error={error} />
        <p>
          Preview only. Cropping and black masks apply before recording to the
          main video. Keep sensitive content inside its mask. A separate camera
          or audio track can still reveal information.
        </p>
        <div className="between wrap">
          <button onClick={cancel}>Cancel</button>
          <button
            disabled={!!draft || !!error}
            className="primary"
            onClick={() => setup.accept(selection)}
          >
            Confirm and record
          </button>
        </div>
      </div>
    </Modal>
  );
}

type Action = Tool | "Move camera";
const tools = [
  ["Pen", PenLine],
  ["Highlighter", Highlighter],
  ["Arrow", ArrowUpRight],
  ["Rectangle", Square],
  ["Spotlight", ScanLine],
] as const;
const colors = [
  ["Coral", "#ff624d"],
  ["Sun", "#ffe65a"],
  ["Mint", "#50e7b5"],
  ["Blue", "#5098ff"],
  ["White", "#ffffff"],
] as const;
export function LiveTools({
  board,
  children,
}: {
  board: Board;
  children: ReactNode;
}) {
  const [tool, choose] = useState<Action>(board.marks ? "Pen" : "Move camera");
  const [color, select] = useState<string>(colors[0][1]),
    [weight, width] = useState(5);
  const [strokes, keep] = useState<Mark[]>([]);
  const current = useRef<Mark | null>(null);
  const camera = board.camera;
  const [size, resize] = useState(camera?.size ?? 22);
  const [square, shape] = useState(camera?.square ?? false);
  const commit = (marks: Mark[]) => {
    keep(marks);
    board.marks?.(marks);
  };
  const move = (p: Point) => {
    if (tool === "Move camera" && camera) {
      Object.assign(camera, cameraPosition(p, size, board.width, board.height));
      board.update();
    } else if (current.current) {
      const draft = current.current;
      if (tool === "Pen" || tool === "Highlighter") draft.points.push(p);
      else draft.points[1] = p;
      board.marks?.([...strokes, draft]);
    }
  };
  const events: Gesture = {
    start: (p) => {
      if (tool !== "Move camera")
        current.current = { tool, color, weight, points: [p] };
      move(p);
    },
    move,
    end: (p) => {
      move(p);
      if (current.current) commit([...strokes, current.current]);
      current.current = null;
    },
    cancel: () => {
      current.current = null;
      board.marks?.(strokes);
    },
  };
  return (
    <>
      <div
        className="captureFrame"
        style={frameStyle(board.width, board.height)}
      >
        {children}
        <Surface label="Live recording canvas" events={events}>
          <span className={tool === "Move camera" ? "cameraPointer" : ""} />
        </Surface>
      </div>
      <div className="liveToolbar">
        <div className="row wrap">
          {board.marks &&
            tools.map(([name, Symbol]) => (
              <Icon
                label={name}
                key={name}
                aria-pressed={tool === name}
                onClick={() => choose(name)}
              >
                <Symbol />
              </Icon>
            ))}
          {camera && (
            <Icon
              label="Move camera"
              aria-pressed={tool === "Move camera"}
              onClick={() => choose("Move camera")}
            >
              <Camera />
            </Icon>
          )}
          {board.marks && (
            <>
              <i />
              <Icon
                label="Undo drawing"
                disabled={!strokes.length}
                onClick={() => commit(strokes.slice(0, -1))}
              >
                <Undo2 />
              </Icon>
              <Icon
                label="Clear drawings"
                disabled={!strokes.length}
                onClick={() => commit([])}
              >
                <Eraser />
              </Icon>
            </>
          )}
        </div>
        {tool === "Move camera" && camera ? (
          <div className="row">
            <Slider
              name="Camera size"
              suffix="%"
              min={10}
              max={50}
              value={size}
              change={(n) => {
                resize(n);
                camera.size = n;
                board.update();
              }}
            />
            <button
              onClick={() => {
                shape(!square);
                camera.square = !square;
                board.update();
              }}
            >
              {square ? "Use circle" : "Use square"}
            </button>
          </div>
        ) : (
          <div className="row">
            {tool !== "Spotlight" &&
              colors.map(([name, value]) => (
                <button
                  type="button"
                  key={value}
                  aria-label={name}
                  title={name}
                  aria-pressed={value === color}
                  className="inkColor"
                  onClick={() => select(value)}
                >
                  <span style={{ backgroundColor: value }} />
                </button>
              ))}
            <Slider
              name={tool === "Spotlight" ? "Radius" : "Width"}
              value={weight}
              change={width}
              min={2}
              max={14}
            />
          </div>
        )}
      </div>
      <small className="drawingTip">
        <MousePointer2 />
        {tool === "Move camera"
          ? "Drag in the preview to position your camera."
          : tool === "Spotlight"
            ? "Drag the spotlight to focus attention. Undo to remove it."
            : "Draw on the preview. Ink is part of the recording."}{" "}
        Keep this tab visible.
      </small>
    </>
  );
}
