// Optional upload of journaled fragments while a recording continues.
// The server keeps them as private staging that no route serves. Only an
// explicit Share publication turns the final container into a link.
//
// Fragments are already durable in IndexedDB before they are sent. The
// queue state below is a small record in the same database, so sending
// resumes after a network loss, a reload or a browser restart.
import { api, HttpError } from "./reviewApi.ts";
import { all, fragment, get, media, put, remove } from "./store.ts";
import type { Project, Source } from "./contracts.ts";

const BLOCK = 4 * 1024 * 1024;
const key = (source: string) => "live:" + source;

export type LiveRecord = {
  live: true;
  source: string;
  mime: string;
  id: string;
  offset: number;
  sent: number;
  within: number;
  sealed: boolean;
  failed?: string;
  discarded?: boolean;
};
type Status = { id: string; offset: number; sealed: boolean };

const isLive = (value: unknown): value is LiveRecord =>
  !!value && (value as LiveRecord).live === true;
const offline = (e: unknown) => !(e instanceof HttpError) || e.status >= 500;

function online(signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (navigator.onLine) return setTimeout(resolve, 1500);
    const done = () => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    const abort = () => {
      window.removeEventListener("online", done);
      reject(signal!.reason);
    };
    window.addEventListener("online", done, { once: true });
    signal?.addEventListener("abort", abort, { once: true });
  });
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

// One sender per take. Fragment counts come from the shared Source object,
// which the journal updates as each fragment is stored.
const senders = new Map<string, Sender>();

class Sender {
  record: LiveRecord;
  source: Source;
  #running?: Promise<void>;
  #again = false;
  constructor(record: LiveRecord, source: Source) {
    this.record = record;
    this.source = source;
  }
  async #save() {
    await put("uploads", key(this.record.source), this.record);
  }
  notify(): Promise<void> {
    this.#again = true;
    this.#running ??= this.#loop().finally(() => {
      this.#running = undefined;
      if (this.#again) void this.notify();
    });
    return this.#running;
  }
  async #loop() {
    while (this.#again) {
      this.#again = false;
      await this.#drain();
    }
  }
  // Runs until every journaled fragment is acknowledged, then returns.
  // A recording that continues calls notify again for new fragments.
  async #drain() {
    const r = this.record;
    while (!r.failed && !r.discarded) {
      try {
        if (!r.id) {
          r.id = (
            await api<Status>("staging", "POST", { mime: this.source.mime })
          ).id;
          await this.#save();
        }
        if (r.sent >= this.source.chunks) return;
        const blob = await fragment(this.source.id, r.sent);
        if (!blob) throw Error("Missing recording fragment.");
        const piece = blob.slice(r.within, r.within + BLOCK);
        const result = await api<Status>(
          "staging/" + r.id,
          "PATCH",
          piece,
          undefined,
          r.offset,
        );
        if (result.offset !== r.offset + piece.size)
          throw Error("Staging position changed.");
        this.#advance(piece.size, blob.size);
        await this.#save();
      } catch (e) {
        if (e instanceof HttpError && e.status === 409) await this.#reconcile();
        else if (e instanceof HttpError && [401, 403, 404].includes(e.status)) {
          r.failed = e.message;
          await this.#save();
        } else if (offline(e)) await online();
        else {
          r.failed = e instanceof Error ? e.message : "Staging failed.";
          await this.#save();
        }
      }
    }
  }
  #advance(bytes: number, size: number) {
    const r = this.record;
    r.offset += bytes;
    r.within += bytes;
    if (r.within === size) {
      r.sent++;
      r.within = 0;
    }
  }
  // A lost acknowledgement leaves the server ahead. Walk the journal to the
  // server cursor. The server never moves backwards.
  async #reconcile() {
    const r = this.record;
    const { offset } = await api<Status>("staging/" + r.id);
    if (offset < r.offset) throw Error("Staging lost data.");
    while (r.offset < offset) {
      const blob = await fragment(this.source.id, r.sent);
      if (!blob) throw Error("Staging is ahead of the journal.");
      this.#advance(
        Math.min(blob.size - r.within, offset - r.offset),
        blob.size,
      );
    }
    await this.#save();
  }
  /** Wait for the remaining fragments, then ask the server to compare. */
  async seal() {
    const r = this.record;
    while (!r.failed && !r.discarded && r.sent < this.source.chunks)
      await this.notify();
    if (r.failed || r.discarded || r.sealed) return;
    const blob = await media(this.source);
    for (;;) {
      try {
        await api("staging/" + r.id + "/seal", "POST", {
          size: blob.size,
          digest: await blockDigest(blob),
        });
        r.sealed = true;
        break;
      } catch (e) {
        if (!offline(e)) {
          r.failed = e instanceof Error ? e.message : "Staging differs.";
          break;
        }
        await online();
      }
    }
    await this.#save();
  }
}

/** Start staging a take. Does not delay the recording if offline. */
export function startLive(source: Source) {
  const record: LiveRecord = {
    live: true,
    source: source.id,
    mime: source.mime,
    id: "",
    offset: 0,
    sent: 0,
    within: 0,
    sealed: false,
  };
  const sender = new Sender(record, source);
  senders.set(source.id, sender);
  const ready = put("uploads", key(source.id), record);
  return {
    push: () => void ready.then(() => sender.notify()),
    finish: () => ready.then(() => sender.seal()).catch(() => {}),
    status: () =>
      record.failed
        ? "Staging stopped: " + record.failed
        : !navigator.onLine
          ? "Offline · fragments queued on this device"
          : "Private staging · " +
            Math.round(record.offset / 1048576) +
            " MB sent",
  };
}

/** Resume unfinished staging and deletions, for example after reload. */
export async function resumeLive() {
  const records = (await all<unknown>("uploads")).filter(isLive);
  if (!records.length) return;
  const sources = (await all<Project>("projects")).flatMap((p) => p.sources);
  for (const value of records) {
    if (senders.has(value.source)) continue;
    if (value.discarded) {
      void forgetLive([value.source]);
      continue;
    }
    const source = sources.find((s) => s.id === value.source);
    if (!source || value.sealed || value.failed) continue;
    const sender = new Sender(value, source);
    senders.set(source.id, sender);
    void sender.seal();
  }
}

/** Delete staged copies of discarded takes. Retries later when offline. */
export async function forgetLive(sources: string[]) {
  for (const source of sources) {
    const record =
      senders.get(source)?.record ??
      (await get<unknown>("uploads", key(source)));
    if (!isLive(record)) continue;
    record.discarded = true;
    senders.delete(source);
    await put("uploads", key(source), record);
    try {
      if (record.id) await api("staging/" + record.id, "DELETE");
      await remove("uploads", key(source));
    } catch (e) {
      if (e instanceof HttpError && e.status === 404)
        await remove("uploads", key(source));
    }
  }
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
  const stored = await get<unknown>("uploads", key(source.id));
  const record = senders.get(source.id)?.record ?? stored;
  if (!isLive(record) || !record.id || record.failed || record.discarded)
    return null;
  if (!record.sealed) {
    const sender = senders.get(source.id) ?? new Sender(record, source);
    senders.set(source.id, sender);
    await Promise.race([
      sender.seal(),
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      ),
    ]);
    if (!record.sealed) return null;
  }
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
    );
  } catch (e) {
    if (e instanceof HttpError && e.status === 409) {
      await forgetLive([source.id]);
      return null;
    }
    throw e;
  }
}
