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
const result = await build({
  metafile: true,
  entryPoints: ["src/app.tsx"],
  bundle: true,
  outfile: "dist/app.js",
  target: "es2022",
  format: "esm",
  minify: true,
  jsx: "automatic",
  legalComments: "inline",
  external: ["/ribbon.svg"],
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
// A single original contour drawing scaled by the recorder panel.
const paths = Array.from({ length: 110 }, (_, i) => {
  const t = i / 109;
  const d =
    "M -20 " +
    (250 - 100 * t) +
    " C 185 " +
    (395 - 530 * t) +
    " 290 " +
    (-270 + 580 * t) +
    " 450 " +
    (142 - 100 * t) +
    " S 675 " +
    (240 - 440 * t) +
    " 820 " +
    (-40 + 305 * t);
  return (
    '<path d="' +
    d +
    '" opacity="' +
    (0.3 + 0.7 * Math.sin(Math.PI * t)) +
    '"/>'
  );
});
await writeFile(
  "dist/ribbon.svg",
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 740 260" preserveAspectRatio="none"><defs><linearGradient id="r"><stop stop-color="#75243b" stop-opacity="0"/><stop offset=".26" stop-color="#bf3e35"/><stop offset=".53" stop-color="#ff8768"/><stop offset=".69" stop-color="#ffd096"/><stop offset=".82" stop-color="#ff6652"/><stop offset="1" stop-color="#97244a"/></linearGradient></defs><g fill="none" stroke="url(#r)" stroke-width="1.25">' +
    paths.join("") +
    "</g></svg>",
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
