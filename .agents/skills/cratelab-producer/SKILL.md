---
name: cratelab-producer
description: Battle-tested workflow, MCP usage guide, musical math, and common-pitfall checklist for AI agents producing beats and controlling CrateLab (Spicetify DAW, Sampler, AI Vocal Isolation, NovaSynth, Fusion Node FX, mix console, mastering and stem delivery) via its MCP v2.0 server.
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

## 8. Sample Library (Prefer Licensed Built-ins)

- **Browse before capturing**: `list_sample_packs` → `search_samples` → `get_sample_info` → `load_sample`. This is faster, deterministic and license-clean compared with re-capturing Spotify.
- **Search filters**: `type` / `category` / `packId` / `key` / `bpmMin` / `bpmMax` / `tags` / `favoritesOnly` / `limit`. Loops carry BPM + key; one-shots carry a root note.
- **Loading semantics**:
  - `load_sample(sampleId)` — one-shots become a single sampler chop; loops are sliced on the bar grid at their native BPM and assigned to the active sampler track only (other sampler tracks keep their own sample and chop bank; the project BPM follows tagged loops).
  - `load_sample(sampleId, trackId)` — loads the sample and its slice bank onto that specific Sampler track and makes it the active editor target. Use `add_daw_track({type:"sampler"})` + `load_sample({sampleId, trackId})` to build multiple independently chopped sampler tracks.
  - `select_track({ trackId })` — selects a track; selecting a Sampler also makes it the target for `auto_slice`, `edit_slice`, `batch_edit_slices`, `trigger_slice`, `analyze_slices` and `export_slice_wav`. `auto_slice({mode, ..., trackId})` can also slice a sampler track directly.
  - `edit_slice({ sliceIndex, ordinal, keyBinding })` — `ordinal` renumbers the stable `#` label and `keyBinding` sets/clears (empty string) the single keyboard trigger; assigning a used number/key swaps owners so labels stay unique.
  - `load_sample(sampleId, lane: "kick" | "sub808" | "snare" | "hatClosed" | "hatOpen" | "perc")` — replaces just that drum lane and switches the kit selector to `custom`.
  - `load_sample(kitAssetId)` where the asset type is `drumkit` — loads all six lanes and switches the live kit to `CrateLab <kit name>`.
- **Sessions & project files**:
  - `list_saved_sessions` / `save_named_session({name})` / `load_named_session({id|name})` / `delete_named_session({id|name})` manage full IndexedDB sessions including audio, tracks, clips, FX, mixer, automation and markers.
  - `export_project_json({outputPath?, includeAudio?, includeData?})` writes/returns a `.cratelab.json`; `load_project_json({filePath|json})` restores one (embedded WAV assets are decoded back into the project registry).
- **Licensing discipline**: built-ins are `original` CrateLab synthesis; user imports are local-only `user-import`. Never present imported audio as licensable/redistributable. Use `get_sample_info` to cite `license`, `author` and `source`.
- **Metadata quirks fixed**: imported open hats infer `drumLane: "hatOpen"` from names like `open-hat-01.wav`; user packs normalize stale lanes on load. Legacy sample names follow the current project title.
- **Listening & templates**: `listen_and_analyze({ target: "sample" })` renders the full active sample at its exact duration (no trailing silence). `apply_template` resets playback speed to 1×, clears stale slice banks/pitch, FX graph/buses, controllers, automation, markers, loop and mix strips; use `update_fx_node({ nodeId, label })` to rename FX nodes. `get_project_summary` reports the effective bus for `sendToFx` tracks.
- **Library stats**: `get_library_stats` reports totals, per-type counts and browser storage quota; `get_studio_state().library` confirms initialization/readiness.

## 9. MIDI Import / Export

- **Import** with `import_midi({ filePath })` (the MCP process reads the file and forwards base64) or `import_midi({ dataBase64 })`.
  - Supports SMF format 0/1 (format 2 is imported as parallel tracks) and any PPQ.
  - Channel 10 / GM percussion maps to the 6 drum lanes (kick 36, sub 35, snare 38/40, closed hat 42, open hat 46, everything else perc).
  - Each melodic channel becomes a NovaSynth track named after the MIDI track; the role is chosen by register (bass / keys / pad / bell).
  - Tempo, time signature, markers and arrangement length are applied. `mode: "merge"` appends melodic tracks and ORs drum grids; `mode: "replace"` swaps them.
  - Notes are imported on the 16th grid; off-grid notes are quantized and reported in `warnings`. Notes beyond 128 bars or outside MIDI 12–108 are dropped and counted.
  - Multiple tempo events are preserved in the returned `tempoMap`, but playback uses the first tempo (the arrangement is single-tempo).
- **Export** with `export_midi({ outputPath })` for a format-1 file:
  - Track 0 = conductor (tempo, meter, markers/sections), then one track per audible arrangement track.
  - Sampler chops export as notes `C1 (36) + sliceIndex + chromaticOffset`; audio itself is not embedded.
  - Muted tracks, solo filtering and per-bar `mutedBars` are respected. Clip gain is folded into velocity.
  - `outputPath` writes the file from the MCP process; the response also includes `dataBase64` unless `includeData: false`.

## 10. Drawn Automation, Markers & Structure (new)

- **Automation** — `set_automation({ trackId, param, points: [{ beat, value, curve }] })`
  - Params: `volume` (0–1.4), `pan` (−1..1), `send` (0–1 dry/wet to the track's FX bus), `filterCutoff` (40–18000 Hz, synth tracks only).
  - `curve` per point shapes the segment that starts at it: `linear`, `ease` (smoothstep), `hold` (step).
  - Replaces the lane's points unless `clear: true`. Values are raw units, not normalized.
  - Drawn automation overrides LFO/pump controllers for the same parameter, and renders identically in `bounce_beat_wav` (32 samples per beat).
- **Structure**
  - `add_marker({ name, kind: "section" | "marker", beat?, endBeat? })` — omit `beat` to use the playhead.
  - `remove_marker({ id | name | beat })`.
  - `set_time_signature({ numerator, denominator })` — bar length and the drum/synth grid follow the meter; existing beat positions remain valid.
  - `set_count_in({ bars: 0|1|2 })` — metronome count-in when starting from the top.
  - `set_clip_fades({ gain, fadeInBeats, fadeOutBeats, eventIds? , fromBeat?, toBeat? })`.
  - `apply_template({ templateId })` — `boombap-90`, `trap-808-140`, `lofi-82`, `waltz-3-4`, `empty-8`.

## 11. Mix Console, Mastering & Delivery

- **Open the Mixer**: `set_tab({ tab: "mixer" })` (or click **Mixer**). You can mix entirely via MCP without touching the UI.
- **Channel strips** — `set_channel_strip({ trackId, ... })`:
  - `inputTrimDb` / `outputTrimDb` (−24..+12), `eq: { enabled, low, mid, high, midFreq }` (3-band: 120 Hz shelf / variable mid bell / 3.8 kHz shelf).
  - `comp: { enabled, threshold, ratio, attack, release, makeupDb, mix }`; `mix: 1` is serial compression, `mix: 0.3–0.5` is **parallel compression**.
  - `sends: { reverb, delay }` feed dedicated returns (`set_send_return({ returnId: "verb" | "delay", ... })`).
  - **Sidechain pump**: `set_channel_strip({ trackId: bassId, comp: { enabled: true, sidechainTrackId: kickTrackId, sidechainDepth: 0.6, sidechainRelease: 0.18, mix: 1 } })`. Keys come from the source track's kick lane (or 808 / sampler clips / synth notes). The duck curve is identical live and in every bounce.
- **Master strip** — `set_master_strip({ limiterEnabled, ceilingDb, limiterRelease, mono, dim, dimDb, inputTrimDb, targetLufs })`.
  - **Mono check** and **dim** are monitor controls that are printed into master bounces exactly as heard (so `get_mix_report(render:true)` always matches the delivered file). Turn them off before a stereo master delivery.
- **A/B snapshots** — `create_mix_snapshot({ slot: "A" | "B" })` and `recall_mix_snapshot({ name: "A" })`. Snapshots store faders, pans, widths, mute/solo, all channel strips, master and returns.
- **Measure before delivery** — `get_mix_report({ render: true })` returns per-track strip settings plus master `integratedLufs`, `truePeakDb`, `samplePeakDb`, `rmsDb`, `crestDb`, `clippedSamples`. LUFS-I is ITU-R BS.1770-4 with absolute/relative gating; true peak is a 4x oversampled estimate.
- **Delivery**:
  - `bounce_master({ normalize: "lufs", targetLufs: -14, fadeOutSec: 1.5 })` → limited master.
  - `export_stems({ scope: "both" })` → every track and FX-bus stem, strips + bus FX + sends, no master processing. Hub-online writes individual WAVs to the CrateLab renders folder; otherwise one ZIP downloads.
  - `bounce_selection({ startBeat: 32, endBeat: 64 })` → range bounce (4 beats of pre-roll are rendered then trimmed, so 808/reverb tails survive the cut).
  - Formats: **WAV 16-bit / 24-bit only** — no zero-dependency MP3 encoder is bundled.
- **Pitfall — don't double-master stems**: track/bus stems intentionally bypass the master limiter. Master the mix, then sum stems with their faders if you need to recreate it; stems are not normalized to each other.
- **Pitfall — muted buses**: a track routed to a muted FX bus renders silent in the master and its bus stem, exactly like live playback.
