import type { Cue } from "./contracts.ts";

type SpeechResultEvent = {
  resultIndex: number;
  results: {
    length: number;
    [i: number]: {
      isFinal: boolean;
      0: { transcript: string };
    };
  };
};

type BrowserSpeechRecognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: SpeechResultEvent) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

type SpeechCtor = new () => BrowserSpeechRecognition;

function recognitionCtor(): SpeechCtor | undefined {
  const w = globalThis as unknown as {
    SpeechRecognition?: SpeechCtor;
    webkitSpeechRecognition?: SpeechCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export function browserSpeechSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    (location.protocol === "https:" ||
      ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)) &&
    typeof recognitionCtor() === "function"
  );
}

export type LiveCaptionSession = {
  stop: () => void;
  pause: () => void;
  resume: () => void;
  reset: (fromTime: number) => void;
  cues: () => Cue[];
};

export function startBrowserSpeech({
  lang = navigator.language || "en-US",
  clock,
  onCue,
  onInterim,
  onError,
}: {
  lang?: string;
  clock: () => number;
  onCue?: (cue: Cue) => void;
  onInterim?: (text: string) => void;
  onError?: (message: string) => void;
}): LiveCaptionSession {
  const Ctor = recognitionCtor();
  if (!Ctor)
    throw Error("Browser speech recognition is not supported here.");

  const collected: Cue[] = [];
  let active = true;
  let paused = false;
  let segmentStart = -1;
  let offset = 0;

  const rec = new Ctor();
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = lang;

  rec.onresult = (event) => {
    if (!active || paused) return;
    let interim = "";
    const now = Math.max(0, clock() - offset);
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i];
      const text = (res[0]?.transcript ?? "").trim();
      if (!text) continue;
      if (segmentStart < 0) segmentStart = Math.max(0, now - 0.35);
      if (res.isFinal) {
        const start = Math.max(
          collected.length ? collected.at(-1)!.end : 0,
          Math.min(segmentStart, Math.max(0, now - 0.2)),
        );
        const end = Math.max(start + 0.4, now);
        const cue: Cue = { start, end, text };
        collected.push(cue);
        segmentStart = -1;
        onCue?.(cue);
      } else {
        interim += (interim ? " " : "") + text;
      }
    }
    onInterim?.(interim);
  };

  rec.onerror = (e) => {
    if (!active) return;
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      active = false;
      onError?.("Microphone permission for live captions was denied.");
    } else if (e.error && e.error !== "no-speech" && e.error !== "aborted") {
      onError?.("Live captions paused (" + e.error + ").");
    }
  };

  rec.onend = () => {
    segmentStart = -1;
    onInterim?.("");
    if (active && !paused) {
      try {
        rec.start();
      } catch {
        /* Browser may throttle rapid restarts. */
      }
    }
  };

  rec.start();

  return {
    stop() {
      active = false;
      onInterim?.("");
      try {
        rec.stop();
      } catch {}
    },
    pause() {
      paused = true;
      segmentStart = -1;
      onInterim?.("");
      try {
        rec.stop();
      } catch {}
    },
    resume() {
      if (!active) return;
      paused = false;
      try {
        rec.start();
      } catch {}
    },
    reset(fromTime: number) {
      offset = fromTime;
      collected.length = 0;
      segmentStart = -1;
      onInterim?.("");
    },
    cues() {
      return collected.map((c) => ({ ...c }));
    },
  };
}
