# Neural Auto-Tune: research results

Status: **research prototype, not shipped**. The shipping Auto-Tune path remains
the DSP engine. This work adds a feature-flagged, browser-only neural research
path, measured evidence, and an audited model/licence record.

- Branch: `feature/autotune-neural`
- Research code: `src/autotune/neural/`, `research/neural-autotune/`
- Feature flag: default **OFF** (`src/autotune/neural/flag.ts`)
- Production bundle: unchanged; a production build contains **0** neural,
  SwiftF0 or ONNX Runtime symbols (see “Packaging” below).
- No native backend, no cloud inference, no uploaded audio.

## Verdict

| Component | Licence-clear? | Works? | Real-time? | Shippable now? |
|---|---|---|---|---|
| SwiftF0 F0/voicing (ONNX) | Yes, MIT | Yes, browser + worker | Yes, ~16× realtime WASM | **Yes, behind the flag** (not wired into the live node) |
| Note-level target predictor | Yes, original code | Yes | Offline, negligible CPU | **Algorithm is shippable**; integration is research-only |
| Chiaki vocoder (ONNX) | Yes, Apache-2.0 | Yes, browser WASM | Offline: RTF 0.43 on 4 WASM threads | **Offline Neural Studio candidate**, subject to listening/product approval |
| PC-NSF-HiFiGAN (ONNX) | No, CC BY-NC-SA 4.0 | Yes, research only | Offline: Node RTF 0.25 | **No** for shipping; research reference |
| Diff-Pitcher / BERT-APC / StylePitcher / PitchFlower | Not usable as shipped | Not integrated | No | **No** (see audit) |

The useful, honest result is split:

1. **Neural F0 + note-level targets fix real failures of the shipping DSP
   analysis** on the owned A-minor riff: YIN has 80–87% octave errors there,
   while SwiftF0 has 0%, and the note predictor corrects +40-cent detune to
   within ~7–10 cents.
2. **Neural vocoder resynthesis is not yet a drop-in replacement for TD-PSOLA.**
   It corrects pitch much better on the tested fixtures, but it moves formants
   more and is 10–20× slower than PSOLA. It is an offline renderer, not a live
   effect.

## What was built

```
src/autotune/neural/
  flag.ts              opt-in feature flag (default OFF), non-commercial gate
  types.ts             shared frame/track/note/model contracts
  models.ts            audited model registry (hashes, licences, contracts)
  swiftf0.ts           SwiftF0 ONNX loader, resampling, chunking, silence gate
  yinFallback.ts       shared-YIN fallback on the same frame contract
  service.ts           detector lifecycle + guaranteed fallback
  notes.ts             note segmentation, key/chord/MIDI context, target curve
  mel.ts               Slaney log-mel front-end for pitch-controllable vocoders
  vocoder.ts           Chiaki/PC-NSF/ONNX vocoder harness + resynthesis
  metrics.ts           F0, formant, MCD/log-mel, level and contour metrics
  workerProtocol.ts    worker message contract
  neuralPitchWorker.ts real module worker (model loads/inference off main thread)
  workerClient.ts      serialised worker client with timeout/fallback
  index.ts             public research surface

research/neural-autotune/
  fetch-models.mjs     downloads + SHA-256 verifies audited weights
  make-fixtures.mjs    rebuilds the real owned/CC0 fixtures
  run-ts.mjs           Node TS runner (research deps stay out of the app)
  scripts/bench-f0.ts
  scripts/bench-resynthesis.ts
  fixtures/            committed owned/CC0 WAVs + provenance manifest
  results/             committed measured JSON
```

The live node (`src/autotune/live.ts`), studio renderer (`src/autotune/psola.ts`,
`studio.ts`), MIDI tools and UI are **not modified**. Nothing imports the neural
directory unless a caller has checked the flag.

## Model / licence audit (2026-12-18)

| Model | File / SHA-256 | Size | Licence | Commercial? | Contract | Browser runtime | Decision |
|---|---|---|---|---|---|---|---|
| SwiftF0 | `swiftf0-model.onnx` `6385e8c2…94b0a22` | 135,090 B | MIT (code + weights) | Yes | `audio [1,N]` 16 kHz + `fmin/fmax` scalars → `pitch` float64, `confidence` float32 at 16 ms | ORT Web WASM/WebGPU; 135 KB model, ~15 MB WASM | **Integrated** |
| Chiaki-Vocoder 2026.12.1 | `chiaki_vocoder_2026.12.1.onnx` `3880a7bf…ed71eb` | 56,762,629 B | Apache-2.0 (weights + NOTICE) | Yes | `mel [1,T,128]` natural-log Slaney, `f0 [1,T]` Hz → `waveform [1,T*512]` 44.1 kHz | ORT Web WASM/WebGPU; 56.8 MB | **Integrated, offline** |
| PC-NSF-HiFiGAN 2025.02 (OpenVPI / DiffSinger Community Vocoders) | `pc_nsf_hifigan_44.1k_hop512_128bin_2025.02.onnx` `b297c0c7…6155d` | 56,616,643 B | Weights: CC BY-NC-SA 4.0; repo code: AGPL-3.0 | **No** | Same mel/f0 → waveform contract | ORT Web (research gate) | **Research only** |
| Diff-Pitcher | Hugging Face `Higobeatz/Diff-Pitcher` | PyTorch ckpts | Model card says MIT | Yes | Diffusion + BigVGAN; no ONNX export | Not browser-viable | Not integrated |
| BERT-APC | No released checkpoint | — | Demo repo MIT; no weight licence | Unclear | MusicBERT + correction head; paper only | — | Not integrated (no weights) |
| StylePitcher | No public code/weights | — | None found | Unclear | Rectified-flow pitch curves | — | Not integrated |
| PitchFlower | Hugging Face `diegotg343/PitchFlower` | PyTorch | CC BY-NC-SA 4.0 | **No** | Flow codec with pitch control | Not browser-viable | Not integrated |
| PC-DDSP (CombSub) | No pin-able licence-clear checkpoint | — | Code MIT; weights unclear | Unclear | mel/f0 → waveform | Exportable in principle | Not integrated |
| Neurodyne | No public code/weights | — | — | Unclear | Adversarial pitch-independent representation | — | Not integrated |

### Exact blockers for the non-integrated references

- **Diff-Pitcher**: iterative diffusion + BigVGAN is far outside a browser
  offline/real-time budget; the released code is research-grade PyTorch and has
  no pinned ONNX/runtime path. Naturalness reference only.
- **BERT-APC**: only a demo page is public; the MusicBERT checkpoint and
  correction head are not released. The note-level context idea is implemented
  deterministically in `notes.ts` without copying unlicensed weights.
- **StylePitcher**: no public code or weights at audit time.
- **PitchFlower**: weights are CC BY-NC-SA 4.0; non-commercial. It is not needed
  because Chiaki/PC-NSF already cover the pitch-controllable mel/f0 contract.
- **PC-DDSP**: training code is MIT, but no reproducible, licence-clear
  inference checkpoint was available. The harness can load any ONNX vocoder
  with the same mel/f0 contract.

PC-NSF deserves a specific note: the `openvpi/vocoders` **repository code is
AGPL-3.0**, while the release statement places the **weights** under
CC BY-NC-SA 4.0. CrateLab uses only the ONNX weights and does not copy or link
the AGPL source. Both the non-commercial restriction and the code/weight
distinction are recorded in `models.ts` and in the fetched
`PC-NSF-WEIGHTS-LICENSE.txt`.
- **Neurodyne**: paper only.

### Licence guardrails enforced in code

- `isNeuralAutotuneEnabled()` is false unless explicitly opted in through a
  global, a query parameter or localStorage.
- `isNonCommercialNeuralModelAllowed()` is a **second** explicit opt-in.
- `loadVocoder()` throws `LICENCE_BLOCKED` for PC-NSF unless that second opt-in
  is set. The shipping path never calls it.
- `loadSwiftF0()` and `loadVocoder()` verify SHA-256 before creating a session.
- Model weights are not committed and not in the production bundle. The
  fetch script records hashes and licences.

## Hardware and browser

| Run | Environment |
|---|---|
| Node F0/resynthesis benchmark | AMD Ryzen 9 8945HS (16 logical CPUs), Linux x64, Node 26.11.1 |
| Browser harness | Headless Chromium 155.0.0.0, WASM SIMD, cross-origin isolated, 4 WASM threads |
| Browser WebGPU probe | WebGPU adapter available in headless Chromium (SwiftShader software adapter) |

Node timings are wall-clock around the documented operation; browser timings are
`performance.now()` in the page/worker. RTF = processing seconds / audio seconds.

## F0 detector results

Fixtures:

- Controlled harmonic tones with 5.5 Hz ±25-cent vibrato for exact frame-level
  ground truth (test signals, not product audio).
- Owned CrateLab formant-synthesized vocals with known score notes:
  `aah-c3` (C3), `breathy-ah-c4` (C4), `riff-amin` (A3/C4/E4),
  `riff-fmin` (F3/G#3/C4).
- Public-domain/CC0 real singing: 12 s of “Twinkle Twinkle Little Star” by
  Dcoetzee (Wikimedia Commons, CC0). No score annotation is claimed for this
  excerpt; it is used for agreement/voicing robustness.

Metrics on annotated note regions include every voiced frame in the window
(octave errors are counted, not filtered out). “Stable” metrics only use frames
within 40 cents of the annotated centre.

| Fixture | SwiftF0 mean abs cents | SwiftF0 RPA@50c | SwiftF0 octave errors | YIN mean abs cents | YIN RPA@50c | YIN octave errors |
|---|---:|---:|---:|---:|---:|---:|
| controlled 82.41 Hz + vibrato | 4.2 | 1.00 | 0% | 2.4 | 1.00 | 0% |
| controlled 110 Hz | 3.5 | 1.00 | 0% | 2.5 | 1.00 | 0% |
| controlled 220 Hz | 2.9 | 1.00 | 0% | 2.5 | 1.00 | 0% |
| controlled 440 Hz | 4.4 | 1.00 | 0% | 2.5 | 1.00 | 0% |
| controlled 880 Hz | 6.8 | 1.00 | 0% | 2.8 | 1.00 | 0% |
| controlled 1046.5 Hz | 4.8 | 1.00 | 0% | 6.6 | 1.00 | 0% |
| controlled 220 Hz, 10 dB SNR noise | 2.9 | 1.00 | 0% | 2.5 | 1.00 | 0% |
| owned `aah-c3` | 6.5 | 1.00 | 0% | 7.6 | 1.00 | 0% |
| owned `breathy-ah-c4` | 7.9 | 1.00 | 0% | 7.5 | 1.00 | 0% |
| owned `riff-amin` | **7.5** | **1.00** | **0%** | **1366.2** | **0.06** | **80%** |
| owned `riff-fmin` | **13.5** | **0.98** | **0%** | **1225.7** | **0.03** | **87%** |
| CC0 Twinkle (no score) | agreement with YIN: median 3.3c, 98.9% within 50c; 0% octave | 553/750 voiced | — | 959/1196 voiced | — | — |

Interpretation:

- On clean controlled tones and clean single-voice owned fixtures, both
  detectors are accurate; YIN is actually slightly better in cents there.
- The owned riffs contain two detuned voices (`detune_stack=2`). YIN locks onto
  the subharmonic/octave below on 80–87% of annotated frames. SwiftF0 does not
  make that error. This is the strongest measured reason to prefer the neural
  detector for the product’s real vocal chops.
- On real CC0 singing, the two detectors agree within 50 cents on 98.9% of
  jointly voiced frames; SwiftF0 is more conservative (553 vs 959 voiced frames)
  and avoids 72 frames that YIN marks voiced, mostly accompaniment/breath.

### Latency / CPU (Node, 1 thread for YIN; SwiftF0 default ORT threads)

| Operation | Wall RTF | CPU/wall ratio |
|---|---:|---:|
| SwiftF0 | 0.015–0.019 | 1.2–1.5 |
| YIN fallback | 0.005–0.011 | 2.0–2.7 |

SwiftF0 model load: **37.5 ms** Node CPU, **231 ms** Chromium WASM (cold).

Browser worker path (off the main/audio thread):

- SwiftF0 in a module Worker: **175–183 ms** model load, **83–85 ms** analysis
  for 1.7 s audio (RTF ≈ 0.049–0.050), **0 frame difference** and **0 cent
  median difference** versus the main-thread run.
- Main-thread browser F0: 102 ms for 1.7 s (RTF 0.060).

## Note-level target intelligence

`predictNoteTargets()` does not invent notes. It:

1. segments the measured F0 track at sustained pitch changes (4-frame medians
   before/after, 60 ms minimum boundary spacing),
2. computes a robust stationary centre from the inner 60% of each note,
3. estimates key with Krumhansl–Kessler profiles when no key is supplied,
4. chooses a real scale/chromatic note near the centre, scored by chord tones,
   tonic/dominant, melodic interval continuity and repeated motif,
5. applies a **phrase-contour prior**: when the performed interval is close to
   an integer interval, prefer the candidate that makes the corrected interval
   exact,
6. shifts the note centre and keeps the measured residual:
   `targetFrame = sourceFrame + (targetCentre − sourceCentre)`.

Results on the owned fixtures:

| Fixture (source) | Detected note centres | Chosen targets |
|---|---|---|
| `riff-amin` | A3 56.97, C4 60.01, E4 63.94 | A3 57.00, C4 60.00, E4 64.00 |
| `riff-fmin` | F3 53.02, G#3 56.02, C4 60.02 | F3 53.00, G#3 56.00, C4 60.00 |
| `aah-c3` | C3 48.02 | C3 48.00 |
| `breathy-ah-c4` | C4 60.02 | C4 60.00 |
| `riff-amin` +40c | A3 57.44, C4 60.35, E4 64.43 | A3 57.00, C4 60.00, E4 64.00 |
| `riff-amin` +70c | A#3 57.69, C#4 60.77, F4 64.67 | A3 57.00, C4 60.00, **E4 64.00** |

The +70-cent case is the context test: 64.67 is only 33 cents below F4 and 67
cents above E4, so nearest-note logic chooses F4. The A–C–E phrase prior chooses
E4, the intended note. Without it the correction would be musically wrong.

Contour preservation is exact by construction: the regression test checks that
every target residual equals the source residual for a vibrato tone
(`< 1e-6` semitones). Measured contour correlation on rendered audio:

- Chiaki: 0.90–0.92 on the riff, 0.80 on Twinkle.
- PC-NSF: 0.86 on the riff, 0.80 on Twinkle.
- TD-PSOLA: 0.23 on the riff, 0.24 on Twinkle.
- TD-PSOLA chromatic: 0.62 on the riff, 0.42 on Twinkle.

## Resynthesis results

All renders keep the source duration (length ratio 1.0000) and are level-matched
to the source RMS. MCD is computed from coefficients 1–13 of an **orthonormal**
DCT of the natural-log mel, skipping log-floor/silence frames; it is internally
consistent across the methods but is not numerically comparable to HTK/librosa
MCD values that use a different normalisation. “Region” means all voiced frames in annotated note windows;
for Twinkle there is no score annotation, so only F0-vs-target is reported.

### Owned `aah-c3`, +40 cents

| Method | Region cents | RPA@50c | Formant distance | MCD | Log-mel RMSE | Level Δ | Contour corr. | RTF (Node) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| source | 40.0 | 0.83 | 0 Hz | 0 | 0 | 0 dB | 1.00 | — |
| TD-PSOLA (scale) | 40.1 | 0.66 | 11 Hz | 7.0 dB | 3.18 dB | 0.0 dB | 0.46 | 0.031 |
| TD-PSOLA (chromatic) | 22.5 | 0.78 | 33 Hz | 12.0 dB | 5.88 dB | 0.0 dB | 0.52 | 0.018 |
| Chiaki | **9.0–9.2** | **1.00** | 112–119 Hz | 12.8–14.2 dB | 6.12–6.17 dB | 0.0 dB | **0.90–0.91** | 0.254–0.267 |
| PC-NSF | **6.3** | **1.00** | 27 Hz | 9.3 dB | 6.23 dB | −0.8 dB | 0.74 | 0.250–0.265 |

### Owned `riff-amin`, +40 cents

| Method | Region cents | RPA@50c | Octave errors | Formant distance | MCD | Log-mel RMSE | Level Δ | Contour corr. | RTF (Node) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| source | 49.2 | 0.81 | 0% | 0 Hz | 0 | 0 | 0 dB | 0.99 | — |
| TD-PSOLA (scale) | 677.0 | 0.40 | 22% | 9 Hz | 20.9 dB | 7.76 dB | 0.0 dB | 0.23 | 0.018 |
| TD-PSOLA (chromatic) | 711.2 | 0.26 | 53% | 20 Hz | 18.9 dB | 6.66 dB | 0.0 dB | 0.62 | 0.014 |
| Chiaki | **16.4** | **0.95** | **0%** | 40–53 Hz | 17.6–18.1 dB | 8.23–8.24 dB | 0.0 dB | **0.92** | 0.253–0.257 |
| PC-NSF | **18.6** | **0.93** | **0%** | 23 Hz | 15.8 dB | 7.61 dB | 0.0 dB | 0.86 | 0.246–0.256 |

The TD-PSOLA failures here are not a vocoder-quality comparison: the shipping
PSOLA analysis uses YIN and takes the subharmonic. The neural detector removes
that failure. On the aah case, scale targeting also flips between C3 and D3 when
vibrato crosses the semitone midpoint; the note-level predictor removes that
flip.

### CC0 Twinkle, +40 cents (no score annotation)

| Method | F0 vs target, cents | RPA@50c | Formant distance | MCD | Log-mel RMSE | Contour corr. | RTF (Node) |
|---|---:|---:|---:|---:|---:|---:|---:|
| source | 55.0 | 0.45 | 0 Hz | 0 | 0 | 0.60 | — |
| TD-PSOLA (scale) | 117.4 | 0.24 | 174 Hz | 8.8 dB | 6.67 dB | 0.24 | 0.016 |
| TD-PSOLA (chromatic) | 66.2 | 0.37 | 84 Hz | 9.2 dB | 4.39 dB | 0.42 | 0.016 |
| Chiaki | **7.5** | **0.99** | 233–256 Hz | 13.7–13.8 dB | 7.44–7.71 dB | **0.80** | 0.269–0.283 |
| PC-NSF | **7.0** | **0.99** | 134 Hz | 10.0 dB | 6.61 dB | **0.80** | 0.265–0.287 |

### Copy-synthesis sanity check

Copy synthesis (source mel + source f0) with Chiaki on the owned riff: 5.1–5.4
cents mean F0 error, 0% octave errors, 42–53 Hz mean formant distance, MCD
~16.5–18.8 dB, level −0.0 dB. This confirms the mel/f0 front-end and ONNX
contract are working; the corrected-render differences are not a broken
front-end.

### Browser resynthesis (Chromium, 4 WASM threads)

On the 1.7 s owned detuned riff:

- Chiaki cold model load: **197–213 ms**.
- Copy synthesis: **RTF 0.49–0.51**; corrected: **RTF 0.43–0.45**.
- Corrected output: stable cents **6.7–7.0**, formant distance **40–56 Hz**,
  normalized MCD **17.6–17.9 dB**, level 0.0 dB.
- Single WASM thread was RTF ~1.48–1.59; cross-origin isolation plus 4 threads
  makes offline rendering ~2.3× faster than realtime on this laptop.
- WebGPU session creation succeeds with the full ORT Web build, but on the
  headless SwiftShader adapter the same render is **RTF 30–32** — do not treat
  “WebGPU available” as a speed win. Real-GPU hardware still needs measuring.

### Memory

Node process (RSS):

| Point | RSS |
|---|---:|
| before models | 58.8 MB |
| SwiftF0 loaded (ORT session) | 93.5 MB (≈ +35 MB) |
| + Chiaki loaded | 206.8 MB (≈ +113 MB) |
| + PC-NSF loaded | 322.4 MB (≈ +116 MB) |
| peak during two sessions | 1145 MB |

Browser (Chromium, both a WASM and a WebGPU Chiaki session alive):
**322 MB** total via `performance.measureUserAgentSpecificMemory()`; a single
WASM session measured ~197 MB in the earlier run. Budget at least ~150 MB of
browser memory per 56 MB vocoder session plus ORT.

## Listening-test notes

**No human listening panel was run in this environment.** The numbers above are
objective proxies, not subjective ratings. Generated renders are written to
`research/neural-autotune/results/renders/` (git-ignored; run
`npm run bench:neural-autotune` to regenerate). A shipping decision needs a
blind A/B with real listeners.

What the measurements predict, to be verified by ear:

- **Chiaki**: strongest contour retention and lowest pitch error, but the
  largest formant movement (40–256 Hz on the corrected fixtures). Expect a more
  “vocoded”/breathy sustained vowel than the source; the 56 MB HiFiGAN will not
  be identity-transparent on a single singer.
- **PC-NSF**: similarly accurate pitch, consistently smaller formant movement
  (23–134 Hz) and lower MCD than Chiaki on these fixtures. It is the better
  research reference but **cannot ship** under CC BY-NC-SA 4.0.
- **TD-PSOLA**: best formant preservation (9–11 Hz) and 10–20× faster, but on
  the shipped scale path it can output the wrong note (YIN octave errors on the
  riff; C3↔D3 flips on the aah). It is the right real-time engine; it needs a
  better detector/target curve, which is exactly what the neural F0/note layer
  provides.
- **Recommended A/B**: source vs TD-PSOLA vs Chiaki corrected, level-matched,
  randomized order, on `aah-c3-detuned40`, `riff-amin-detuned40` and a clean
  held note; ask “same note?”, “same singer?”, “robotic/natural”.

## Packaging and feature flag

- Default OFF. Enable explicitly with
  `globalThis.__CRATELAB_NEURAL_AUTOTUNE__ = true`,
  `?cratelabNeuralAutotune=1`, or the localStorage key
  `cratelab.neural-autotune.enabled`.
- Non-commercial weights additionally require
  `cratelab.neural-autotune.allow-noncommercial` / the corresponding global.
- The production build was checked: `dist/cratelab/index.js` is 23,531,813 B and
  contains **0** occurrences of `SwiftF0`, `onnxruntime` or
  `cratelab.neural-autotune`. The 135 KB SwiftF0 model and 56 MB vocoders are
  research assets only.
- `npm run test:autotune:neural` loads ONNX Runtime Web and the models; it is
  intentionally not part of `npm test`/`verify`.

## Tests

- `tests/unit/autotune-neural.test.ts` (13 tests, real owned fixture + controlled
  signals):
  - flag default OFF and every opt-in path,
  - enabled detector without a model reports `MODEL_MISSING`,
  - disabled detector falls back to real YIN and labels the path,
  - hash mismatch and session-failure error codes,
  - non-commercial vocoder licence embargo,
  - model metadata/hash/licence assertions,
  - note segmentation and target prediction on the measured C3 fixture,
  - 40-cent-sharp correction with exact contour preservation,
  - 67-cent-flat E4 resolved by the A–C–E interval prior,
  - Krumhansl key estimate,
  - silence produces no fabricated notes.
- Browser harness (`npm run test:autotune:neural`): real SwiftF0 in Chromium,
  real module Worker (0 frame/0 cent difference), real Chiaki ONNX vocoder,
  WASM 4-thread and WebGPU probes, measured JSON in
  `results/browser.json`.
- F0/resynthesis benchmarks: `npm run bench:neural-autotune` writes
  `results/f0.json` and `results/resynthesis.json`.
- Full existing suite: 372 tests pass; `npm run typecheck`, `npm run build`,
  `npm run audit:licenses -- --strict` pass.

## Known limitations / blockers

1. **No live integration.** The live FX node still uses YIN. Wiring the neural
   F0/note path into `live.ts` would require an async model handshake in the
   graph compile path and a worker bridge; that is deliberately out of scope
   for this research phase.
2. **Offline vocoder only.** Browser WASM is RTF 0.43 on 4 threads, not
   real-time-safe with other work; WebGPU on the headless software adapter is
   unusable. No attempt was made to run diffusion models.
3. **Timbre.** Formant distance and MCD show the vocoder changes timbre more
   than PSOLA. A listening panel and possibly a singer-specific fine-tune are
   required before shipping a “Neural Studio” render.
4. **PC-NSF is non-commercial.** It stays behind the second opt-in and is never
   in the shipping path. Chiaki is the licence-clear alternative.
5. **No score-annotated public-domain singing corpus was available** without a
   blocked download (Vocadito/Zenodo returned HTTP 403 from this network).
   Owned fixtures carry the score-level claims; the CC0 Twinkle excerpt is used
   for real-world agreement/robustness only, and the report says so.
6. **PSOLA baseline limitations found:** the shipping studio path can leave a
   +40-cent note uncorrected when vibrato crosses a semitone midpoint (scale
   target flips C3↔D3), and it takes YIN’s subharmonic on the detuned riff.
   These are existing DSP findings, not neural-path claims; they are documented
   here for the DSP owners.

## Reproduction

```bash
# 1. research dependencies (isolated from the app)
cd research/neural-autotune && npm install

# 2. audited weights (MIT + Apache-2.0; skip PC-NSF with --skip-noncommercial)
cd ../.. && node research/neural-autotune/fetch-models.mjs

# 3. real fixtures (owned + CC0; requires ffmpeg with rubberband)
node research/neural-autotune/make-fixtures.mjs

# 4. measured evidence
npm run bench:neural-autotune
npm run test:autotune:neural

# 5. app checks (models are not needed)
npm run typecheck && npm test && npm run build
npm run audit:licenses -- --strict
```
