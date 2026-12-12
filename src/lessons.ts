import { importSource, save, discard } from "./store.ts";
import { project, split } from "./model.ts";

export const lessons = [
  {
    title: "Trim and split clips",
    name: "Clean cuts",
    steps: [
      "Move the playhead to the beat.",
      "Press S to split the clip in two.",
      "Drag an edge to trim. Undo to restore.",
    ],
  },
  {
    title: "Style your canvas",
    name: "In the frame",
    steps: [
      "Choose a canvas style in the inspector.",
      "Change the padding to frame the video.",
      "Try a square crop for a social post.",
    ],
  },
  {
    title: "Edit your captions",
    name: "Word by word",
    steps: [
      "Open Captions to see the transcript.",
      "Choose a timestamp to jump to that line.",
      "Edit the words and check the timing.",
    ],
  },
];
export async function practice(n: number) {
  const lesson = lessons[n];
  const response = await fetch("/lesson-" + n + ".webm");
  if (!response.ok)
    throw Error(
      "Could not load the built-in practice movie. Reload Studio and try again.",
    );
  const source = await importSource(
    new File([await response.blob()], lesson.name + ".webm", {
      type: "video/webm",
    }),
  );
  try {
    const p = project(source);
    p.lesson = n;
    p.notes =
      lesson.title +
      "\n\n" +
      lesson.steps.map((x, i) => i + 1 + ". " + x).join("\n") +
      "\n\nThis is your editable copy. You can start over from Practice projects.";
    p.edit.cues = lesson.steps.map((text, i) => ({
      text,
      start: (source.duration * i) / 3,
      end: (source.duration * (i + 1)) / 3,
    }));
    p.edit.layout.captions = true;
    if (n === 0) p.edit = split(p.edit, source.duration / 2);
    if (n === 1)
      Object.assign(p.edit.layout, {
        padding: 10,
        radius: 24,
        background: "#193f36",
      });
    await save(p);
    return p;
  } catch (e) {
    await discard(source);
    throw e;
  }
}
