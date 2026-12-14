import { Download, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Model = {
  name: string;
  bytes: number;
  multilingual: boolean;
  installed: boolean;
};
type Job = {
  name: string;
  state: "downloading" | "installed" | "failed" | "cancelled";
  received: number;
  total: number;
  error?: string;
} | null;

const endpoint = "/api/transcription/models";
const request: RequestInit = {
  mode: "same-origin",
  credentials: "same-origin",
  redirect: "error",
  cache: "no-store",
};
const size = (n: number) => Math.round(n / 1024 ** 2) + " MiB";
const describe = (m: Model) =>
  m.name +
  " · " +
  (m.multilingual ? "multilingual" : "English") +
  " · " +
  size(m.bytes);

async function call(init: RequestInit = {}) {
  const response = await fetch(endpoint, {
    ...request,
    ...init,
    signal: AbortSignal.timeout(10000),
  });
  const body = await response.json();
  if (!response.ok)
    throw Error(
      typeof body?.error === "string"
        ? body.error
        : "The local model service is unavailable.",
    );
  return body as {
    models?: Model[];
    job: Job;
    downloads?: boolean;
    mirror?: boolean;
  };
}

// Lists pinned Whisper models and downloads one only when the person asks.
// The server verifies each file's SHA-256 before it becomes usable.
export function SpeechModels({ changed }: { changed: (name: string) => void }) {
  const [open, show] = useState(false);
  const [models, list] = useState<Model[] | null>(null);
  const [job, track] = useState<Job>(null);
  const [choice, choose] = useState("");
  const [error, warn] = useState("");
  const [downloads, allow] = useState(false);
  const [mirror, mirrored] = useState(false);
  const [pending, wait] = useState(false);
  const previous = useRef<Job>(null);
  const downloading = job?.state === "downloading";

  useEffect(() => {
    if ((!open && !downloading) || pending) return;
    let stopped = false,
      timer = 0,
      failures = 0;
    const poll = async () => {
      try {
        const state = await call();
        if (stopped) return;
        // A dropped poll during a download is retried; clear its warning.
        if (failures) warn("");
        failures = 0;
        if (Array.isArray(state.models)) list(state.models);
        track(state.job);
        allow(state.downloads !== false);
        mirrored(Boolean(state.mirror));
        if (
          previous.current?.state === "downloading" &&
          state.job?.state === "installed"
        )
          changed(state.job.name);
        previous.current = state.job;
        if (state.job?.state === "downloading")
          timer = window.setTimeout(poll, 500);
      } catch (e) {
        if (stopped) return;
        warn(
          e instanceof Error && !(e instanceof TypeError)
            ? e.message
            : "Cannot reach the local model service.",
        );
        // Keep following a download through a brief outage.
        if (previous.current?.state === "downloading")
          timer = window.setTimeout(
            poll,
            Math.min(10000, 1000 * 2 ** failures++),
          );
      }
    };
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [open, downloading, pending]);

  const available = models?.filter((m) => !m.installed) ?? [];
  const installed = models?.filter((m) => m.installed) ?? [];
  const selected = available.some((m) => m.name === choice)
    ? choice
    : (available[0]?.name ?? "");
  async function act(init: RequestInit) {
    warn("");
    wait(true);
    try {
      const state = await call({
        ...init,
        headers: { "X-Ownvero": "1", ...init.headers },
      });
      previous.current = state.job;
      track(state.job);
    } catch (e) {
      warn(e instanceof Error ? e.message : "Request failed.");
    } finally {
      wait(false);
    }
  }
  return (
    <details
      className="speechModels"
      onToggle={(e) => show(e.currentTarget.open)}
    >
      <summary>Speech models</summary>
      {!models && !error ? (
        <p role="status">Checking installed models…</p>
      ) : null}
      {models && (
        <>
          <p>
            {installed.length
              ? "Installed: " + installed.map((m) => m.name).join(", ") + "."
              : "No verified models installed."}
          </p>
          {!downloads ? (
            <p>
              The operator disabled model downloads. You can still use installed
              models.
            </p>
          ) : downloading ? (
            <>
              <div className="speechStatus">
                <p role="status">Downloading {job.name}…</p>
                <span>
                  {size(job.received)} of {size(job.total)}
                </span>
              </div>
              <progress
                aria-label="Model download"
                max={job.total}
                value={job.received}
              />
              <button
                disabled={pending}
                onClick={() => act({ method: "DELETE" })}
              >
                <X />
                Cancel download
              </button>
            </>
          ) : available.length ? (
            <>
              <label>
                Model to download
                <select
                  value={selected}
                  onChange={(e) => choose(e.target.value)}
                >
                  {available.map((m) => (
                    <option key={m.name} value={m.name}>
                      {describe(m)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                disabled={pending}
                onClick={() =>
                  act({
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ name: selected }),
                  })
                }
              >
                <Download />
                Download model
              </button>
              <p>
                {mirror
                  ? "Downloads from the operator’s model mirror."
                  : "Downloads from ggerganov/whisper.cpp on Hugging Face."}{" "}
                The server checks size and SHA-256 before use. No recording or
                transcript is sent.
              </p>
            </>
          ) : (
            <p>All listed models are installed.</p>
          )}
          {job?.state === "installed" && !downloading && (
            <p role="status">Model {job.name} verified and installed.</p>
          )}
          {job?.state === "cancelled" && (
            <p role="status">Download cancelled. Nothing was installed.</p>
          )}
          {job?.state === "failed" && (
            <p className="speechError" role="alert">
              {job.error ?? "The download failed."}
            </p>
          )}
        </>
      )}
      {error && (
        <p className="speechError" role="alert">
          {error}
        </p>
      )}
    </details>
  );
}
