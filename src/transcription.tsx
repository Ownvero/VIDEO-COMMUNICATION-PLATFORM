import {
  AudioLines,
  Check,
  LockKeyhole,
  Mic,
  RefreshCw,
  Square,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Cue, Project } from "./contracts.ts";
import { duration, fmt } from "./model.ts";
import {
  browserSpeechSupported,
  startBrowserSpeech,
  type LiveCaptionSession,
} from "./liveCaptions.ts";
import {
  appendWindow,
  maxSpeechSeconds,
  speechRate,
  speechWindows,
  type Scores,
} from "./transcriptionWindows.ts";
import { mixer } from "./mixer.ts";
import { media } from "./store.ts";
import { SpeechModels } from "./speechModels.tsx";
import "./transcription.css";

type Props = { p: Project; time?: number; setCues: (cues: Cue[]) => void };
type SpeechModel = { id: string; language: string };
const endpoint = "/api/transcription";
const local =
  location.protocol === "http:" &&
  ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
const login =
  "Sign in with your publishing key in Share, close Share without publishing, then check again.";
const offline =
  "Cannot reach the local caption service. Start the Ownvero server and check again.";
const request: RequestInit = {
  mode: "same-origin",
  credentials: "same-origin",
  redirect: "error",
  cache: "no-store",
};
const languages = [
  "auto",
  "ar",
  "zh",
  "nl",
  "en",
  "fr",
  "de",
  "hi",
  "it",
  "ja",
  "ko",
  "pl",
  "pt",
  "ru",
  "es",
  "sv",
  "tr",
  "uk",
];
const languageName = (value: string) =>
  value === "auto"
    ? "Detect automatically"
    : (new Intl.DisplayNames(["en"], { type: "language" }).of(value) ?? value);

function BrowserSpeech({
  p,
  time = 0,
  setCues,
}: {
  p: Project;
  time?: number;
  setCues: (cues: Cue[]) => void;
}) {
  const total = duration(p.edit.clips);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, warn] = useState("");
  const [lang, setLang] = useState(() => navigator.language || "en-US");
  const session = useRef<LiveCaptionSession | null>(null);
  const cuesRef = useRef(p.edit.cues);
  const anchorRef = useRef({ base: time, started: 0 });
  cuesRef.current = p.edit.cues;
  useEffect(() => () => session.current?.stop(), []);
  function toggle() {
    if (listening) {
      session.current?.stop();
      session.current = null;
      setListening(false);
      setInterim("");
      return;
    }
    warn("");
    anchorRef.current = { base: time, started: performance.now() };
    try {
      session.current = startBrowserSpeech({
        lang,
        clock: () =>
          anchorRef.current.base +
          (performance.now() - anchorRef.current.started) / 1000,
        onCue: (cue) => {
          const start = Math.min(cue.start, Math.max(0, total - 0.1));
          const end = Math.min(total, Math.max(start + 0.2, cue.end));
          if (start >= end) return;
          setCues(
            [...cuesRef.current, { ...cue, start, end }].sort(
              (a, b) => a.start - b.start,
            ),
          );
        },
        onInterim: setInterim,
        onError: (msg) => {
          warn(msg);
          setListening(false);
        },
      });
      setListening(true);
    } catch (e) {
      warn(e instanceof Error ? e.message : "Could not start dictation.");
    }
  }
  return (
    <div className="liveSpeechCard">
      <strong>
        <Mic /> Browser speech captions (free)
      </strong>
      <small>
        Dictate captions at the playhead using your browser&apos;s built-in
        speech recognition, or enable Live captions in Recording settings before
        recording.
      </small>
      <label>
        Language
        <select
          disabled={listening}
          value={lang}
          onChange={(e) => setLang(e.target.value)}
        >
          {[
            ["en-US", "English (US)"],
            ["en-GB", "English (UK)"],
            ["es-ES", "Spanish"],
            ["fr-FR", "French"],
            ["de-DE", "German"],
            ["it-IT", "Italian"],
            ["pt-BR", "Portuguese"],
            ["ja-JP", "Japanese"],
            ["zh-CN", "Chinese"],
            ["ar-SA", "Arabic"],
          ].map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <button onClick={toggle} disabled={total < 0.2}>
        {listening ? <Square fill="currentColor" /> : <Mic />}
        {listening ? "Stop dictating" : "Dictate captions from " + fmt(time, true)}
      </button>
      {interim && <div className="interim">{interim}</div>}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

export function Transcription({ p, time, setCues }: Props) {
  if (!["http:", "https:"].includes(location.protocol)) return null;
  if (
    !local ||
    typeof OfflineAudioContext === "undefined" ||
    typeof AbortSignal.any !== "function" ||
    typeof AbortSignal.timeout !== "function" ||
    typeof Intl.DisplayNames !== "function"
  )
    return browserSpeechSupported() ? (
      <BrowserSpeech p={p} time={time} setCues={setCues} />
    ) : (
      <p className="speechUnavailable">
        Automatic captions require Chrome/Edge live captions or a local Ownvero
        Whisper server. You can still import SRT or VTT timed text.
      </p>
    );
  // Discard an in-flight result as soon as its timing or mix becomes stale.
  const { clips, layout } = p.edit;
  const key = JSON.stringify([
    p.id,
    clips.map((c) => [c.source, c.start, c.end]),
    layout.gain,
    layout.fade,
    layout.mix,
    layout.effects,
    p.sources.map(({ id, tracks }) => [id, tracks]),
  ]);
  return <LocalSpeech p={p} setCues={setCues} key={key} />;
}

function JobStatus({
  mix,
  progress,
  section,
}: {
  mix: boolean;
  progress: number;
  section: string;
}) {
  const [elapsed, show] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const timer = window.setInterval(
      () => show((performance.now() - start) / 1000),
      1000,
    );
    return () => window.clearInterval(timer);
  }, []);
  return (
    <>
      <div className="speechStatus">
        <p role="status">{mix ? "Preparing audio…" : "Transcribing audio…"}</p>
        <time aria-label="Elapsed time">{fmt(elapsed)}</time>
      </div>
      {!mix && section && <p>{section}</p>}
      <progress
        aria-label="Caption generation"
        max={1}
        value={mix ? progress : undefined}
      />
    </>
  );
}

const percent = (value: number) => Math.round(value * 100) + "%";

const needsReview = (record: Scores | null) =>
  !!record &&
  (record.score < 0.6 || record.words.some(({ score }) => score < 0.7));

function Highlighted({
  text,
  scores,
}: {
  text: string;
  scores: Scores | null;
}) {
  if (!scores) return text;
  // Keep punctuation and whitespace verbatim. The timeline parser has
  // already checked that all scored words occur in sequence.
  let cursor = 0;
  const display = [];
  for (const { word, score } of scores.words) {
    const index = text.indexOf(word, cursor);
    if (index < 0) return text;
    display.push(text.slice(cursor, index));
    display.push(
      score < 0.4 ? (
        <mark key={index} title={percent(score) + " confidence"}>
          {word}
        </mark>
      ) : (
        word
      ),
    );
    cursor = index + word.length;
  }
  return (
    <>
      {display}
      {text.slice(cursor)}
    </>
  );
}

function Confidence({ scores }: { scores: Scores }) {
  const flagged = scores.words.filter(({ score }) => score < 0.7).length;
  return (
    <details className="speechConfidence">
      <summary>
        {needsReview(scores) && "Check · "}
        {percent(scores.score)} confidence
        {flagged
          ? " · Review " + flagged + (flagged === 1 ? " word" : " words")
          : ""}
      </summary>
      <div>
        {scores.words.map(({ word, score, start, end }, i) => (
          <span key={i} className={score < 0.7 ? "uncertain" : undefined}>
            <bdi>{word}</bdi> {percent(score)}
            {start !== undefined && end !== undefined && (
              <time>
                {" "}
                {fmt(start, true)}–{fmt(end, true)}
              </time>
            )}
          </span>
        ))}
      </div>
      <p>
        Whisper estimates can be wrong. Underlined words scored below 70%.
        Highlights flag words below 40%.
      </p>
    </details>
  );
}

function LocalSpeech({ p, setCues }: Props) {
  const total = duration(p.edit.clips),
    current = p.edit.cues.length;
  const [attempt, reconnect] = useState(0);
  const [service, connect] = useState<
    "checking" | "off" | "ready" | "locked" | "unreachable"
  >("checking");
  const [models, setModels] = useState<SpeechModel[]>([]);
  const installed = useRef("");
  const [model, choose] = useState("");
  const [language, select] = useState("auto"),
    [multi, allow] = useState(false);
  const [scores, setScores] = useState<(Scores | null)[]>([]);
  const [reported, reportLanguages] = useState<string[]>([]);
  const [corrections, correct] = useState<Record<number, string>>({});
  const [filter, filterDraft] = useState(false);
  const [draft, preview] = useState<Cue[]>([]);
  const [phase, stage] = useState<"mix" | "speech" | null>(null);
  const [progress, report] = useState(0);
  const [section, showSection] = useState("");
  const [error, warn] = useState("");
  const [message, announce] = useState("");
  const running = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    connect("checking");
    void (async () => {
      try {
        const response = await fetch(endpoint, {
          ...request,
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(15000),
          ]),
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) return connect("locked");
        if (!response.ok) return connect("unreachable");
        const state = await response.json();
        if (controller.signal.aborted) return;
        if (!state?.available || !/^(auto|[a-z]{2,3})$/.test(state.language))
          return connect("off");
        const available: SpeechModel[] = Array.isArray(state.models)
          ? state.models.filter(
              (item: SpeechModel) =>
                typeof item?.id === "string" &&
                /^(configured|(tiny|base|small)(\.en)?)$/.test(item.id) &&
                /^(auto|[a-z]{2,3})$/.test(item.language),
            )
          : [];
        const selected =
          available.find((m) => m.id === installed.current) ?? available[0];
        const spoken = selected?.language ?? state.language;
        setModels(available);
        choose(selected?.id ?? "");
        select(spoken);
        allow(spoken === "auto");
        connect("ready");
      } catch {
        if (!controller.signal.aborted) connect("unreachable");
      }
    })();
    return () => {
      controller.abort();
      running.current?.abort();
    };
  }, [attempt]);

  async function generate() {
    if (running.current || service !== "ready") return;
    const controller = new AbortController();
    running.current = controller;
    const { signal } = controller;
    let timeout: AbortSignal | undefined;
    let range = "";
    announce("");
    warn("");
    showSection("");
    report(0);
    stage("mix");
    try {
      const recognised = new Set<string>();
      const mix = mixer(p, speechRate, media);
      const draft: { cues: Cue[]; scores: (Scores | null)[] } = {
        cues: [],
        scores: [],
      };
      for await (const window of speechWindows(mix, signal, report)) {
        signal.throwIfAborted();
        range =
          total > 600
            ? fmt(window.start) + " – " + fmt(window.start + window.length)
            : "";
        showSection(range);
        stage("speech");
        timeout = AbortSignal.timeout(360000);
        const response = await fetch(endpoint, {
          ...request,
          method: "POST",
          body: window.audio,
          signal: AbortSignal.any([signal, timeout]),
          headers: {
            "X-Ownvero": "1",
            "X-Ownvero-Language": language,
            ...(model ? { "X-Ownvero-Model": model } : {}),
          },
        });
        signal.throwIfAborted();
        if (response.status === 401) {
          connect("locked");
          return;
        }
        const result = await response.json();
        signal.throwIfAborted();
        if (!response.ok) throw Error(result.error || offline);
        appendWindow(draft, window, result, total);
        if (
          typeof result.language === "string" &&
          /^[a-z]{2,3}$/.test(result.language)
        )
          recognised.add(result.language);
        timeout = undefined;
        range = "";
        stage("mix");
      }
      signal.throwIfAborted();
      reportLanguages(Array.from(recognised));
      correct({});
      filterDraft(false);
      setScores(draft.scores);
      preview(draft.cues);
    } catch (e) {
      if (!controller.signal.aborted)
        warn(
          (range ? range + " · " : "") +
            (timeout?.aborted
              ? "Local recognition timed out. Try a shorter cut."
              : e instanceof TypeError || e instanceof SyntaxError
                ? offline
                : e instanceof Error
                  ? e.message
                  : "Recognition failed. Check the audio and local setup."),
        );
    } finally {
      if (running.current === controller) {
        running.current = null;
        stage(null);
      }
    }
  }
  const flagged = scores.filter(needsReview).length;
  const missing = Object.values(corrections).some((text) => !text.trim());
  const limit =
    total > maxSpeechSeconds
      ? "Choose a cut of 90 minutes or less to generate captions."
      : total < 0.25
        ? "Choose a longer clip with speech."
        : "";
  return (
    <section className="localSpeech" aria-label="Local captions">
      <div className="speechHeading">
        <AudioLines aria-hidden="true" />
        <strong>Local captions</strong>
        {service === "ready" && (
          <span>
            <LockKeyhole aria-hidden="true" />
            On device
          </span>
        )}
      </div>
      {service === "checking" ? (
        <p role="status">Checking local setup…</p>
      ) : service !== "ready" ? (
        <>
          {service === "off" ? (
            <details>
              <summary>Set up offline transcription</summary>
              <p>
                Set <code>OWNVERO_WHISPER_CLI</code> to a trusted whisper-cli
                executable and restart the server. Choose a verified model below
                or set <code>OWNVERO_WHISPER_MODEL</code> to a trusted local
                file.
              </p>
              <button className="text" onClick={() => reconnect(attempt + 1)}>
                <RefreshCw />
                Check again
              </button>
            </details>
          ) : (
            <>
              <p>{service === "locked" ? login : offline}</p>
              <button onClick={() => reconnect(attempt + 1)}>
                <RefreshCw />
                Check again
              </button>
            </>
          )}
        </>
      ) : draft.length ? (
        <>
          <p role="status">
            {draft.length} {draft.length === 1 ? "caption" : "captions"} ready.
            Check the words and timing before sharing.
          </p>
          {reported.length > 0 && (
            <p>
              {language === "auto"
                ? "Detected language"
                : "Recognition language"}{" "}
              · {reported.map(languageName).join(", ")}
            </p>
          )}
          {flagged > 0 && (
            <label className="speechFilter">
              <input
                type="checkbox"
                checked={filter}
                onChange={(e) => filterDraft(e.target.checked)}
              />
              Show only captions to check ({flagged})
            </label>
          )}
          <ol className="speechDraft" aria-label="Caption preview" tabIndex={0}>
            {draft.map((cue, i) => {
              const score = scores[i];
              const text = corrections[i] ?? cue.text;
              if (filter && !needsReview(score) && text.trim()) return null;
              return (
                <li key={i}>
                  <time>
                    {fmt(cue.start, true)} – {fmt(cue.end, true)}
                  </time>
                  <details className="speechCorrection">
                    <summary>
                      <span dir="auto">
                        <Highlighted
                          text={text.trim() ? text : "Enter a caption"}
                          scores={text === cue.text ? score : null}
                        />
                      </span>{" "}
                      <small>{text !== cue.text ? "Edited" : "Edit"}</small>
                    </summary>
                    <input
                      aria-label={"Correct caption at " + fmt(cue.start, true)}
                      aria-invalid={!text.trim()}
                      value={text}
                      dir="auto"
                      onChange={(e) =>
                        correct({ ...corrections, [i]: e.target.value })
                      }
                    />
                  </details>
                  {score && text === cue.text && <Confidence scores={score} />}
                </li>
              );
            })}
          </ol>
          {missing && (
            <p role="alert" className="speechError">
              Fill in empty captions before applying the draft.
            </p>
          )}
          <div className="speechActions">
            <button
              className="primary"
              disabled={missing}
              onClick={() => {
                setCues(
                  draft.map((cue, i) => ({
                    ...cue,
                    text: (corrections[i] ?? cue.text).trim(),
                  })),
                );
                correct({});
                preview([]);
                setScores([]);
                announce("Captions added. Edit the text and timing below.");
              }}
            >
              <Check />
              {current ? "Replace captions" : "Use captions"}
            </button>
            <button
              onClick={() => {
                preview([]);
                setScores([]);
                correct({});
                announce("Draft discarded.");
              }}
            >
              Discard
            </button>
          </div>
          {!!current && (
            <p>
              {current === 1
                ? "This replaces your existing caption."
                : "This replaces all " + current + " existing captions."}{" "}
              You can undo this change.
            </p>
          )}
        </>
      ) : phase ? (
        <>
          <JobStatus
            mix={phase === "mix"}
            progress={progress}
            section={section}
          />
          <button
            onClick={() => {
              running.current?.abort();
              running.current = null;
              stage(null);
              announce("Generation cancelled.");
            }}
          >
            <X />
            Cancel transcription
          </button>
        </>
      ) : limit ? (
        <p>{limit}</p>
      ) : (
        <>
          <p role="status">
            {message ||
              "Process only the edited audio mix with Whisper on this computer."}
          </p>
          {models.length > 0 && (
            <label>
              Speech model
              <select
                value={model}
                onChange={(e) => {
                  const selected = models.find((m) => m.id === e.target.value)!;
                  choose(selected.id);
                  allow(selected.language === "auto");
                  select(selected.language);
                  warn("");
                }}
              >
                {models.map(({ id }) => (
                  <option key={id} value={id}>
                    {id === "configured"
                      ? "Operator’s model"
                      : id +
                        " · " +
                        (id.endsWith(".en") ? "English only" : "Multilingual")}
                  </option>
                ))}
              </select>
            </label>
          )}
          {multi ? (
            <label>
              Spoken language
              <select value={language} onChange={(e) => select(e.target.value)}>
                {languages.map((v) => (
                  <option key={v} value={v}>
                    {languageName(v)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {error && (
            <p className="speechError" role="alert">
              {error}
            </p>
          )}
          <button className="primary" onClick={generate}>
            <AudioLines />
            Generate captions
          </button>
          <div className="speechMeta">
            {multi ? "Whisper" : languageName(language)} · {fmt(total, true)} of
            audio{total > 600 ? " · Processed in sections" : ""}
          </div>
        </>
      )}
      {!phase &&
        !draft.length &&
        (service === "ready" || service === "off") && (
          <SpeechModels
            changed={(id) => {
              installed.current = id;
              reconnect((n) => n + 1);
            }}
          />
        )}
    </section>
  );
}
