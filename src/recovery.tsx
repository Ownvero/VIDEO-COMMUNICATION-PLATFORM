import { resumeLive, forgetLive } from "./liveUpload.ts";
import { useState } from "react";
import { Trash2 } from "lucide-react";
import type { Project } from "./contracts.ts";
import { bytes } from "./model.ts";
import {
  download,
  inspect,
  media,
  verifiedFragments,
  settlePending,
  type Pending,
} from "./store.ts";
import { WebmMonitor } from "./webmMonitor.ts";
import { assembleTake, interruptedTakes } from "./take.ts";
import { Icon, Notice, useEscapeError } from "./ui.tsx";

// MediaRecorder chunks can split a WebM packet mid-payload. The last
// committed bytes are immutable. Trim only the playback/export view of an
// unindexed live stream and leave the original bytes in the local library.
async function completeBlocks(row: Pending, prefix = false) {
  const file = await verifiedFragments(row, prefix);
  if (!row.take || !/^(audio|video)\/webm/i.test(file.type)) return file;
  const monitor = new WebmMonitor();
  try {
    await monitor.append(file);
  } catch {
    if (prefix)
      throw Error(
        "This recording format does not support packet recovery. Save the raw fragments instead.",
      );
    return file; // e.g. Firefox finite clusters. Probe the original.
  }
  if (!monitor.completeBytes)
    throw Error(
      "No complete WebM packets yet. Save the original fragments for recovery.",
    );
  return file.slice(0, monitor.completeBytes, file.type);
}

async function recover(rows: Pending[]) {
  const sources = [];
  for (const row of rows) {
    const source = { ...row.source };
    const file = await completeBlocks(row);
    if (file.size < source.bytes) {
      source.storedBytes = source.bytes;
      source.bytes = file.size;
    }
    await inspect(file, source);
    sources.push(source);
  }
  const latest = rows.reduce((a, b) => (a.updated > b.updated ? a : b));
  const { p, undo } = assembleTake(sources, latest.take);
  await settlePending(rows, p, undo);
  void resumeLive();
  return p;
}

export function Recovery({
  rows,
  complete,
  refresh,
}: {
  rows: Pending[];
  complete: (p: Project) => void;
  refresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const { run, error } = useEscapeError();
  function act(action: () => Promise<void>) {
    run(async () => {
      setBusy(true);
      try {
        await action();
      } finally {
        setBusy(false);
      }
    });
  }
  function save(row: Pending) {
    const { source } = row;
    return (
      <>
        {row.take && /webm/i.test(source.mime) && (
          <button
            disabled={busy}
            onClick={() =>
              act(async () =>
                download(
                  await completeBlocks(row, true),
                  source.name + " - recovered.webm",
                ),
              )
            }
          >
            Save intact beginning
          </button>
        )}
        <button
          disabled={busy}
          onClick={() =>
            act(async () =>
              download(
                await media(source),
                source.name + (source.mime.includes("mp4") ? ".mp4" : ".webm"),
              ),
            )
          }
        >
          Save fragments
        </button>
      </>
    );
  }
  return (
    <>
      <Notice error={error} />
      {busy && <p role="status">Reading local fragments…</p>}
      {interruptedTakes(rows).map((group) => {
        const [main] = group;
        const expected =
          main.take?.main === main.source.id
            ? 1 + Object.keys(main.take.tracks).length
            : 1;
        return (
          <div className="listItem wrap" key={main.source.id}>
            <div className="grow">
              <strong>Interrupted recording</strong>
              <p>
                {main.source.name} ·{" "}
                {bytes(group.reduce((n, r) => n + r.source.bytes, 0))}
                {expected > 1 &&
                  ` · ${group.length} of ${expected} tracks available`}
              </p>
              <p>
                An interruption can leave gaps. Check the sound and picture at
                the start and end before sharing.
              </p>
              {group.length > 1 && (
                <details>
                  <summary>Recover individual tracks</summary>
                  {group.map((row) => (
                    <div className="row wrap" key={row.source.id}>
                      <small className="grow">{row.source.name}</small>
                      {save(row)}
                      <button
                        disabled={busy}
                        onClick={() =>
                          act(async () => complete(await recover([row])))
                        }
                      >
                        Open separately
                      </button>
                    </div>
                  ))}
                </details>
              )}
            </div>
            <button
              disabled={busy}
              onClick={() => act(async () => complete(await recover(group)))}
            >
              Recover
            </button>
            {group.length === 1 && save(main)}
            <Icon
              label="Discard fragments"
              disabled={busy}
              onClick={() => {
                if (
                  confirm(
                    "Permanently delete all local fragments for this interrupted recording?",
                  )
                )
                  act(async () => {
                    await settlePending(group);
                    forgetLive(group.map((r) => r.source.id));
                    refresh();
                  });
              }}
            >
              <Trash2 />
            </Icon>
          </div>
        );
      })}
    </>
  );
}
