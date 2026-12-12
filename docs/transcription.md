# Local speech to editable captions

Use Node 22.22 or newer. This optional command invokes a trusted [whisper.cpp CLI](https://github.com/ggml-org/whisper.cpp) and a [local GGML model](https://huggingface.co/ggerganov/whisper.cpp). Supply their paths yourself. Check the model card, source and digest before use. The command has no service credentials, downloads or paid calls.

1. Export the current cut, or use the original recording before editing. Caption times refer to the specific file you transcribe.
2. Run from the repository root with absolute paths or paths relative to that directory. For a 16 kHz mono PCM16 WAV, omit the converter.

```sh
node scripts/transcribe.mjs talk.wav --whisper ./bin/whisper-cli \
  --model ./models/ggml-tiny.en.bin --language en --out talk.vtt
```

For MP4 or WebM, supply a separate, trusted FFmpeg executable. Use a multilingual model and the spoken language code for other languages. The default is automatic language detection, which can be unreliable for short recordings.

```sh
node scripts/transcribe.mjs review.webm --whisper ./bin/whisper-cli \
  --model ./models/ggml-base.bin --ffmpeg ./bin/ffmpeg --out review.srt
```

3. Import the resulting VTT or SRT into the matching Studio timeline. Review spelling, timing, sensitive content and inferred speech before publishing. No speaker identity or translation is inferred by the adapter.

## Handling private material

Only use media and speech you are authorised to process. The converter selects the first audio track. Input is restricted to local files and a [protocol allowlist](https://ffmpeg.org/ffmpeg-protocols.html) for FFmpeg. Run trusted, updated tools with ordinary local permissions. These child processes run with your privileges, outside a sandbox. An untrusted binary or model can defeat local processing assurances.

Temporary audio and subtitles are kept in a private temporary directory and removed on normal exit, error or handled interruption. A system crash may leave an ownvero- directory in the OS temporary location. The final transcript is plain text. Default output appends `.vtt` to the media filename, and existing files are never overwritten. A two-hour mono intermediate WAV needs about 230 MB in addition to the model, working memory and source file.

## Verification

`node --test tests/transcribe.mjs` covers option validation, argument boundaries and converter constraints. To run real recognition as well, set `TEST_WHISPER`, `TEST_MODEL` and `TEST_SPEECH` to local paths for the CLI, model and a voiced English fixture. Set `TEST_FFMPEG` to exercise conversion. The integration check parses the output with the Studio parser and verifies overwrite protection.

On 12 December 2026 the optional test passed on Apple Silicon macOS 27.2.1 using a locally synthesised English sentence. Both the 16 kHz WAV to WebVTT path and AAC/M4A to SRT path passed. Tests used CPU-only whisper.cpp c331e9ca, the [tiny.en weights](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-tiny.en.bin) verified against SHA-256 `921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f`, and a separate FFmpeg 38a0c7b6 test build with networking and dependency auto-detection disabled. Its licence output reported LGPL 2.1 or later. No external binaries, weights or fixture audio are distributed. Long-form and multilingual accuracy remain unmeasured.
