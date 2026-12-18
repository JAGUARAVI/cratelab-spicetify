# Creative FX — convolution, tape/console, amp, pitch and spectral

Status: implemented in `feature/complete-dynamics-fx` (C4). Everything runs in
the existing Web Audio engine; there is no Rust/native backend and no VST/CLAP
host.

## Architecture

```
src/audio/creative/irAssets.ts        real IR provenance + inlined WAV data URLs
src/audio/creative/ir.ts              synchronous WAV decode, resample, AudioBuffer cache
src/audio/creative/wav.ts             dependency-free WAV encode/decode/resample
src/audio/creative/dsp.ts             reference DSP (FFT, convolution, YIN, pitch, granular, vocoder)
src/audio/creative/creativeWorkletSource.ts   AudioWorklet processors
src/audio/creative/worklets.ts        per-context module registration
src/audio/creative/fxAutomation.ts    beat-based FX parameter lanes
src/audio/NodeGraphEngine.ts          node construction + offline automation scheduling
src/ui/NodeAutomationStrip.tsx        lane editor in the Node Inspector
src/ui/NodeEditor.tsx                 presets and pitch-report readout
```

The real-time processors are AudioWorklets. The offline bounce and the live app
register the same module source on their own `BaseAudioContext`; there is no
second DSP copy and no pass-through fallback. A context that cannot register
worklets fails with `CREATIVE_WORKLET_UNAVAILABLE`/`CreativeWorkletError` and
keeps the previous chain audible.

## Real impulse responses

Five genuine captures ship inside the bundle (they are inlined as data URLs by
the esbuild `.wav` loader, so no asset server is required):

| Space | Source | Author | Licence | Shipped |
| --- | --- | --- | --- | --- |
| Royal Ballroom | `Rooms/Commercial/Hotels/Ballrooms/Royal Ballroom.wav` | Conner (itsmusician IR-Library) | MIT | 48 kHz, stereo, 3.0 s |
| The Pantheon, Rome | `Rooms/Historical/Landmarks/The Pantheon (Rome)/The Pantheon Optimal.wav` | Conner (itsmusician IR-Library) | MIT | 48 kHz, stereo, 4.5 s |
| Vintage Plate I | `Plates/Conner Plate I/…/Conner Plate I Soft Mallet Medium.wav` | Conner (itsmusician IR-Library) | MIT | 192→48 kHz, stereo, 2.8 s |
| HG Spring Tank | `Springs/HG Spring/HG Spring Stereo Soft.wav` | Conner (itsmusician IR-Library) | MIT | 96→48 kHz, stereo, 3.4 s |
| 4×12 Vintage 30 | Jester's Brutal Pack 1.0, `Impulses/48kHz/1_Cookie_Monster.wav` | Jester Dyne Productions | CC0-1.0 | 48 kHz, mono, 1.196 s |

Processing for shipping is limited to sample-rate conversion, 16-bit PCM,
tail truncation with a short equal-power fade, and a peak-normalisation gain
recorded per asset. No synthetic tails, noise bursts or generated IRs are used.
`docs/audio-manifest.json` carries the same provenance and `audit:licenses`
accepts MIT and CC0 assets.

`analyzeIr` reports measured peak/RMS, direct-sound presence and a rough RT60;
the render harness also convolves a unit impulse and compares the result with
the decoded IR sample-for-sample.

## Processors

| Node | Type | Implementation |
| --- | --- | --- |
| IR Convolution | `convolution` | Real IR into a `ConvolverNode` (`normalize = false`), pre-delay, post-convolution damping/low-cut, wet/dry and return gain. IR length shortens the captured tail with a click-free fade. |
| Tape Machine | `tape` | Pre-emphasis → drive waveshaper → head bump → HF loss → modulated delay for wow/flutter. Output compensated so drive changes character more than level. |
| Console Preamp | `console` | Transformer low shelf, triode-ish waveshaper, air shelf, parallel wet/dry. |
| Amp Simulator | `amp` | Input gain → asymmetric tube preamp → bass/mid/treble/presence stack → push-pull power-amp clip → real 4×12 cabinet IR (or Direct). |
| Bitcrusher | `bitcrusher` | Worklet: bit-depth quantisation, sample-and-hold downsampling, dither, wet/dry. |
| Channel Vocoder | `vocoder` | Worklet: 8/12/16/24-band analysis/synthesis filter bank, formant shift, attack/release, wet/dry. Input 0 = carrier, input 1 = modulator. |
| Pitch Correction | `pitchcorrect` | Worklet: YIN detection + two-grain pitch shifter with scale snap, tolerance and strength; posts a ~10 Hz detection/correction report. |
| Granular Cloud | `granular` | Worklet: deterministic grain scheduler (position, size, density, pitch, spray), Hann windows, per-grain pan. |
| Spectral Freeze | `spectral` | Worklet: STFT freeze, smear, robot phase and spectral shift with overlap-add. |

All creative nodes have real parameter ranges, defaults, manual entries,
factory presets and offline rendering. Select/toggle parameters are not
automatable; numeric parameters are.

## Automation

Every numeric FX parameter exposes a stable target (`fx:<nodeId>:<param>`) and
a beat-based lane in the Node Inspector. The live transport evaluates the lane
and pushes effective values through the normal node update path. Offline
renders schedule native `AudioParam` automation for Web Audio nodes and pass a
context-relative timeline to the dynamics worklet. Bounces that start mid-song
prepend the interpolated value at the render start, and lane times are mapped
through the active tempo map, so a drawn curve follows both a range bounce and
a variable-BPM tempo map from the first frame.

`paramAutomation` is optional in `FxGraphState`; older sessions load with no
lanes and no change in sound.

## Integration

- **Node graph**: nine new node types and fourteen preset chains, including
  `tape_cathedral`, `vocal_android` and `glitch_cloud`; the Node Inspector shows
  node presets, the automation strip and the live pitch report.
- **Mixer / master**: the master strip can engage the real true-peak limiter
  (see `docs/DYNAMICS.md`); the master meter block shows spectrum, phase, M/S,
  dynamic range, bands and limiter gain reduction without re-rendering the
  mixer at meter rate.
- **Offline render**: `bounceArrangementToWav`, `renderArrangementAudio` and
  `renderSliceToWav` install both worklet modules before compiling a graph;
  missing modules throw typed errors rather than rendering dry.
- **MCP**: `add_fx_node` accepts every creative/dynamics type, `apply_fx_preset`
  accepts the new chains, and the agent guide documents the IR-backed nodes.
- **Persistence**: presets and automation lanes serialize with the FX graph;
  IRs are code assets, not session state.

## Tests

- `src/audio/creative/creative.test.ts` — IR decoding/provenance, FFT vs direct
  convolution, resampling, YIN across the musical range, pitch-correction
  report and real shift, bitcrusher quantisation, tape/console harmonics,
  granular pitch, vocoder spectrum, spectral shift, node ranges/defaults/
  presets, worklet registration and FX automation math.
- `tests/render-harness.ts` — real `OfflineAudioContext`: convolution reproduces
  the bundled IR, each creative worklet renders audio, deterministic granular
  output, automation moves wet mix, arrangement bounce routes a real IR bus,
  dynamics automation applies in a bounce and follows a variable tempo map.
- `scripts/test-creative-browser.mjs` — headless Chrome live vs offline
  sample-for-sample parity for bitcrusher, granular and spectral.

## Known limits

- Pitch correction and the vocoder are monophonic; polyphonic material produces
  unstable detection or a smeared envelope.
- The spectral processor is an artistic STFT effect, not a phase-vocoder time
  stretcher; offline time/pitch stretching belongs to the sampler workstream.
- IR length is capped at the shipped capture length; shortening is supported,
  lengthening is not.
- Worklets require an AudioWorklet-capable context (Spotify's Chromium or
  Firefox). Unsupported hosts get a typed error, never a silent bypass.
