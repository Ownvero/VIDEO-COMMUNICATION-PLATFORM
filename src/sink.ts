// Append-only output for long exports. Encoded media goes to a file in the
// origin private file system, so the finished movie is a disk-backed Blob
// rather than an in-memory array. https://fs.spec.whatwg.org/
export type Sink = {
  readonly disk: boolean;
  readonly size: number;
  write(bytes: Uint8Array<ArrayBuffer>): void;
  // Resolves once queued writes are below `limit` bytes; rethrows failures.
  drain(limit?: number): Promise<void>;
  finish(): Promise<Blob>;
  discard(): Promise<void>;
};

export const exportFolder = "exports";

// Each export file is locked for as long as this page may still use it: while
// it is written, and afterwards because the finished Blob reads from it. Another
// tab's recovery skips locked files, and a closed or crashed page releases its
// locks, so only true leftovers are removed. https://w3c.github.io/web-locks/
const lockPrefix = "ownvero-export:";
const held = new Map<string, () => void>();
function hold(name: string) {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (!locks || held.has(name)) return;
  held.set(name, () => undefined);
  void locks
    .request(
      lockPrefix + name,
      () => new Promise<void>((done) => held.set(name, done)),
    )
    .catch(() => held.delete(name));
}
function release(name: string) {
  held.get(name)?.();
  held.delete(name);
}
// Names of export files that a live page (this one or another) still holds.
export async function lockedExports() {
  const state = await (globalThis.navigator as Navigator | undefined)?.locks
    ?.query()
    .catch(() => undefined);
  return new Set(
    [...(state?.held ?? []), ...(state?.pending ?? [])]
      .map((l) => l.name ?? "")
      .filter((n) => n.startsWith(lockPrefix))
      .map((n) => n.slice(lockPrefix.length)),
  );
}

function memorySink(): Sink {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  return {
    disk: false,
    get size() {
      return size;
    },
    write(b) {
      parts.push(b);
      size += b.byteLength;
    },
    async drain() {},
    async finish() {
      return new Blob(parts);
    },
    async discard() {
      parts.length = 0;
    },
  };
}

function storageError(e: unknown) {
  return e instanceof DOMException && e.name === "QuotaExceededError"
    ? Error(
        "This device ran out of space for the export. Free some space and try again. Your project is unchanged.",
      )
    : e;
}

export async function openSink(name: string, preferDisk = true): Promise<Sink> {
  const root =
    preferDisk &&
    (await navigator.storage?.getDirectory?.().catch(() => undefined));
  if (!root) return memorySink();
  hold(name);
  const folder = await root.getDirectoryHandle(exportFolder, { create: true });
  const handle = await folder.getFileHandle(name, { create: true });
  const out = await handle.createWritable({ keepExistingData: false });
  let size = 0,
    queued = 0,
    failure: unknown,
    chain = Promise.resolve();
  const settle = async () => {
    await chain;
    if (failure) throw storageError(failure);
  };
  return {
    disk: true,
    get size() {
      return size;
    },
    write(b) {
      size += b.byteLength;
      queued += b.byteLength;
      chain = chain.then(async () => {
        if (failure) return;
        try {
          await out.write(b);
        } catch (e) {
          failure = e;
        } finally {
          queued -= b.byteLength;
        }
      });
    },
    async drain(limit = 0) {
      while (queued > limit && !failure) await chain;
      if (failure) throw storageError(failure);
    },
    async finish() {
      await settle();
      await out.close();
      return handle.getFile();
    },
    async discard() {
      await chain.catch(() => undefined);
      await out.abort().catch(() => undefined);
      await folder.removeEntry(name).catch(() => undefined);
      release(name);
    },
  };
}

// Remove leftovers of exports interrupted by a closed tab or crash.
export async function clearExports(keep: Set<string> = new Set()) {
  const locked = await lockedExports();
  const root = await navigator.storage?.getDirectory?.().catch(() => undefined);
  if (!root) return [];
  let folder: FileSystemDirectoryHandle;
  try {
    folder = await root.getDirectoryHandle(exportFolder);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for await (const name of (
    folder as unknown as { keys(): AsyncIterable<string> }
  ).keys())
    if (!keep.has(name) && !locked.has(name)) {
      await folder.removeEntry(name).catch(() => undefined);
      removed.push(name);
    }
  return removed;
}

export async function removeExport(name: string) {
  const root = await navigator.storage?.getDirectory?.().catch(() => undefined);
  const folder = await root
    ?.getDirectoryHandle(exportFolder)
    .catch(() => undefined);
  await folder?.removeEntry(name).catch(() => undefined);
  release(name);
}
