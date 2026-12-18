# Dynamics, mastering and metering (W10)

Status: complete in `feature/complete-dynamics-fx` (C4), merged with the
creative FX workstream. See `docs/CREATIVE-FX.md` for convolution, tape/console,
amp, bitcrusher, vocoder, pitch, granular and spectral processors.

This workstream adds real dynamics/mastering DSP and a metering layer to the
existing Web Audio engine. It does not depend on the Rust bridge: the
processors run in an `AudioWorklet`, which keeps them off the UI thread and lets
the exact same code run in live playback and offline bounces.

## Architecture

```
src/audio/dynamics/kernels.ts   self-contained DSP factory (one source of truth)
        │
        ├── Node/test path:  createDynamicsDsp().create(kind, sr, params)
        │
        └── AudioWorklet:    `${createDynamicsDsp.toString()}` embedded in
                             the generated module (worklet.ts)
                                    │
src/audio/dynamics/worklet.ts          ├── ensureDynamicsWorklet(ctx)
                                        ├── createDynamicsNode(ctx, {kind, params})
                                        └── meter messages → NodeGraphEngine
src/audio/dynamics/metering.ts   FFT, true peak, phase, M/S, dynamic range, bands
src/ui/DynamicsMeters.tsx        isolated meter leaves (rAF + refs, no setState)
```

Why the factory is a single self-contained function: stringifying it into the
worklet module would otherwise duplicate every algorithm and let the live path
drift from the tested path. `kernels.ts` therefore has no imports or
module-scope references. Tests import the same factory directly.

## Processors

| Node | Kind | What it does |
| --- | --- | --- |
| Dynamic EQ | `dyneq` | 3 bands, each with frequency, Q, threshold, ratio, range cap, enable; bandpass detection on the dry input, peaking-filter gain refreshed every 32 samples; per-band gain reduction. |
| Multiband comp | `multiband` | LR4 3-band crossover, per-band soft-knee compressor with independent threshold/ratio/attack/release/makeup, parallel mix; per-band gain reduction. |
| Transient shaper | `transient` | Fast/slow peak envelopes drive an attack boost and sustain reduction/boost; sensitivity, fast/slow times, output trim. |
| De-esser | `deesser` | Sibilance band envelope with split (band-only) or broadband gain reduction; frequency, Q, threshold, ratio, range. |
| Gate / expander | `gate` | Peak sidechain with HPF, hysteresis, hold and attack/release; gate closes to −Range, expander uses the ratio slope. |
| True-peak limiter | `limiter` | 4× polyphase inter-sample detector, lookahead sliding-minimum gain, release, stereo link, ceiling in dBTP, hard sample clamp; reports gain reduction and output dBTP. |
| Mastering chain | `mastering` | Input trim → low/high shelves → glue compressor → M/S width → true-peak limiter; reports glue+limiter gain reduction. |

All kernels are stereo, deterministic, denormal-safe (no feedback paths with
unbounded state), silence-in/silence-out, and tolerate extreme parameters.
The limiter introduces lookahead latency (`lookahead ms × sampleRate + 4`
samples); `NodeGraphEngine.getNodeLatencySamples` exposes it. Full
delay-compensation across parallel paths remains W7's responsibility.

### True-peak behaviour

The limiter detects inter-sample peaks with a causal 24-tap/phase 4× polyphase
windowed-sinc detector, applies a sliding-minimum gain over the lookahead
window, delays the signal by the same window, and clamps samples to the
ceiling. A 0.8 dB internal margin covers the new inter-sample peaks created by
gain modulation and clamping, so the *measured* 4× true peak stays under the
requested ceiling (verified in the browser harness and unit tests).

## Metering

`metering.ts` provides pure math plus stateful helpers:

- `fftRadix2` / `computeSpectrumDb` — Hann-windowed Welch spectrum calibrated so
  a full-scale sine reads 0 dBFS.
- `measureTruePeak` — independent 4× polyphase windowed-sinc true-peak meter.
- `PhaseCorrelationMeter` — normalized L/R correlation, smoothed.
- `MidSideMeter` — mid/side RMS and side-to-mid ratio.
- `DynamicRangeMeter` — 100 ms block RMS history; reports p95 − p10 range.
- `SpectrumSmoother` — display smoothing with decaying peak hold.
- `LiveMasterMeter` — one L/R analyser read → spectrum, phase, M/S, true peak,
  crest, dynamic range.
- `analyzeStereoBuffer` — offline report used by MCP and tests.

### Meter isolation

`MasterDynamicsMeters`, `MasterLimiterMeter` and `NodeDynamicsMeter` own their
animation loops. They mutate refs/DOM styles and draw canvases; they never call
`setState` per frame, so the Mixer strip tree and the NodeEditor graph do not
re-render at meter rate. The existing channel meters keep their
`useSyncExternalStore` contract.

## Integration

- **FX node graph**: seven new `NodeType`s with full `NODE_DEFINITIONS` params,
  manual entries, presets (`Mastering Suite`, `Drum Bus Punch`, `Vocal De-ESS
  Ride`) and inspector GR meters.
- **Mixer / master**: the master strip can replace the stock limiter with the
  true-peak limiter (`master.truePeakLimiter`, lookahead 0.5–10 ms). The master
  panel shows spectrum, phase, M/S, dynamic range, band meters and master
  limiter GR.
- **Offline render**: `renderArrangementAudio`, the DAW bounce, slice export and
  `renderMasterChainBuffer` install the worklet before compiling graphs; a
  missing worklet rejects with `DynamicsWorkletUnavailableError`
  (`DYNAMICS_WORKLET_UNAVAILABLE`). There is no pass-through fallback.
- **MCP**: dynamics nodes are in `add_fx_node`'s catalog; `set_master_strip`
  accepts the TP limiter fields; `get_dynamics_report` renders the master and
  returns true peak, phase, M/S, crest/PLR, dynamic range, band levels and
  per-node gain reduction.
- **Persistence**: new master fields normalize through `normalizeMasterStrip`;
  older sessions keep `truePeakLimiter: false`, so their sound is unchanged.

## Tests

- `src/audio/dynamics/dynamics.test.ts` — gain reduction, crossover isolation,
  true-peak ceiling/inter-sample detection, de-esser body preservation, gate
  open/close, mastering width, determinism, silence, extreme parameters.
- `src/audio/dynamics/metering.test.ts` — FFT vs naive DFT, spectrum
  calibration, band placement, phase mono/anti-phase/noise, M/S, dynamic range,
  true-peak accuracy, live/offline consistency.
- `tests/unit/dynamics-integration.test.ts` — node definitions, master
  normalization, bypass handling, typed worklet failure, latency math,
  worklet source self-containment.
- `tests/render-harness.ts` — real headless-Firefox `OfflineAudioContext`:
  worklet limiter true peak + sample-for-sample kernel parity (live/offline),
  Fusion graph compile/render, deterministic mastering bounce, master TP limiter
  in a full bounce.

## Benchmarks (Node 24, quick mode)

| Metric | Result |
| --- | --- |
| `dynamics.mastering-5s-stereo` | ~241 ms for 5 s stereo (~20× realtime), budget 1.5 s |
| `metering.stereo-analysis-5s` | ~72 ms for a 5 s stereo report, budget 1 s |
| Budgets | all pass |

The browser harness also confirms the worklet limiter output is bit-identical
to the direct kernel path, which is the live/offline parity gate.

## Known limits

- The worklet requires an `AudioWorklet`-capable context (Spotify's Chromium or
  Firefox). Unsupported hosts get a typed error, not a silent bypass.
- The limiter's ceiling is a true-peak target with a conservative internal
  margin; extremely dense material may reduce 0.3–0.8 dB more than the displayed
  ceiling to guarantee dBTP.
- Processors expose their parameters as standard FX params. Drawn FX-parameter
  automation is supported: live playback applies the lane on the transport tick,
  while offline renders pass a beat-to-second timeline into the dynamics
  worklet, which evaluates it per render quantum (about 2.7 ms at 48 kHz).
  Track-level automation remains the existing volume/pan/filter/send model.
- Latency compensation between parallel FX paths is W7 (routing/PDC); this
  workstream reports and exposes the limiter latency for that workstream.
