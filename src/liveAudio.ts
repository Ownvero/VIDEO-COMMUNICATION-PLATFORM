import type { Effects } from "./audio.ts";
import type { Deck } from "./render.ts";

// An HTMLMediaElement can have only one Web Audio source over its lifetime.
// Retain the preview bus until the deck is disposed. Each play gets fresh
// dynamics state and reuses the original bus, including after undo.
const previews = new WeakMap<
  Deck,
  {
    context: AudioContext;
    gain: GainNode;
    signal?: AbortSignal;
    stop?: () => void;
  }
>();

export function disposePreview(deck: Deck) {
  const bus = previews.get(deck);
  previews.delete(deck);
  if (bus) {
    bus.stop?.();
    void bus.context.close();
  }
}

export async function route(
  context: AudioContext,
  gain: GainNode,
  dest: AudioNode,
  effects: Effects | undefined,
  signal: AbortSignal,
) {
  if (!effects) {
    gain.connect(dest);
    return;
  }
  if (!context.audioWorklet)
    throw Error(
      "Audio effects need a secure browser context. Use localhost, HTTPS or a frame-by-frame export.",
    );
  await context.audioWorklet.addModule("/audio-worklet.js");
  signal.throwIfAborted();
  const node = new AudioWorkletNode(context, "ownvero-mix", {
    channelCount: 2,
    channelCountMode: "explicit",
    outputChannelCount: [2],
    processorOptions: effects,
  });
  gain.connect(node).connect(dest);
  const stop = () => {
    signal.removeEventListener("abort", stop);
    node.port.postMessage("stop");
    node.disconnect();
  };
  signal.addEventListener("abort", stop, { once: true });
  return stop;
}

export async function preview(
  deck: Deck,
  effects: Effects | undefined,
  signal: AbortSignal,
) {
  let bus = previews.get(deck);
  if (!bus) {
    if (!effects && ![...deck.values()].some((v) => v.indexed)) return;
    const context = new AudioContext();
    const gain = context.createGain();
    bus = { context, gain };
    previews.set(deck, bus);
    for (const v of deck.values()) {
      if (v.indexed) continue;
      v.volume = 1;
      context.createMediaElementSource(v).connect(gain);
    }
  }
  const { context, gain } = bus;
  bus.stop?.();
  bus.stop = undefined;
  bus.signal = signal;
  await context.resume();
  signal.throwIfAborted();
  gain.disconnect();
  bus.stop = await route(context, gain, context.destination, effects, signal);
  return gain;
}

export function pausePreview(deck: Deck, signal: AbortSignal) {
  const bus = previews.get(deck);
  if (bus?.signal !== signal) return;
  bus.stop?.();
  bus.stop = undefined;
  bus.gain.disconnect();
  if (bus.context.state !== "closed") void bus.context.suspend();
}
