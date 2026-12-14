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
const blockSize = 256 * 1024;

function memorySink(): Sink {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  return {
    disk: false,
    get size() {
      return size;
    },
    write(b) {
      if (size + b.byteLength > 128 * 1024 ** 2)
        throw Error(
          "This export needs disk storage. Enable site storage or choose a smaller export.",
        );
      // A packet view can pin an arbitrarily large backing buffer. Pack
      // only its visible bytes into at most 512 owned blocks, even for a
      // long low-bitrate recording with hundreds of thousands of packets.
      for (let i = 0; i < b.byteLength;) {
        const at = size % blockSize;
        if (!at) parts.push(new Uint8Array(blockSize));
        const n = Math.min(b.byteLength - i, blockSize - at);
        parts[parts.length - 1].set(b.subarray(i, i + n), at);
        i += n;
        size += n;
      }
    },
    async drain() {},
    async finish() {
      const used = size % blockSize;
      if (used && parts.length) {
        const last = parts.length - 1;
        parts[last] = parts[last].subarray(0, used);
      }
      const blob = new Blob(parts);
      parts.length = 0;
      return blob;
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

// Keep files usable for downloads in the owning tab until it closes or
// dismisses them. Cleanup must never invalidate another tab's Blob.
// Both preview clients share the same OPFS folder. Acquire both names
// before touching a file, including during cleanup. A lock list from
// navigator.locks.query() can go stale between enumeration and removal.
export async function withExportLocks(
  name: string,
  action: () => Promise<void>,
): Promise<boolean> {
  const options = { ifAvailable: true };
  return navigator.locks.request(
    "ownvero.file." + name,
    options,
    async (lock) => {
      if (!lock) return false;
      return navigator.locks.request(
        "ownvero-export:" + name,
        options,
        async (legacy) => {
          if (!legacy) return false;
          await action();
          return true;
        },
      );
    },
  );
}

const fileLocks = new Map<string, () => void>();
async function hold(name: string) {
  if (!navigator.locks) return;
  await new Promise<void>((resolve, reject) => {
    void withExportLocks(
      name,
      () =>
        new Promise<void>((release) => {
          fileLocks.set(name, release);
          resolve();
        }),
    ).then((held) => {
      if (!held) reject(Error("Another tab is using this export."));
    }, reject);
  });
}
function release(name: string) {
  fileLocks.get(name)?.();
  fileLocks.delete(name);
}

export async function openSink(name: string, preferDisk = true): Promise<Sink> {
  const root =
    preferDisk &&
    (await navigator.storage?.getDirectory?.().catch(() => undefined));
  if (!root) return memorySink();
  const folder = await root.getDirectoryHandle(exportFolder, { create: true });
  await hold(name);
  let handle: FileSystemFileHandle, out: FileSystemWritableFileStream;
  try {
    handle = await folder.getFileHandle(name, { create: true });
    out = await handle.createWritable({ keepExistingData: false });
  } catch (error) {
    release(name);
    throw storageError(error);
  }
  let size = 0,
    queued = 0,
    failure: unknown,
    chain = Promise.resolve();
  // Coalesce small encoded packets. An hour of Opus at 20 ms per packet
  // otherwise needs 180,000 separate cross-process file writes for sound.
  let block = new Uint8Array(blockSize),
    used = 0;
  const enqueue = (b: Uint8Array<ArrayBuffer>) => {
    queued += b.byteLength;
    chain = chain.then(async () => {
      try {
        if (!failure) await out.write(b);
      } catch (e) {
        failure = e;
      } finally {
        queued -= b.byteLength;
      }
    });
  };
  const flush = () => {
    if (!used) return;
    enqueue(block.subarray(0, used));
    block = new Uint8Array(blockSize);
    used = 0;
  };
  const settle = async () => {
    flush();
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
      if (used + b.byteLength > blockSize) flush();
      if (b.byteLength >= blockSize) enqueue(b);
      else {
        block.set(b, used);
        used += b.byteLength;
      }
    },
    async drain(limit = 0) {
      if (used + queued > limit) flush();
      while (queued > limit && !failure) await chain;
      if (failure) throw storageError(failure);
    },
    async finish() {
      await settle();
      try {
        await out.close();
        return await handle.getFile();
      } catch (error) {
        throw storageError(error);
      }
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
    if (!keep.has(name) && navigator.locks)
      await withExportLocks(name, async () => {
        await folder.removeEntry(name);
        removed.push(name);
      }).catch(() => undefined);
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
