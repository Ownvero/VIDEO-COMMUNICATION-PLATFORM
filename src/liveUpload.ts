// Optional upload of journaled fragments while a recording continues.
// The server keeps them as private staging that no route serves. Only an
// explicit Share publication turns the final container into a link.
//
// Fragments are already durable in IndexedDB before they are sent. The
// queue state below is a small record in the same database, so sending
// resumes after a network loss, a reload or a browser restart.
import { api, HttpError } from "./reviewApi.ts";
import {
  all,
  discardLive,
  fragment,
  get,
  media,
  updateLive,
  remove,
  liveRecords,
  liveKey,
  type LiveRecord,
} from "./store.ts";
import type { Project, Source } from "./contracts.ts";
const BLOCK = 4 * 1024 * 1024;
type Status = { id: string; offset: number; sealed: boolean };
const read = (source: string) => get<LiveRecord>("uploads", liveKey(source));
const headers = (r: LiveRecord) => ({ "Staging-Owner": r.owner });
export async function stagingAccount() {
  if (!navigator.locks || !crypto.subtle)
    throw Error("Private uploads require a secure browser with tab locking.");
  const s = await api<{
    authorized: boolean;
    role: string;
    workspace: string;
    actor: string;
  }>("session");
  if (!s.authorized || !["publisher", "owner"].includes(s.role))
    throw Error(
      "Sign in as a publisher in Shared links before enabling private uploads.",
    );
  return s.workspace + "/" + s.actor;
}

/** SHA-256 over the SHA-256 digests of consecutive 4 MiB blocks. */
export async function blockDigest(blob: Blob) {
  const parts: Uint8Array[] = [];
  let at = 0;
  do {
    const bytes = await blob.slice(at, at + BLOCK).arrayBuffer();
    parts.push(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
    at += BLOCK;
  } while (at < blob.size);
  const joined = new Uint8Array(parts.length * 32);
  parts.forEach((part, i) => joined.set(part, i * 32));
  const total = new Uint8Array(await crypto.subtle.digest("SHA-256", joined));
  return Array.from(total, (b) => b.toString(16).padStart(2, "0")).join("");
}

// A lock covers one bounded network operation. Re-read the cursor under
// that lock so a reloaded page, another tab or a delayed delete is safe.
async function step(
  source: Source | undefined,
  id: string,
  final: boolean,
  report: (n: number) => void,
) {
  const r = await read(id);
  // Older clients did not bind their queues to an account. Never infer
  // consent to send those recordings to the current workspace.
  if (!r?.owner) return false;
  const path = "staging/" + r.id;
  const signal = AbortSignal.timeout(45000);
  const request = (
    suffix: string,
    method: string,
    body?: unknown,
    offset?: number,
  ) =>
    api<Status>(path + suffix, method, body, signal, offset, false, headers(r));
  if (r.discarded || source?.storedBytes) {
    if (r.id) {
      try {
        await request("", "DELETE");
      } catch (e) {
        if (!(e instanceof HttpError && e.status === 404)) throw e;
      }
    }
    await remove("uploads", liveKey(id));
    return false;
  }
  if (!source || r.sealed) return false;
  if (!r.id) {
    const created = await api<Status>(
      "staging",
      "POST",
      { mime: r.mime },
      signal,
      undefined,
      false,
      { ...headers(r), "Idempotency-Key": "live_" + id },
    );
    r.id = created.id;
  } else if (r.sent < source.chunks) {
    const blob = await fragment(id, r.sent);
    const piece = blob.slice(r.within, r.within + BLOCK);
    if (!piece.size) throw Error("Empty fragment.");
    let next: number;
    try {
      const ack = await request("", "PATCH", piece, r.offset);
      next = ack.offset;
      if (next !== r.offset + piece.size)
        throw Error("Unexpected staging offset.");
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 409)) throw e;
      // A lost PATCH reply can leave the server one block ahead of us.
      next = (await request("", "GET")).offset;
      if (next !== r.offset + piece.size) throw e;
    }
    r.offset = next;
    r.within += piece.size;
    if (r.within === blob.size) {
      r.sent++;
      r.within = 0;
    }
  } else if (final) {
    const blob = await media(source);
    if (r.offset !== blob.size) throw Error("Staging length mismatch.");
    await request("/seal", "POST", {
      size: blob.size,
      digest: await blockDigest(blob),
    });
    r.sealed = true;
  } else return false;
  await updateLive(r);
  report(r.offset);
  return !r.sealed || !!r.discarded;
}

const sending = new Map<string, Promise<void>>();
function drain(
  id: string,
  source?: Source,
  final = false,
  report: (n: number) => void = () => {},
) {
  const run = async () => {
    if (!navigator.onLine || !navigator.locks) return;
    while (
      await navigator.locks.request("ownvero-stage-" + id, () =>
        step(source, id, final, report),
      )
    ) {
      if (!navigator.onLine) return;
    }
  };
  // Coalesce capture notifications if the connection is slower than the
  // recorder. Each drain checks the current source's growing fragment count.
  const old = sending.get(id);
  if (old && !final && source) return old;
  const current = (old ?? Promise.resolve())
    .catch(() => {})
    .then(run)
    .finally(() => {
      if (sending.get(id) === current) sending.delete(id);
    });
  sending.set(id, current);
  return current;
}

let retry: ReturnType<typeof setTimeout> | undefined;
function later(error: unknown) {
  if (error instanceof HttpError && error.status < 500) return;
  if (!retry)
    retry = setTimeout(() => {
      retry = undefined;
      void resumeLive();
    }, 30000);
}

export function startLive(source: Source) {
  let bytes = 0,
    paused = false;
  const report = (n: number) => {
    bytes = n;
    paused = false;
  };
  return {
    push: () => {
      if (!sending.has(source.id))
        void drain(source.id, source, false, report).catch(() => {
          paused = true;
        });
    },
    finish: () => void drain(source.id, source, true, report).catch(later),
    status: () =>
      !navigator.onLine
        ? "Offline · fragments queued on this device"
        : paused
          ? "Private upload paused · recording saved locally"
          : "Private staging · " + Math.round(bytes / 1048576) + " MB sent",
  };
}

export async function resumeLive() {
  try {
    const rows = (await liveRecords()).filter(
      (r) => r.owner && (!r.sealed || r.discarded),
    );
    if (!rows.length) return;
    const sources = new Map(
      (await all<Project>("projects")).flatMap((p) =>
        p.sources.map((s) => [s.id, s] as const),
      ),
    );
    for (const r of rows) {
      const source = sources.get(r.source);
      if (r.discarded || source)
        await drain(r.source, source, true).catch(later);
    }
  } catch (e) {
    later(e);
  }
}

export function forgetLive(ids: string[]) {
  for (const id of ids)
    void discardLive(id)
      .then(() => drain(id))
      .catch(later);
}

// Apply the same owner boundary when a cut needs normal publication,
// including while its private copy is still in flight.
export async function stagingHeaders(sources: Source[]) {
  const included = new Set(sources.map((s) => s.id));
  const owners = new Set(
    (await liveRecords())
      .filter((r) => r.owner && !r.discarded && included.has(r.source))
      .map((r) => r.owner),
  );
  if (owners.size > 1)
    throw Error(
      "This edit contains private recordings from different accounts.",
    );
  const [owner] = owners;
  return owner ? { "Staging-Owner": owner } : undefined;
}

function base64(bytes: Uint8Array) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

/**
 * Publish the final container from a sealed staging copy. The final file
 * may differ from the journal only in its first 64 KiB, as when a WebM
 * header gains its duration. The server checks the complete digest. Returns
 * null when a normal upload is needed instead.
 */
export async function publishStaged(
  source: Source,
  file: Blob,
  publication: object,
  signal: AbortSignal,
): Promise<{ id: string; offset: number } | null> {
  const record = await read(source.id);
  // Never wait on staging to publish an edit. A missing, old, incomplete or
  // expired private copy is harmless. The final file is available locally.
  if (!record?.owner || !record.id || record.discarded || !record.sealed)
    return null;
  const raw = record.offset;
  const skip = Math.min(raw, 65536);
  const keep = file.size - (raw - skip);
  if (keep < 0 || keep > 262144) return null;
  try {
    return await api<{ id: string; offset: number }>(
      "staging/" + record.id + "/publish",
      "POST",
      {
        ...publication,
        source: {
          skip,
          head: base64(new Uint8Array(await file.slice(0, keep).arrayBuffer())),
          digest: await blockDigest(file),
        },
      },
      signal,
      undefined,
      false,
      headers(record),
    );
  } catch (e) {
    if (e instanceof HttpError && [404, 409].includes(e.status)) {
      forgetLive([source.id]);
      return null;
    }
    throw e;
  }
}
