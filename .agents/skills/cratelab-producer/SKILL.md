---
name: cratelab-producer
description: Battle-tested workflow, MCP usage guide, musical math, and common-pitfall checklist for AI agents producing beats and controlling CrateLab (Spicetify DAW, Sampler, AI Vocal Isolation, NovaSynth & Fusion Node FX) via its MCP v2.1 server (64 tools).
---

# CrateLab Producer Skill — AI Agent Guide & Pitfall Reference

Use this skill whenever controlling **CrateLab** via the `cratelab-mcp-server.mjs` MCP server to sample tracks from Spotify, isolate vocals, design Fusion FX chains, program NovaSynth & drums, and bounce finished tracks.

---

## 1. Pre-Flight Checks (Do This First)

1. **Verify Hub & UI Connection**:
   - Call `get_studio_state` (or `GET http://127.0.0.1:47891/health`).
   - Confirm `uiConnected: true`. If `false`, ask the user to click **CrateLab** in Spotify's left sidebar (running `spicetify apply` restarts Spotify onto the Home page).
   - **Pitfall — Standalone Popout vs Spotify Desktop**: `Spicetify.Player` (`play_spotify_track`, `sync_spotify_track`) ONLY exists inside Spotify Desktop. Do not leave `http://127.0.0.1:47891/app` open in a browser while calling `play_spotify_track`, or the browser client may answer the SSE command first and return an error.
2. **Check build capabilities**:
   - Call `get_capabilities` before planning. It lists library, multi-sample, MIDI, automation, markers, mixer, stems and templates with `available: true/false` plus details.
   - Tools whose feature is not merged return `{ ok:false, code:"FEATURE_UNAVAILABLE", feature, hint }` and **do not change project state**. Read the `hint` and use the documented fallback; never retry the same call.
   - Read `cratelab://tool-catalog` for the live tool list instead of relying on a memorised count.

---

## 2. Sampling & Capturing from Spotify (Avoid Silent / Wrong-Section Captures!)

- **CRITICAL PITFALL — Forgetting `seekSeconds`**:
  - Spotify resumes from wherever the track was **last paused or ended** — or starts at `0.0s` (often a quiet intro or silence).
  - **ALWAYS pass explicit `seekSeconds`** to BOTH `play_spotify_track(uri, seekSeconds)` AND `capture_spotify_audio(durationSeconds, seekSeconds)`!
  - Even when re-recording the *same* song, **always pass `seekSeconds` again** — otherwise capture starts at the previous ending timestamp.
- **Spotify Search Fallback**:
  - In newer Spotify Desktop builds, `search_spotify` via `CosmosAsync` may return `0` results. If so, look up the track's `open.spotify.com/track/<ID>` URI and pass `spotify:track:<ID>` directly to `play_spotify_track`.
- **Capture Length**:
  - Capture `12–22` seconds of a rich vocal/melodic hook rather than 4–6s so you have multiple distinct musical phrases for a full arrangement.

---

## 3. Root-Cause Fix: AI Vocal Isolation

- **PITFALL — Drum Clash From the Original Sample**:
  - Sampling a full mix with drums/bass and layering DAW drums on top almost always causes muddy low-end and rhythmic flamming.
  - **Rule**: Unless the source track is already pure a cappella, **ALWAYS run `isolate_stems(mode: "vocals")`** (`Kim_Vocal_2.onnx`) right after `capture_spotify_audio`.
  - After isolation, verify with `listen_and_analyze(target: "sample", saveWav: true)` that `sub_20_60Hz` and `bass_60_250Hz` dropped near `0–2%`.

---

## 4. Exact Varispeed, Key & BPM Math (Zero Choppiness, Zero Out-of-Key Synths!)

Never guess tempo or key after speeding up or slowing down a sample:

1. **Measure the phrase length** (e.g. a 1-bar vocal phrase from `slice.start` to `slice.end` = $L_{\text{orig}}$ seconds).
2. **Choose musical varispeed** (exact semitone ratios keep tuning clean):
   - `+3 semitones` (chipmunk soul): `speed = 1.1892`
   - `+2 semitones`: `speed = 1.1225`
   - `-2 semitones` (dark Don Toliver / Travis): `speed = 0.8909`
   - `-3 semitones`: `speed = 0.8409`
   - Formula: $\text{speed} = 2^{\Delta\text{st}/12}$
3. **Transpose the key BEFORE writing 808s/chords**:
   - $\text{NewKey} = \text{OriginalKey} + \Delta\text{st}$
   - Example: Original in **E♭ Major** at `1.1892x` (`+3st`) = **F# Major**! Writing A Major chords underneath will clash badly.
4. **Lock DAW BPM to the varispeed phrase**:
   - $L_{\text{bar}} = L_{\text{orig}} / \text{speed}$
   - $\text{BPM} = 240 / L_{\text{bar}}$ (for 4 beats per phrase)
5. **Avoid Choppy Default Slicing**:
   - Don't leave equal 32-slice micro-chops on a soaring melody. Manually place clean phrase slices with `edit_slice` (`attack: 0.012`, `release: 0.14–0.22`, `chokeGroup: 1`).

---

## 5. Multi-Track Arrangement & MCP Schema Gotchas

- **CRITICAL PITFALL — `beatStart` vs `startBeat`**:
  - `set_arrangement` events MUST use **`beatStart`** (NOT `startBeat`!). Passing `startBeat` silently defaults every event to `beatStart: 0`, stacking all chops on Beat 1!
- **Build Full 16–20 Bar Song Arcs (Not Static 4-Bar Loops)**:
  - Use `bars: 16` or `20` and **`mutedBars`** on Drums, 808, and Counter-Melodies to create real dynamics:
    - **Intro (Bars 0–3)**: Vocals + wide NovaSynth Pad/Rhodes only (`drums` & `808` muted via `mutedBars: [0,1,2,3,...]`).
    - **Drop 1 (Bars 4–7)**: Drums + gliding `moog808` slam in.
    - **Peak Drop 2 (Bars 8–15)**: Add rolling hats, counter-melody (`crystalBell`/`travisLead`), or vocal chop reprise.
    - **Outro (Last 4 Bars)**: Strip drums & 808 out cleanly.
- **Multi-Bar Patterns**:
  - `synthSteps` supports full multi-bar progressions (`step: 0..63+`) with explicit `lengthSteps` (e.g. `6`, `10` for sustained chords/808s).
  - `set_drum_pattern` `grid` arrays support `16`, `32` (2-bar groove with turnaround fill!), or up to `512` steps.
- **Match Drums & Swing to the Sample**:
  - Soul / Jazz vocals → `boombap-mpc` kit + `swing: 0.18–0.24`
  - Dark moody / Don Toliver / Travis → `trap-808` kit + `swing: 0.10–0.15` @ `70–82 BPM` (half-time feel)
  - Anthemic stadium rap → `graduation-stadium` kit + `swing: 0.08–0.14`

---

## 6. Mixing, Stereo Width & Always-Listen Loop

1. **Carve Low-Mid Mud on Vocals**:
   - High-pass vocal FX at `240–290 Hz` (`ms1.vocalFocus` or `flt1`) and cut `eq1.low: -6dB` so the 808 and kick punch cleanly underneath.
2. **Mono Sub, Wide Atmosphere**:
   - Set `stereoWidth: 0.0` (pure mono) on `moog808` / `donSub` bass tracks.
   - Set `stereoWidth: 1.4–1.8` and gentle opposing pans (`-0.25` / `+0.28`) on `junoPad`, `bladeRunner`, `angelChoir`, and `rhodes`.
3. **ALWAYS Listen & Verify**:
   - Call `bounce_beat_wav` or `listen_and_analyze(target: "arrangement", saveWav: true)` and **actually listen to the saved `.wav`** (e.g., via multimodal audio `view_file`) before presenting it to the user.
   - Check for clipping (`isClipping: false`), harmonic clashes, timing drift, and groove match. Iterate until it genuinely sounds good.

---

## 7. Project BPM, FX Buses, MOD Controllers & Slice Editing (new)

- **Project tempo is independent of the sample's source BPM**:
  - `track.bpm` is Spotify/source metadata. The DAW tempo is `projectBpm`.
  - Set it with `set_arrangement({ bpm: 96 })`; do not assume it follows the Spotify track.
- **FX Return Buses**:
  - `select_fx_bus({ busId })` makes the Fusion Node editor edit that bus.
  - `update_fx_bus`, `add_fx_bus`, `remove_fx_bus` manage the rack. Removing a bus now re-routes tracks that referenced it.
  - A track's `fxBusId` wins over `sendToFx`; `"dry"` bypasses FX.
  - Prefer one bus for simple sessions; the editor writes to the selected bus.
- **MOD Controllers** (LMMS-style):
  - `add_mod_controller`, `update_mod_controller`, `remove_mod_controller`.
  - Targets: `volume`, `pan`, or `filterCutoff` (filter only affects synth cutoff).
  - `wave`: `pump | sine | triangle | saw | square | custom`.
  - `curve`: 2–64 normalized 0..1 points for `custom`; linearly interpolated over one `rateBeats` cycle.
  - Humans can open **Sequencer → Mod Controllers → Curve** to drag the graph.
- **Slice identity**:
  - Slices have a stable `ordinal` (#1, #2, …) that does not renumber on insert/delete.
  - Inserting inside a slice splits it; the new right-hand slice gets the next ordinal and a free key, existing slices keep their numbers/keys.
  - DAW events reference slices by array `sliceIndex`; the UI remaps them on insert/delete, but MCP clients editing slices directly should re-check event indices.
  - In dense slices, only selected/hovered slices show badges; use the Slice list in the inspector for precise select/edit/delete.

---

## 8. Library & Sample Catalogue (built-in, capability-honest)

- **Discover**: `list_sample_packs()` → packs with licence metadata; `search_samples({ query, type, packId, license, limit })` → ranked assets; `get_sample_info({ assetId })` → full metadata + load hint.
- **Load what exists today**:
  - `load_sample({ assetId: "demo-fm9-loop", bpm: 94 })` loads the procedural Fm9 soul loop and auto-slices it.
  - `load_sample({ assetId: "kit:trap-808" })` (or `kit:graduation-stadium`, `kit:boombap-mpc`) loads an installed WAV drum kit from the local Hub. `load_drum_kit` remains the explicit kit tool.
- **Unavailable in this build**: `assign_sample_to_track`, `add_sample_clip` and the full browsable library return `FEATURE_UNAVAILABLE`. Fallback: keep using the single global sampler buffer via `capture_spotify_audio` / `load_demo_sample` + `set_arrangement` events.
- **Licences**: catalogue assets declare `license`, `source`, `author`. The demo MP3 in `docs/demo/` is documentation-only and non-redistributable; never present it as a sample pack asset.

## 9. MIDI Import / Export (zero-dependency SMF)

- **Export**: `export_midi({ filename?, ppq?, download? })` returns base64 SMF bytes plus counts.
  - Sampler events → notes at `60 + chromaticOffset`, preserving arbitrary `beatStart`/`durationBeats`.
  - Synth steps → notes on melodic channels; drum grids → GM percussion on channel 10 (kick 36, 808 35, snare 38, closed hat 42, open hat 46, perc 39).
  - Muted tracks are still exported; mute/delete them first if the MIDI file should be a clean stem.
- **Import**: `import_midi({ base64 | data, trackId?, target?: "auto"|"synth"|"drums"|"sampler", applyTempo? })`
  - `auto` chooses synth when melodic notes exist, otherwise drums; an explicit `trackId` wins.
  - Synth import loads the **densest non-drum track** into one track; split your MIDI by track first if you need several.
  - Drums aggregate all channel-10 tracks and map GM notes onto the six CrateLab lanes; unmapped notes are reported.
  - Tempo is applied to the project unless `applyTempo:false`; bars extend to cover the file (max 32).
  - Sampler import and piano-roll editing are not merged → `FEATURE_UNAVAILABLE`.
- **Round-trip check**: export, re-import into a scratch synth track, and compare note counts (`validate_project` flags step/slice issues).

## 10. Automation & Markers

- **MOD automation** (shipping): `set_automation({ trackId, param: "volume"|"pan"|"filterCutoff", wave?, curve?, rateBeats?, depth?, enabled?, name? })`.
  - Upserts by `trackId + param` unless `controllerId` is supplied; returns `mode: "added"|"updated"`.
  - `curve` (2–64 points, 0..1) forces `wave: "custom"` and interpolates over one `rateBeats` cycle.
  - `get_automation()` lists everything and reports `lanesAvailable:false`.
  - Passing `points[]` (drawn lane) returns `FEATURE_UNAVAILABLE`; use a controller curve or `add_mod_controller` instead.
- **Markers** (shipping): `add_marker({ name, beat })`, `list_markers()`, `remove_marker({ markerId })`.
  - `beat` is absolute (bar 1 beat 0 = 0) and must be within `bars * 4`.
  - Markers persist in named sessions, the autosave mirror and project JSON.

## 11. Mixer, Mix Report, Stems & Templates

- **Channel strip** (shipping subset): `set_channel_strip({ trackId, volume?, pan?, stereoWidth?|width?, muted?, solo?, sendToFx?, fxBusId?, name? })`.
  - `fxBusId` must be `dry` or an existing bus; invalid ids are rejected before mutation.
  - `eq3`, `compressor`, `sends` are not merged: they appear in `unsupported` and the response includes a warning. Never assume they were applied.
- **Mix report**: `get_mix_report()` returns per-track effective `gainDb`, pan/width, solo-aware `audible`, FX bus, plus the master DC-blocker/limiter spec. It is state-based (`measured:false`); bounce for LUFS/true peak.
- **Stems**: `export_stems` returns `FEATURE_UNAVAILABLE`. Fallback: `bounce_beat_wav` for the master, or mute/solo one track at a time and bounce separate WAVs.
- **Templates**: `list_templates()` → `empty`, `boom-bap-4bar`, `graduation-8bar`, `drill-8bar`, `synth-beat-8bar`.
  - `apply_template({ templateId, bpm?, bars? })` replaces tracks/patterns/FX/BPM while keeping the loaded audio; undo restores the previous arrangement.
  - Apply a template before designing a beat when the user has no arrangement yet, then program chops/automation on top.

## 12. QA & Project Integrity

- Run `validate_project()` after large agent edits. It returns `{ ok, errors, warnings, stats }` and catches:
  - slice indices beyond the current slice list;
  - events/steps past the arrangement end;
  - tracks routed to a missing FX bus;
  - invalid loop regions and controller targets;
  - empty sampler/synth tracks and sampler events with no audio loaded.
- `get_project_summary()` is the cheap alternative when you only need counts and routing.
- `get_runtime_stats()` returns AudioContext state/latency, active voice count, per-bus FX graph node counts, master graph nodes and (in Chromium) heap usage. Call it after `stop_audio` to confirm voices/nodes return to baseline before a long bounce.
- Repo QA commands:
  - `npm test` — unit + MCP parity/integration + build smoke.
  - `npm run bench` — scheduling/SMF/WAV/validation/persistence benchmark + Node idle/memory.
  - `npm run bench -- --assert` — fail on budget regressions.
  - `npm run audit:licenses` — every repo audio file must be declared with licence/source.
  - `npm run typecheck`, `npm run build`.

## 13. Error Codes & Recovery

| Code | Meaning | Recovery |
|---|---|---|
| `FEATURE_UNAVAILABLE` | Feature not merged in this build; no state changed | Read `hint`, use fallback; do not retry |
| `INVALID_ARGUMENT` | Missing/typed/enum/range-invalid param, rejected before UI | Fix arguments using the schema |
| `UNKNOWN_TOOL` | Tool name not in this server | `resources/read cratelab://tool-catalog` |
| `TIMEOUT` | Hub/UI did not answer before the command timeout | Check `uiConnected`, reduce capture length, retry once |
| Hub unreachable / no UI | Spotify/CrateLab not open or Hub down | Ask user to open CrateLab in Spotify desktop |
