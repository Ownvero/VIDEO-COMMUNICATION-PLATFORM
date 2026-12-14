import { AudioLines, Check, LockKeyhole, RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Cue, Project, RecognisedCue } from "./contracts.ts";
import { duration, fmt, parseCues } from "./model.ts";
import { render } from "./render.ts";
import { SpeechModels } from "./speechModels.tsx";
import "./transcription.css";

type Props = { p: Project; setCues: (cues: Cue[]) => void };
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
// Review thresholds for mean token probability. Uncalibrated heuristics: a
// confident cue can still be wrong, so every caption needs a human check.
export const reviewBelow = 0.6;
const unsureWord = 0.4;
type Draft = RecognisedCue & { recognised: string };
type Option = { name: string; multilingual?: boolean };
const low = (c: RecognisedCue) =>
  c.confidence !== undefined && c.confidence < reviewBelow;

// Accept optional details from the local service only if every field is sane.
// Otherwise the plain SRT in the same response is used.
function recognised(value: unknown, total: number): Draft[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 3000)
    return null;
  const out: Draft[] = [];
  const finite = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n);
  for (const c of value) {
    if (
      !c ||
      typeof c.text !== "string" ||
      c.text.length > 4000 ||
      !finite(c.start) ||
      !finite(c.end)
    )
      return null;
    const start = Math.max(0, c.start),
      end = Math.min(total, c.end),
      text = c.text.trim();
    if (!(start < end) || !text) continue;
    const cue: Draft = { start, end, text, recognised: text };
    if (finite(c.confidence) && c.confidence >= 0 && c.confidence <= 1)
      cue.confidence = c.confidence;
    if (
      Array.isArray(c.words) &&
      c.words.length <= 1000 &&
      c.words.every(
        (w: unknown) =>
          !!w &&
          typeof (w as Draft).text === "string" &&
          finite((w as Draft).start) &&
          finite((w as Draft).end) &&
          finite((w as Draft).confidence),
      )
    )
      cue.words = c.words.map(
        (w: {
          start: number;
          end: number;
          text: string;
          confidence: number;
        }) => ({
          start: w.start,
          end: w.end,
          text: w.text,
          confidence: w.confidence,
        }),
      );
    out.push(cue);
  }
  return out.length ? out.sort((a, b) => a.start - b.start) : null;
}

function Words({ cue }: { cue: Draft }) {
  const words = cue.words;
  // Highlight words only when they reproduce the cue text exactly.
  if (
    cue.text !== cue.recognised ||
    !words?.length ||
    words.map((w) => w.text).join(" ") !== cue.text
  )
    return <span dir="auto">{cue.text}</span>;
  return (
    <span dir="auto">
      {words.map((w, i) => (
        <span key={i}>
          {i ? " " : ""}
          {w.confidence < unsureWord ? (
            <mark
              title={"Uncertain word, " + Math.round(w.confidence * 100) + "%"}
            >
              {w.text}
            </mark>
          ) : (
            w.text
          )}
        </span>
      ))}
    </span>
  );
}

// The renderer already applies cuts, linked tracks and gain. Decode just that
// mix at Whisper's sample rate and send a fixed mono PCM layout to loopback.
async function prepare(
  p: Project,
  signal: AbortSignal,
  progress: (n: number) => void,
) {
  const mixed = await render(p, "WAV", signal, progress);
  signal.throwIfAborted();
  const rate = 16000;
  const ctx = new OfflineAudioContext(1, 1, rate);
  const data = await ctx.decodeAudioData(await mixed.arrayBuffer());
  signal.throwIfAborted();
  if (data.sampleRate !== rate || !data.length || data.length > rate * 600)
    throw Error(
      "Cannot prepare this mix. Choose a cut of ten minutes or less.",
    );
  const left = data.getChannelData(0),
    right = data.numberOfChannels > 1 ? data.getChannelData(1) : left;
  const buffer = new ArrayBuffer(44 + data.length * 2);
  const b = new DataView(buffer);
  const text = (i: number, s: string) => {
    for (const c of s) b.setUint8(i++, c.charCodeAt(0));
  };
  text(0, "RIFF");
  b.setUint32(4, buffer.byteLength - 8, true);
  text(8, "WAVEfmt ");
  b.setUint32(16, 16, true);
  b.setUint16(20, 1, true);
  b.setUint16(22, 1, true);
  b.setUint32(24, rate, true);
  b.setUint32(28, rate * 2, true);
  b.setUint16(32, 2, true);
  b.setUint16(34, 16, true);
  text(36, "data");
  b.setUint32(40, buffer.byteLength - 44, true);
  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    const v = Math.max(-1, Math.min(1, (left[i] + right[i]) / 2));
    peak = Math.max(peak, Math.abs(v));
    b.setInt16(44 + 2 * i, Math.round(v * 32767), true);
  }
  if (peak <= 32 / 32767)
    throw Error(
      "The edited audio is silent or too quiet. Check your mix and volume.",
    );
  return new Blob([buffer], { type: "audio/wav" });
}

export function Transcription({ p, setCues }: Props) {
  if (!["http:", "https:"].includes(location.protocol)) return null;
  if (
    !local ||
    typeof OfflineAudioContext === "undefined" ||
    typeof AbortSignal.any !== "function" ||
    typeof AbortSignal.timeout !== "function" ||
    typeof Intl.DisplayNames !== "function"
  )
    return (
      <p className="speechUnavailable">
        Automatic captions require a supported browser on the local Ownvero
        server. You can still import timed text.
      </p>
    );
  // Discard an in-flight result as soon as its timing or mix becomes stale.
  const { clips, layout } = p.edit;
  const key = JSON.stringify([
    p.id,
    clips.map((c) => [c.source, c.start, c.end]),
    layout.gain,
    layout.fade,
    layout.mix?.mic,
    layout.mix?.system,
  ]);
  return <LocalSpeech p={p} setCues={setCues} key={key} />;
}

function JobStatus({ mix, progress }: { mix: boolean; progress: number }) {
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
      <progress
        aria-label="Caption generation"
        max={1}
        value={mix ? progress : undefined}
      />
    </>
  );
}

function LocalSpeech({ p, setCues }: Props) {
  const total = duration(p.edit.clips),
    current = p.edit.cues.length;
  const [attempt, reconnect] = useState(0);
  const [service, connect] = useState<
    "checking" | "off" | "ready" | "locked" | "unreachable"
  >("checking");
  const [language, select] = useState("auto"),
    [automatic, allow] = useState(false);
  const [models, offer] = useState<Option[]>([]),
    [model, use] = useState("");
  const [detected, detect] = useState("");
  const [only, focus] = useState(false);
  const quiet = useRef(false);
  const [draft, preview] = useState<Draft[]>([]);
  const [phase, stage] = useState<"mix" | "speech" | null>(null);
  const [progress, report] = useState(0);
  const [error, warn] = useState("");
  const [message, announce] = useState("");
  const running = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    if (!quiet.current) connect("checking");
    quiet.current = false;
    void (async () => {
      try {
        const response = await fetch(endpoint, {
          ...request,
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(5000),
          ]),
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) return connect("locked");
        if (!response.ok) return connect("unreachable");
        const state = await response.json();
        if (controller.signal.aborted) return;
        if (!state?.available || !/^(auto|[a-z]{2,3})$/.test(state.language))
          return connect("off");
        select(state.language);
        allow(state.language === "auto");
        const options: Option[] = Array.isArray(state.models)
          ? state.models.filter(
              (m: Option) =>
                typeof m?.name === "string" &&
                /^(configured|(tiny|base|small)(\.en)?)$/.test(m.name),
            )
          : [];
        offer(options);
        use((name) =>
          options.some((m) => m.name === name)
            ? name
            : typeof state.model === "string"
              ? state.model
              : "",
        );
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

  const english = models.find((m) => m.name === model)?.multilingual === false;
  const multi = automatic && !english;
  const spoken = english ? "en" : language;
  const flagged = draft.filter(low).length;
  async function generate() {
    if (running.current || service !== "ready") return;
    const controller = new AbortController();
    running.current = controller;
    const timeout = AbortSignal.timeout(360000);
    const signal = AbortSignal.any([controller.signal, timeout]);
    announce("");
    warn("");
    detect("");
    focus(false);
    report(0);
    stage("mix");
    try {
      const audio = await prepare(p, signal, (n) => {
        if (!signal.aborted) report(n);
      });
      signal.throwIfAborted();
      stage("speech");
      const response = await fetch(endpoint, {
        ...request,
        method: "POST",
        body: audio,
        signal,
        headers: {
          "X-Ownvero": "1",
          "X-Ownvero-Language": spoken,
          ...(model && models.length ? { "X-Ownvero-Model": model } : {}),
        },
      });
      if (response.status === 401) {
        connect("locked");
        return;
      }
      const result = await response.json();
      signal.throwIfAborted();
      if (!response.ok) throw Error(result.error || offline);
      if (
        typeof result.captions !== "string" ||
        result.captions.length > 1024 ** 2
      )
        throw Error("Unexpected result from the local service.");
      const next =
        recognised(result.cues, total) ??
        parseCues(result.captions, total).map((c) => ({
          ...c,
          recognised: c.text,
        }));
      if (next.length > 3000)
        throw Error("Too many captions. Try a shorter cut.");
      if (
        typeof result.language === "string" &&
        /^[a-z]{2,3}$/.test(result.language)
      )
        detect(result.language);
      preview(next);
    } catch (e) {
      if (!controller.signal.aborted)
        warn(
          timeout.aborted
            ? "Local recognition timed out. Try a shorter cut."
            : e instanceof TypeError || e instanceof SyntaxError
              ? offline
              : e instanceof Error
                ? e.message
                : "Recognition failed. Check the audio and local setup.",
        );
    } finally {
      if (running.current === controller) {
        running.current = null;
        stage(null);
      }
    }
  }
  const limit =
    total > 600
      ? "Choose a cut of ten minutes or less to generate captions."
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
                Start the local server with <code>OWNVERO_WHISPER_CLI</code> and{" "}
                <code>OWNVERO_WHISPER_MODEL</code> pointing to a trusted
                whisper-cli and model. Instead of a model path, you can download
                a verified model below. See the transcription guide in the
                download.
              </p>
              <button className="text" onClick={() => reconnect(attempt + 1)}>
                <RefreshCw />
                Check again
              </button>
              <SpeechModels
                changed={() => {
                  quiet.current = true;
                  reconnect((n) => n + 1);
                }}
              />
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
            {flagged
              ? " " +
                flagged +
                (flagged === 1 ? " has" : " have") +
                " low recogniser confidence and " +
                (flagged === 1 ? "is" : "are") +
                " marked Check."
              : ""}{" "}
            Check the words and timing before sharing.
          </p>
          {detected && (
            <p>
              {spoken === "auto" ? "Detected language: " : "Language: "}
              {languageName(detected)}
            </p>
          )}
          {flagged > 0 && (
            <label className="check">
              <input
                type="checkbox"
                checked={only}
                onChange={(e) => focus(e.target.checked)}
              />
              Show only captions to check
            </label>
          )}
          <ol className="speechDraft" aria-label="Caption preview" tabIndex={0}>
            {draft.map((cue, i) =>
              only && !low(cue) ? null : (
                <li key={i} className={low(cue) ? "speechLow" : undefined}>
                  <div className="speechCue">
                    <time>{fmt(cue.start, true)}</time>
                    {low(cue) && (
                      <span
                        className="speechScore"
                        title="Mean token probability from Whisper. Not an accuracy measure."
                      >
                        {cue.text === cue.recognised ? "Check" : "Edited"} ·{" "}
                        {Math.round(cue.confidence! * 100)}%
                      </span>
                    )}
                  </div>
                  <Words cue={cue} />
                  {low(cue) && (
                    <input
                      dir="auto"
                      aria-label={"Correct caption at " + fmt(cue.start, true)}
                      value={cue.text}
                      onChange={(e) =>
                        preview(
                          draft.map((c, k) =>
                            k === i ? { ...c, text: e.target.value } : c,
                          ),
                        )
                      }
                    />
                  )}
                </li>
              ),
            )}
          </ol>
          <div className="speechActions">
            <button
              className="primary"
              onClick={() => {
                setCues(
                  draft
                    .map(({ start, end, text }) => ({
                      start,
                      end,
                      text: text.trim(),
                    }))
                    .filter((c) => c.text),
                );
                preview([]);
                announce("Captions added. Edit the text and timing below.");
              }}
            >
              <Check />
              {current ? "Replace captions" : "Use captions"}
            </button>
            <button
              onClick={() => {
                preview([]);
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
          <JobStatus mix={phase === "mix"} progress={progress} />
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
          {models.length > 1 ? (
            <label>
              Speech model
              <select value={model} onChange={(e) => use(e.target.value)}>
                {models.map((m) => (
                  <option key={m.name} value={m.name}>
                    {m.name === "configured"
                      ? "Server default"
                      : m.name +
                        (m.multilingual ? " · multilingual" : " · English")}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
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
            {multi ? "Whisper" : languageName(spoken)} · {fmt(total, true)} of
            audio
          </div>
          <SpeechModels
            changed={() => {
              quiet.current = true;
              reconnect((n) => n + 1);
            }}
          />
        </>
      )}
    </section>
  );
}
