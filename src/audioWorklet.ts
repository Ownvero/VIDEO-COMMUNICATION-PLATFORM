// Bundled separately for AudioWorkletGlobalScope, with no network dependencies.
import { dynamics, type Effects } from "./audio.ts";
declare const sampleRate: number;
declare class AudioWorkletProcessor {}
declare function registerProcessor(name: string, processor: typeof Mix): void;

class Mix extends AudioWorkletProcessor {
  private readonly apply: ReturnType<typeof dynamics>;
  constructor({ processorOptions }: { processorOptions: Effects }) {
    super();
    this.apply = dynamics(sampleRate, processorOptions);
  }

  process([input]: Float32Array[][], [output]: Float32Array[][]) {
    if (input.length) {
      output[0].set(input[0]);
      output[1].set(input[1] ?? input[0]);
      this.apply(output);
    }
    // A transform has no tail. Let the engine release it on disconnect.
    return false;
  }
}
registerProcessor("ownvero-mix", Mix);
