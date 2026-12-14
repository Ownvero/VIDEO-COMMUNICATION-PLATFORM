// Still-image sequences and export bundles, written as stored ZIP archives.
//
// Stills are painted with the same path as frame-accurate movies, so masks,
// zoom, framing and track offsets match the movie. Images stream into a
// disk-backed file one at a time; only the archive directory stays in memory.
// The finished archive is read back and its first and last images decoded
// before it is offered.
import type { Project } from "./contracts.ts";
import { chapterStill } from "./chapterTime.ts";
import { duration, locate, maskDraft, subtitles } from "./model.ts";
import { checkSpace, openPainter, outputSize } from "./exporter.ts";
import { openSink } from "./sink.ts";
import { crcOf, readZip, zip, ZipWriter } from "./zip.ts";

export type StillFormat = "png" | "jpeg";
export type StillOptions = {
  every: number; // seconds between images; 0 takes one image per chapter
  format: StillFormat;
  height: number; // 0 keeps the source height
};
export const maxStills = 10000;

const clock = (t: number) => {
  const ms = Math.round(t * 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  return (
    two(Math.floor(ms / 3600000)) +
    "-" +
    two(Math.floor(ms / 60000) % 60) +
    "-" +
    two(Math.floor(ms / 1000) % 60) +
    "." +
    String(ms % 1000).padStart(3, "0")
  );
};

export function stillTimes(p: Project, every: number) {
  const total = duration(p.edit.clips);
  if (!Number.isFinite(total) || total <= 0) return [];
  const last = Math.max(0, total - 0.001);
  if (every > 0) {
    const count = Math.min(maxStills + 1, Math.floor(last / every) + 1);
    return Array.from({ length: count }, (_, i) => ({
      t: Math.min(i * every, last),
      label: "",
    }));
  }
  const list = [...(p.edit.chapters ?? [])].sort((a, b) => a.time - b.time);
  return list
    .map((c, i) => ({
      t: Math.min(chapterStill(list, i, total), last),
      label: c.title,
    }))
    .filter((s, i) => {
      if (s.t < 0 || list[i].time >= total || list[i].omitImage) return false;
      const id = locate(p.edit.clips, s.t).clip.source;
      return p.sources.some((source) => source.id === id && source.width);
    });
}

export function stillName(
  title: string,
  index: number,
  count: number,
  s: { t: number; label: string },
  format: StillFormat,
) {
  const n = String(index + 1).padStart(Math.max(3, String(count).length), "0");
  return (
    n +
    " " +
    (s.label ? s.label.slice(0, 80) : title.slice(0, 60) + " " + clock(s.t)) +
    (format === "png" ? ".png" : ".jpg")
  );
}

export type StillReport = {
  images: number;
  width: number;
  height: number;
  bytes: number;
  elapsed: number;
  format: StillFormat;
  disk: boolean;
  checks: string[];
};

export async function exportStills(
  p: Project,
  options: StillOptions,
  run: { signal: AbortSignal; progress: (done: number) => void },
): Promise<{ blob: Blob; report: StillReport }> {
  const started = performance.now();
  const { signal, progress } = run;
  const times = stillTimes(p, options.every);
  if (!times.length)
    throw Error(
      options.every
        ? "The timeline is empty."
        : "No chapter pictures are available. Check the guide or choose an interval.",
    );
  if (times.length > maxStills)
    throw Error(
      "Choose a longer interval to stay within the " +
        maxStills +
        " image limit.",
    );
  const [width, height] = outputSize(p, options.height);
  const perImage = width * height * (options.format === "png" ? 1.5 : 0.25);
  // Local header + directory record + two portable names per entry.
  const overhead = 640 * times.length + 128;
  await checkSpace(perImage * times.length + overhead);
  signal.throwIfAborted();
  const sink = await openSink("stills-" + crypto.randomUUID());
  let painter: Awaited<ReturnType<typeof openPainter>> | undefined;
  const writer = new ZipWriter((part) =>
    part instanceof Blob
      ? part.arrayBuffer().then((b) => sink.write(new Uint8Array(b)))
      : sink.write(part),
  );
  const type = options.format === "png" ? "image/png" : "image/jpeg";
  const modified = new Date();
  try {
    signal.throwIfAborted();
    painter = await openPainter(p, width, height, signal);
    const { canvas } = painter;
    let checkedBytes = 0;
    for (let i = 0; i < times.length; i++) {
      signal.throwIfAborted();
      await painter.paint(times[i].t);
      const image = await new Promise<Blob | null>((done) =>
        canvas.toBlob(done, type, 0.9),
      );
      if (!image || !image.size || image.type !== type)
        throw Error("The browser could not encode an image.");
      signal.throwIfAborted();
      // Image complexity and storage in use by other tabs can vary during
      // long sequences. Recheck after encoding and before each batch of
      // writes. The common space check keeps a 256 MiB reserve.
      if (sink.disk && image.size > checkedBytes) {
        await sink.drain();
        checkedBytes = Math.max(
          image.size,
          Math.min(32 * 1024 ** 2, perImage * (times.length - i)),
        );
        await checkSpace(checkedBytes + overhead);
      }
      checkedBytes -= image.size;
      await writer.add(
        stillName(p.title, i, times.length, times[i], options.format),
        image,
        { modified, signal },
      );
      if (sink.disk) await sink.drain(32 * 1024 ** 2);
      progress(((i + 1) / times.length) * 0.9);
    }
    signal.throwIfAborted();
    await writer.finish();
    const blob = new Blob([await sink.finish()], { type: "application/zip" });
    const checks = await verifyStills(
      blob,
      times.length,
      width,
      height,
      signal,
      (checked) => progress(0.9 + (0.1 * checked) / times.length),
    );
    signal.throwIfAborted();
    progress(1);
    return {
      blob,
      report: {
        images: times.length,
        width,
        height,
        bytes: blob.size,
        elapsed: (performance.now() - started) / 1000,
        format: options.format,
        disk: sink.disk,
        checks,
      },
    };
  } catch (e) {
    await sink.discard();
    throw e;
  } finally {
    painter?.close();
  }
}

// Read back every image checksum and decode the first and last images.
export async function verifyStills(
  blob: Blob,
  count: number,
  width: number,
  height: number,
  signal?: AbortSignal,
  verified?: (checked: number) => void,
) {
  const entries = await readZip(blob);
  if (entries.length !== count)
    throw Error(
      "The image archive lists " + entries.length + " of " + count + " images.",
    );
  const checks = ["Archive directory lists " + count + " images"];
  for (const [index, e] of entries.entries()) {
    signal?.throwIfAborted();
    const image = await e.open();
    if ((await crcOf(image, signal)) !== e.crc)
      throw Error("An exported image is damaged: " + e.name);
    verified?.(index + 1);
    if (index !== 0 && index !== entries.length - 1) continue;
    const bitmap = await createImageBitmap(image).catch(() => {
      throw Error("An exported image could not be decoded: " + e.name);
    });
    const ok = bitmap.width === width && bitmap.height === height;
    bitmap.close();
    if (!ok) throw Error("An exported image has the wrong size: " + e.name);
  }
  checks.push("All image checksums match");
  checks.push("First and last images decode at " + width + "×" + height);
  return checks;
}

// A finished movie with its captions and chapter list. Chapter guide text and
// pins are private and not included; only titles and times are.
export function bundleInfo({ cues, chapters }: Project["edit"]) {
  if (!cues.length && !chapters?.length) return;
  return {
    cues: cues.map(({ start, end, text }) => ({ start, end, text })),
    chapters: (chapters ?? []).map(({ time, title }) => ({ time, title })),
    sensitive:
      cues.some(({ text }) => maskDraft(text) !== text) ||
      !!chapters?.some(({ title }) => maskDraft(title) !== title),
  };
}

export type BundleInfo = NonNullable<ReturnType<typeof bundleInfo>>;

export function bundleFiles(movie: Blob, name: string, edit: BundleInfo) {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const files = [{ name, data: movie }];
  if (edit.cues.length) {
    files.push({
      name: stem + ".srt",
      data: new Blob([subtitles(edit.cues, true)], { type: "text/plain" }),
    });
    files.push({
      name: stem + ".vtt",
      data: new Blob([subtitles(edit.cues)], { type: "text/vtt" }),
    });
  }
  const chapters = [...(edit.chapters ?? [])].sort((a, b) => a.time - b.time);
  if (chapters.length)
    files.push({
      name: stem + " chapters.txt",
      data: new Blob(
        [
          chapters
            .map(
              (c) =>
                clock(c.time).replace(/-/g, ":") +
                " " +
                c.title.replace(/[\r\n]+/gu, " "),
            )
            .join("\n") + "\n",
        ],
        { type: "text/plain" },
      ),
    });
  return files;
}

export async function exportBundle(
  movie: Blob,
  name: string,
  edit: BundleInfo,
  run: { signal?: AbortSignal; progress?: (done: number) => void } = {},
) {
  const files = bundleFiles(movie, name, edit);
  const blob = await zip(files, run);
  const entries = await readZip(blob);
  if (
    entries.length !== files.length ||
    entries.some((entry, i) => entry.size !== files[i].data.size)
  )
    throw Error("The bundle could not be checked after writing.");
  // Entries retain the original immutable Blobs. Check each header before
  // download without reading the entire movie into memory a second time.
  for (const entry of entries) {
    run.signal?.throwIfAborted();
    await entry.open();
  }
  return blob;
}
