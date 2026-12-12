// Reuse the same Studio and its offline-only feature boundary as the MV3 build.
import { build } from "esbuild";
import { readFile, writeFile, copyFile, mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
const folder = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(folder, "../../..");
const dest = resolve(process.argv[2] || ".build/Studio");
await mkdir(dest, { recursive: true });
const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: ["native/macos/Studio/editor.tsx"],
  outfile: join(dest, "editor.js"),
  jsx: "automatic",
  bundle: true,
  minify: true,
  format: "iife",
  target: "safari18",
  legalComments: "inline",
  metafile: true,
  external: ["/lens.webp"],
  plugins: [
    {
      name: "native-local-mode",
      setup(builder) {
        // WebKit MediaRecorder padded and dropped leading frames in split
        // timeline tests. Allow direct, unmodified MP4 exports only.
        builder.onLoad({ filter: /\/src\/studio\.tsx$/ }, async ({ path }) => {
          const source = await readFile(path, "utf8");
          const formats =
            /if \(mimeFor\(\)\.includes\("webm"\)\) formats\.push\("WebM"\);\s*if \(mimeFor\(false, true\)\) formats\.push\("MP4"\);/;
          const message =
            /Save on this device\. Edited video renders in real time\. Keep\s+Studio visible\./;
          if (!formats.test(source) || !message.test(source))
            throw Error("Review macOS Studio export capabilities.");
          const contents = source
            .replace(
              formats,
              'if(original(p) && p.sources[0].mime.startsWith("video/mp4")) formats.push("MP4");',
            )
            .replace(
              message,
              "For an edited movie, save an editable project and import the .ownvero file in Ownvero Studio in Chrome or Edge. Unedited MP4s can be saved directly.",
            );
          return { contents, loader: "tsx" };
        });

        builder.onLoad({ filter: /\/src\/store\.ts$/ }, async ({ path }) => {
          const source = await readFile(path, "utf8");
          const contents = source.replace(
            "export async function seek(",
            "async function seekToPosition(",
          );
          if (contents === source) throw Error("Review WebKit frame priming.");
          return {
            contents:
              contents +
              "\n" +
              (await readFile(join(folder, "seek.ts"), "utf8")) +
              "\nexport const seek = webkitSeek(seekToPosition);",
            loader: "ts",
          };
        });
        builder.onLoad({ filter: /\/src\/ui\.tsx$/ }, async ({ path }) => {
          const source = await readFile(path, "utf8");
          const contents = source.replace(
            /export const extension\s*=\s*location\.protocol\s*===\s*["']chrome-extension:["'];?/,
            "export const extension = true;",
          );
          if (contents === source)
            throw Error(
              "Check offline-only UI configuration before packaging.",
            );
          return { contents, loader: "tsx" };
        });
      },
    },
  ],
});
const allowed = new Set(["react", "react-dom", "scheduler", "lucide-react"]);
const packages = new Set(
  Object.keys(metafile.inputs)
    .filter((f) => f.startsWith("node_modules/"))
    .map((f) => f.split("/")[1]),
);
const notices = [];
for (const name of [...packages].sort()) {
  if (!allowed.has(name))
    throw Error("Review dependency before bundling " + name);
  const base = join(root, "node_modules", name);
  const info = JSON.parse(await readFile(join(base, "package.json"), "utf8"));
  notices.push(
    name +
      " " +
      info.version +
      "\n" +
      (await readFile(join(base, "LICENSE"), "utf8")),
  );
}
await writeFile(join(dest, "NOTICES.txt"), notices.join("\n\n"));
await copyFile(join(folder, "index.html"), join(dest, "index.html"));
await copyFile(join(root, "public/icon.svg"), join(dest, "icon.svg"));
