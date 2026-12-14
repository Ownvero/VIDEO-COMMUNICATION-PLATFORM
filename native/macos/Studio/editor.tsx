import "../../../src/styles.css";
import "../../../src/workspace.css";
import { createRoot } from "react-dom/client";
import { Studio } from "../../../src/studio.tsx";
import {
  append,
  discard,
  get,
  inspect,
  media,
  type Pending,
  save,
} from "../../../src/store.ts";
import { project } from "../../../src/model.ts";
import type { Project, Source } from "../../../src/contracts.ts";

const progress = document.getElementById("progress") as HTMLProgressElement;
const status = document.getElementById("status")!;
async function openTake() {
  const record: {
    id: string;
    title: string;
    bytes: number;
    chunkSize: number;
  } = await (await fetch("/take", { cache: "no-store" })).json();
  const key = "mac-" + record.id;
  const prior = await get<Project>("projects", key);
  if (prior) return prior;
  const source: Source = {
    id: key,
    name: record.title,
    mime: "video/mp4",
    duration: 0,
    width: 0,
    height: 0,
    bytes: 0,
    chunks: 0,
  };
  // Clear an incomplete first import of this movie only. Originals are read-only.
  const pending = await get<Pending>("pending", key);
  if (pending) await discard(pending.source);
  try {
    progress.max = record.bytes;
    while (source.bytes < record.bytes) {
      status.textContent =
        "Making an editable copy on this Mac. Your original stays in the library.";
      const chunk = await (
        await fetch("/media/" + source.chunks, { cache: "no-store" })
      ).blob();
      if (
        chunk.size !== Math.min(record.chunkSize, record.bytes - source.bytes)
      )
        throw Error("The movie changed during import.");
      await append(source, chunk);
      progress.value = source.bytes;
    }
    status.textContent = "Checking video and audio…";
    await inspect(await media(source), source);
    const p = { ...project(source), id: key };
    await save(p);
    return p;
  } catch (e) {
    await discard(source).catch(() => {});
    throw e;
  }
}
document.documentElement.dataset.theme =
  localStorage.getItem("theme") ??
  (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
openTake()
  .then((p) => {
    createRoot(document.getElementById("root")!).render(
      <Studio initial={p} back={() => location.assign("/close")} />,
    );
  })
  .catch((error) => {
    progress.remove();
    document.querySelector("#boot h1")!.textContent =
      "Couldn’t open this recording";
    status.textContent =
      (error?.message || "Check available disk space.") +
      " The original remains in your library.";
  });
