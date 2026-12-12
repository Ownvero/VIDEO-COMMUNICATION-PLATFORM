// Bundle the shared editor with offline-only macOS capabilities.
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
  define: { __OWNVERO_MAC__: "true" },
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
