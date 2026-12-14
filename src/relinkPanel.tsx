import { useEffect, useState } from "react";
import type { Source } from "./contracts.ts";
import { errorText, Modal, Notice } from "./ui.tsx";
import { sourceMissing } from "./store.ts";

export function RelinkPanel({
  source,
  used,
  close,
  apply,
}: {
  source: Source;
  used: boolean;
  close: () => void;
  apply: (f: File, repair: boolean) => Promise<void>;
}) {
  const [repair, missing] = useState<boolean>(),
    [file, choose] = useState<File>(),
    [busy, wait] = useState(false),
    [error, warn] = useState("");
  useEffect(() => {
    void sourceMissing(source).then(missing, (e) => warn(errorText(e)));
  }, [source]);
  return (
    <Modal
      title="Relink source"
      close={() => {
        if (!busy) close();
      }}
    >
      <div className="stack">
        <strong>{source.name}</strong>
        <Notice error={error} />
        {repair === undefined ? (
          !error && <small>Checking local media…</small>
        ) : !used && !repair ? (
          <p>
            This file is outside the current cut. Insert it or restore a version
            that uses it to change its source.
          </p>
        ) : (
          <>
            <p>
              {repair
                ? "Media is missing. Reconnect this source throughout the project, including saved versions and edit history. Any remaining fragments will stay in recovery."
                : "Change this source throughout the current cut. Original media stays in the project for undo and saved versions."}
            </p>
            <small>
              Choose {source.width ? "a video" : "an audio file"} at least{" "}
              {source.duration.toFixed(3)} seconds long. Check masks, captions
              and cut points before sharing.
            </small>
            <label>
              Replacement file
              <input
                type="file"
                accept={source.width ? "video/*" : "audio/*"}
                disabled={busy}
                onChange={(e) => {
                  choose(e.target.files?.[0]);
                  warn("");
                }}
              />
            </label>
            <button
              className="primary"
              disabled={busy || !file}
              onClick={async () => {
                if (!file) return;
                wait(true);
                warn("");
                try {
                  await apply(file, repair);
                  close();
                } catch (e) {
                  warn(errorText(e));
                  wait(false);
                }
              }}
            >
              {busy
                ? "Checking file…"
                : repair
                  ? "Reconnect all versions"
                  : "Update current cut"}
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
