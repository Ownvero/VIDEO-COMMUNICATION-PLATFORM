import { useRef, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ListVideo, X } from "lucide-react";
import { Icon } from "./ui.tsx";
import type { Chapter, Discussion } from "./contracts.ts";

export type Mark = { x: number; y: number };
export type Annotated = Discussion & { mark?: Mark };

export function chapterSkip(
  chapters: Chapter[],
  time: number,
  direction: 1 | -1,
) {
  const current = chapters.findLastIndex((c) => c.time <= time);
  if (direction === -1) return chapters[current - 1]?.time ?? 0;
  return chapters[current + 1]?.time;
}

export function ChapterBar({
  chapters,
  time,
  jump,
  reveal,
}: {
  chapters: Chapter[];
  time: number;
  jump: (at: number) => void;
  reveal: () => void;
}) {
  if (!chapters.length) return null;
  const current = chapters.findLastIndex((c) => c.time <= time);
  const next = chapterSkip(chapters, time, 1);
  const previous = chapterSkip(chapters, time, -1);
  return (
    <nav className="chapterBar" aria-label="Video chapters">
      <Icon
        label="Previous chapter"
        onClick={() => jump(previous ?? 0)}
        disabled={current <= 0 && time <= 0}
      >
        <ChevronLeft />
      </Icon>
      <button
        className="chapterListButton"
        onClick={reveal}
        aria-label="Show chapter list"
      >
        <ListVideo />
        <span>{chapters[current]?.title ?? "Chapters"}</span>
        <small>
          {current >= 0 && <>{current + 1} / </>}
          {chapters.length}
        </small>
      </button>
      <Icon
        label="Next chapter"
        onClick={() => jump(next ?? 0)}
        disabled={next === undefined}
      >
        <ChevronRight />
      </Icon>
    </nav>
  );
}

const unit = (value: number) => Math.max(0, Math.min(1, value));
const position = (point: Mark) => ({
  left: point.x * 100 + "%",
  top: point.y * 100 + "%",
});

function usePicture(video: React.RefObject<HTMLVideoElement | null>) {
  const [box, resize] = useState<{ width: number; height: number }>();
  useEffect(() => {
    const element = video.current!;
    // The video uses object-fit:contain. Measure the painted image, excluding
    // any bars, whenever the container or the encoded dimensions change.
    function measure() {
      if (!element.videoWidth || !element.videoHeight) return;
      const fit = Math.min(
        element.clientWidth / element.videoWidth,
        element.clientHeight / element.videoHeight,
      );
      resize({
        width: element.videoWidth * fit,
        height: element.videoHeight * fit,
      });
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      element.removeEventListener("resize", measure);
    };
  }, [video]);
  return box;
}

export function PinLayer({
  video,
  editing,
  place,
  cancel,
  draft,
  marks,
  select,
}: {
  video: React.RefObject<HTMLVideoElement | null>;
  editing: boolean;
  place: (point: Mark) => void;
  cancel: () => void;
  draft?: Mark;
  marks: Annotated[];
  select: (note: Annotated) => void;
}) {
  const bounds = usePicture(video);
  const surface = useRef<HTMLButtonElement>(null);
  const [cursor, move] = useState<Mark>({ x: 0.5, y: 0.5 });
  useEffect(() => {
    if (editing && surface.current) {
      move({ x: 0.5, y: 0.5 });
      surface.current.focus({ preventScroll: true });
      surface.current.scrollIntoView({ block: "center" });
    }
  }, [editing, !!bounds]);
  function point(e: React.MouseEvent<HTMLButtonElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    return {
      x: unit((e.clientX - box.left) / box.width),
      y: unit((e.clientY - box.top) / box.height),
    };
  }
  if (!bounds) return null;
  return (
    <div className="pinLayer" style={bounds}>
      {editing ? (
        <>
          <button
            className="pinSurface"
            aria-label="Place video pin"
            type="button"
            ref={surface}
            onPointerMove={(e) => move(point(e))}
            onClick={(e) => place(e.detail === 0 ? cursor : point(e))}
            onKeyDown={(e) => {
              const step = e.shiftKey ? 0.1 : 0.01;
              switch (e.key) {
                case "ArrowUp":
                  move({ ...cursor, y: unit(cursor.y - step) });
                  break;
                case "ArrowDown":
                  move({ ...cursor, y: unit(cursor.y + step) });
                  break;
                case "ArrowLeft":
                  move({ ...cursor, x: unit(cursor.x - step) });
                  break;
                case "ArrowRight":
                  move({ ...cursor, x: unit(cursor.x + step) });
                  break;
                case "Escape":
                  cancel();
                  break;
                default:
                  return;
              }
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            <span className="placeCursor" style={position(cursor)} />
          </button>
          <div className="pinPrompt">Point to a spot or use the arrow keys</div>
          <Icon label="Cancel video pin" onClick={cancel}>
            <X />
          </Icon>
        </>
      ) : draft ? (
        <span className="placedMark draftMark" style={position(draft)} />
      ) : (
        marks.map((note) => (
          <button
            key={note.id}
            type="button"
            className="placedMark"
            style={position(note.mark!)}
            title={note.author + " · " + note.body}
            aria-label={"Show pin by " + note.author}
            onClick={() => select(note)}
          >
            {Array.from(note.author)[0]?.toUpperCase()}
          </button>
        ))
      )}
    </div>
  );
}
