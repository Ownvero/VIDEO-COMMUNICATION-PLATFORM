import type { Chapter } from "./contracts.ts";
import { fmt } from "./model.ts";
function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
const plain = (s: string) =>
  s
    .replaceAll(/([\\`*_[\]{}()#+.!<>|~&-])/g, "\\$1")
    .replace(/\s+/g, " ")
    .trim();
export function guideMarkdown(title: string, chapters: Chapter[]) {
  return (
    "# " +
    plain(title) +
    "\n\n" +
    chapters
      .map(
        (c, i) =>
          "## " +
          (i + 1) +
          ". " +
          plain(c.title) +
          "\n\n" +
          fmt(c.time, true) +
          "\n\n" +
          plain(c.detail || ""),
      )
      .join("\n\n") +
    "\n"
  );
}
// Standalone, script-free document. Accept only known canvas JPEG URIs.
// Deliberately exclude raw files, notes, transcripts and private URLs.
export function guideHtml(
  title: string,
  chapters: Chapter[],
  pictures: string[],
) {
  const name = escape(title);
  const nav = chapters
    .map(
      (c, i) =>
        '<a href="#step-' +
        i +
        '"><b>' +
        String(i + 1).padStart(2, "0") +
        "</b>" +
        escape(c.title) +
        "</a>",
    )
    .join("");
  const sections = chapters
    .map((c, i) => {
      const image = c.omitImage ? "" : pictures[i];
      const pin = c.pin
        ? ". Pin " +
          Math.round(c.pin.x * 100) +
          "% from the left and " +
          Math.round(c.pin.y * 100) +
          "% from the top."
        : "";
      if (image && !/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(image))
        throw Error("Unexpected image format");
      return (
        '<section id="step-' +
        i +
        '"><label><input type="checkbox"> Step ' +
        (i + 1) +
        " of " +
        chapters.length +
        "<time>" +
        fmt(c.time, true) +
        "</time></label><h2>" +
        escape(c.title) +
        "</h2>" +
        (c.detail ? "<p>" + escape(c.detail) + "</p>" : "") +
        (image
          ? '<img alt="Step ' +
            (i + 1) +
            " at " +
            fmt(c.time, true) +
            pin +
            '" src="' +
            image +
            '">'
          : "") +
        "</section>"
      );
    })
    .join("");
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; img-src data:; base-uri &apos;none&apos;; form-action &apos;none&apos;"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' +
    name +
    "</title><style>" +
    printStyle +
    '</style></head><body><main id="top"><header><strong><i>▶</i> Ownvero</strong> <span>STEP-BY-STEP GUIDE</span></header><h1>' +
    name +
    "</h1><nav>" +
    nav +
    "</nav>" +
    sections +
    '<footer><a href="#top">Back to contents ↑</a>Made with Ownvero</footer></main></body></html>'
  );
}
const printStyle = `
*{box-sizing:border-box}body{margin:0;background:#f6f6f8;color:#202027;font:16px/1.6 system-ui,sans-serif;overflow-wrap:anywhere}main{max-width:900px;margin:auto;padding:42px 5vw 65px}header,label,footer{display:flex;align-items:center;gap:13px}header{justify-content:space-between}header strong{font-size:19px;letter-spacing:-.05em}i{font-size:13px;color:white;background:#fc5942;display:inline-grid;place-items:center;width:28px;height:28px;font-style:normal;border-radius:9px;margin-right:4px}header span,label,footer{font-size:12px;color:#535362;letter-spacing:.06em;font-weight:600}h1,h2{letter-spacing:-.043em;line-height:1.18}h1{margin:52px 0 26px;font-size:clamp(36px,5vw,58px)}h2{margin:14px 0 10px;font-size:clamp(24px,3vw,34px)}nav{padding-bottom:25px}nav a{display:flex;gap:16px;border-bottom:1px solid #dddde4;padding:10px 0}a{color:inherit;text-decoration:none}a:hover{text-decoration:underline}nav b{color:#af3322;font:600 14px/1.8 monospace}section{scroll-margin:20px;border:1px solid #e0e0e7;margin:24px 0;padding:clamp(16px,3vw,32px);background:white;border-radius:18px;break-inside:avoid}section:has(:checked) label{color:#146044}label{cursor:pointer;text-transform:uppercase}input{width:20px;height:20px;margin:0;accent-color:#147b60}time{margin-left:auto;font-variant-numeric:tabular-nums}p{white-space:pre-wrap;color:#43434f;margin:14px 0 4px}img{display:block;width:100%;max-height:74vh;object-fit:contain;background:#18181d;border-radius:10px;margin-top:22px}footer{margin-top:42px;justify-content:space-between}@media print{body{background:white}main{padding:0}img{max-height:55vh}section{border:0;padding:14px 0}nav,footer{display:none}}
`;
