// Still-image sequences and export bundles, written as stored ZIP archives.
//
// Stills are painted with the same path as frame-accurate movies, so masks,
// zoom, framing and track offsets match the movie. Images stream into a
// disk-backed file one at a time; only the archive directory stays in memory.
// The finished archive is read back and its first and last images decoded
// before it is offered.
import type { Chapter, Project } from "./contracts.ts";
import { duration, subtitles } from "./model.ts";
import { checkSpace, openPainter, outputSize } from "./exporter.ts";
import { openSink } from "./sink.ts";
import { readZip, zip, ZipWriter } from "./zip.ts";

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

// Picture time for a chapter, as the guide chooses it.
export function chapterStill(list: Chapter[], i: number, total: number) {
  const c = list[i];
  const span = (list[i + 1]?.time ?? total) - c.time;
  return (
    c.time +
    Math.min(Math.max(0, span - 0.015), c.still ?? Math.min(span * 0.35, 0.7))
  );
}

export function stillTimes(p: Project, every: number) {
  const total = duration(p.edit.clips);
  const last = Math.max(0, total - 0.001);
  if (every > 0) {
    const count = Math.floor(last / every) + 1;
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
    .filter((s) => s.t >= 0);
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
        : "This project has no chapters. Add chapter marks or choose an interval.",
    );
  if (times.length > maxStills)
    throw Error(
      "That interval makes " +
        times.length +
        " images. Choose a longer interval; the limit is " +
        maxStills +
        ".",
    );
  const [width, height] = outputSize(p, options.height);
  const perImage = width * height * (options.format === "png" ? 1.5 : 0.25);
  await checkSpace(perImage * times.length);
  const sink = await openSink("stills-" + crypto.randomUUID());
  const painter = await openPainter(p, width, height, signal);
  const writer = new ZipWriter((part) =>
    part instanceof Blob
      ? part.arrayBuffer().then((b) => sink.write(new Uint8Array(b)))
      : sink.write(part),
  );
  const type = options.format === "png" ? "image/png" : "image/jpeg";
  const modified = new Date();
  try {
    for (let i = 0; i < times.length; i++) {
      signal.throwIfAborted();
      await painter.paint(times[i].t);
      const image = await new Promise<Blob | null>((done) =>
        painter.canvas.toBlob(done, type, 0.9),
      );
      if (!image) throw Error("The browser could not encode an image.");
      await writer.add(
        stillName(p.title, i, times.length, times[i], options.format),
        image,
        { modified, signal },
      );
      if (sink.disk) await sink.drain(32 * 1024 ** 2);
      progress(((i + 1) / times.length) * 0.97);
    }
    await writer.finish();
    const blob = new Blob([await sink.finish()], { type: "application/zip" });
    const checks = await verifyStills(
      blob,
      times.length,
      width,
      height,
      signal,
    );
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
    painter.close();
  }
}

// Reads the archive directory and decodes the first and last images.
export async function verifyStills(
  blob: Blob,
  count: number,
  width: number,
  height: number,
  signal?: AbortSignal,
) {
  const entries = await readZip(blob);
  if (entries.length !== count)
    throw Error(
      "The image archive lists " + entries.length + " of " + count + " images.",
    );
  const checks = ["Archive directory lists " + count + " images"];
  for (const e of new Set([entries[0], entries[entries.length - 1]])) {
    signal?.throwIfAborted();
    const bitmap = await createImageBitmap(await e.open()).catch(() => {
      throw Error("An exported image could not be decoded: " + e.name);
    });
    const ok = bitmap.width === width && bitmap.height === height;
    bitmap.close();
    if (!ok) throw Error("An exported image has the wrong size: " + e.name);
  }
  checks.push("First and last images decode at " + width + "×" + height);
  return checks;
}

// A finished movie with its captions and chapter list. Chapter guide text and
// pins are private and not included; only titles and times are.
export function bundleFiles(movie: Blob, name: string, edit: Project["edit"]) {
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
            .map((c) => clock(c.time).replace(/-/g, ":") + " " + c.title)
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
  edit: Project["edit"],
  run: { signal?: AbortSignal; progress?: (done: number) => void } = {},
) {
  const files = bundleFiles(movie, name, edit);
  const blob = await zip(files, run);
  const entries = await readZip(blob);
  if (entries.length !== files.length || entries[0].size !== movie.size)
    throw Error("The bundle could not be checked after writing.");
  return blob;
}
