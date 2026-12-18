# Multi-Sample Clip Engine

CrateLab used to have exactly one decoded `AudioBuffer` for the whole project:
every sampler track played the same sample. The multi-sample engine removes that
limit. Sampler tracks own a **default sample asset**, and the arrangement can
hold independent **sample clips**, each referencing its own asset with its own
trim, offset, gain, fades, transpose, loop and reverse.

Existing projects keep their sound: the old global buffer is automatically
registered as asset **`legacy-main`**, and any sampler track without an
`assetId` resolves to it.

---

## 1. Data model

`src/library/types.ts` defines the library contract (`SampleAsset`, `SamplePack`,
`AssetType`, `LicenseInfo`) and the registry-facing `ProjectAsset` metadata.
The library layer owns the full browser, manifest and IndexedDB store; this
engine only needs the metadata shape and is tolerant of extra fields.

```ts
// src/types.ts (DawTrack additions)
assetId?: string;          // default sample for this sampler track
clips?: SampleClip[];      // independent timeline clips
```

```ts
// src/samples/clipModel.ts
interface SampleClip {
  id: string;
  trackId: string;
  assetId: string;
  startBeat: number;   // timeline, beats
  endBeat: number;     // timeline, beats (exclusive)
  offsetSec: number;   // start inside the asset, seconds
  gain: number;        // 0..2
  fadeInSec: number;
  fadeOutSec: number;
  pitchSemitones?: number; // resampling transpose
  reverse?: boolean;
  loop?: boolean;
  name?: string;
  color?: string;
}
```

Timeline positions are tempo-relative (beats); source positions and fades are
audio-domain (seconds). Changing the project BPM moves clips and fades with the
grid without re-rendering the sample.

---

## 2. Architecture / files

| File | Purpose |
|---|---|
| `src/library/types.ts` | Roadmap §4.3 library contract (packs/manifests), re-exporting the engine's runtime asset types |
| `src/samples/assetContract.ts` | Runtime `ProjectAsset` and drag contract used by the library and the engine |
| `src/samples/clipModel.ts` | `SampleClip` model, factories, clamping, fallback ids (`legacy-main`) |
| `src/samples/clipScheduler.ts` | **Pure** timing/envelope math used by live + bounce + tests |
| `src/samples/assetRegistry.ts` | Project asset registry, decoded-buffer LRU cache, waveform peaks |
| `src/samples/migration.ts` | v3 → v4 session migration, asset placeholder creation |
| `src/samples/clipDrag.ts` | Library→track/timeline drag payload parsing (JSON, plain id, OS file) |
| `src/samples/audioTransfer.ts` | Base64 WAV encode/decode for project JSON export |
| `src/samples/testTone.ts` | Deterministic generated tones/noise for verification |
| `src/samples/audioProbe.ts` | Goertzel probe for the in-app self-test |
| `src/samples/selfTest.ts` | Real-engine offline-bounce verification |
| `src/sampler/granular.ts` | Pure granular grain scheduling (fixed/scan/cloud) |
| `src/sampler/timeStretch.ts` | Offline WSOLA/phase-vocoder stretch, pitch and formant shift |
| `src/sampler/sampleEdits.ts` | Non-destructive sample-edit command stack |
| `src/audio/ClipVoice.ts` | One clip voice (source + envelope) for live **and** offline |
| `src/audio/bufferUtils.ts` | Per-buffer reversed copies (WeakMap cache) |
| `src/audio/AudioEngine.ts` | Voice playback from any asset buffer, clip trigger, prefix stop |
| `src/audio/DawTransport.ts` | Live lookahead clip scheduling, loop-wrap resume, offline bounce |
| `src/ui/SampleClipLane.tsx` | Clip lane + clip inspector |
| `src/ui/DawSequencer.tsx` | Track sample selector, drop targets, clip lane, inspector |
| `src/store/persistence.ts` | Schema v4 (`assets`, `assetAudio`) + mirror rules |
| `src/mcp/cratelab-mcp-server.mjs` | `assign_sample_to_track`, `add_sample_clip`, `list_track_samples`, `create_test_sample`, `verify_multisample_engine` |

---

## 3. Playback: live/offline parity

Both paths use the same two modules:

1. `resolveClipPlay(clip, { bpm, playbackSpeed, assetDurationSec, atBeat })`
   computes source offset, sounding length, playback rate, loop points,
   reverse-mapped read offset and fades. It clamps trimmed clips to the end of
   the asset and returns `null` when a clip would be silent.
2. `triggerClipVoice(ctx, buffer, play, dest, when)` builds the
   `AudioBufferSourceNode → GainNode` graph and applies `clipGainPoints()`
   automation (1.5 ms de-click attack, 4 ms release minimum).

`DawTransport` schedules clip onsets inside its 85 ms lookahead window using the
same loop-wrap-aware delta math as chop events (`eventDeltaBeats`), so scheduled
clips are sample-accurate. It also handles:

- **seek into a clip** (resumes with the correct source offset after a short
  scrub debounce),
- **loop brace wraps** (long clips are re-seeked at the loop start; voices from
  the previous pass are stopped),
- **missing assets** (silent; never substituted with a different sample),
- **same asset on multiple tracks** (shared decoded buffer, independent track
  buses/voices),
- **pause/stop** (clip voices are stopped explicitly).

The offline bounce follows the same rules: each sampler track resolves its
`track.assetId` for chop events, and every clip resolves its own `assetId`.
Tones, trims, fades, reverse, loop and rate are therefore identical to what was
heard live.

### Per-track chop events

A sampler track's 32-slice chop timeline still works per track: set
`track.assetId` and its slice events (`slice.start/end`) are read from that
asset instead of the legacy buffer. Different sampler tracks can slice different
samples simultaneously.

---

## 4. Backward compatibility & migration

- `legacy-main` is reserved for the old global buffer.
- Any buffer loaded through the existing UI/MCP flows (demo, file, Spotify
  capture, saved session) is registered as `legacy-main` automatically.
- `migrateProjectSession()` (schema v4):
  - keeps every existing track/field untouched;
  - adds metadata for `legacy-main` when the project has legacy audio;
  - validates clips, dropping only unusable entries;
  - creates placeholder metadata for clip/track asset ids that are referenced
    but missing, so the arrangement does not lose clips.
- Older `.cratelab.json` files and IndexedDB v3 sessions load unchanged; their
  chop events keep playing the legacy buffer.
- Session/IndexedDB saves include metadata **and decoded audio** for independent
  assets (`assetAudio`), so a multi-sample project restores its sound. The
  localStorage arrangement mirror intentionally excludes audio blobs.
- JSON export embeds each decoded asset as a base64 WAV and restores them on
  import (including `legacy-main` as the sampler's main sample).

---

## 5. UI workflow

1. Select a sampler track. Its header shows a **sample selector** (default
   `Main Sample` = `legacy-main`).
2. Drag a sample card (library MIME `application/x-cratelab-asset`), a plain
   asset id, or an audio file:
   - onto the **track header** → assigns the track's default sample (and, on an
     empty track, also places a clip at the playhead),
   - onto the **clip lane** → imports (if a file) and creates an independent
     clip at the drop beat without changing the track's default sample.
3. Clip interactions:
   - drag body → move, **edges** → trim (left edge shifts `offsetSec`),
   - **Alt+drag** → clip gain (or use the inspector),
   - **corner handles** → fade in/out,
   - select → inspector with gain, fades, offset, transpose, loop, reverse,
     exact length, “Fit length”, “Set track sample”, delete.
4. `Test Samples` in the transport bar runs the real-engine verification
   described below.

Clips display the asset waveform (peak cache), gain in the label, a transpose
badge, and a hatched pattern for looped clips.

---

## 6. MCP

| Tool | Use |
|---|---|
| `create_test_sample` | Generate a license-free tone/noise asset (QA, sound design) |
| `assign_sample_to_track` | Set a sampler track's default asset (`assetId`, `source: "tone"/"demo"/"legacy"`) |
| `add_sample_clip` | Place a clip (`beatStart`, `durationBeats`, `offsetSec`, `gain`, fades, transpose, reverse, loop) |
| `list_track_samples` | Tracks → default asset + clips; all assets + cache usage |
| `verify_multisample_engine` | Render two generated tones as two tracks and report mix/solo spectral proof (`live: true` also plays/captures the realtime transport) |

`get_studio_state` / `cratelab://state` now include `assets`, `assetCache`, and
per-track `assetId`, `assetName` and `clips`. `update_daw_track` accepts
`assetId`, `clips` and `clearClips`.

Example (prove independent playback from an agent):

```json
{"name":"create_test_sample","arguments":{"name":"A 220","frequency":220,"seconds":1}}
{"name":"create_test_sample","arguments":{"name":"B 660","frequency":660,"seconds":1}}
{"name":"assign_sample_to_track","arguments":{"trackId":"trk-sampler-1","assetId":"<A>"}}
{"name":"add_sample_clip","arguments":{"trackId":"trk-sampler-1","assetId":"<A>","beatStart":0,"durationBeats":2}}
{"name":"add_sample_clip","arguments":{"trackId":"trk-sampler-2","assetId":"<B>","beatStart":0,"durationBeats":2}}
{"name":"bounce_beat_wav","arguments":{"filename":"multisample-check.wav"}}
```

---

## 7. Memory management

`AudioAssetRegistry` caches decoded buffers by `assetId` and enforces a 320 MB
PCM budget. When over budget it evicts least-recently-used buffers, always
protecting `legacy-main`, the asset just registered, and every asset id the
arrangement currently references (`setPinnedAssets`, updated whenever tracks or
clips change). A project therefore never loses the sound of a clip it still
uses, even if the user auditions many samples. Metadata survives
eviction (the asset shows as `loaded: false`). Waveform peaks are cached per
asset and invalidated when a buffer is replaced. Reversed buffers are cached per
source buffer (`WeakMap`) so reverse clips do not rebuild copies per hit.

`releaseBuffers(referencedIds)` is available and tested for explicit cache
pruning; clip/track deletion deliberately keeps PCM cached because Undo can
restore the clip, and the byte budget already bounds unused audio.

---

## 8. Verification

### Node harness — `npm test`

`tests/multisample/harness.ts` generates two PCM16 WAVs locally
(`tests/fixtures/multisample-220hz.wav`, `...-660hz.wav`), decodes them, and
renders a two-track arrangement using the **same** `resolveClipPlay` +
`clipGainPoints` math the engine uses. It asserts:

- track A stem is 220 Hz / track B stem is 660 Hz (cross-tone power ratio > 100),
- the mix contains both, with distinct stems,
- sample-accurate onsets, trim offsets, reverse mapping, looping, fades and gain,
- seek-into-clip offsets and loop-wrap window math,
- v3 migration preserves tracks/events, v4 clip validation/placeholder creation,
- registry LRU eviction, metadata survival, peaks caching and reference scanning,
- missing-asset silence and two tracks sharing one asset without voice sharing.

30 checks, all passing (`npm test`).

### Real engine self-test — `Test Samples` button or MCP `verify_multisample_engine`

Runs inside Spotify/Chrome with the actual `OfflineAudioContext` bounce:

1. synthesizes 220 Hz and 660 Hz samples and registers them as assets,
2. builds two sampler tracks with independent clips and bounces the mix,
3. bounces each track solo,
4. repeats the mix as a per-track default-asset chop arrangement,
4. probes Goertzel power at both frequencies and checks:
   - mix is non-silent and contains both tones at comparable level,
   - solo A is ≥20× stronger at 220 Hz than 660 Hz (and vice versa),
   - per-track default assets drive chop events as well as clips,
   - both assets are registered and decoded,
   - the project-export base64 WAV path round-trips an asset's audio.

It does not modify the user's arrangement or tracks. Pass `live: true` to the MCP
tool to additionally play the tones through the live transport and analyze a
`MediaRecorder` capture.

### Automated real-browser live + bounce test

```bash
npm run test:engine   # builds, then runs headless Chrome against index.html?selftest=engine
```

`scripts/test-multisample-browser.mjs` serves the built standalone bundle to
headless Chrome over the DevTools protocol (never the CrateLab hub), runs
`runMultiSampleSelfTest` **and** `runMultiSampleLiveTest`, and fails the process
unless both pass. The live half records the realtime transport for 1.8 s per
pass (clip mix, solo A, solo B, chop mix; with a short retry for MediaRecorder
start jitter) and verifies the two tones appear independently. This is the
end-to-end proof that live and offline paths both resolve per-track and
per-clip assets.

### Manual live check

1. Load a sample (or use `create_test_sample` + assign/add clips as above).
2. Put different assets on two sampler tracks with clips at beat 0.
3. Press Play: both samples must sound simultaneously and independently.
4. Drag a clip, trim an edge, set fades/gain, reverse/loop it — changes are
   audible immediately.
5. `Bounce WAV`: the file must match the live arrangement, including both
   tracks, trims, fades and loop points.
6. Reload the session (or export/import project JSON): clips, assets and audio
   must return.

---

## 9. Integration notes / risks

- **Library contract**: `src/library/types.ts` holds the roadmap §4.3 manifest
  types and re-exports the runtime contract from `src/samples/assetContract.ts`.
  The engine imports `ProjectAsset` and `AssetDragPayload` from that contract, so
  the manifest/store can evolve without breaking clip persistence. Drag parsing
  accepts any `application/x-cratelab*` MIME, `text/plain` ids and OS audio
  files, and both `assetId`/`id` fields.
- **AudioBuffer across contexts**: decoded buffers are created in the live
  context and reused by `OfflineAudioContext` (permitted by Web Audio; sample
  rate conversion is handled by the source node). Fixtures/tests use 48 kHz.
- **JSON export size**: embedding base64 WAVs makes exported projects large.
  That is the cost of a complete round-trip; IndexedDB sessions use raw
  `ArrayBuffer`s instead.
- **Asset audio from the library**: a dragged library card whose audio has not
  been decoded/loaded into the project registry can be assigned as metadata, but
  adding a clip requires decoded audio (clear status message). The library
  loader can call `projectAssets.registerBuffer` to attach it.
- **Undo after deletion** is safe because PCM is not released on clip delete;
  memory stays bounded by the registry budget.
- **Loop region**: the bounce renders the full arrangement (existing behavior);
  live loop-brace wraps re-seek long clips.
- **Reserved id**: `legacy-main` is owned by the compatibility path; pack/library
  assets must use their own stable ids.
- **Pinned budget**: assets referenced by tracks/clips are exempt from the LRU
  budget. If a project alone exceeds 320 MB, it stays fully loaded rather than
  going silent; unused audition buffers are still evicted first.
- **Two voice paths**: clips use the shared `ClipVoice` for byte-identical live
  and bounce rendering. Chop events keep their pre-existing live/bounce
  implementations (now both asset-aware); the self-test verifies both produce
  the correct per-track sample, but their internal envelopes are separate code.
