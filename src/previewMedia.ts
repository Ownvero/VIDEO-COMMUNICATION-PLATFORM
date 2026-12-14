import { alphaCapture, BlobReader, packetCounts } from "./demux.ts";
import { WebmWriter } from "./matroska.ts";
import { smallSource } from "./pcm.ts";

// Playback-only WebKit with GStreamer cannot safely probe VP8+alpha captures.
// Use the same opaque colour stream as precise export. This temporary view is
// never stored, shared or returned as an original. Avoid buffering big inputs.
export async function previewMedia(blob: Blob) {
  if (globalThis.MediaRecorder || !/^video\/webm\b/i.test(blob.type))
    return blob;
  const info = await alphaCapture(blob).catch(() => undefined);
  if (!info) return blob;
  if (blob.size > smallSource.bytes || info.ms > smallSource.seconds * 1000)
    throw Error(
      "Open large VP8 recordings with transparency in Chrome or Firefox.",
    );
  return opaquePreview(blob, info);
}

export async function opaquePreview(
  blob: Blob,
  info: { width: number; height: number; ms: number },
) {
  const { video, audio } = await packetCounts(blob);
  if (
    video.codec !== "vp8" ||
    !video.count ||
    audio?.codec !== "opus" ||
    !audio.count ||
    !audio.description ||
    audio.channels > 2
  )
    throw Error("Cannot preview this VP8 recording. Try Chrome or Firefox.");
  const clusters: Blob[] = [];
  const writer = new WebmWriter(
    {
      codec: "V_VP8",
      width: info.width,
      height: info.height,
      sound: {
        head: audio.description,
        channels: audio.channels,
        priming: audio.skip,
      },
    },
    (data) => clusters.push(new Blob([data])),
  );
  const packets = new BlobReader(blob);
  let v = 0,
    a = 0;
  while (v < video.count || a < audio.count) {
    const picture =
      v < video.count && (a >= audio.count || video.times[v] <= audio.times[a]);
    const track = picture ? video : audio;
    const i = picture ? v++ : a++;
    const us = Math.round(track.times[i] * 1e6);
    if (!Number.isSafeInteger(us) || us < 0 || !track.sizes[i])
      throw Error("Invalid preview packet timing or size.");
    const data = await packets.bytes(track.offsets[i], track.sizes[i]);
    if (picture) writer.video(data, us, !!track.keys[i]);
    else writer.audio(data, us);
  }
  const { head, tail } = writer.finish(info.ms);
  return new Blob([head, ...clusters, tail], { type: blob.type });
}
