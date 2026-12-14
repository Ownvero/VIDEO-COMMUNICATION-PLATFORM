import { useEffect, useRef, useState } from "react";
import {
  loudnessMeter,
  normalise,
  type Effects,
  type Measurement,
} from "./audio.ts";
import type { Project } from "./contracts.ts";
import { mixer } from "./mixer.ts";
import { tick } from "./pcm.ts";
import { media } from "./store.ts";
import { errorText, Notice, Slider } from "./ui.tsx";

export function AudioProcessing({
  p,
  apply,
}: {
  p: Project;
  apply: (effects?: Effects) => void;
}) {
  const fx = p.edit.layout.effects ?? {};
  const [target, setTarget] = useState(-16);
  const [level, setLevel] = useState<Measurement>();
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState("");
  const scope = useRef<AbortController | null>(null);

  useEffect(() => {
    setLevel(undefined);
    setError("");
    setProgress(undefined);
    return () => scope.current?.abort();
  }, [p.edit, p.sources]);

  async function measure() {
    const scan = new AbortController();
    scope.current = scan;
    setLevel(undefined);
    setError("");
    setProgress(0);
    // Measure the edited mix with dynamics but without the old trim. Applying
    // the target repeatedly must never stack multiple normalisation gains.
    const layout = { ...p.edit.layout, effects: { ...fx, trimDb: 0 } };
    const rate = 48000;
    let mix;
    try {
      mix = mixer({ ...p, edit: { ...p.edit, layout } }, rate, media);
      const meter = loudnessMeter(rate);
      while (mix.position < mix.length) {
        scan.signal.throwIfAborted();
        meter.add(await mix.next(Math.min(rate, mix.length - mix.position)));
        scan.signal.throwIfAborted();
        setProgress(mix.position / mix.length);
        await tick();
      }
      scan.signal.throwIfAborted();
      const result = meter.result();
      if (!Number.isFinite(result.lufs))
        throw Error(
          "No measurable audio. Check the levels and include at least 0.4 seconds of sound.",
        );
      setLevel(result);
    } catch (e) {
      if (!scan.signal.aborted) setError(errorText(e));
    } finally {
      mix?.close();
      if (scope.current === scan) setProgress(undefined);
    }
  }
  const trim = level && normalise(level, target);
  function threshold(key: "gate" | "compressor", db?: number) {
    const next = { ...fx, [key]: db, trimDb: undefined };
    apply(next.gate || next.compressor ? next : undefined);
  }
  return (
    <details>
      <summary>Audio processing</summary>
      <div className="stack tight">
        <label className="check">
          <input
            type="checkbox"
            checked={fx.gate !== undefined}
            onChange={(e) =>
              threshold("gate", e.target.checked ? -45 : undefined)
            }
          />
          Noise gate
        </label>
        {fx.gate !== undefined && (
          <>
            <Slider
              name="Gate threshold"
              min={-70}
              max={-25}
              suffix=" dB"
              value={fx.gate}
              change={(v) => threshold("gate", v)}
            />
            <small>
              Reduces background sound between phrases by up to 24 dB.
            </small>
          </>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={fx.compressor !== undefined}
            onChange={(e) =>
              threshold("compressor", e.target.checked ? -18 : undefined)
            }
          />
          Compressor
        </label>
        {fx.compressor !== undefined && (
          <>
            <Slider
              name="Compression threshold"
              min={-36}
              max={-6}
              suffix=" dB"
              value={fx.compressor}
              change={(v) => threshold("compressor", v)}
            />
            <small>Softens loud passages at a 3:1 ratio.</small>
          </>
        )}
        <strong>Loudness</strong>
        {fx.trimDb !== undefined && (
          <small>
            Normalisation gain {fx.trimDb.toFixed(1)} dB. Measure again after
            editing the mix.
          </small>
        )}
        <Notice error={error} />
        {progress !== undefined ? (
          <>
            <progress
              value={progress}
              max={1}
              aria-label="Measuring loudness"
            />
            <button onClick={() => scope.current?.abort()}>
              Cancel measurement
            </button>
          </>
        ) : (
          <button onClick={measure}>Measure loudness</button>
        )}
        {level && trim !== undefined && (
          <>
            <small role="status">
              Before normalisation · {level.lufs.toFixed(1)} LUFS ·{" "}
              {level.peakDb.toFixed(1)} dBFS sample peak
            </small>
            <label>
              Target loudness
              <select
                value={target}
                onChange={(e) => setTarget(+e.target.value)}
              >
                <option value={-16}>Spoken word · −16 LUFS</option>
                <option value={-23}>Broadcast · −23 LUFS</option>
                <option value={-14}>Online · −14 LUFS</option>
              </select>
            </label>
            {trim < target - level.lufs && (
              <small>
                Gain limited to keep 1 dB of sample headroom and avoid boosts
                above 24 dB. Estimated result {(level.lufs + trim).toFixed(1)}{" "}
                LUFS.
              </small>
            )}
            <button onClick={() => apply({ ...fx, trimDb: trim })}>
              Normalise mix
            </button>
          </>
        )}
        {p.edit.layout.effects && (
          <button onClick={() => apply()}>Reset audio processing</button>
        )}
      </div>
    </details>
  );
}
