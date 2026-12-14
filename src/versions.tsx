import { useState } from "react";
import type { Edit, Project } from "./contracts.ts";
import {
  addVersion,
  duration,
  fmt,
  maxVersions,
  restorable,
} from "./model.ts";

// Named snapshots of the edit. Saving copies only the edit description, never
// media. Restoring is an ordinary edit change, so Undo returns to the edit
// that was open before.
export function Versions({
  p,
  change,
  update,
}: {
  p: Project;
  change: (e: Edit) => void;
  update: (changes: Partial<Project>) => void;
}) {
  const [name, rename] = useState("");
  const list = p.versions ?? [];
  const save = () => {
    update({ versions: addVersion(list, name || defaultName(list.length), p.edit) });
    rename("");
  };
  return (
    <div className="stack tight versions">
      <small>
        Save the timeline, canvas, captions and track timing under a name.
        Versions share this project's media and take almost no space.
      </small>
      <div className="row">
        <input
          aria-label="Version name"
          placeholder={defaultName(list.length)}
          value={name}
          maxLength={80}
          onChange={(e) => rename(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
          }}
        />
        <button onClick={save}>Save version</button>
      </div>
      {list.length >= maxVersions && (
        <small>
          Only the newest {maxVersions} versions are kept. Saving another
          removes the oldest.
        </small>
      )}
      {!list.length && <small>No saved versions yet.</small>}
      <ul className="versionList">
        {list
          .slice()
          .reverse()
          .map((v) => {
            const ok = restorable(v, p.sources);
            return (
              <li key={v.id}>
                <div>
                  <strong>{v.name}</strong>
                  <small>
                    {new Date(v.created).toLocaleString()} ·{" "}
                    {fmt(duration(v.edit.clips))} · {v.edit.clips.length}{" "}
                    {v.edit.clips.length === 1 ? "clip" : "clips"}
                  </small>
                </div>
                <div className="row">
                  <button
                    aria-label={"Restore " + v.name}
                    disabled={!ok}
                    title={
                      ok
                        ? "Undo returns to the current edit."
                        : "A clip in this version uses media that is no longer in the project."
                    }
                    onClick={() => change(structuredClone(v.edit))}
                  >
                    Restore
                  </button>
                  <button
                    className="text"
                    aria-label={"Delete " + v.name}
                    onClick={() => {
                      if (confirm('Delete the version "' + v.name + '"?'))
                        update({
                          versions: list.filter((x) => x.id !== v.id),
                        });
                    }}
                  >
                    Delete
                  </button>
                </div>
              </li>
            );
          })}
      </ul>
    </div>
  );
}

const defaultName = (n: number) => "Version " + (n + 1);
