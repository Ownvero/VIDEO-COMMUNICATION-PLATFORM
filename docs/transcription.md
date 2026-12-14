# Generate editable captions on this computer

In the local web Studio, open a project and select **Captions**. If you see **Generate captions**, your server has a local speech engine configured. Choose a speech model and spoken language if offered. Select **Generate captions** to process the edited audio. Review the timed draft, then choose **Use captions**, **Replace captions** or **Discard**.

Existing captions remain editable throughout. Applying a draft replaces every cue in one undoable edit. Check names, numbers, timing and private details in the text boxes. Select a timestamp to hear that section. Use **Export** to save **SRT captions** or **VTT captions**, or enable **Burn into video** before rendering a movie. Review the words before sharing. Speech recognition can omit words or invent them, especially in music, silence or at a cut that ends mid-word.

## Review uncertain captions

The draft marks a caption **Check** when its mean token probability is below 60%. Words below 40% are underlined. Correct a marked caption in its text box before applying the draft, or select **Show only captions to check**. After you edit it, the mark changes to **Edited**. With automatic detection, the draft also shows the language Whisper reported.

These scores come from the decoder. They are not calibrated accuracy. In the measured runs below, a cue with 85% confidence still contained a wrong word, and the tiny model reported Danish at around 90% confidence for German speech. Read every caption, not only the marked ones. Applied captions keep only their text and timing. Confidence and word timings are not stored in the project, archive or published links.

## Enable the local service

Use Node 22.22 or later, a trusted [whisper.cpp CLI](https://github.com/ggml-org/whisper.cpp) with its runtime libraries and a GGML model. The portable packages omit both. Ownvero calls no speech provider and downloads a model only when you ask.

### Build whisper.cpp

The tested revision is commit `c331e9ca30b539cb5104150cabd654b6d6cd011c` (`v1.9.6-305-gc331e9ca`, 11 December 2026). Build it outside the Ownvero checkout. On Linux this needs CMake, a C++ compiler and Git.

```sh
git clone https://github.com/ggml-org/whisper.cpp
cd whisper.cpp
git checkout c331e9ca30b539cb5104150cabd654b6d6cd011c
cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF
cmake --build build -j4 --target whisper-cli
```

The executable is `build/bin/whisper-cli`. With `BUILD_SHARED_LIBS=OFF` on Ubuntu 24.04 it links only the system C/C++ runtime and libgomp. `-DGGML_NATIVE=ON`, the default, tunes the binary for the build machine's CPU. Do not copy it to an older processor.

### Install a model

Download one of these pinned models. Studio and the command line both write to `models` under the server data directory (`DATA_DIR`, default `data`). Each file is streamed to a temporary file, checked against the size and SHA-256 below and renamed only on a match. A mismatch leaves nothing installed. A file already in the folder is used only after its digest matches. Its digest is checked again if the file changes.

In Studio open **Captions**, expand **Speech models**, choose a model and select **Download model**. Progress appears while downloading. **Cancel download** removes the partial file. From a terminal in the checkout:

```sh
node scripts/whisper-models.mjs list
node scripts/whisper-models.mjs install tiny.en
node scripts/whisper-models.mjs path tiny.en
```

Use `--dir` for another folder. Behind an HTTPS proxy, set `NODE_USE_ENV_PROXY=1` so Node uses `HTTPS_PROXY` for the server and the script. An operator can set `OWNVERO_WHISPER_MODEL_BASE` to an HTTPS mirror holding the same file names. The digests still apply. Plain HTTP is accepted for loopback test servers only.

Files come from [ggerganov/whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp/tree/5359861c739e955e79d9a303bcbc70fb988958b1) on Hugging Face at revision `5359861c739e955e79d9a303bcbc70fb988958b1`. On 14 December 2026 each downloaded file matched the LFS object ID shown by the Hugging Face API and the SHA-1 column of that revision's README.

| Name     | Languages    | Bytes       | SHA-256                                                            |
| -------- | ------------ | ----------- | ------------------------------------------------------------------ |
| tiny     | Multilingual | 77,691,713  | `be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21` |
| tiny.en  | English      | 77,704,715  | `921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f` |
| base     | Multilingual | 147,951,465 | `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe` |
| base.en  | English      | 147,964,211 | `a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002` |
| small    | Multilingual | 487,601,967 | `1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b` |
| small.en | English      | 487,614,201 | `c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d` |

Medium, large and quantised models are not in the list. Their hashes were not measured.

### Start the server

Set the CLI path before starting the Studio server. With an installed model, nothing else is required. You can still name your own model file with `OWNVERO_WHISPER_MODEL`. Studio then lists it as **Server default** beside any installed models.

```sh
export OWNVERO_WHISPER_CLI="/absolute/path/to/whisper-cli"
export OWNVERO_WHISPER_MODEL="/absolute/path/to/ggml-tiny.en.bin"  # optional
export OWNVERO_WHISPER_LANGUAGE=auto                                # optional
node server/index.mjs
```

On macOS you can also run `zsh "Start Ownvero.command"` in the extracted package after setting those variables. Open [local Studio](http://127.0.0.1:4173/) using your usual browser profile. Restart the server after changing its environment. If Studio already has the Captions panel open, expand **Set up offline transcription** and select **Check again**.

Models named `.en` are English only. Studio hides the language menu for them and the server always passes `en`. With a multilingual model and `OWNVERO_WHISPER_LANGUAGE` unset or `auto`, choose a language or **Detect automatically**. To fix a language for everyone on the instance, supply its two- or three-letter Whisper code. Automatic detection is unreliable for brief recordings. Choose the language when you know it. The adapter does not translate.

### Speaker changes

Not supported. whisper.cpp's `-tdrz` option needs the separate `small.en-tdrz` model and only marks speaker turns. It does not identify people. On a 12-second synthetic clip with three different espeak-ng voices, it transcribed every sentence correctly but marked no turn. Ownvero therefore does not pass `-tdrz` or show speaker changes.

## Privacy, limits and troubleshooting

- Generation and model downloads require a direct HTTP connection to Studio on localhost, 127.0.0.1 or IPv6 loopback. Public hosting, reverse proxies, the browser extension and the embedded Mac editor cannot run this local service. They can import SRT or VTT. Use the web Studio on this computer for automatic captions.
- The [server](operations.md) uses the existing publisher session. If a key is required, sign in through **Share**, close it without publishing, then select **Check again** in Captions. Without keys, local processes can use the server. Set credentials on a shared computer.
- Opening the panel checks availability and hashes any model file it has not verified. Opening **Speech models** lists the files. Only **Download model** contacts Hugging Face or the configured mirror. Only **Generate captions** sends the edited audio mix to the local service. The mix reflects the cut order, included linked audio, volume and fades. Visual masks do not remove speech. The request excludes video, filenames, notes, existing captions and source files.
- The browser uses its WAV renderer and resamples to 16 kHz mono. The cut must be 0.25 seconds to 10 minutes. Sources over 150 MiB or 10 minutes are streamed and must be WebM or MP4; other formats must stay within those limits. If decoding fails, check that the recording contains an audible track. For longer recordings, use the standalone tool below.
- **Cancel transcription** stops the current job. Changing the cut or mix, leaving Captions or closing Studio discards an unapplied draft. Browser decoding already underway can finish before cancellation takes effect. Applied captions become part of the locally saved project and editable archive.
- A model download continues if you close the panel. Reopen **Speech models** to follow or cancel it. One download runs at a time. Make sure the data volume has room for the model. Partial files are removed after a failure or cancellation. After a crash, delete any `.ggml-*.part` files in the models folder.
- The server accepts one transcription at a time and limits each client address to 12 submissions per minute. Recognition stops after five minutes. Try a shorter section or a smaller model if it times out. During inference, the server uses a private temporary directory. It removes the WAV, subtitle and JSON files after success, failure or handled cancellation. After a machine crash, check the system temporary directory for leftover `ownvero-speech-` directories.
- Only process recordings you are authorised to use. The configured executable runs with the server account's operating system access, outside a sandbox. The service does not forward server credentials in the child environment or log audio, text or CLI output. An untrusted executable or model can still compromise privacy.

### Loopback API

`GET /api/transcription` returns `{"available":false}` or `{"available":true,"language":"auto"}` with the configured language. When models are installed it adds `model`, the default choice, and `models`, a list of `{name, multilingual}`. `configured` stands for `OWNVERO_WHISPER_MODEL`.

`POST /api/transcription` requires a matching Origin, the usual `X-Ownvero: 1` header and a Content-Length. The body is `audio/wav` with a 44-byte PCM16 little-endian header, one 16 kHz channel and no extra chunks. Maximum request size is 19,200,044 bytes. The optional `X-Ownvero-Language` header can override automatic detection. The optional `X-Ownvero-Model` header names an installed model or `configured`. A successful response contains a `captions` string with at most 1 MiB of SRT. It also contains `language`, the language whisper.cpp reported, and `cues`, an array of `{start, end, text, confidence, words}` in seconds. `confidence` is the mean probability of the cue's text tokens. Each word has `start`, `end`, `text` and `confidence`, the lowest probability among its tokens. Older clients can keep reading `captions`. Studio clips cues to the timeline. The API accepts no model path, executable path or remote URL.

`GET /api/transcription/models` returns `models`, each `{name, bytes, multilingual, installed}`, and `job`, the latest download as `{name, state, received, total, error?}` or `null`. `state` is `downloading`, `installed`, `failed` or `cancelled`. `POST` with JSON `{"name":"tiny.en"}` starts a download and answers 202. `DELETE` cancels the running download. Both need the same Origin and `X-Ownvero` checks as transcription. A second download while one is running answers 409.

## Standalone conversion

For a 16 kHz mono PCM16 WAV, use the installed CLI and model directly. Paths here may be absolute or relative to the current directory.

```sh
node scripts/transcribe.mjs talk.wav --whisper ./bin/whisper-cli \
  --model "$(node scripts/whisper-models.mjs path tiny.en)" --language en --out talk.vtt
```

For MP4 or WebM, supply a separate, trusted FFmpeg executable. The converter selects the first audio track and restricts input to local files with a [protocol allowlist](https://ffmpeg.org/ffmpeg-protocols.html).

```sh
node scripts/transcribe.mjs review.webm --whisper ./bin/whisper-cli \
  --model ./models/ggml-base.bin --ffmpeg ./bin/ffmpeg --out review.srt
```

Use `--out NAME.json` for the detected language, per-cue confidence and word timings in the API's `cues` format. The script prints only the cue count, the language and how many cues fall below 60% confidence. Import SRT or VTT output into the matching Studio cut. Times refer to the file you transcribed. Output defaults to the media filename plus `.vtt` and never overwrites an existing file. A two-hour mono intermediate WAV needs about 230 MB in addition to the model, working memory and source file. Temporary audio and subtitles are removed after normal completion, error or handled interruption.

## Verification

In a source checkout run `node --experimental-strip-types --test tests/transcription.mjs tests/transcribe.mjs tests/models.mjs tests/whisper-json.mjs`. These cover the local service boundary, model allow-list and hash checks against a loopback HTTP server, JSON parsing and language rules. They never use the network. The process cleanup cases run on POSIX with a space-free Node executable path. After building, run `npx playwright test tests/e2e/transcription.spec.mjs` for setup, cancellation, replacement, undo, stale drafts, low-confidence review and the model download panel.

To include real inference in the browser test, export the service variables above, including `OWNVERO_WHISPER_MODEL`, and set `TEST_SPEECH` to the absolute path of a synthetic WAV longer than five seconds. The test cuts it to 4.5 seconds, checks the submitted duration, logs the recognised cues with confidence, corrects a cue and exports SRT. The default expects English speech beginning with “Welcome to the project”. For another language, set `TEST_SPEECH_EXPECT` to a word expected in the draft and `TEST_SPEECH_DETECT` to the expected language code. The separate CLI test uses `TEST_WHISPER`, `TEST_MODEL` and `TEST_SPEECH`. Set `TEST_FFMPEG` to exercise conversion.

The Linux fixtures were made with espeak-ng 1.51 from Ubuntu 24.04 (`apt-get install espeak-ng`) at 150 words per minute:

```sh
espeak-ng -v en-us -s 150 -w en.wav "Welcome to the project. Today we will record a short walkthrough of the new editor, and then we will share it with the team."
espeak-ng -v de -s 150 -w de.wav "Willkommen zu dem Projekt. Heute nehmen wir eine kurze Vorführung des neuen Editors auf und teilen sie danach mit dem Team."
espeak-ng -v es -s 150 -w es.wav "Bienvenidos al proyecto. Hoy vamos a grabar una breve demostración del nuevo editor y después la compartiremos con el equipo."
```

These are 22,050 Hz mono WAV files of 7.7, 8.4 and 8.2 seconds. Synthetic speech is clean and evenly paced. Results on real recordings, accents, noise and long-form speech remain unmeasured.

## Evidence

On 12 December 2026, Chromium and Apple Silicon macOS passed the edited-mix test with CPU-only whisper.cpp c331e9ca and tiny.en. The standalone WAV to WebVTT and AAC/M4A to SRT checks also passed. The latter used a separate FFmpeg 38a0c7b6 build with networking and dependency auto-detection disabled. Its licence output reported LGPL 2.1 or later.

On 14 December 2026, the same whisper.cpp commit was built from source on Linux x86_64 (Ubuntu 24.04, 4 vCPU Intel Xeon at 2.30 GHz, no GPU, GCC, CMake 3.28.3). Every run below used the CPU, 4 threads and the default beam search.

| Check                                    | Model   | Result                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser journey, English, 4.5 s cut      | tiny.en | Passed. Draft: “welcome to the project. Today we will record a short walk from” (82%) and “a movie.” (45%, marked Check). The second cue is invented at the cut.                                                                                                                                            |
| Browser journey, Spanish, auto           | tiny    | Passed. Reported `es`. Draft: “Bienvenidos al proyecto. Hoy vamos a grabar un arreden de mostracción” (97%) and “del...” (81%).                                                                                                                                                                             |
| Browser journey, German, auto            | tiny    | **Failed.** Reported `da` and Danish-like text: “Velkommen til den project. Høj til næmmen vi er en køreset for” (90%) and “at fyrdom besøg.” (93%).                                                                                                                                                        |
| Browser journey, German, auto            | base    | Passed. Reported `de`. Draft: “Willkommen zu dem Projekt.” (100%) and “Heute nehmen wir eine Kluisse vor, für Rundisse.” (93%).                                                                                                                                                                             |
| Browser journey, German, fixed `de`      | tiny    | Passed. Draft: “Willkommen zu dem Projekt. Hoiter nehmen wie einer Kurser vor,” (88%) and “für den Messer.” (91%).                                                                                                                                                                                          |
| Server API, full English clip            | tiny.en | “welcome to the project. Today we will record a short walk from” (85%), “a familiar editor and” (31%), “and we will share it with the team.” (92%).                                                                                                                                                         |
| Server API, full English clip            | base.en | “Welcome to the project. Today we will record a short walk from” (84%), “a new editor and then we will share it with the team.” (81%).                                                                                                                                                                      |
| Server API, full German clip, auto       | tiny    | Reported `de`. “Willkommen zu dem Projekt.” (75%), “Heute nehmen wir eine kurze Vorführung des Neuneditors auf und” (60%), “Teilen niedrache, mit dem Team.” (55%, marked Check).                                                                                                                           |
| Server API, full Spanish clip, auto      | tiny    | **No output.** whisper-cli reported `es` with detection probability 0.40 but produced no segments, so the server answered 422. With `es` fixed it produced “Bienvenidos al proyecto. Hoy vamos a hablar de un remenemosación” (94%) and “del WEMO en histori Nespuesa, Comparty de Moscone Lequipo.” (84%). |
| Studio model download through the server | base.en | 147,964,211 bytes downloaded through an HTTPS proxy, verified and installed in 3.2 s.                                                                                                                                                                                                                       |

The 31% cue was the only wrong cue the score caught in the English clip. “walk from” instead of “walkthrough of” scored 85%.

Speed on the full 7.72-second English clip, measured with the command-line options the server uses (`-ojf -osrt -ml 64 -sow`) and the 1-minute load average between 3.9 and 4.3 from other jobs on the host: tiny.en took 7.57, 0.86 and 0.73 seconds in that order, tiny 0.83, 1.18 and 3.44 seconds, and base.en 1.72, 1.69 and 1.34 seconds. The cause of the 7.57-second outlier was not isolated. The median real-time factor was about 0.11 for tiny.en and 0.22 for base.en. Under a load average near 14, the same tiny.en command took 6 to 25 seconds. CPU contention dominates these numbers. Treat them as indicative only.
