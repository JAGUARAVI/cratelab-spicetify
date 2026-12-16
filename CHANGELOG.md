# Changelog

All notable changes to CrateLab are documented here. The project follows
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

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

- CrateLab stays mounted (audio and state alive) while navigating between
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
  CrateLab Hub; it is not available in the browser-only preview.
- MP3 delivery is intentionally not bundled; exports are WAV.
- The bundled Les Fleurs demo is not cleared for commercial distribution.

[1.0.0]: https://github.com/JAGUARAVI/cratelab-spicetify/releases/tag/v1.0.0
