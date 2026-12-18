# Sampler mapping, drum layering and pad performance

The sampler track model keeps its chop bank (`Slice[]`), timeline clips and
per-track asset. A `SamplerMapping` adds a professional multisample layer on
top without changing existing projects: tracks without a mapping keep playing
their slices exactly as before.

## Model

`track.samplerMapping` (`src/types.ts`) contains:

- **Zones** — each zone points at a chop-bank slice (`sliceIndex`) or a project
  asset (`assetId`) and carries a source window (`sourceStartSec`,
  `sourceEndSec`), key range, velocity range, root key/tuning, gain/pan, layer
  group, round-robin group/mode/index, choke group and trigger mode.
- **Loop / crossfade** — sustain loop start/end plus a crossfade length and
  curve. Crossfades are real: the scheduler overlaps a newly started loop pass
  with the fading tail of the previous pass (or uses one prepared loop period
  for very long sustains).
- **Filter / LFO** — per-zone biquad filter with envelope and key/velocity
  tracking, plus an LFO routed to cutoff, pitch, amplitude or pan.
- **Sample start/end modulation** — velocity and key displace the read window
  before playback, so layers can open with dynamics or keyboard position.
- **Pads** — pad index, MIDI key, layer zone ids (stacked for drum layering),
  slice fallback, choke group, gain/pan and fixed performance velocity.
- **Chord sets** — named sets of pad indices with semitone offsets; pressing a
  member pad triggers the whole voicing.

## Playback

`src/sampler/mappedEvent.ts` resolves a sequenced slice event or pad press into
concrete zone/buffer/play triples. The live scheduler (`DawTransport`), the
arrangement bounce (`bounceArrangementToWav`) and stem rendering
(`MixerEngine`) all call it, so velocity-layer and round-robin decisions match
in every render path. `src/sampler/voiceGraph.ts` builds the actual Web Audio
graph (source → filter → amp envelope → panner, with loop chain and LFO) for
both `AudioContext` and `OfflineAudioContext`.

Round robin uses a deterministic xorshift state. Live playback keeps one state
per track; each bounce starts from a fresh state so repeated bounces are
identical. Choke groups stop earlier voices at the next hit in the group in
live playback, and shorten the scheduled voice in offline renders.

If a mapping has no zone for a slice/trigger, playback falls back to the legacy
slice voice — a mapping can never silently mute a chop bank it does not cover.

## Import / export

`src/sampler/mappingIO.ts` implements:

- JSON — lossless zones, pads and chord sets (`cratelab-sampler-mapping`).
- SFZ — portable `<region>` documents with key/velocity ranges, tuning, sample
  offsets, loop points, choke (`off_by`), amplitude/filter envelopes, LFO and
  round-robin (`seq_length`/`seq_position`). `loop_crossfade` is a documented
  CrateLab extension because SFZ has no crossfade attribute.

Malformed documents throw `MappingIOError` with a code (`EMPTY_MAPPING`,
`INVALID_JSON`, `INVALID_MAPPING`, `NO_REGIONS`) instead of loading silently.

## Persistence

The mapping is part of `DawTrack` and therefore travels through the existing
session manifest, localStorage mirror and project JSON. `sanitizeLoadedArrangement`
repairs ranges, clamps values, drops dangling pad zone ids and removes invalid
mappings on load.

## Large samples and the Rust bridge

`src/sampler/nativeStream.ts` talks to the Rust bridge:

- `GET /native/sample/info?path=` returns frames/sampleRate/channels.
- `GET /native/sample/stream?path=&startFrame=&frames=` returns one interleaved
  f32le PCM window.
- `loadSampleThroughBridge` streams the file in bounded windows and registers a
  decoded AudioBuffer for playback.

When the bridge is unavailable the client throws
`NativeSampleStreamError("NATIVE_UNAVAILABLE")`; the UI/MCP surfaces that error
and the normal in-browser decode remains available. Nothing pretends a native
stream succeeded.

## UI and MCP

The sampler tab has a **Mapping** panel (`src/ui/SamplerMappingEditor.tsx`):
zones, layers, RR, loop/crossfade, filter/LFO, start/end modulation, pad rack,
choke groups, chord sets and JSON/SFZ import/export. Pad presses play through
the mapping when it is enabled.

MCP tools: `get_sampler_mapping`, `set_sampler_mapping`, `trigger_pad`,
`import_sampler_mapping`, `export_sampler_mapping` and
`load_native_stream_sample`.

## Tests

- `src/sampler/mapping.test.ts` — key/velocity layer selection, cycle/random
  round robin, layering, pads/chords/chokes, loop clamping, crossfade seam and
  energy, start/end and filter/LFO modulation, JSON/SFZ round-trip, choke
  planning.
- `src/sampler/nativeStream.test.ts` — real HTTP streaming, truncation and
  bridge-unavailable typed errors.
