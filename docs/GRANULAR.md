# Granular sampler / FX

Status: **implemented** in `feature/complete-sampler`. Real Web Audio grains in
live playback, the full bounce and stem renders; no native backend.

## Model

`SamplerZone.granular` (`src/types.ts`) adds a granular mode to any multisample
zone — a chop-slice zone, an asset zone, a velocity layer or a pad layer. Old
projects and zones created before this feature default to `enabled: false` and
keep the existing one-shot/loop voice.

```ts
interface SamplerGranularSettings {
  enabled: boolean;
  mode: "fixed" | "scan" | "cloud";
  grainMs: number;                 // 1..500
  overlap: number;                 // 1..8
  position: number;                // 0..1 inside the source region
  spraySec: number;                // 0..2 random position spread
  pitchSemitones: number;          // -24..24 per-grain rate
  pitchSpraySemitones: number;     // 0..12 random pitch spread
  reverse: boolean;                // read grains from the reversed source
  window: "hann" | "hamming" | "triangle" | "rect" | "tukey";
  panSpread: number;               // 0..1 per-grain stereo spread
  scanSpeed: number;               // 0.1..8 region traversals per note
}
```

`src/sampler/mappingModel.ts` owns `DEFAULT_GRANULAR_SETTINGS` and
`sanitizeGranular`, so sessions, JSON imports, SFZ imports and MCP all clamp the
same way.

## Grain scheduling

`src/sampler/granular.ts` is pure PCM/timing code:

1. Grain length is an **output** duration. Source length is `grainSec × rate`,
   so pitching a grain does not change its occupied time.
2. Spacing is `grainSec / overlap`.
3. `fixed` holds `position` with optional `spraySec` jitter.
4. `scan` advances through the region at `scanSpeed` (1 = one pass per note),
   wrapping at the end.
5. `cloud` scatters grain positions around `position` with spray.
6. Every grain gets a deterministic xorshift value for spray, pitch spread and
   pan. The same zone/key/start time produces the same cloud, and live/offline
   agree.
7. Grains are clamped to the source region, never reading outside the chosen
   slice/zone window.
8. Level is normalised by `1 / sqrt(overlap × windowMeanSquare)` with a small
   headroom factor, so changing grain size/overlap does not change loudness.
9. A hard `maxGrains` cap (12 000 by default) widens spacing for pathological
   settings and reports `truncated`.

`granularNaturalDuration` decides the sounding length when no sequencer gate is
present: scan uses `regionLen / scanSpeed`; fixed/cloud use the region length.

## Engine integration

`src/sampler/voiceGraph.ts` builds the real graph for `AudioContext` and
`OfflineAudioContext`:

- one `AudioBufferSourceNode` per grain into a per-grain `GainNode` window
  (`setValueCurveAtTime` with a generated Hann/Hamming/triangle/Tukey/rect
  curve) and a per-grain `StereoPannerNode`;
- all grains feed the zone's shared filter → amp envelope → output panner;
- reverse grains use the cached reversed buffer (`src/audio/bufferUtils.ts`);
- pitch/amp/pan/filter LFOs still run; pitch LFO modulates every grain;
- `DawTransport` live scheduling, `bounceArrangementToWav` and
  `MixerEngine` stems all call `resolveMappedEvent` → `scheduleMappedVoice`, so
  there is one granular implementation, not a live-only mock.

Choke groups, velocity layers, round robin, key zones, loop/crossfade and pads
apply to granular zones exactly as they do to normal zones.

## UI

The Mapping editor has a **Granular** block per selected zone:

- enabled, mode (Fixed/freeze, Scan, Cloud), window shape,
- grain ms, overlap, position, spray, pitch, pitch spray, pan spread,
  scan speed, reverse,
- **Audition** plays the selected zone through the real engine,
- **Reset** restores the defaults.

The sampler track bar has a **Granular** button that creates a zone for the
selected chop (or toggles the existing zone), enables granular and opens the
Mapping editor.

## Tests

- `tests/unit/granular.test.ts`: timing/spacing, fixed/spray bounds, scan
  movement, cloud determinism, pitch/reverse/pan, window curves, grain cap,
  sanitisation, zone playback and mapped-event propagation.
- `tests/unit/sample-processing.test.ts`: DSP for the editor.
- `tests/render-harness.ts` (`npm run test:render`, real `OfflineAudioContext`):
  fixed grains with per-grain stereo spread, grain-size level parity, scan from
  a 220 Hz region into a 660 Hz region, and a processed pitch-shift buffer.
- `scripts/test-features-ui.mjs` (`npm run test:ui`): Granular button, mode
  controls and live sample-tools panel in headless Chrome.

## Limits

- Grain count is bounded (12 000 per voice by default). Extremely long,
  extremely dense clouds are widened rather than allowed to allocate an
  unbounded number of Web Audio nodes.
- Granular is a zone mode. There is no separate mixer-insert granular FX node;
  point a zone at a full project asset to use it as an FX-style granular layer.
- Per-grain pitch is playback-rate pitch (formant follows pitch). Use the
  offline formant shifter in Sample Tools when formants must stay put.
- SFZ has no granular opcodes. JSON export is lossless for granular settings;
  SFZ export intentionally carries only the portable region/loop/filter/LFO
  subset.
- No native/Rust streaming is required or assumed.
