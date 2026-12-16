# Changelog

All notable changes to CrateLab are documented here. The project follows
[Semantic Versioning](https://semver.org/).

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
