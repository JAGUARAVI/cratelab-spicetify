# Changelog

## Unreleased — DAWgify rename & C6 sample intelligence

- Project renamed from its previous working name to **DAWgify**. The GitHub
  repository is now `JAGUARAVI/dawgify`, the package is `dawgify`, the
  Spicetify app route is `/dawgify`, and the MCP server/resources use the
  `dawgify` namespace. Existing sessions, localStorage preferences, IndexedDB
  library/loop data and the session folder are migrated automatically
  (`~/DAWgifySessions`). See `src/store/brandMigration.ts`.

- Sample intelligence: BPM/beat-grid (downbeat, meter, confidence,
  alternatives), key detection (Krumhansl–Kessler + tuning + mode ambiguity),
  monophonic audio-to-MIDI, drum lane transcription, groove/swing extraction,
  loudness/spectral summary, auto tags and roles for arbitrary samples.
- Smart collections, harmonic/timbral similarity and exact/near duplicate
  detection over stored analyses (IndexedDB v2 `analysis` store).
- Analyze workspace tab with waveform/beat-grid and piano-roll overlays,
  apply-BPM/key, slice-to-grid, MIDI export and melody-to-synth actions;
  Library smart-collection sidebar and analysis badges.
- Delivery pipeline: real in-browser FLAC 16/24-bit encoder (bit-exact against
  the reference decoder), dither/noise shaping, 4× true-peak limiter, BS.1770
  LUFS normalisation, WAV/FLAC metadata, presets and batch naming, plus Ogg
  Opus/AAC where the browser exposes a codec. Export dialog + `export_audio`.
- MP3 documented as unavailable (no royalty-free in-browser encoder; LAME is
  LGPL) and fails closed with `FEATURE_UNAVAILABLE`.
- New agent tools: `analyze_sample`, `get_sample_analysis`,
  `get_smart_collections`, `find_duplicate_samples`, `find_similar_samples`,
  `export_analysis_midi`, `export_audio` (111 tools total).
- Tests: 40 new Node checks (analysis accuracy, MIDI, export formats, FLAC
  reference round-trip, dither, true peak, loudness, containers, presets) and a
  headless-browser analysis/export UI test.

All notable changes to DAWgify are documented here. The project follows
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Pattern library, pattern clips and a scene/clip launcher: named per-track
  patterns with a pure editing model, arrangement clips with loop/gain/
  velocity/transpose overrides and pattern-local automation, a quantized scene
  launcher with follow actions and performance mode, session/project migration,
  sample-accurate offline launcher replay through the tempo map, MCP tools and a
  real Patterns workspace. See `docs/PATTERNS-ROUTING.md`.
- Group buses, VCAs and a routing matrix inside the Web Audio mixer: nested
  groups with their own channel strip, pre/post-fader matrix sends, per-source
  and per-lane gains, VCA faders/mute/solo, drum multi-out lanes, solo/mute
  propagation and sample-accurate delay compensation for serial, parallel and
  nested paths. Routing and pattern state persist through sessions/project JSON
  and render identically in live playback, bounces, stems and group stems.
- Dynamics, mastering and creative FX (C4):
  - AudioWorklet dynamics processors: 3-band dynamic EQ, LR4 multiband
    compressor, transient shaper, split/broadband de-esser, gate/downward
    expander, 4× true-peak lookahead limiter and a complete mastering chain.
  - Spectrum, true-peak, phase-correlation, mid/side, dynamic-range and per-band
    metering, including an isolated master meter block and inspector gain
    reduction readouts.
  - Convolution reverb with five real, licensed impulse responses (four rooms/
    plate/spring from the MIT itsmusician IR-Library and a CC0 4×12 Vintage-30
    cabinet), plus tape, console, amp simulation, bitcrusher, channel vocoder,
    pitch correction, granular and spectral-freeze nodes.
  - Beat-based FX parameter automation for every numeric node parameter, with
    live transport evaluation and sample-aware offline scheduling (including a
    per-quantum timeline for the dynamics worklet).
  - Node presets and three new chains (`tape_cathedral`, `vocal_android`,
    `glitch_cloud`), master true-peak limiter controls, MCP catalog/report
    integration, and live/offline parity tests. See `docs/DYNAMICS.md` and
    `docs/CREATIVE-FX.md`.
- Multisample mapping, drum layering and pad performance: velocity layers,
  deterministic cycle/random round robin, key/velocity zones, real crossfade
  loops, per-zone filter/LFO and start/end modulation, choke groups, stacked
  pads, chord sets and lossless JSON/SFZ mapping. Live playback, bounces and
  stems resolve the same zones. See `docs/SAMPLER-MAPPING.md`.
- Real granular sampler/FX mode per zone: grain size, overlap, position, spray,
  per-grain pitch/pitch-spread, reverse, Hann/Hamming/triangle/Tukey/rect
  windows, fixed/scan/cloud modes, scan speed and per-grain pan. One grain
  scheduler drives live playback, bounce and stems; grain count is bounded. See
  `docs/GRANULAR.md`.
- Non-destructive sample tools: offline WSOLA and phase-vocoder time-stretch,
  duration-preserving pitch shift, cepstral formant shift, band-limited
  resample, TPDF/noise-shaped dither and a command stack with undo/redo. Render
  as a new project asset without mutating the source. See
  `docs/SAMPLE-TOOLS.md`.
- Composition and groove workstream: a project chord track with key/scale,
  reusable chord sets, pad-performance modes, deterministic voice-led chord
  generation, chord detection from synth notes, chord-aware piano-roll
  highlighting/ruler/stamping, a piano-roll Compose bar (arpeggiator, strum,
  note repeat, probability, ratchet/flam, per-note swing, strength quantize with
  swing, seeded humanize, scale fit), groove templates (extracted per-16th
  timing/velocity tables with MPC/triplet/boom-bap/trap presets), per-step drum
  dynamics (velocity/probability/micro-timing) and MCP composition tools.
  Composition timing follows the variable-BPM tempo map. See
  `docs/COMPOSITION-AUTOMATION.md`.
- Automation recording (write/latch/touch/trim/read), repeating automation
  clips with inline point editing, macro knobs, one-way parameter links and the
  LFO/macro modulation matrix, resolved identically live and offline, persisted
  in sessions/project JSON/undo and exposed through MCP.
- Arrangement depth (workstream C7): track folders with collapse and
  mute/solo propagation, take lanes with drag-to-comp editing, equal-power
  comp/overlap crossfades, drawn clip envelopes, per-clip region gain, and
  ripple delete/insert across clips, takes and comps. Recorded/imported audio
  becomes an editable take (microphone via `getUserMedia` + `MediaRecorder`, or
  file import), with real project assets, undo and v5 session persistence.
  Live playback, bounces, stems, freezes and the render cache all resolve
  through the same `effectiveClips` path. See `docs/TAKES-COMPING.md`.
- Pro extras workstream:
  - **Score / notation** tab with an engraved SVG staff editor, note hit
    targets, inspector editing, transpose/quantize, and apply-back to synth,
    drum and new tracks. MIDI round-trip preserves key, meter, markers and the
    variable tempo map; MusicXML 4.0 and printable SVG export are real
    interchange documents. Sampler parts are explicitly read-only when applying
    notation because their source is the slice bank.
  - **Video** tab with local import (Blob in IndexedDB), measured frame rate,
    real audio-track detection, frame-accurate rAF sync through seek/play and
    the tempo map, per-frame offset nudging and an audio-for-video delivery of
    24-bit Broadcast-WAVE with BWF time reference, cue points and CSV/JSON
    frame sheets. Picture is not re-encoded.
  - **Surround / Ambisonic** tab exporting WAVE_FORMAT_EXTENSIBLE 5.1, 7.1,
    5.1.4, 7.1.4, quad and open AmbiX (ACN/SN3D) 1st–3rd order with correct
    masks, `bext` coding history and cue markers; real decode/downmix for
    verification. Dolby Atmos authoring/certification remains unavailable and
    is stated in the UI, docs and MCP.
  - **Loop Library** tab with local-only folder/file import, SHA-256 duplicate
    skipping, BPM/key/tag metadata, search/favourites, looped preview and
    add-to-project through the sampler path.
  - **Controllers** tab with real Web MIDI access, five editable controller
    presets, per-control learn, persisted overrides and a live message monitor
    driving transport/track/master/slice/drum targets. A single shared Web MIDI
    service now owns input handlers so controller presets and sampler note
    playing no longer overwrite each other's MIDI callbacks.
  - MCP tools `get_score`, `export_score`, `get_video_state`, `set_video_sync`,
    `export_video_audio`, `get_channel_layouts`, `export_multichannel`,
    `list_loops`, `load_loop` and `list_controller_presets`, with filename/
    outputPath support and variable-tempo video/MIDI timing.
  - Pro panel layout styles and narrow-container responsive rules; repaired a
    leading `+` diff-marker artefact that had been committed into the Auto-Tune
    CSS block.
  - See `docs/PRO-EXTRAS.md`.
- Variable-BPM tempo maps: global step/ramp tempo points drive the live
  transport and offline renders (playhead, seek, loops, count-in, metronome,
  swing, sampler/drum/synth events and note gates), persist through sessions,
  project JSON, undo/redo and MCP (`get_tempo_map` / `set_tempo_map`), export
  to MIDI tempo events and invalidate only the render-cache ranges they can
  affect. A collapsible Tempo lane in the Sequencer adds/drags points, toggles
  Ramp/Step and resets to a fixed tempo. Audio clips are not auto-warped in
  this phase. See `docs/TEMPO-MAP.md`.
- Auto-Tune across the Spotify-native workflow:
  - live monophonic FX node with YIN tracking, pitch-synchronous delay-line
    shifter, retune/transition/humanize/vibrato, key/scale targeting, correction
    range, transpose and mix;
  - offline TD-PSOLA studio correction with formant preservation for slices and
    samples, previewable and non-destructively applied as a new asset;
  - MIDI scale/chord snap with strength, range, humanize and a MIDI-follow target
    bus for the live node;
  - real-time tuner, cents gauge, scrolling pitch graph, scale keyboard and six
    presets in the Node FX inspector.
- Neural Auto-Tune research (feature-flagged, not shipping): SwiftF0 ONNX F0 with
  YIN fallback, context-aware note targeting, Chiaki/PC-NSF offline vocoder
  harness, measurements and licence audit. See
  `docs/AUTOTUNE-NEURAL-RESULTS.md`; production bundle remains unchanged.
- Persistent render cache and theme-safe sticky transport from the previous
  release remain in place.
- Per-sampler-track chop banks: each Sampler track owns its own decoded sample
  asset and slice definitions, so two or more sampler tracks can be chopped,
  sequenced, edited and bounced independently. Legacy projects fall back to the
  project-wide slice bank and `legacy-main` asset.
- Sampler tab track switcher and `+ Sampler` button with live sample/chop
  status; loading a sample from the top bar, file import, capture, library or
  MCP targets the active sampler track without replacing other tracks.
- Slice identity editor in the Slice Inspector: renumber a slice (`#`) and set
  or clear its single-key keyboard trigger; assigning a used number or key
  swaps owners so labels stay unique. Exposed in MCP via `edit_slice`.
- Drag-to-move and drag-to-resize chop blocks directly on arrangement track
  lanes, matching the chop timeline interactions.
- FX node library now includes "Preset Flavors" generated from every preset
  node/label (including Half-Time Pump) so preset chains are fully rebuildable.
- MCP: `select_track`, `load_sample({trackId})`, `auto_slice({trackId})`,
  `list_saved_sessions`, `save_named_session`, `load_named_session`,
  `delete_named_session`, `export_project_json` and `load_project_json`, plus
  per-track slice summaries in state snapshots.

### Changed

- The render cache is now persistent across Spotify reloads and sessions. Rendered
  sections and frozen tracks are written as lossless float32 WAV + metadata under
  `<DAWgifySessions>/render-cache/`, keyed by the same section/track fingerprint
  used for invalidation. On boot/session load only entries whose current
  fingerprint matches are hydrated; stale entries are deleted on edit, quality
  change, unfreeze or Clear cache. Disk storage is LRU-bounded (1 GiB default).
- The shell now measures its real scroll viewport instead of trusting `100%`
  height, and keeps the studio above a floating now-playing bar. Sticky transport
  and ruler therefore work again under Spicetify themes such as Lucid.
- Dense DAW shell: the transport and timeline ruler stay pinned while the
  workspace scrolls, the sampler controls/waveform and arrangement setup strip
  fold away, the automation section collapses as a whole, and secondary
  capture/session tools live in compact overflow menus. The layout
  also responds to the custom-app panel width with container queries, not just
  the desktop viewport.
- Sticky DAW transport redesigned: one compact playback row with a large
  play/pause button, stop, time display, always-visible segmented cache progress
  (ready count, percentage and animated fill while caching), loop, metronome and
  tap controls; bars/snap/swing and a labelled MIDI-record button sit on the
  right. The duplicate Play Beat/Rec Keys controls and the session/tool row were
  removed from the floating bar. When the ruler reaches the transport they merge
  into one panel.
- Session identity now lives under the DAWgify brand (name, version and
  saved/modified state); saved-session picker, undo/redo, save, bounce and
  track/MIDI/project tools moved to the topbar and its More menu. The session
  picker is a proper raised popover and is no longer clipped or hidden behind
  the tabs/transport.
- Slider-driven parameters across the mixer, track headers, slice inspector,
  synth, node editor, piano roll, automation, clip inspector, waveform and
  control strip now expose an editable numeric value next to the slider, so
  exact values can be typed as well as dragged.
- Tooltips render in a fixed body portal with edge flipping, so they are no
  longer clipped by the workspace or panel edges. The app shell now fits the
  host view instead of overflowing it, removing the extra page scrollbar and
  horizontal overflow.
- The render-cache panel now opens as an anchored popover from the sticky
  `Cache x/y` trigger instead of scrolling away with the timeline (close button,
  Escape and outside click); the sampler controls fold automatically on
  arrangement/mixer/FX tabs, and the track-header gutter plus ruler tick
  density adapt to the custom-app panel width.
- Playback is automatically hybrid: rendered performance-cache sections play
  from cache while uncached ranges keep synthesizing live, so the separate
  Live/Performance mode choice is gone. Cache invalidation is now
  section-scoped with a 32-beat look-behind for reverb/delay tails; tempo,
  meter, FX/routing and render-geometry changes still invalidate conservatively.
- Offline rendering is now genuinely parallel: performance-cache fills and long
  master bounces split into beat-aligned chunks rendered on a bounded pool of
  `OfflineAudioContext` instances (one core reserved, cap 4, 2 while playing),
  stitched deterministically with exact frame offsets and additive FX tails.
  The whole-song master strip is applied once after stitching; cancellation,
  progress, sequential fallback and the existing render cache/render-ahead/freeze
  flows are preserved. See `docs/PERFORMANCE.md`.
- DAWgify stays mounted (audio and state alive) while navigating between
  Spotify tabs instead of unmounting and stopping playback.
- UI render and audio engine performance workstreams merged: isolated playhead
  and meter updates, memoized clip lanes, rAF culling/DPR cap, cached scheduler
  derivations, prepared slice buffers, streaming loudness, in-place FX updates,
  faster offline bounce and ~4.8× faster WAV encoding.
- Rust offline analysis sidecar evaluated and reverted; it was slower than the
  in-process JS path for current workloads.

### Fixed

- Sequencer crash caused by a temporal-dead-zone reference to
  `selectedSampleClipId`; regression test added.
- New Sampler tracks start truly empty (`No sample`) instead of inheriting the
  previous track's buffer or displaying misleading duration.
- Isolated stems and captured/imported files register as per-track project
  assets and no longer leak into other sampler tracks.
- `isolate_stems` now keeps the cached `legacy-main` asset in sync with the
  live buffer (and restores/imports refresh it too), so offline bounces and
  `get_mix_report` always render the isolated audio instead of the old mix.
- Applying a template (`apply_template` / UI templates) fully resets project
  tempo, 1.0× playback speed, slice banks/pitch, FX graph, FX buses, mix
  strips, controllers, automation, markers and loop brace; stale state from the
  previous session can no longer leak into the new project.
- Loading sessions/project JSON sanitizes persisted state: clamps BPM to
  40–240, playback speed to 0.5–1.5, re-routes dangling FX bus ids, drops
  automation/controllers targeting deleted tracks, clamps the loop region and
  removes markers outside the song. `validate_project` now also reports stale
  automation lanes.
- Removing tracks (UI and MCP `remove_daw_track`) cleans automation lanes,
  MOD controllers and mixer strips that referenced the deleted track.
- `listen_and_analyze(target:"sample")` renders the full sample at its exact
  duration with no 12 s truncation and no artificial 1 s trailing silence; the
  MCP server no longer strips the tool's `target` argument when forwarding it
  through the Hub.
- Imported open hats infer `drumLane: "hatOpen"` (fixes `Open Hat 01` being
  tagged closed); stored user packs are normalized on load too.
- Legacy sample asset names follow the current track title instead of keeping
  a stale previous-track name.
- `get_project_summary` reports each track's effective FX bus (`sendToFx: true`
  without an explicit bus reports the default bus, not `"dry"`).
- `update_fx_node` now supports renaming a node via `label` (schema + handler).
- Heavy offline renders (master/range/stem bounces, stem reports, mix reports,
  sample analysis) are serialized through a render queue, yield between stems
  and stream hub-saved stems immediately instead of retaining every blob in
  memory, reducing crash risk during long multi-track exports.
- MCP schemas now expose handler aliases and full ranges (`trackId`, `id`,
  `types`, `data`, `countInBars`, `label`, 32-bar/511-step synth and drum
  patterns, detailed event/step item schemas); `install-spicetify.sh` verifies
  the installed UI and MCP server match the fresh build.

## [1.0.0] — 2026-12-16

First integrated release. Six parallel workstreams were merged into one
Spotify-native studio.

### Added

- **Sample library** — 126 original assets in five packs, pack browser,
  search, filters, favorites, waveform previews, local imports, pack manager,
  IndexedDB persistence and MCP library tools.
- **Multi-sample engine** — per-track default assets, independent timeline
  clips with trim/offset, gain, fades, transpose, loop and reverse; `legacy-main`
  migration for existing projects; live and offline playback parity.
- **Arrangement and MIDI** — Standard MIDI File import/export (format 0/1,
  tempo, meter, markers), pro piano roll, drawn automation lanes, section
  markers, time signatures, count-in, clip fades and arrangement templates.
- **Mix console and mastering** — channel strips with EQ3, compressor,
  parallel mix, sidechain ducking and sends; master trim, limiter, mono check,
  dim, LUFS/true-peak metering; A/B snapshots; per-track, per-bus and range WAV
  bounces; 16/24-bit export and ZIP fallback.
- **UX shell** — command palette, shortcut sheet, first-run tour, help drawer,
  contextual tips, templates and empty states, toasts with recovery actions,
  resizable panels, accent themes, reduced-motion and high-contrast options,
  focus traps and screen-reader announcements.
- **Agent and QA** — 77-tool MCP server with schema validation, structured
  errors, timeout handling and project validation; zero-dependency Node test
  runner; performance benchmark; audio licence audit; build and parity tests.

### Changed

- Timeline zoom and pan are shared between arrangement and chop editor, with
  finer wheel/button steps from 1× to 64×.
- Project tempo is independent of the sampled Spotify track's source BPM.
- Slice numbering is stable across insert/delete; DAW events are remapped.
- Saved sessions can be deleted from the Sessions menu.

### Fixed

- Sessions popover no longer paints behind the arrangement panel.
- FX bus routing, sidechain keying and send returns now match between live
  playback and offline bounces.
- Master bounce uses the same clip, automation and mixer path as stems.

### Known limitations

- Spotify capture requires Linux with PipeWire or PulseAudio and a local
  DAWgify Hub; it is not available in the browser-only preview.
- MP3 delivery is intentionally not bundled; exports are WAV.
- The bundled Les Fleurs demo is not cleared for commercial distribution.

[1.0.0]: https://github.com/JAGUARAVI/dawgify/releases/tag/v1.0.0
