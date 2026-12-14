// WebCodecs support probes describe configurations, not reserved encoders.
// Hold the first hardware-preferred keyframe until the browser has actually
// encoded it. A failed session can then be replaced without mixing bitstreams.
export async function flushCodec(
  codec: AudioEncoder | VideoEncoder | AudioDecoder,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    await Promise.race([
      codec.flush(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              Error(
                "The media codec stalled while finishing. Retry the export.",
              ),
            ),
          30000,
        );
        cancel = () => reject(signal.reason);
        signal.addEventListener("abort", cancel, { once: true });
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (cancel) signal.removeEventListener("abort", cancel);
  }
}

export async function startVideo(
  config: VideoEncoderConfig,
  frame: VideoFrame,
  callbacks: VideoEncoderInit,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const preferred = config.hardwareAcceleration === "prefer-hardware";
  if (preferred) {
    let pending = true;
    let failure: unknown;
    const initial: Parameters<EncodedVideoChunkOutputCallback>[] = [];
    const encoder = new VideoEncoder({
      output: (...args) => {
        if (pending) initial.push(args);
        else callbacks.output(...args);
      },
      error: (error) => {
        if (pending) failure = error;
        else callbacks.error(error);
      },
    });
    try {
      encoder.configure(config);
      encoder.encode(frame, { keyFrame: true });
      await flushCodec(encoder, signal);
      signal.throwIfAborted();
      if (failure) throw failure;
      const [key, meta] = initial[0] ?? [];
      if (
        initial.length !== 1 ||
        key?.type !== "key" ||
        key.timestamp !== frame.timestamp ||
        !key.byteLength
      )
        throw Error("The encoder did not return the first picture.");
      if (config.avc?.format === "avc") {
        const description = meta?.decoderConfig?.description;
        const bytes =
          description &&
          (ArrayBuffer.isView(description)
            ? new Uint8Array(
                description.buffer,
                description.byteOffset,
                description.byteLength,
              )
            : new Uint8Array(description));
        if (!bytes || bytes.length < 7 || bytes[0] !== 1 || bytes[1] !== 66)
          throw Error("Encoder did not return baseline AVC.");
      }
      pending = false;
      callbacks.output(key, meta);
      initial.length = 0;
      return { encoder, preference: "hardware preferred" };
    } catch {
      if (encoder.state !== "closed") encoder.close();
      signal.throwIfAborted();
    }
  }
  let chosen = config;
  if (preferred) {
    const software: VideoEncoderConfig = {
      ...config,
      hardwareAcceleration: "prefer-software",
    };
    const supported = await VideoEncoder.isConfigSupported(software).catch(
      () => undefined,
    );
    chosen = supported?.supported
      ? software
      : { ...config, hardwareAcceleration: "no-preference" };
  }
  signal.throwIfAborted();
  const encoder = new VideoEncoder(callbacks);
  try {
    encoder.configure(chosen);
    encoder.encode(frame, { keyFrame: true });
    const preference = !preferred
      ? "browser default"
      : chosen.hardwareAcceleration === "prefer-software"
        ? "software fallback requested"
        : "browser fallback requested";
    return { encoder, preference };
  } catch (error) {
    if (encoder.state !== "closed") encoder.close();
    throw error;
  }
}
