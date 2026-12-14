# Generate editable captions on this computer

In the local web Studio, open a project and select **Captions**. If you see **Generate captions**, your server has a local speech engine configured. Choose a spoken language if offered. Select **Generate captions** to process the edited audio. Review the timed draft, then choose **Use captions**, **Replace captions** or **Discard**.

Existing captions remain editable throughout. Applying a draft replaces every cue in one undoable edit. Check names, numbers, timing and private details in the text boxes. Select a timestamp to hear that section. Use **Export** to save **SRT captions** or **VTT captions**, or enable **Burn into video** before rendering a movie. Review the words before sharing. Speech recognition can omit words or invent them, especially in music or silence.

Open a **confidence** disclosure in the draft to review individual words. Ownvero averages Whisper’s subword probabilities for each word, then averages word scores for the cue. It underlines words scoring below 70% as a review aid. These scores are uncalibrated and may be high even when the transcript is wrong. Unaligned tokens or missing scores leave the caption unscored. Confidence is visible only during review and stays out of saved projects, subtitles and shared pages.

Choose **Show only captions to check** to isolate draft cues scoring below 60% or containing a word below 70%. Words scoring below 40% are also highlighted in the draft. Expand a caption to correct the text before applying. Editing hides its original confidence. Reported languages and word timing estimates, when available, come from Whisper. Check unmarked words as well, particularly with short samples, unfamiliar names and automatic language detection.

## Make notes from a transcript

In **Notes**, select **Draft from transcript**, choose **Summary**, **Meeting notes** or **Action items**, then select **Append draft**. These tools also work with imported captions, without a speech model. Summaries keep up to six timestamped excerpts, favouring repeated topics and distinct wording. Meeting notes list possible decisions and follow-ups separately. Action items quote likely requests and commitments. Edit the private draft before sharing it.

Ownvero joins short neighbouring caption fragments when they appear to continue a sentence. The timestamp points to the first cue in that passage. Decision and action lists remove repeated quotations and filter common negatives such as “will not” and “haven’t approved”. The rules recognise English phrasing and can still miss a task, misinterpret a refusal or join unrelated words. Review every assignment and deadline.

Drafts and proposed guide text mask common email addresses, bearer credentials and labelled secrets. Private captions, original audio, video pixels and manually written guide text remain unchanged. Redaction can miss sensitive information, especially across a caption boundary. Review the recording, transcript, notes and any exported illustrations before sharing.

## Enable the local service

Use Node 22.22 or later, a trusted [whisper.cpp CLI](https://github.com/ggml-org/whisper.cpp) with full JSON support (`-ojf`), its runtime libraries and a matching [GGML model](https://huggingface.co/ggerganov/whisper.cpp). Verify their provenance, licence and checksums. The portable packages omit these files. Ownvero never calls a speech provider. Model downloads require an explicit request. Offline installation remains available.

In a terminal, set absolute paths before starting the extracted Studio server. Replace the example paths with your own. For a source checkout, run the normal install and build steps first.

```sh
export OWNVERO_WHISPER_CLI="/absolute/path/to/whisper-cli"
export OWNVERO_WHISPER_MODEL="/absolute/path/to/ggml-tiny.en.bin"
export OWNVERO_WHISPER_LANGUAGE=en
node server/index.mjs
```

On macOS you can also run `zsh "Start Ownvero.command"` in the extracted package after setting those variables. Open [local Studio](http://127.0.0.1:4173/) using your usual browser profile. Restart the server after changing its environment. If Studio already has the Captions panel open, expand **Set up offline transcription** and select **Check again**.

Use `en` for an English-only model. With a multilingual model, leave `OWNVERO_WHISPER_LANGUAGE` unset or set it to `auto` for language detection and an optional language menu. To fix a language for everyone on the instance, supply its two- or three-letter Whisper code. Automatic detection can be unreliable for brief recordings. The adapter does not identify speakers or translate.

### Choose verified models

Set `OWNVERO_WHISPER_DIR` to an absolute directory for the six pinned models. This takes precedence over `OWNVERO_WHISPER_MODEL`, even when all checksums fail. Without an explicit directory, Studio inspects `DATA_DIR/models` and keeps an existing `OWNVERO_WHISPER_MODEL` as the default operator-trusted file. Verified weights in that directory become additional choices. Keep the directory private and separate from the web root.

### Install verified models offline

Copy the original, unquantised GGML files to this machine, then run the installer from the checkout or self-hosted package. It stages a local copy, checks the SHA-256 from the pinned [model catalogue](../server/whisperModels.mjs) and adds the checked file without replacing anything. A local file system with hard links is required for installation.

```sh
export OWNVERO_WHISPER_CLI="/absolute/path/to/whisper-cli"
export OWNVERO_WHISPER_DIR="$HOME/.ownvero/models"
export OWNVERO_WHISPER_LANGUAGE=auto
node server/whisperModels.mjs install tiny.en /absolute/path/to/ggml-tiny.en.bin
node server/whisperModels.mjs install tiny /absolute/path/to/ggml-tiny.bin
node server/whisperModels.mjs list
node server/index.mjs
```

Open **Captions → Speech model**. Choose `tiny.en`, `base.en` or `small.en` for English only. Choose `tiny`, `base` or `small` for multilingual input. The language menu appears when the selection supports detection and the operator allows it. A fixed non-English server language excludes English-only models. To remove a model, stop the server and move its file out of the directory.

### Download a model on request

In local Studio, open **Captions → Speech models**, choose a model by language and size and select **Download model**. Only the owner of a direct loopback, single-workspace instance can manage this directory through Studio. Closing the panel allows a download to continue. Reopen it to follow progress or cancel. Set `OWNVERO_WHISPER_DOWNLOADS=0` before starting the server to disable downloads in Studio.

The following commands use the same directory as Studio when run from the same working directory and environment. The `install` command below explicitly connects to the [pinned upstream](https://huggingface.co/ggerganov/whisper.cpp/tree/5359861c739e955e79d9a303bcbc70fb988958b1) or the operator's mirror. No recordings leave this computer.

```sh
node scripts/whisper-models.mjs list
node scripts/whisper-models.mjs install tiny.en
node scripts/whisper-models.mjs path tiny.en
```

Use `OWNVERO_WHISPER_MODEL_BASE` for a private HTTPS mirror with a trailing slash, serving files like `ggml-tiny.en.bin`. Loopback HTTP mirrors are also permitted. Mirror redirects must stay on the original origin. Both paths check exact bytes and SHA-256 before making a model available. No existing file is overwritten. Move a damaged file aside before retrying. Cancelled or failed transfers clean up partial files. After an abrupt power loss, stop the server and inspect `.ggml-*.part` and `.install-*` files before cleaning up. Downloads time out after 15 minutes.

The local owner can inspect `GET /api/transcription/models` for model names, sizes, multilingual capability, installation status and the current job. `POST` with `{"name":"tiny.en"}` starts one job and returns HTTP 202. Another active job returns 409. `DELETE` cancels an active transfer. Write requests require a matching Origin and `X-Ownvero: 1`. No remote URL is accepted from the client.

Directory mode takes precedence over `OWNVERO_WHISPER_MODEL`. The server starts checking digests at launch and rechecks changed files. Reopen Captions to refresh the selection. Missing, invalid and symlinked files stay hidden. `list` reports absent, rejected or unreadable weights. The original single-path setting still supports custom weights and requires independent operator verification.

## Privacy, limits and troubleshooting

- Generation requires a direct HTTP connection to Studio on localhost, 127.0.0.1 or IPv6 loopback. Public hosting, reverse proxies, the browser extension and the embedded Mac editor cannot run this local service. They can import SRT or VTT. Use the web Studio on this computer for automatic captions.
- The [server](operations.md) uses the existing publisher session. If a key is required, sign in through **Share**, close it without publishing, then select **Check again** in Captions. Without keys, local processes can use the server. Set credentials on a shared computer.
- Opening the panel checks availability. Only **Generate captions** sends the edited audio mix to the local service. The mix reflects the cut order, included linked audio, volume and fades. Visual masks do not remove speech. The request excludes video, filenames, notes, existing captions and source files.
- The browser mixes one-second windows directly at 16 kHz, including enabled audio processing and linked track offsets. Studio accepts a cut from a quarter second up to 90 minutes and a maximum of 3,000 cues. Sources exceeding 150 MiB or 10 minutes require WebM or MP4 with a supported streaming decoder. If decoding fails, check that the recording contains an audible track. For longer recordings, use the standalone tool below.
- For longer cuts, Studio submits one section at a time. A ten-minute section needs a 19.2 MB PCM buffer plus the WAV request snapshot. Browser storage, packet indexes, decoded sources, model weights and inference add memory on top of that. The section limit does not bound total memory. It looks for a pause of at least 400 ms in the final 20 seconds of each ten-minute section. If speech continues throughout, it splits at the quietest 100 ms instead. It skips sections that remain below the service’s silence threshold. Each section starts a new recognition pass. Check wording around boundaries and choose a fixed language if detection varies. A failed section leaves existing captions unchanged. Retry the whole cut or work in shorter sections.
- **Cancel transcription** stops the current job. Changing the cut or mix, leaving Captions or closing Studio discards an unapplied draft. Browser decoding already underway can finish before cancellation takes effect. Applied captions become part of the locally saved project and editable archive.
- The server accepts one job at a time and limits each client address to 12 submissions per minute. Recognition stops after five minutes per request. Try a shorter section or a smaller model if it times out. During inference, the server uses a private temporary directory. It removes the WAV, subtitle file and JSON metadata after success, failure or handled cancellation. After a machine crash, check the system temporary directory for leftover `ownvero-speech-` directories.
- Only process recordings you are authorised to use. The configured executable runs with the server account's operating system access, outside a sandbox. The service does not forward server credentials in the child environment or log audio, text or CLI output. An untrusted executable or model can still compromise privacy.

### Loopback API

`GET /api/transcription` returns `{"available":false}` or `{"available":true,"language":"en"}` with the configured language. `POST /api/transcription` requires a matching Origin, the usual `X-Ownvero: 1` header and a Content-Length. The body is `audio/wav` with a 44-byte PCM16 little-endian header, one 16 kHz channel and no extra chunks. Maximum request size is 19,200,044 bytes, equivalent to ten minutes per request. The optional `X-Ownvero-Language` header can override automatic detection. With installed weights, GET includes a `models` array with `id` and `language` per verified, compatible entry, plus `configured` when an operator-trusted default file is available alongside them. Set `X-Ownvero-Model` on POST to one of those IDs. Single-path deployments may omit the header. A successful response contains a `captions` string with at most 1 MiB of SRT. The server limits cues to the submitted audio duration. When available, `confidence` is an array parallel to the returned cues. Each entry is null or contains a numeric `score` and a `words` list of `word` and `score` pairs. Scores range from zero to one. When available, a word also includes approximate `start` and `end` fields in seconds relative to the submitted window. The optional `language` is the code reported by the recogniser. The API accepts no model path, executable path or remote URL.

## Standalone conversion

For a 16 kHz mono PCM16 WAV, use the installed CLI and model directly. Paths here may be absolute or relative to the current directory.

```sh
node scripts/transcribe.mjs talk.wav --whisper ./bin/whisper-cli \
  --model ./models/ggml-tiny.en.bin --language en --out talk.vtt
```

For MP4 or WebM, supply a separate, trusted FFmpeg executable. The converter selects the first audio track and restricts input to local files with a [protocol allowlist](https://ffmpeg.org/ffmpeg-protocols.html).

```sh
node scripts/transcribe.mjs review.webm --whisper ./bin/whisper-cli \
  --model ./models/ggml-base.bin --ffmpeg ./bin/ffmpeg --out review.srt
```

Choose `--out review.json` to save a private review file with the reported language and timed cues. Where aligned, each cue includes confidence and words with probabilities and optional start/end seconds. Raw Whisper diagnostics stay out of this file. The CLI prints a cue count, the reported language when available and the number of cues below 60% mean word confidence. JSON export requires full metadata and rejects tracks over 20,000 cues.

Import the SRT or VTT output into the matching Studio cut. Times refer to the file you transcribed. Output is plain text, defaults to the media filename plus `.vtt` and never overwrites an existing file. A two-hour mono intermediate WAV needs about 230 MB in addition to the model, working memory and source file. Temporary audio and subtitles are removed after normal completion, error or handled interruption.

## Verification

In a source checkout run `node --test tests/transcription.mjs tests/transcribe.mjs tests/whisper-models.mjs tests/models.mjs tests/whisper-json.mjs tests/smart-speech.mjs` for the local service boundary and standalone adapter. The browser test accepts `TEST_SPEECH_MODEL` to choose an installed model. Set `TEST_SPEECH_EXPECT` to an expected opening word and `TEST_SPEECH_DETECT` to its language code for a different speech sample. The process cleanup cases run on POSIX with a space-free Node executable path. After building, run `npx playwright test tests/e2e/transcription.spec.mjs` for setup, cancellation, replacement, undo and stale draft handling.

To include real inference in the browser test, export the three service variables above and set `TEST_SPEECH` to the absolute path of a synthetic English WAV longer than five seconds beginning with “Welcome to the project”. The test cuts it to 4.5 seconds, checks the submitted duration, reads the timed draft, corrects a cue and exports SRT. The separate CLI test uses `TEST_WHISPER`, `TEST_MODEL` and `TEST_SPEECH`. Set `TEST_FFMPEG` to exercise conversion.

On 12 December 2026, Chromium and Apple Silicon macOS passed the edited-mix test with CPU-only whisper.cpp c331e9ca and [tiny.en weights](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-tiny.en.bin) verified against SHA-256 `921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f`. The standalone WAV to WebVTT and AAC/M4A to SRT checks also passed. The latter used a separate FFmpeg 38a0c7b6 build with networking and dependency auto-detection disabled. Its licence output reported LGPL 2.1 or later. Long-form and multilingual accuracy remain unmeasured.

### Linux recovery check, 14 December 2026

The CPU-only run used Node 24.22.3, Chromium 156.0.8078.79, FFmpeg 7.1.5 and [whisper.cpp v1.8.2](https://github.com/ggml-org/whisper.cpp/tree/4979e04f5dcaccb36057e059bbaed8a2f5288315). Both `tiny.en` and `tiny` passed the catalogue digest check. To repeat on Linux with those weights installed as above, build the trusted CLI and synthesise an English recording outside the repository.

```sh
cmake -S "$WHISPER_SRC" -B "$WHISPER_BUILD" -DGGML_NATIVE=OFF \
  -DWHISPER_BUILD_TESTS=OFF -DBUILD_SHARED_LIBS=OFF -DCMAKE_BUILD_TYPE=Release
cmake --build "$WHISPER_BUILD" --target whisper-cli -j 2
export TEST_WHISPER="$WHISPER_BUILD/bin/whisper-cli"
export TEST_MODEL="$OWNVERO_WHISPER_DIR/ggml-tiny.en.bin"
export TEST_FFMPEG="$(command -v ffmpeg)"
export TEST_SPEECH="$(mktemp -d)/welcome.wav"
"$TEST_FFMPEG" -v error -f lavfi -i "flite=text='Welcome to the project. Today we will check the video and discuss next steps. Please review the recording by Friday.':voice=slt" \
  -ar 16000 -ac 1 -c:a pcm_s16le "$TEST_SPEECH"
node --test tests/transcription.mjs tests/transcribe.mjs tests/whisper-models.mjs
export OWNVERO_WHISPER_CLI="$TEST_WHISPER"
npx playwright test tests/e2e/transcription.spec.mjs
```

All 13 Node checks and all five Chromium checks passed. The 7.11 s recording was cut to 4.5 s. Studio posted the edited waveform, displayed a scored draft, accepted a correction and exported SRT. In an earlier concurrent run the initial weight checks took over eight seconds, exceeding the browser assertion. Starting verification at launch and using 1 MiB read buffers cleared that failure without changing the assertion.

On the same 4.5 s cut, multilingual `tiny` with English selected returned a final timestamp at 7 s and transcribed “steps” as “tech”. The word scored 6.8%. The API and standalone PCM WAV converter now bound cue times to the supplied audio. Repeating the browser test with only `tiny` in the directory and the language set to `en` passed. The standalone WebVTT export ended at 4.500 s. Accurate wording still requires human review. This short English test does not establish accuracy across languages, accents or long sessions.

### Section timing and cancellation

Run `node --test tests/smart-speech.mjs` for sample-level continuity, cancellation between sections, cue bounds and silent-window handling. With the Linux configuration above and an FFmpeg build with libopus, run `npx playwright test tests/e2e/intel-long.spec.mjs`. It prepends ten minutes of silence to the speech fixture, imports the resulting WebM, runs local Whisper, accepts the draft and reads the exported SRT. The test checks that only a short speech-bearing section reached the service and its first cue remained near 10:00. This tests long-timeline timing. It does not measure continuous speech accuracy over 90 minutes.
