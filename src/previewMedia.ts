import { alphaCapture, BlobReader, packetCounts } from "./demux.ts";
import { WebmWriter } from "./matroska.ts";
import { FrameReader } from "./frames.ts";
import type { Source } from "./contracts.ts";
import { smallSource } from "./pcm.ts";

// Playback-only WebKit with GStreamer cannot safely probe VP8+alpha captures.
// Use the same opaque colour stream as precise export. This temporary view is
// never stored, shared or returned as an original. Avoid buffering big inputs.
export async function indexedCapture(blob: Blob) {
  if (globalThis.MediaRecorder) return;
  const info = await alphaCapture(blob).catch(() => undefined);
  if (!info) return;
  if (blob.size > smallSource.bytes || info.ms > smallSource.seconds * 1000)
    throw Error(
      "Open large VP8 recordings with transparency in Chrome or Firefox.",
    );
  return info;
}

// Keep these captures away from the native media demuxer, including the
// initial poster. GStreamer can also reject a perfectly valid composite
// blob while seeking. Read a real picture directly from its packet index.
export async function indexedPoster(blob: Blob, source: Source) {
  const info = await indexedCapture(blob);
  if (!info) return;
  const reader = await FrameReader.open(blob);
  try {
    const picture = await reader?.at(Math.min(0.7, info.ms * 0.00015));
    if (!picture)
      throw Error("Cannot decode this VP8 picture. Try Chrome or Firefox.");
    source.width = picture.videoWidth;
    source.height = picture.videoHeight;
    source.duration = info.ms / 1000;
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = Math.max(
      1,
      Math.round((480 * source.height) / source.width),
    );
    canvas
      .getContext("2d")!
      .drawImage(picture, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.8);
  } finally {
    reader?.close();
  }
}

// The waveform decoder and linked media still need a whole container.
export async function previewMedia(blob: Blob) {
  const info = await indexedCapture(blob);
  return info ? opaquePreview(blob, info) : blob;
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
