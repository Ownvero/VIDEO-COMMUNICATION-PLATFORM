// Bundled separately for AudioWorkletGlobalScope, with no network dependencies.
import { dynamics, type Effects } from "./audio.ts";
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof Mix): void;

class Mix extends AudioWorkletProcessor {
  private active = true;
  private readonly apply: ReturnType<typeof dynamics>;
  constructor({ processorOptions }: { processorOptions: Effects }) {
    super();
    this.port.onmessage = () => {
      this.active = false;
      this.port.close();
    };
    this.apply = dynamics(sampleRate, processorOptions);
  }

  process([input]: Float32Array[][], [output]: Float32Array[][]) {
    if (input.length) {
      output[0].set(input[0]);
      output[1].set(input[1] ?? input[0]);
      this.apply(output);
    }
    // Keep the node active over startup silence and gaps between clips.
    // WebKit can retire a transform before the first audible sample.
    return this.active;
  }
}
registerProcessor("ownvero-mix", Mix);
