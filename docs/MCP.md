# MCP server and quality assurance

CrateLab includes a stdio MCP server that exposes the studio to local agents.
The server talks to the loopback CrateLab Hub, which routes each command to a
single connected UI surface (Spotify Desktop or the standalone popout).

## Tool groups

| Area | Tools |
|---|---|
| Capability and project introspection | `get_capabilities`, `get_project_summary`, `get_runtime_stats`, `validate_project`, `get_studio_state` |
| Spotify | `search_spotify`, `play_spotify_track`, `control_spotify_playback`, `get_spotify_track_sections`, `sync_spotify_track`, `capture_spotify_audio` |
| Library | `list_sample_packs`, `search_samples`, `get_sample_info`, `load_sample`, `get_library_stats` |
| Sample intelligence | `analyze_sample`, `get_sample_analysis`, `get_smart_collections`, `find_duplicate_samples`, `find_similar_samples`, `export_analysis_midi` |
| Sampling and slices | `load_demo_sample`, `analyze_slices`, `listen_and_analyze`, `auto_slice`, `edit_slice`, `batch_edit_slices`, `trigger_slice`, `play_sequence`, `export_slice_wav` |
| Arrangement | `add_daw_track`, `select_track`, `update_daw_track`, `remove_daw_track`, `assign_sample_to_track`, `add_sample_clip`, `list_track_samples`, `create_test_sample`, `verify_multisample_engine`, `set_arrangement`, `set_drum_pattern`, `set_synth_pattern`, `set_groove` |
| Sessions and project files | `list_saved_sessions`, `save_named_session`, `load_named_session`, `delete_named_session`, `export_project_json`, `load_project_json` |
| MIDI | `import_midi`, `export_midi` |
| Automation and markers | `set_automation`, `get_automation`, `set_automation_mode`, `set_automation_clip`, `create_macro`, `set_macro`, `remove_macro`, `set_mod_route`, `remove_mod_route`, `link_parameter`, `remove_parameter_link`, `add_marker`, `list_markers`, `remove_marker`, `set_time_signature`, `set_count_in`, `set_clip_fades` |
| Composition | `get_chord_track`, `set_chord_track`, `generate_chords`, `detect_chords`, `save_chord_set`, `arpeggiate`, `strum_notes`, `note_repeat`, `quantize_notes`, `humanize_notes`, `set_note_expression`, `fit_notes_to_scale`, `list_grooves`, `extract_groove`, `apply_groove`, `set_drum_dynamics` |
| Mixer and delivery | `set_channel_strip`, `set_master_strip`, `set_send_return`, `get_mix_report`, `export_stems`, `bounce_master`, `bounce_selection`, `create_mix_snapshot`, `recall_mix_snapshot`, `bounce_beat_wav`, `export_audio` (WAV/FLAC/Ogg Opus/AAC; MP3 returns `FEATURE_UNAVAILABLE`) |
| Performance and render cache | `get_render_status`, `render_performance_mix`, `set_playback_mode`, `clear_render_cache`, `freeze_track`, `unfreeze_track` |
| Notation, video and pro extras | `get_score`, `export_score`, `get_video_state`, `set_video_sync`, `export_video_audio`, `get_channel_layouts`, `export_multichannel`, `list_loops`, `load_loop`, `list_controller_presets` |
| Templates | `list_templates`, `apply_template` |
| FX and modulation | `toggle_live_fx`, `apply_fx_preset`, `add_fx_node`, `update_fx_node`, `remove_fx_node`, `select_fx_bus`, `update_fx_bus`, `add_fx_bus`, `remove_fx_bus`, `add_mod_controller`, `update_mod_controller`, `remove_mod_controller`, `connect_fx_nodes` |
| UI and playback | `set_tab`, `set_playback_speed`, `stop_audio` |

### Reliability notes

- `isolate_stems` updates both the sampler track's new asset and the legacy
  `legacy-main` cache, so live playback, bounces and `get_mix_report` all agree.
- `apply_template` resets tempo, playback speed, slice banks, FX graph/buses,
  controllers, automation, markers, loop and mix strips for a clean state.
- `listen_and_analyze({ target: "sample" })` renders the full sample at its
  exact duration (no trailing silence).
- `update_fx_node` accepts `label` to rename a node. `get_project_summary`
  reports the effective bus for `sendToFx` tracks. `validate_project` also
  checks automation lanes against existing track ids.
- Heavy renders are serialized and yield between stems to keep the Spotify
  renderer stable during long exports.
- Render cache: `render_performance_mix` renders the arrangement or its section
  plan into the render cache. Playback is automatically hybrid — cached sections
  play from their rendered buffers while uncached ranges keep synthesizing live;
  `set_playback_mode` remains as a compatibility control but no mode switch is
  required. Cached playback is pre-master, so the live master strip
  (limiter, mono/dim, trims) still applies. Cache invalidation is section-scoped
  with a look-behind for FX tails; tempo/meter/routing/quality changes remain
  conservative. In the UI, Auto (default on)
  uses TCP-style adaptive render-ahead around the playhead: it starts with 1
  chunk ahead, doubles to 2/4/8 while chunks render faster than their playback
  duration, and backs off toward 1 when rendering falls behind, so a slow
  heavy song is never queued end-to-end. Pressing Play starts the lookahead
  loop immediately even after Clear cache; explicit manual renders coalesce
  contiguous missing chunks into larger offline passes.
- Track freeze: `freeze_track({ trackId })` caches a sampler/drums/synth track's
  source plus channel strip before routing, so fader, pan and bus FX remain
  live; `unfreeze_track({ trackId })` returns it to live synthesis.
- `get_render_status` reports playback mode, render progress, per-beat-chunk
  cache readiness, quality, cache bytes, errors and frozen tracks.
  `clear_render_cache` stops cached playback and returns bytes freed plus entry
  count. Any edit invalidates the affected cache, and a newer render supersedes
  an in-flight one.

### Notation, video and pro extras

- `get_score` returns the score derived from the arrangement (or the unapplied
  Score-tab draft) with tempo/meter/key/parts/warnings; `includeNotes` adds the
  note list. `export_score({format:'musicxml'|'midi'|'svg', filename?, outputPath?})`
  writes a real interchange file. MIDI keeps the tempo map.
- `get_video_state` reports clip metadata, measured/default fps and a
  frame-accurate sync plan that follows the project tempo map.
  `set_video_sync({offsetSec,fps,muted,volume})` changes the loaded clip;
  `export_video_audio` writes 24-bit Broadcast-WAVE with BWF time reference and
  cue points plus CSV/JSON frame sheets. Video is never re-encoded. Both video
  tools fail with `FEATURE_UNAVAILABLE` when no picture is loaded.
- `get_channel_layouts` lists the supported speaker masks and open AmbiX orders.
  `export_multichannel({layout,bitDepth})` renders a real
  WAVE_FORMAT_EXTENSIBLE file (or AmbiX mask 0). Speaker layouts are a matrix
  upmix from the stereo master. **Dolby Atmos object authoring, RMU rendering
  and Dolby certification/encoding are not available** and must not be claimed.
- `list_loops`/`load_loop` operate on the local loop library only; there is no
  marketplace. `load_loop` accepts an id or an exact name in the `id` field.
- `list_controller_presets` reports the editable preset maps. Web MIDI access
  itself must be granted from the Pro → Controllers button gesture; the MCP
  server cannot bypass the browser permission prompt.

### Multi-track chopping and session files

- `load_sample({ sampleId, trackId })` assigns the decoded sample asset and its
  slice bank to that sampler track (loops slice on the bar grid; one-shots
  become a single chop) without touching other sampler tracks. It also makes
  that track the active Sampler editor target.
- `select_track({ trackId })` selects any DAW track and, for sampler tracks,
  switches the active chop editor/`auto_slice`/`edit_slice` target.
- `auto_slice({ mode, ..., trackId? })` can slice a specific sampler track
  directly. `edit_slice` accepts `ordinal` (stable display number) and
  `keyBinding` (single lowercase trigger key; empty string clears it). Assigning
  a number or key already in use swaps owners so labels stay unique.
- `save_named_session`/`list_saved_sessions`/`load_named_session`/
  `delete_named_session` manage full IndexedDB sessions (audio recording,
  tracks, clips, FX, mixer, automation, markers).
- `export_project_json({ outputPath?, includeAudio?, includeData? })` writes or
  returns a `.cratelab.json` document; `load_project_json({ filePath|json })`
  restores one. With `outputPath`, `projectJson` is omitted unless
  `includeData: true`.

The live catalogue is available at the `cratelab://tool-catalog` resource. The
server reports version `2.1.0` and keeps `initialize.instructions`,
`cratelab://agent-guide` and `.agents/skills/cratelab-producer/SKILL.md` in
sync with the tools.

## Capabilities

Call `get_capabilities` before planning. The current build reports every
merged feature as available:

- full sample-library browser and IndexedDB asset store;
- per-track/per-clip multi-sample playback with independent per-sampler chop
  banks (`track.slices`), stable slice renumbering and editable keyboard
  trigger keys;
- MIDI import and export;
- MOD controllers and drawn automation lanes;
- markers, meter changes, count-in and templates;
- channel strips, EQ3, compressor, sidechain, send returns and A/B snapshots;
- master chain with LUFS/true-peak metering;
- track, bus and range WAV delivery;
- project validation and runtime census.

Unavailable features must fail closed with `code: FEATURE_UNAVAILABLE` and
leave project state untouched. The server validates required fields, types,
enums and numeric bounds before forwarding a command. Unknown tools return
`UNKNOWN_TOOL`; wedged hub calls return `TIMEOUT`.

## Setup

```json
{
  "mcpServers": {
    "cratelab": {
      "command": "node",
      "args": [
        "/home/you/.config/spicetify/CustomApps/cratelab/server/cratelab-mcp-server.mjs"
      ]
    }
  }
}
```

The hub starts with the Spicetify install and listens on `127.0.0.1:47891`.
It is local-only; see [`SECURITY.md`](../SECURITY.md).

## Test suite

| File | Covers |
|---|---|
| `tests/unit/timing.test.ts` | bar/beat clamps, BPM↔seconds, quantize grids, loop bounds, swing, MOD evaluation, transport parity |
| `tests/unit/master-and-wav.test.ts` | WAV headers, interleaving, DC/clipping, master chain spec, runtime census |
| `tests/unit/bounce-smoke.test.ts` | real offline bounce against a minimal Web Audio mock |
| `src/midi/smf.test.ts`, `src/midi/arrangementMidi.test.ts` | SMF parsing/writing, running status, tempo/meter/markers, arrangement mapping |
| `tests/unit/catalog-validation.test.ts` | catalogue uniqueness/licences, kit lanes, documentation audio, templates, capabilities, project validation |
| `tests/unit/slicer.test.ts` | keyboard layouts, equal/BPM slicing, stable ordinals, drum presets |
| `tests/unit/persistence.test.ts`, `indexeddb-persistence.test.ts` | autosave, named sessions, IndexedDB, quota and corrupt-data paths |
| `tests/integration/mcp-parity.test.mjs` | protocol, tool schemas, tool↔AppShell parity, validation, routing, timeouts, malformed stdin |
| `tests/integration/build-smoke.test.mjs` | build artefacts, manifest, bundled server syntax, tool count, zero runtime dependencies |
| `tests/integration/qa-scripts.test.mjs` | licence audit, benchmark budgets, JSON output |
| `tests/render-harness.ts` | OfflineAudioContext master/stems/sidechain/limiter/range/normalisation/clip/automation checks |
| `tests/ux.test.ts`, `tests/overlays.test.tsx`, `tests/render.test.tsx` | command palette, shortcuts, tour, help, templates, toasts, accessibility |

### Parity contract

`tests/integration/mcp-parity.test.mjs` extracts `TOOLS[].name` from
`src/mcp/cratelab-mcp-server.mjs` and every `case "..."` in the AppShell agent
handler, then asserts equal sets, no duplicate cases, valid schemas, and that
every tool has a handler. Add a tool in both places or the suite fails.

## Benchmarks

```bash
npm run bench -- --quick --json
npm run bench -- --assert
```

The benchmark measures pure scheduling, SMF encode/parse, WAV encoding, project
validation, persistence JSON and library search, plus Node event-loop latency
and memory. Web Audio CPU, node counts and bounce DSP time are reported as
unavailable rather than approximated; measure those manually in Spotify:

1. Idle CPU: 60-second DevTools Performance trace, target under 5% average.
2. Playback CPU: eight-track arrangement, no dropped frames or audio glitches.
3. Bounce time: 20-bar song under 1.5× song duration.
4. Node count: WebAudio panel returns to baseline after `stop_audio`.
5. Memory: no unbounded growth across ten play/stop cycles.

## Release checklist

- [ ] `npx tsc --noEmit`
- [ ] `npm run build`
- [ ] `npm test`
- [ ] `npm run test:render`
- [ ] `npm run test:ui && npm run test:ux`
- [ ] `npm run test:qa`
- [ ] `npm run audit:licenses -- --strict`
- [ ] `npm run bench -- --assert`
- [ ] `tools/list` matches the AppShell handlers and `cratelab://tool-catalog`
- [ ] `get_capabilities` describes the build accurately
- [ ] MIDI round-trip keeps note count and tempo
- [ ] markers/automation survive session save/load
- [ ] live vs bounce spot-check: master chain, mute/solo, swing, loop
