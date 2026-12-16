import { useEffect, useState, useMemo, useRef } from "react";
import {
  ArrowRight,
  AudioLines,
  BookOpen,
  Check,
  Clapperboard,
  Focus,
  LoaderCircle,
  Pause,
  Play,
  Sparkles,
  Wand2,
} from "lucide-react";
import type { Project, Edit } from "./contracts.ts";
import { fmt, duration } from "./model.ts";
import { findFillers } from "./fillers.ts";
import { Modal, Icon, Notice, errorText } from "./ui.tsx";
import { load, paint, play, dimensions, type Deck } from "./render.ts";
import { inspectTimeline } from "./analyze.ts";
import {
  applyChoices,
  suggestChapters,
  afterCuts,
  type Findings,
} from "./smart.ts";
import "./director.css";

function Preview({
  p,
  deck,
  original,
  audition,
  jump,
  at,
}: {
  p: Project;
  deck: Deck;
  original: boolean;
  audition: boolean;
  jump: (t: number) => void;
  at: number;
}) {
  const c = useRef<HTMLCanvasElement>(null),
    playing = useRef<AbortController | null>(null);
  const [running, run] = useState(false),
    [error, warn] = useState("");
  const [w, h] = dimensions(p.sources[0], p.edit, 640),
    length = duration(p.edit.clips);
  function stop() {
    playing.current?.abort();
    run(false);
  }
  useEffect(() => {
    return () => playing.current?.abort();
  }, [deck, p.edit]);
  useEffect(() => {
    if (running) return;
    const scope = new AbortController();
    paint(deck, c.current!.getContext("2d")!, p.edit, at, scope.signal).catch(
      (e) => {
        if (!scope.signal.aborted) warn(errorText(e));
      },
    );
    return () => scope.abort();
  }, [at, deck, p.edit, running]);
  useEffect(() => {
    if (audition) toggle(true);
  }, []);
  function toggle(sample = false) {
    if (running) return stop();
    const s = (playing.current = new AbortController());
    run(true);
    void play(
      deck,
      c.current!.getContext("2d")!,
      p.edit,
      at > length - 0.06 ? 0 : at,
      s.signal,
      (t) => {
        jump(t);
        if (sample && t >= at + 2.4) {
          s.abort();
          run(false);
        }
      },
    )
      .catch((e) => {
        if (!s.signal.aborted) warn(errorText(e));
      })
      .finally(() => {
        if (!s.signal.aborted) run(false);
      });
  }
  return (
    <div className="smartPlayer">
      <canvas
        aria-label={original ? "Original preview" : "Edited preview"}
        width={w}
        height={h}
        ref={c}
        onClick={() => toggle()}
      />
      <div className="row">
        <Icon
          label={running ? "Pause comparison" : "Play comparison"}
          onClick={() => toggle()}
        >
          {running ? <Pause /> : <Play fill="currentColor" />}
        </Icon>
        <input
          aria-label="Comparison position"
          type="range"
          min={0}
          max={length}
          step={0.01}
          value={at}
          onChange={(e) => {
            stop();
            jump(+e.target.value);
          }}
        />
        <time>
          {fmt(at, true)} / {fmt(length, true)}
        </time>
      </div>
      <Notice error={error} />
    </div>
  );
}
const cached = new WeakMap<Edit, Findings>();
export function SmartEdit({
  p,
  apply,
  close,
}: {
  p: Project;
  apply: (edit: Edit, t: number) => void;
  close: () => void;
}) {
  const [data, result] = useState<Findings>(),
    [error, warn] = useState(""),
    [progress, set] = useState(0),
    [deck, ready] = useState<Deck>();
  const [disabled, exclude] = useState<string[]>([]),
    [original, compare] = useState(false),
    [pos, jump] = useState(0),
    [audition, listen] = useState(false),
    [reset, refresh] = useState(0);
  const { edit } = p;
  const enabled = (id: string) => !disabled.includes(id);
  const toggle = (id: string) => {
    listen(false);
    exclude((old) =>
      old.includes(id) ? old.filter((i) => i !== id) : [...old, id],
    );
    compare(false);
    refresh((n) => n + 1);
  };
  useEffect(() => {
    const scope = new AbortController();
    void load(p.sources, scope.signal)
      .then(async (deck) => {
        const findings =
          cached.get(edit) ??
          (await inspectTimeline(p, deck, scope.signal, set));
        cached.set(edit, findings);
        if (!scope.signal.aborted) {
          ready(deck);
          result(findings);
        }
      })
      .catch((e) => {
        if (!scope.signal.aborted) warn(errorText(e));
      });
    return () => scope.abort();
  }, []);
  const chapters = useMemo(
    () => (edit.chapters?.length ? [] : suggestChapters(edit, data?.scenes)),
    [edit, data],
  );
  const fillerCount = useMemo(() => findFillers(edit.cues).total, [edit.cues]);
  const changes = useMemo(
    () => ({
      pauses: (data?.pauses ?? []).filter(
        (_, i) => enabled("pauses") && enabled("p" + i),
      ),
      moves: (data?.moves ?? []).filter(
        (_, i) => enabled("moves") && enabled("m" + i),
      ),
      finish: enabled("finish") && !!data?.frames && !edit.layout.padding,
      chapters: enabled("chapters") ? chapters : [],
      fillers: enabled("fillers") && fillerCount > 0,
    }),
    [data, disabled, edit, chapters, fillerCount],
  );
  const draft = useMemo(() => applyChoices(edit, changes), [edit, changes]);
  const before = duration(edit.clips),
    after = duration(draft.clips),
    saved = before - after;
  const active = original ? edit : draft,
    at = Math.min(pos, duration(active.clips));
  function switchView(old: boolean) {
    if (old === original) return;
    listen(false);
    let t = at;
    if (old) {
      for (const g of changes.pauses) if (t >= g.start) t += g.end - g.start;
    } else t = afterCuts(t, changes.pauses);
    jump(t);
    compare(old);
  }
  function inspect(t: number) {
    listen(true);
    compare(false);
    jump(Math.max(0, afterCuts(t, changes.pauses) - 0.3));
    refresh((n) => n + 1);
  }
  function row(
    id: string,
    Icon: typeof Focus,
    title: string,
    description: string,
  ) {
    return (
      <label className="optionRow">
        <Icon />
        <span>
          <strong>{title}</strong>
          <small>{description}</small>
        </span>
        <input
          type="checkbox"
          checked={enabled(id)}
          onChange={() => toggle(id)}
        />
      </label>
    );
  }
  return (
    <Modal title="Smart edit" close={close} wide>
      <div className="autoDraft">
        {!deck || !data ? (
          <div className="detecting stack">
            {error ? (
              <>
                <Notice error={error} />
                <button onClick={close}>Back to Studio</button>
              </>
            ) : (
              <>
                <LoaderCircle className="spinner" />
                <strong>
                  {progress < 0.68
                    ? "Looking for changes on screen…"
                    : "Checking the audio for pauses…"}
                </strong>
                <progress
                  aria-label="Analysing recording"
                  value={progress}
                  max={1}
                />
                <small>
                  Working on this device. Your original stays intact.
                </small>
                <button onClick={close}>Cancel</button>
              </>
            )}
          </div>
        ) : (
          <>
            <div className="proposal">
              <section className="stack">
                <div className="between">
                  <div className="tabs">
                    {["Original", "Edited"].map((v, i) => (
                      <button
                        key={v}
                        aria-pressed={original === !i}
                        onClick={() => switchView(!i)}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                  <div className="timing">
                    {fmt(before, true)} <ArrowRight />{" "}
                    <strong>{fmt(after, true)}</strong>
                  </div>
                </div>
                <Preview
                  deck={deck}
                  audition={audition}
                  key={reset + "-" + original}
                  p={{ ...p, edit: active }}
                  jump={jump}
                  original={original}
                  at={at}
                />
                <div className="insightNote">
                  <Check />{" "}
                  {data.frames ? data.frames + " frames sampled locally. " : ""}
                  {saved > 0.05 ? saved.toFixed(1) + "s shorter. " : ""}All
                  changes can be undone together.
                </div>
              </section>
              <section className="proposals">
                <h3>Suggested edits</h3>
                {!!data.moves.length && (
                  <>
                    {row(
                      "moves",
                      Focus,
                      "Follow the action",
                      "Smooth zooms where the picture changes.",
                    )}
                    {enabled("moves") && (
                      <div className="suggestions">
                        {data.moves.map((m, i) => (
                          <div key={i}>
                            <input
                              type="checkbox"
                              aria-label={"Focus " + (i + 1)}
                              checked={enabled("m" + i)}
                              onChange={() => toggle("m" + i)}
                            />
                            <button onClick={() => inspect(m.time)}>
                              {fmt(m.time, true)} <Play />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
                {!!data.pauses.length && (
                  <>
                    {row(
                      "pauses",
                      AudioLines,
                      "Shorten pauses",
                      "Keep a little room around every cut.",
                    )}
                    {enabled("pauses") && (
                      <div className="suggestions">
                        {data.pauses.map((g, i) => (
                          <div key={i}>
                            <input
                              type="checkbox"
                              aria-label={"Pause " + (i + 1)}
                              checked={enabled("p" + i)}
                              onChange={() => toggle("p" + i)}
                            />
                            <button onClick={() => inspect(g.start)}>
                              {fmt(g.start, true)} · −
                              {(g.end - g.start).toFixed(1)}s <Play />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
                {fillerCount > 0 &&
                  row(
                    "fillers",
                    Wand2,
                    "Clean filler words",
                    "Remove " +
                      fillerCount +
                      " detected filler " +
                      (fillerCount === 1 ? "word" : "words") +
                      " from captions and cut filler-only pauses.",
                  )}
                {data.frames > 0 &&
                  !edit.layout.padding &&
                  row(
                    "finish",
                    Clapperboard,
                    "Frame the video",
                    "Soft shadow, rounded frame and slate gradient.",
                  )}
                {!!chapters.length &&
                  row(
                    "chapters",
                    BookOpen,
                    "Draft a guide",
                    chapters.length +
                      " editable " +
                      (chapters.length === 1 ? "step" : "steps") +
                      " from " +
                      (edit.cues.length
                        ? "the captions and timeline."
                        : "the timeline. Add your own descriptions."),
                  )}
                <small className="analysisNote">
                  {!data.frames
                    ? "Audio only. "
                    : !data.moves.length
                      ? "No isolated motion found on unkeyed clips. "
                      : ""}
                  {!data.hasAudio
                    ? "No audio available for analysis. "
                    : !data.pauses.length
                      ? "No long unmarked pauses found. "
                      : ""}
                  {data.limited ? "Some audio could not be analysed. " : ""}
                  Review the suggested edits before applying.
                </small>
              </section>
            </div>
            <div className="between draftFooter">
              <button onClick={close}>Cancel</button>
              <button
                className="primary"
                disabled={draft === edit}
                onClick={() =>
                  apply(draft, original ? afterCuts(at, changes.pauses) : at)
                }
              >
                <Sparkles />
                Apply edits
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
