import { build } from "esbuild";
import {
  cp,
  rm,
  readFile,
  writeFile,
  readdir,
  appendFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
await rm("dist", { recursive: true, force: true });
await cp("public", "dist", { recursive: true });
await build({
  entryPoints: ["src/audioWorklet.ts"],
  bundle: true,
  outfile: "dist/audio-worklet.js",
  target: "es2022",
  format: "esm",
  minify: true,
});
const result = await build({
  metafile: true,
  define: { __OWNVERO_MAC__: "false" },
  entryPoints: ["src/app.tsx"],
  bundle: true,
  outfile: "dist/app.js",
  target: "es2022",
  format: "esm",
  minify: true,
  jsx: "automatic",
  legalComments: "inline",
  external: ["/lens.webp"],
});
// Preserve complete runtime notices in every JS distribution, including
// static hosting, offline cache, Docker and the Chromium extension.
const reviewed = new Map([
  ["react", "LICENSE"],
  ["react-dom", "LICENSE"],
  ["scheduler", "LICENSE"],
  ["lucide-react", "LICENSE"],
]);
const packages = new Set(
  Object.keys(result.metafile.outputs["dist/app.js"].inputs)
    .filter((path) => path.startsWith("node_modules/"))
    .map((path) => path.split("/")[1]),
);
const notices = [];
for (const name of [...packages].sort()) {
  const license = reviewed.get(name);
  if (!license)
    throw Error("Review the runtime licence before bundling " + name);
  const info = JSON.parse(
    await readFile("node_modules/" + name + "/package.json", "utf8"),
  );
  const terms = await readFile("node_modules/" + name + "/" + license, "utf8");
  notices.push(name + " " + info.version + "\n" + terms.trim());
}
const notice = notices.join("\n\n");
if (!notice || notice.includes("*/"))
  throw Error("Check the bundled licence text.");
await appendFile(
  "dist/app.js",
  "\n/*! Ownvero third-party notices\n" + notice + "\n*/\n",
);
const hash = createHash("sha256");
for (const file of (await readdir("dist")).sort())
  hash.update(await readFile("dist/" + file));
await writeFile(
  "dist/sw.js",
  (await readFile("public/sw.js", "utf8")).replace(
    "__REVISION__",
    hash.digest("hex").slice(0, 16),
  ),
);
