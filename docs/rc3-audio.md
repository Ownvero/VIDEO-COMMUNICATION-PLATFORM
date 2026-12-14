# RC3 sound profiles

Open **Export** and choose **Sound** under **Frame-accurate movie**. The choice applies to Precise MP4, Precise WebM and the WAV button in the browser editor. Each open dialog keeps its selection if preferences change in another tab. Background movie retries retain the selected preset. Preview, quick videos, native movie export and transcription keep the Studio mix.

| Choice | Processing |
| --- | --- |
| Studio mix (default) | Keep the edit's gate, compressor and trim. No extra scan. |
| Clear voice | Gentle compression and a −16 LUFS target. |
| Clear voice, less noise | Light spectral noise reduction, gentle compression and a −16 LUFS target. |
| Podcast, strong clean-up | Stronger spectral noise reduction and compression with a −16 LUFS target. |
| Broadcast loudness | Keep Studio compression and target −23 LUFS. |

Choose Studio mix for music or sustained tones that noise reduction could mistake for hum. The voice profiles replace the existing compressor. All loudness targets replace any automatic trim, preserving the gate, fades, track levels and timing. The original project and named versions stay unchanged.

A loudness target adds one audio-only scan before export. Studio's BS.1770 meter uses bounded energy bins at 44.1 kHz for WAV and 48 kHz for movies. Boosts stop at 24 dB and sample peaks are limited by gain selection to −1 dBFS. Clips without a measurable 400 ms block receive no boost. **Checks passed** shows estimated loudness and sample peaks before movie encoding. Lossy encoders may change those levels. This is a sample-peak measurement and does not certify true-peak or broadcast compliance.

## Integration and checks

The sound options from 44d6ccb use the existing timeline mixer, shared dynamics function and bounded Studio loudness meter. The noise reducer reuses fixed stereo FFT and overlap buffers. Its 2,048-sample delay at both output rates is compensated by pre-reading and zero-padding the tail. Stateful output processors run only on emitted samples. The separate frame progress callback retains the correction in e20fa91.

Run the following from a checkout with dependencies installed, FFmpeg on PATH and a Playwright browser available.

```sh
npm run build
node --experimental-strip-types --test tests/audio.mjs tests/dsp.mjs
npx playwright test tests/e2e/audio-processing.spec.mjs tests/e2e/sound.spec.mjs
```

The unit checks include comparisons with FFmpeg ebur128, gated tone bursts over deterministic hiss, compressor behavior, partial hops, window-size invariance and cancellation. The browser checks import a real joined AAC fixture and decode the downloaded files. Hardware listening tests with real microphone hiss, background music, room echo and overlapping voices remain necessary before making subjective quality claims.
