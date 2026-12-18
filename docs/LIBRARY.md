# DAWgify Sample Library & Asset Platform

DAWgify's library makes the DAW feel stocked and navigable: licensed built-in
packs (original synthesis plus accepted real CC0/CC BY recordings), a
searchable browser, auditioning, waveform previews, favorites, drag-to-load,
drum-kit loading, local imports and a pack manager. It works
fully offline inside Spotify because the built-in audio is embedded at build
time; user imports are stored locally in IndexedDB and never redistributed.

- **126 assets** across **5 built-in packs** (120 audio files, ~24 MB total).
- **6 drum kits × 6 lanes**, **42 instrument/bass one-shots**, **12 loops**,
  **18 FX**, **12 vocal chops**.
- Every built-in asset records `license`, `author`, `source`, attribution and
  licence URL where required, tags, BPM and key.
- Search, BPM/key/type/category/tag/pack/favorites filters, sorting and a
  peaks-based waveform preview.
- Preview (loops), double-click load, drag to workspace, drag to a drum lane.
- Local import of files, folders, or pack manifests (JSON with companion files
  or embedded base64 audio) with license display and quota handling.
- MCP tools: `list_sample_packs`, `search_samples`, `get_sample_info`,
  `load_sample`, `get_library_stats`.

![DAWgify Sample Library](../docs/images/library.png)

---

## 1. Architecture

```
src/library/
  types.ts              Asset/pack/license/filter/stats domain types
  manifest.ts           Manifest validation, normalization, filename inference
  peaks.ts              Waveform peaks computation + resampling
  assetStore.ts         IndexedDB: user packs/assets, favorites, peaks cache
  libraryClient.ts      list/search/get/import/preview/favorites/kit loading
  SampleBrowser.tsx     Library tab UI (sidebar, list/grid, detail, pack manager)
  audio.d.ts            `*.wav` module declaration for tsc
  packs/
    core/
      generated.ts      AUTO-GENERATED imports + metadata + peaks
      audio/**/*.wav    120 original WAVs (16-bit mono, 44.1 kHz)
      manifest.ts       Pack metadata, kit definitions, lane mappings
    LICENSES.md         Generated license/source table for every asset
```

### Data flow

1. `libraryClient.init()` registers the built-in packs synchronously, then
   hydrates imported packs/favorites from IndexedDB.
2. `searchSamples(query, filter)` runs over an in-memory index (name, tags,
   pack, key, description). It is synchronous and well under the 50 ms budget
   for the full catalog.
3. `getAudioBuffer(assetId)` resolves audio from (in order) the IndexedDB blob,
   an inline data URL, or the pack's embedded `audio[file]` map; decodes it with
   the shared `AudioEngine` context and caches the `AudioBuffer`.
4. `SampleBrowser` calls back into `AppShell`, which reuses the existing
   `setBuffer` + `sliceByBpm`/`createSlice` pipeline, so library playback goes
   through the same FX/voice path as Spotify captures and file imports.
5. Drum kits are registered through `registerCustomDrumKit` (new in
   `DrumSynth.ts`) and appear in the existing kit selector as
   `DAWgify <kit name>`.

### Asset identity

- Built-in id format: `core.<pack>.<slug>` (e.g.
  `core.drums.808-trap-kick`, `core.instruments.rhodes-c3`,
  `core.kits.909-house`).
- User id format: `user.<pack>.<slug>` (unique; collisions get `-2`, `-3`…).
- Pack id format: `dawgify-core-*` for built-ins, `user.*` for imports.
- Favorites, MCP calls and future project references use these stable ids.

---

## 2. Built-in content

| Pack | Assets | Contents |
|---|---|---|
| `dawgify-core-drums` | 36 one-shots + 6 kits | TR-808 Trap, TR-909 House, MPC60 Boom-Bap, Acoustic Room, Lo-Fi Tape, Stadium 808 — each with kick, 808 sub, snare, closed hat, open hat and perc |
| `dawgify-core-instruments` | 42 | 10 basses (sub, reese, upright, FM, acid, Moog, rubber, wobble, pluck, sine 808), 13 keys (Rhodes, Wurlitzer, Juno, organ, bells, celesta, mallet, music box, synth leads), 10 plucks/guitars (nylon, koto, harp, kalimba, marimba, pizzicato, guitar chord, muted, slide, reversed), 5 pads, 4 brass |
| `dawgify-core-loops` | 12 | 4 drum loops (boom-bap 90, trap 140, house 124, lo-fi 84), 3 chord loops (Rhodes Fm9 90, Juno Cmaj7 100, Wurli Dm9 84), 2 bass loops (sub Fm 90, acid Gm 124), pluck melody Am 92, vocal chop loop 95, dusk pad 80 |
| `dawgify-core-fx` | 18 | risers, downlifter, impact, sub drop, reverse cymbal, tape stop, vinyl crackle/pop, whoosh, air sweep, glitch stutter, laser, metal hit, heartbeat, dark drone, sparkle, shutter |
| `dawgify-core-vocals` | 12 | ooh/aah/eh/mm/hey/yeah/oh chops, stacked ooh/aah harmonies, breathy ah, F-minor and A-minor riffs |

All audio is synthesized from scratch by
[`scripts/generate-library-audio.py`](../scripts/generate-library-audio.py)
using only the Python standard library. No third-party recordings, commercial
packs or Spotify captures are bundled. The complete per-file license table is
[`src/library/packs/LICENSES.md`](../src/library/packs/LICENSES.md).

Regenerate the pack (deterministic, ~16 s):

```bash
python3 scripts/generate-library-audio.py
# or one group
python3 scripts/generate-library-audio.py --only loops,fx
```

The generator rewrites `generated.ts`, the WAVs and `LICENSES.md` together, so
metadata, peaks and licenses cannot drift from the audio.

### Waveform peaks

Every built-in asset ships 96 normalized peak buckets in `generated.ts`, so
the browser can render waveforms without decoding audio. User imports compute
peaks at decode time, store them on the asset record and cache them in the
`meta` store. `getPeaksSync` is used for list rendering; `getPeaks` lazily
recomputes missing peaks from the decoded buffer.

---

## 3. Using the Library UI

Open the **Library** tab in DAWgify.

- **Sidebar** — filter by pack, category (Drums, Drum Kits, Bass, Keys &
  Melodic, Vocals, Loops, FX, Other), **Smart collections** (auto collections
  built from sample analyses: loops, one-shots, drum families, bass/keys/pads/
  vocals/fx, tempo bands, keys, bright/dark, swung, mono/wide) or favorites.
  Every row shows a count.
- **Analysis badges** — rows fall back to stored analysis values (BPM, key,
  detected role) when the manifest has none; see
  [Sample intelligence](SAMPLE-INTELLIGENCE.md).
- **Toolbar** — text search; type, key and BPM-range filters; sort (best
  match/name/type/BPM/duration/newest); favorites toggle; list/grid view.
- **Rows/cards** — play button auditions (loops/pads loop); clicking selects;
  double-click loads into the Sampler; the star toggles favorites; `Space`
  auditions and `F` favorites the focused row.
- **Drag and drop** — drag a row anywhere into the DAWgify workspace to load it
  into the Sampler, or drop it on one of the six **Drop on lane** targets to
  assign it to that drum lane.
- **Detail panel** — large waveform, load/preview/WAV download, drum-lane
  assign, duration/BPM/key/size/sample-rate/channels, license/author/source,
  asset id, description and tag filters. For kits, each of the six lanes can
  be previewed or assigned individually.
- **Pack manager** (kit icon in the sidebar) — import files, folders or pack
  JSON; inspect every pack's license/author/version/tags; browse or delete
  imported packs; export a pack manifest; see local audio usage and browser
  quota; remove all imports.

### Loading behavior

- **Loop** → project BPM follows the loop's BPM (if tagged) and the loop is
  sliced into one-bar chops (`sliceByBpm`, 4 beats per slice).
- **One-shot** → becomes a single named slice covering the whole file.
- **Drum kit** → decodes all available lanes, registers
  `DAWgify <kit name>` and switches the live drum bank.
- **Drum lane assign** → replaces only that lane in the live bank and sets the
  kit selector to `custom`.

### Imports

1. **Import files** — selects multiple audio files. A new `user-import` pack is
   created; filenames infer type, BPM (`..._90bpm.wav`), key (`rhodes_fmin_90`)
   and tags. Decode failures are skipped and reported.
2. **Import folder** — same as above, preserving the folder name as pack name.
3. **Import pack .json** — accepts a manifest plus companion audio files. If a
   `.json` is mixed into a folder selection, the manifest path is used
   automatically. Audio may also be embedded as base64 `data:` URLs, so a
   single JSON file is enough.

Imported packs always receive the `user-import` license and remain on the
device. Deleting a pack removes its records and blobs from IndexedDB and clears
its decoded buffers/object URLs.

Examples:

- [`docs/manifests/user-pack.example.json`](manifests/user-pack.example.json)
  — metadata referencing `kick.wav`, `snare.wav`, `hat.wav`.
- [`docs/manifests/embedded-pack.example.json`](manifests/embedded-pack.example.json)
  — fully self-contained pack with a base64 WAV.

---

## 4. Manifest schema

```ts
interface SamplePack {
  id: string;                 // /^[a-z0-9][a-z0-9._-]*$/i
  name: string;
  version: string;            // default "1.0.0"
  schemaVersion: 1;           // optional, defaults to 1
  description?: string;
  author?: string;
  license: "CC0-1.0" | "public-domain" | "original" | "user-import";
  sourceUrl?: string;
  tags?: string[];
  builtin?: boolean;          // false for imports
  audio?: Record<string, string>; // file -> data URL / URL (self-contained packs)
  assets: SampleAsset[];
}

interface SampleAsset {
  id: string;
  packId: string;             // filled in by the importer
  name: string;
  type: "kick" | "snare" | "hat" | "perc" | "808" | "bass" | "keys" |
        "pluck" | "pad" | "brass" | "vocal" | "fx" | "loop" | "drumkit" | "other";
  file: string;               // relative path inside the pack
  durationSec?: number;
  bpm?: number;               // 20..300
  key?: string;               // "F Minor" or root note "C3"
  rootNote?: string;
  tags: string[];
  license: string;
  author?: string;
  source?: string;
  sourceUrl?: string;
  description?: string;
  waveformPeaks?: number[];   // normalized 0..1, ideally 96 buckets
  drumLane?: "kick" | "sub808" | "snare" | "hatClosed" | "hatOpen" | "perc";
  kitLanes?: Partial<Record<DrumLaneId, string>>; // for drumkit assets
  dataUrl?: string;           // optional inline audio
}
```

Validation (`validateSamplePack`) is non-throwing and returns
`{ pack?, errors, warnings }`. Hard errors: missing/invalid id or name,
non-object manifest, unsupported license/type, duplicate asset ids, missing
`file` on audio assets, broken kit-lane references. Warnings (import continues):
missing tags, invalid peaks (recomputed), BPM out of range, unknown lane.
Normalization clamps peaks to 0..1, drops invalid fields and fills defaults.

### Adding a built-in pack

1. Put licensed WAVs under `src/library/packs/<pack>/audio/` (the repository
   ignores `*.wav` generally; `src/library/packs/**/*.wav` is explicitly
   allowed in `.gitignore`).
2. Generate or write a manifest module that exports a `SamplePack[]` with full
   `license`, `author`, `source`, `tags`, `bpm`, `key` and `waveformPeaks`.
   For synthesized content, extend the Python generator so peaks and
   `LICENSES.md` are produced automatically.
3. Import the packs into `src/library/libraryClient.ts` (`registerBuiltins`)
   alongside `CORE_PACKS`.
4. Add the license rows to `src/library/packs/LICENSES.md`.
5. Run `npm run test:library`, `npx tsc --noEmit` and `npm run build`.
6. Audio imports use the esbuild `dataurl` loader (`.wav` → base64 data URL),
   declared for TypeScript in `src/library/audio.d.ts`. No asset server or
   network access is required at runtime.

**Licensing rules:** only `original`, `CC0-1.0` or `public-domain` content may
be committed. Never bundle Spotify captures, commercial packs, or "free" packs
whose license forbids redistribution. User imports are always `user-import`
and local-only.

---

## 5. MCP tools

All library tools route through the existing Hub → UI command bridge, so they
operate on exactly the same in-memory/IndexedDB library as the UI.

| Tool | Purpose |
|---|---|
| `list_sample_packs` | Packs with license/author/counts/size + library stats |
| `search_samples` | Text + type/category/pack/key/BPM/tags/favorites search with limit |
| `get_sample_info` | Full sample record incl. peaks, license, source and kit lanes |
| `load_sample` | Load into sampler, load a whole kit, or assign a drum lane |
| `get_library_stats` | Totals, per-type/category counts, storage estimate, packs |

Example flow:

```json
{ "name": "search_samples", "arguments": { "query": "rhodes", "type": "keys", "limit": 8 } }
{ "name": "get_sample_info", "arguments": { "sampleId": "core.instruments.rhodes-c3" } }
{ "name": "load_sample", "arguments": { "sampleId": "core.instruments.rhodes-c3" } }
{ "name": "load_sample", "arguments": { "sampleId": "core.kits.909-house" } }
{ "name": "load_sample", "arguments": { "sampleId": "core.drums.808-trap-kick", "lane": "kick" } }
{ "name": "search_samples", "arguments": { "category": "loops", "bpmMin": 85, "bpmMax": 100 } }
```

`load_sample` returns `{ loaded: true, kind: "sampler" | "drumkit" | "drum-lane", ... }`.
Use `get_studio_state` (which now includes a `library` block) to confirm the
client is initialized and inspect library stats before/after loading.

---

## 6. Persistence, quotas and edge cases

| Case | Behavior |
|---|---|
| IndexedDB unavailable | Library still works; imports stay in memory for the session and a warning is shown |
| Quota exceeded | Import is kept for the session, error explains how to free space; pack manager shows usage/quota |
| Corrupt/undecodable file | That file is skipped with a reason; valid files still import |
| Missing audio file | `getAudioBuffer` throws a readable error; importing a manifest with missing assets skips them and lists them |
| Broken kit lane | Validation rejects the manifest; loading a kit with partial lanes reports missing lanes and still loads the rest |
| Duplicate ids | Manifest duplicate ids are rejected; imported ids colliding with existing assets are re-allocated |
| Invalid peaks | Dropped with a warning and recomputed on first decode |
| Preview decode failure | Error surfaced in the Library notice area; no stuck playback state |
| Tab switch / unmount | Preview stops and the preview callback is cleared |

Storage details:

- Database `dawgify_library_v1` with stores `packs`, `assets` (blob + metadata,
  `packId` index) and `meta` (favorites, `peaks:<assetId>` cache).
- Built-ins are never written to IndexedDB.
- Object URLs for user blobs are cached and revoked on delete/download.

---

## 7. Testing & performance

```bash
npm test                    # node smoke tests + browser integration tests
npm run test:library        # 20 manifest/content/WAV/MCP smoke tests
npm run test:library:browser # 21 headless-Firefox tests (IndexedDB, decode, kits, imports, quota)
npx tsc --noEmit
npm run build
```

The browser suite is skipped automatically when Firefox is not installed. It
bundles the real client and exercises IndexedDB persistence, favorites, audio
decoding, composite kit peaks, kit auditioning, kit/lane loading, embedded and
loose-file imports, corrupt-audio handling, delete/cleanup and real timing
budgets (search and cold decode).

The node suite additionally decodes every committed WAV and asserts RIFF/WAVE
headers, mono 44.1 kHz 16-bit format, duration agreement with metadata, peak
headroom, RMS signal, DC offset and no clipping. It also verifies the five
library MCP tools are both declared in the server and handled by the UI bridge.

Both suites assert pack counts (6 kits, 40+ one-shots, 12+ loops, 16+ FX,
12+ vocals), the 30 MB audio budget, unique ids/files, complete license
provenance, 96-bucket peaks, kit-lane referential integrity, loop BPM/key
metadata, and validation behavior for duplicate ids, unknown types/licenses,
missing files, broken kit refs, invalid peaks and non-object JSON.

Performance notes:

- Search/filter/sort is in-memory over ~126 assets; list rendering is memoized
  and only visible peaks arrays are recomputed.
- Waveform rendering uses one canvas per row at device pixel ratio (capped at
  3×) and static peaks, so it does not decode audio.
- Preview decodes on demand and reuses the shared AudioContext; the smallest
  one-shots decode in a few milliseconds.
- Built-in audio is bundled as base64 data URLs (no HTTP, no CORS, no asset
  server). The app bundle grows by ~32 MB; the repo audio is ~24 MB.

---

## 8. Troubleshooting

- **Library says "Loading…" forever** — IndexedDB may be blocked by another
  tab; reload. Built-ins should still appear once initialization completes.
- **A sample will not preview** — open the detail panel; the notice bar shows
  the decode error. Verify the file plays outside DAWgify and is WAV/MP3/OGG/
  FLAC/M4A/AIFF.
- **Import says storage is full** — open Pack manager, delete unused imported
  packs ("Remove all imports" is available), then retry. Built-ins are
  unaffected.
- **Dropping on a lane does nothing** — kits cannot be dropped on a single
  lane; drop a one-shot, or use the kit's detail panel "Load kit".
- **Kit selector shows the old kit** — load the kit again; the selector lists
  custom kits under `DAWgify <name>` / `custom`.
