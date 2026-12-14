import type { Mix, Source } from "./contracts.ts";
import { roles, maximumDelay, maximumSourceDelay } from "./trackTime.ts";
import { defaultMix } from "./model.ts";

function Offset({
  label,
  value,
  limit,
  inherit,
  apply,
}: {
  label: string;
  value?: number;
  limit: number;
  inherit?: number;
  apply: (value?: number) => void;
}) {
  return (
    <label>
      {label} (ms)
      <input
        type="number"
        min={-limit}
        max={limit}
        step={1}
        key={value ?? "inherit"}
        defaultValue={value ?? ""}
        placeholder={inherit === undefined ? undefined : "Default " + inherit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        onBlur={(e) => {
          const input = e.currentTarget;
          const next =
            input.value === "" && inherit !== undefined
              ? undefined
              : Math.max(-limit, Math.min(limit, Math.round(+input.value)));
          input.value = String(next ?? "");
          if (next !== value) apply(next);
        }}
      />
    </label>
  );
}

export function TrackTiming({
  sources,
  mix = defaultMix,
  apply,
}: {
  sources: Source[];
  mix?: Mix;
  apply: (mix: Mix) => void;
}) {
  const labels = {
    mic: "Microphone",
    system: "Shared audio",
    camera: "Camera",
  };
  const linked = new Map<string, keyof typeof labels>();
  for (const s of sources)
    for (const role of roles) {
      const id = s.tracks?.[role];
      if (id) linked.set(id, role);
    }
  const tracks = sources.filter((s) => linked.has(s.id));
  const custom = mix.sourceOffsets;
  return (
    <details>
      <summary>Track timing</summary>
      <div className="stack tight">
        <small>
          Positive values delay a track. Negative values bring it forward.
          Review every cut after adjusting sync.
        </small>
        {roles.map(
          (role) =>
            sources.some((s) => s.tracks?.[role]) && (
              <Offset
                key={role}
                label={labels[role] + " offset"}
                value={mix.offsets?.[role] ?? 0}
                limit={maximumDelay}
                apply={(value) =>
                  apply({ ...mix, offsets: { ...mix.offsets, [role]: value } })
                }
              />
            ),
        )}
        <small>Enter up to ±{maximumDelay} ms. Press Enter to apply.</small>
        <details>
          <summary>
            Individual files
            {custom ? " (" + Object.keys(custom).length + " adjusted)" : ""}
          </summary>
          <div className="stack tight">
            <small>
              Override the defaults above by up to ±{maximumSourceDelay} ms per
              file. Clear a value to follow the default.
            </small>
            {tracks.map(({ id, name }, i) => {
              const role = linked.get(id)!;
              return (
                <Offset
                  key={id}
                  label={labels[role] + " " + (i + 1) + " · " + name}
                  value={
                    custom && Object.hasOwn(custom, id) ? custom[id] : undefined
                  }
                  inherit={mix.offsets?.[role] ?? 0}
                  limit={maximumSourceDelay}
                  apply={(value) => {
                    const sourceOffsets = { ...custom };
                    if (value === undefined) delete sourceOffsets[id];
                    else sourceOffsets[id] = value;
                    apply({
                      ...mix,
                      sourceOffsets: Object.keys(sourceOffsets).length
                        ? sourceOffsets
                        : undefined,
                    });
                  }}
                />
              );
            })}
          </div>
        </details>
      </div>
    </details>
  );
}
