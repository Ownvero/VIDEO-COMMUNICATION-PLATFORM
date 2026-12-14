// Copy an editable OVR1 project with one ripple cut, preserving every source.
import { FileSource } from "../server/files.mjs";
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { cut, duration } from "../src/model.ts";

export async function copyWithCut(input, output, start, end) {
  const source = await FileSource.open(input);
  const prefix = await source.read(0, Math.min(source.size, 8));
  if (prefix.length !== 8 || prefix.toString("utf8", 0, 4) !== "OVR1")
    throw Error("Expected an OVR1 project.");
  const length = prefix.readUInt32BE(4);
  if (length > 8e6) throw Error("Project manifest too large.");
  const project = JSON.parse((await source.read(8, length)).toString());
  const { clips, cues } = project.edit;
  if (
    project.version !== 1 ||
    !Array.isArray(project.sources) ||
    project.sources.some(
      (s) => !Number.isSafeInteger(s.bytes) || s.bytes < 1,
    ) ||
    project.sources.reduce((a, b) => a + b.bytes, 8 + length) !== source.size ||
    !Array.isArray(clips) ||
    !clips.length ||
    clips.length > 10000 ||
    clips.some(
      (c) =>
        !Number.isFinite(c.start) ||
        !Number.isFinite(c.end) ||
        c.start < 0 ||
        c.end <= c.start,
    ) ||
    !Array.isArray(cues) ||
    (clips.length + 2) * (clips.length + cues.length) > 2e7
  )
    throw Error("Invalid or overly complex project.");
  const before = duration(clips);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end > before ||
    end - start < 0.05 ||
    before - (end - start) < 0.05
  )
    throw Error(
      "Specify an interval of at least 50 ms and leave at least 50 ms.",
    );
  project.edit = cut(project.edit, start, end);
  const after = duration(project.edit.clips);
  if (Math.abs(before - after - (end - start)) > 1e-6)
    throw Error(
      "Cut too close to an existing clip boundary. Align to the boundary.",
    );
  const header = Buffer.from(JSON.stringify(project));
  if (header.length > 8e6 || project.edit.clips.length > 10000)
    throw Error("Resulting project exceeds Studio limits.");
  prefix.writeUInt32BE(header.length, 4);
  async function* edited() {
    yield prefix;
    yield header;
    yield* source.stream(8 + length);
  }
  const file = await open(output, "wx", 0o600);
  try {
    await pipeline(edited(), file.createWriteStream());
  } finally {
    await file.close();
  }
  return { before, after, clips: project.edit.clips.length };
}
