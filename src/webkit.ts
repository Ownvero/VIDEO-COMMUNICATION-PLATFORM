// WebKit can signal seeked before drawImage can read the decoded frame.
// Request the matching frame and bound the wait on occluded windows.
export function webkitSeek(
  seekToPosition: (v: HTMLVideoElement, t: number) => Promise<void>,
) {
  const primed = new WeakSet<HTMLVideoElement>();
  return async function seek(v: HTMLVideoElement, t: number) {
    const moved = Math.abs(v.currentTime - t) > 0.0001 || v.seeking;
    await seekToPosition(v, t);
    if (!moved && primed.has(v)) return;
    await new Promise<void>((resolve) => {
      const key = v.requestVideoFrameCallback(() => {
        clearTimeout(timeout);
        setTimeout(resolve, 24);
      });
      const timeout = setTimeout(() => {
        v.cancelVideoFrameCallback(key);
        resolve();
      }, 180);
    });
    primed.add(v);
  };
}
