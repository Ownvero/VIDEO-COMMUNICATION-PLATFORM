import type { Project } from "./contracts.ts";
import { duration, locate } from "./model.ts";
import { dimensions, draw } from "./render.ts";
import { media } from "./store.ts";

// The signed WKWebView receives sequential, acknowledged messages. Neither
// side accepts a pathname. Source bytes come from the current project, even
// when the file in the original recordings folder has since changed.
type Bridge = {
  postMessage(command: Record<string, string | number>): Promise<string>;
};
type Studio = Window & { webkit?: { messageHandlers?: { movie?: Bridge } } };
const chunkSize = 1024 * 1024;
const fps = 24;
function base64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(new Error("Unable to read a local media file."));
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.readAsDataURL(blob);
  });
}

export async function nativeExport(
  p: Project,
  signal: AbortSignal,
  progress: (value: number) => void,
): Promise<Blob> {
  signal.throwIfAborted();
  const total = duration(p.edit.clips);
  if (!Number.isFinite(total) || total <= 0 || total > 300)
    throw Error("Trim the movie to five minutes or less.");
  const bridge = (window as Studio).webkit?.messageHandlers?.movie;
  if (!bridge) throw Error("Update Ownvero for Mac to render this MP4.");
  const job = crypto.randomUUID();
  const send = async (
    op: string,
    args: Record<string, string | number> = {},
  ) => {
    signal.throwIfAborted();
    const result = await bridge.postMessage({ op, job, ...args });
    signal.throwIfAborted();
    return result;
  };
  const inputs = p.sources.filter((s) =>
    p.edit.clips.some((c) => c.source === s.id),
  );
  const clips = p.edit.clips.map((c) => ({
    source: inputs.findIndex((s) => s.id === c.source),
    start: c.start,
    end: c.end,
  }));
  const amount = inputs.reduce((n, s) => n + s.bytes, 0);
  if (inputs.length > 24 || p.edit.clips.length > 500 || amount > 1024 ** 3)
    throw Error(
      "Local MP4 export supports 24 source files, 500 clips and 1 GB of source media. For larger projects open the editable project in Chrome or Edge.",
    );
  if (
    inputs.some(
      (s) =>
        s.tracks ||
        !/^(video\/(mp4|quicktime|x-m4v)|audio\/(wav|x-wav|mpeg|mp4|x-m4a))\b/i.test(
          s.mime,
        ),
    )
  )
    throw Error(
      "Use MP4 or MOV video and MP3, M4A or WAV audio. For WebM or separate camera tracks, export the editable project and open it in Chrome or Edge.",
    );
  const [w, h] = dimensions(p.sources[0], p.edit, 1920);
  const ratio = Math.min(1, 1920 / Math.max(w, h), 1080 / Math.min(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = 2 * Math.round((w * ratio) / 2);
  canvas.height = 2 * Math.round((h * ratio) / 2);
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw Error("Cannot allocate the movie canvas.");
  const frames = Math.ceil(total * fps - 1e-8);
  const plan = {
    width: canvas.width,
    height: canvas.height,
    frames,
    clips,
    inputs: inputs.map((s) => ({
      bytes: s.bytes,
      mime: s.mime.split(";")[0].toLowerCase(),
      video: !!s.width,
    })),
    gain: p.edit.layout.gain,
    fade: p.edit.layout.fade ?? 0,
  };
  const cancel = () =>
    void bridge.postMessage({ op: "cancel", job }).catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    progress(0);
    await send("open", { payload: JSON.stringify(plan) });
    let uploaded = 0;
    for (const [index, source] of inputs.entries()) {
      const original = await media(source);
      if (original.size !== source.bytes)
        throw Error("Source media is incomplete. Reimport the recording.");
      for (let offset = 0; offset < original.size; offset += chunkSize) {
        const bytes = original.slice(offset, offset + chunkSize);
        await send("upload", { index, offset, payload: await base64(bytes) });
        uploaded += bytes.size;
        progress((0.08 * uploaded) / amount);
      }
    }
    await send("prepare");
    // Native media time is authoritative. We do not depend on playback speed,
    // visible tabs, browser seek events, or a live recording of the canvas.
    const image = new Image();
    for (let index = 0; index < frames; index++) {
      const t = index / fps;
      const { index: clip, at } = locate(p.edit.clips, t);
      const data = await send("decode", { index, clip, at });
      if (data) {
        image.src = "data:image/jpeg;base64," + data;
        await image.decode();
        if (!image.naturalWidth || !image.naturalHeight)
          throw Error("Cannot decode an export frame.");
      }
      draw(
        ctx,
        Object.assign(image, {
          videoWidth: data ? image.naturalWidth : 0,
          videoHeight: data ? image.naturalHeight : 0,
          readyState: 4,
        }),
        p.edit,
        t,
      );
      const png = canvas.toDataURL("image/png");
      if (!png.startsWith("data:image/png;base64,"))
        throw Error("Cannot render this movie frame.");
      await send("append", { index, payload: png.slice(22) });
      progress(0.08 + (0.81 * (index + 1)) / frames);
    }
    const size = Number(await send("finish"));
    if (!Number.isSafeInteger(size) || size < 32 || size > 1024 ** 3)
      throw Error("Invalid MP4 output size.");
    const parts: Blob[] = [];
    for (let offset = 0; offset < size; offset += chunkSize) {
      const data = atob(await send("read", { offset }));
      if (data.length !== Math.min(chunkSize, size - offset))
        throw Error("MP4 transfer interrupted.");
      const bytes = new Uint8Array(data.length);
      for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
      parts.push(new Blob([bytes]));
      progress(0.9 + (0.1 * (offset + bytes.length)) / size);
    }
    return new Blob(parts, { type: "video/mp4" });
  } catch (e) {
    signal.throwIfAborted();
    throw e instanceof Error ? e : new Error(String(e));
  } finally {
    signal.removeEventListener("abort", cancel);
    await bridge.postMessage({ op: "release", job }).catch(() => {});
    canvas.width = canvas.height = 1;
  }
}
