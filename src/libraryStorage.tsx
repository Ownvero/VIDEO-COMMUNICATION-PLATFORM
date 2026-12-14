import { useEffect, useRef, useState } from "react";
import { Download, HardDrive, ShieldCheck } from "lucide-react";
import type { Project } from "./contracts.ts";
import { bytes } from "./model.ts";
import { download, get, pack } from "./store.ts";
import { Modal, Notice, useEscapeError } from "./ui.tsx";

const states = {
  checking: "Checking whether this browser can keep your projects…",
  available: "The browser may remove local projects when space runs low.",
  requesting: "Waiting for the browser…",
  granted: "Persistent storage is on for this site in this browser.",
  denied:
    "The browser declined persistent storage. Save a private backup of each important project.",
  unavailable: "Persistent storage could not be confirmed in this browser.",
};

export function LibraryStorage({
  projects,
  close,
}: {
  projects: Project[];
  close: () => void;
}) {
  const [state, setState] = useState<keyof typeof states>("checking");
  const [estimate, setEstimate] = useState<StorageEstimate>();
  useEffect(() => {
    let active = true;
    const storage = navigator.storage;
    void storage
      ?.estimate?.()
      .then((value) => {
        if (active) setEstimate(value);
      })
      .catch(() => {});
    async function check() {
      try {
        const persistent = await storage?.persisted?.();
        if (active)
          setState(
            persistent
              ? "granted"
              : typeof storage?.persist === "function"
                ? "available"
                : "unavailable",
          );
      } catch {
        if (active) setState("unavailable");
      }
    }
    void check();
    return () => {
      active = false;
    };
  }, []);
  async function request() {
    setState("requesting");
    try {
      setState((await navigator.storage.persist()) ? "granted" : "denied");
    } catch {
      setState("unavailable");
    }
  }
  const { usage, quota } = estimate ?? {};
  const sizes = { Library: 0, Archive: 0, Bin: 0 };
  for (const p of projects)
    sizes[p.trashed ? "Bin" : p.archived ? "Archive" : "Library"] +=
      p.sources.reduce((sum, s) => sum + s.bytes, 0);
  return (
    <Modal title="Local storage" close={close}>
      <div className="stack storagePanel">
        <section className="stack tight">
          <h3>
            <HardDrive /> Media on this device
          </h3>
          <div className="mediaSizes">
            {Object.entries(sizes).map(([name, size]) => (
              <span key={name}>
                <small>{name}</small>
                {bytes(size)}
              </span>
            ))}
          </div>
          {quota !== undefined && quota > 0 && usage !== undefined && (
            <>
              <progress
                aria-label="Estimated browser storage used by this site"
                value={Math.min(usage, quota)}
                max={quota}
              />
              <small>
                About {bytes(usage)} of the browser’s {bytes(quota)} allowance
                is in use, including cached files. This estimate can change.
              </small>
            </>
          )}
        </section>
        <section className="stack tight">
          <h3>
            <ShieldCheck /> Keep projects locally
          </h3>
          <p role="status">{states[state]}</p>
          {(state === "available" || state === "requesting") && (
            <button onClick={request} disabled={state === "requesting"}>
              Request persistent storage
            </button>
          )}
          <small>
            Clearing site data or deleting this browser profile can still erase
            your recordings.
          </small>
        </section>
        <section className="stack tight">
          <h3>
            <Download /> Save a private backup
          </h3>
          <p>
            Choose <strong>Recording options → Download editable backup</strong>{" "}
            on a recording. Use <strong>Import</strong> to restore the .ownvero
            file as a new project.
          </p>
        </section>
      </div>
    </Modal>
  );
}

export function DownloadBackup({ project }: { project: Project }) {
  const [busy, setBusy] = useState(false);
  const { run, error } = useEscapeError();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  function backup() {
    run(async () => {
      setBusy(true);
      try {
        const saved = await get<Project>("projects", project.id);
        if (
          !saved ||
          saved.revision !== project.revision ||
          saved.updated !== project.updated
        )
          throw Error(
            "This project changed in another tab. Reopen the library before backing it up.",
          );
        const file = await pack(saved);
        if (mounted.current) download(file, saved.title + ".ownvero");
      } finally {
        setBusy(false);
      }
    });
  }
  return (
    <div className="stack tight">
      <button disabled={busy} onClick={backup} aria-describedby="privateBackup">
        <Download /> {busy ? "Preparing backup…" : "Download editable backup"}
      </button>
      <small id="privateBackup">
        Keep this file private. It includes original media before cuts or masks,
        notes and saved versions.
      </small>
      <Notice error={error} />
    </div>
  );
}
