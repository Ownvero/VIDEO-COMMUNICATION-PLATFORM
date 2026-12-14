// Download names come from editable titles and locale-formatted dates.
// Remove controls, bidirectional overrides and other invisible format
// characters (which can disguise an extension), fold Unicode spaces such as
// the U+202F that ICU writes before AM/PM, and keep letters from every script.
// The classes are built from strings: Node's type stripper emits U+2028
// literally inside a regular expression literal, where it ends the line.
const invisible = new RegExp(
  "[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff]",
  "g",
);
const spaces = new RegExp(
  "[\\s\\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000]+",
  "g",
);
export function safeFileName(name: string) {
  const clean = name
    .normalize("NFC")
    .replace(invisible, "")
    .replace(spaces, " ")
    .replace(/[\\/:*?"<>|]/g, "-")
    .trim();
  const dot = clean.lastIndexOf(".");
  const stem = (dot > 0 ? clean.slice(0, dot) : dot ? clean : "").replace(
    /^[\s.]+|[\s.]+$/g,
    "",
  );
  const extension = dot >= 0 ? clean.slice(dot + 1).trim() : "";
  return (stem || "Ownvero export") + (extension ? "." + extension : "");
}
