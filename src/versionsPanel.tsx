import { useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import type { Edit, Project, Version } from "./contracts.ts";
import { duration, fmt } from "./model.ts";
import { errorText, Icon, Notice } from "./ui.tsx";
import { nameLimit, nameVersion, versionLimit } from "./versions.ts";

export function Versions({
  p,
  save,
  restore,
  status,
}: {
  p: Project;
  save: (versions: Version[]) => void;
  restore: (edit: Edit) => void;
  status: string;
}) {
  const [name, setName] = useState(""),
    [previous, rename] = useState<Version>(),
    [error, warn] = useState("");
  const versions = p.versions ?? [];
  function start(version?: Version) {
    rename(version);
    setName(version?.name ?? "");
    warn("");
  }
  return (
    <section className="stack tight" aria-label="Named versions">
      <div className="between">
        <h3>Named versions</h3>
        <small role="status">{status}</small>
      </div>
      <small>
        Save this cut, including captions, chapters and audio settings. Notes
        and source files are shared across versions. Restore creates an undo
        step.
      </small>
      <form
        className="row wrap"
        onSubmit={(e) => {
          e.preventDefault();
          try {
            save(nameVersion(p, name, previous));
            start();
          } catch (err) {
            warn(errorText(err));
          }
        }}
      >
        <input
          className="grow"
          aria-label="Version name"
          placeholder="Version name"
          maxLength={nameLimit}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="primary" disabled={!name.trim()}>
          {previous ? "Save name" : "Save version"}
        </button>
        {previous && (
          <button type="button" onClick={() => start()}>
            Cancel
          </button>
        )}
      </form>
      <Notice error={error} />
      {versions.map((v) => (
        <div className="row wrap versionRow" key={v.name}>
          <div className="stack grow">
            <strong>{v.name}</strong>
            <small>
              {fmt(duration(v.edit.clips), true)} ·{" "}
              {new Date(v.created).toLocaleString()}
            </small>
          </div>
          <button
            aria-label={"Restore " + v.name}
            onClick={() => {
              if (
                confirm(
                  "Restore “" +
                    v.name +
                    "”? Review masks and captions before sharing.",
                )
              )
                restore(structuredClone(v.edit));
            }}
          >
            Restore
          </button>
          <Icon label={"Rename " + v.name} onClick={() => start(v)}>
            <Pencil />
          </Icon>
          <Icon
            label={"Delete " + v.name}
            onClick={() => {
              if (confirm("Permanently delete version “" + v.name + "”?")) {
                save(versions.filter((row) => row !== v));
                if (previous === v) start();
              }
            }}
          >
            <Trash2 />
          </Icon>
        </div>
      ))}
      <small>
        {versions.length} of {versionLimit} versions
      </small>
    </section>
  );
}
