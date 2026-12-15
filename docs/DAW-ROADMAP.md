# CrateLab DAW Roadmap — From Sampler to Full Production Environment

Status: proposed, for parallel execution by background agents.
Owner: CrateLab core team / AI agents.
Last updated: 2026-12-16.

---

## 1. Product Direction

CrateLab already has a strong identity: **Spotify-native crate-digging + sampler + multi-track DAW + Fusion FX + AI agent control**. The next stage is not "add more buttons"; it is to remove the structural limits that stop it feeling like a real DAW:

1. **Content**: only 3 drum kits / 18 one-shots exist. There is no sample browser, no melodic one-shots, no loops, no vocal chops, no FX library, no license metadata.
2. **Sample model**: every sampler track shares one global audio buffer. You cannot have different samples on different tracks/clips.
3. **Workflow**: no MIDI import/export, no drawn automation, no channel-strip mixer, no stems, no command palette/onboarding.
4. **Trust**: no automated tests, and several features only exist in one path (live vs offline).

The goal of this roadmap is a DAW that can finish a real song inside Spotify: **browse a library → drag samples to tracks → arrange → automate → mix → export stems/master**.

---

## 2. Current Capability Audit

| Area | Present today | Missing / weak |
|---|---|---|
| Sampling | Spotify capture, AI vocal isolation, transient/BPM/equal/manual slicing, 32 slices, QWERTY/MPC/chromatic/MIDI, ADSR/pitch/reverse/choke, varispeed | One global buffer for all sampler tracks; no per-clip sample; no time-stretch independent of pitch; no warping; slice count capped at 32 |
| Library | 3 drum kits (18 WAV one-shots), demo loop | No sample browser, no search/tags/favorites, no melodic loops/one-shots, no vocal chops/FX, no pack manager, no licenses, no drag-to-track |
| Drums | 6-lane drum sequencer, 3 WAV kits, custom kit import | No drum-kit browser, no per-lane sample layers/velocity layers, no drum-loop slicing/import to lanes |
| Synth | NovaSynth dual-osc/unison/FM/sub/noise/filter/ADSR/LFO/glide/12 presets, piano roll | No preset browser/tags, no MIDI import/export, no per-note probability/ratchet, limited note editing |
| Arrangement | Unlimited tracks, 32 bars, playlist bar clips, loop region, swing, metronome, clip copy/paste/resize | No markers/sections, no time signature, no automation lanes, no per-clip fades/gain, no take comping |
| Mixer | Volume/pan/width/mute/solo/FX bus + full channel strips (EQ3, compressor/parallel, sidechain, sends), send returns, per-channel meters, master LUFS/true-peak/limiter, mono/dim, A/B snapshots | Mix automation lanes for strip params (covered by workstream C) |
| FX | 18 nodes, 8 chains, custom chains, multiple buses, mod controllers + custom curves | No macros, no parallel/serial routing templates beyond presets, no A/B compare, no wet/dry per node (partly), no sidechain source selection |
| Automation | LFO/pump controllers targeting volume/pan/synth filter | No drawn automation lanes, no per-parameter envelopes, no automation recording |
| Export | Master WAV, range bounce, per-track/per-bus stems, normalize (peak/LUFS), fades, 16/24-bit, ZIP packaging | MP3 (no zero-dependency encoder) and MIDI export (workstream C) still open |
| MIDI | Web MIDI input | No MIDI file import/export, no MIDI clock, no MPE, no CC mapping UI |
| UX | Dark Lucid UI, tabs, popout, sessions, undo/redo, autosave | No command palette, shortcut cheat-sheet, onboarding, tooltips, resizable panels, theme options, accessibility pass, empty-state guidance |
| Content licensing | None | No asset manifest/license/source; risk when redistributing packs |
| Agent/MCP | 51 tools (incl. mixer/mastering/stems), resources, prompts, skill, mixer DSP/render test harness | No library/MIDI/automation/batch project tools; broader project-wide test suite still pending |
| Quality | Typecheck/build | No unit/integration tests, no DSP regression fixtures, no performance budget |
| Performance | Cached waveform, throttled meters, bus caching, node cleanup | Large AppShell re-render surface, no virtualization for long lists, no lazy tabs |

---

## 3. Target Architecture

### 3.1 Asset platform (foundation)

```
src/library/
  types.ts          Asset, Pack, AssetType, LicenseInfo, WaveformPeaks
  manifest.ts       built-in pack manifests, validation, versioning
  assetStore.ts     IndexedDB asset/blob store + URL cache + peaks cache
  libraryClient.ts  list/search/get/import/preview API (used by UI + MCP)
  SampleBrowser.tsx Library tab: packs, tags, search, preview, favorites, drag
  packs/            built-in pack manifests + files (see §4)
```

Asset identity is stable and content-addressed (`assetId`). A `SampleAsset` never assumes a single global buffer.

### 3.2 Multi-sample clip engine

- `DawTrack` for sampler gains `assetId`/`clipId` references.
- A project has an `assets` registry; sampler tracks/clips reference assets instead of the global `buffer`.
- Playback creates a voice from the asset buffer; the current single-buffer behavior remains as a compatibility path.
- Drag from the library to a sampler track or timeline creates a clip with `assetId`, `start/end`, `offset`, `gain`, `fadeIn/out`.
- Drum kits become an asset pack mapping lane → assetId; the existing `drumSampleBank` remains as fallback.

### 3.3 Arrangement / MIDI / automation

- SMF (Standard MIDI File) parser/writer, zero dependency.
- Piano-roll editing: draw/erase/move/resize notes, velocity lane, quantize/humanize, scale lock, ghost notes.
- Automation lanes per track/parameter with point editing; replaces "controllers only" for mix automation while keeping LFO controllers.
- Markers/sections, time signature, count-in, per-clip fades/gain.

### 3.4 Mixer / mastering

- Mixer view: channel strips (EQ3, compressor, sends, pan/width, meter), master strip (LUFS-I, true peak, limiter).
- Per-track/bus/stem export and selected-range bounce.
- Mix snapshots (A/B), mono check, dim.

### 3.5 UX shell

- Command palette (`Ctrl+K`), shortcut cheat-sheet (`?`), onboarding tour, contextual tooltips.
- Resizable/collapsible panels; layout persistence; theme accent + reduced-motion option.
- Accessibility: focus rings, ARIA labels, keyboard navigation, contrast, screen-reader status.
- Empty states and templates: "Start from a drum loop", "Flip a Spotify track", "Build a synth beat".

### 3.6 Agent / QA

- MCP tools for library search/load, MIDI import/export, automation, mixer, stems, project templates.
- Test harness: scheduling math, DSP fixtures, persistence round-trips, MCP schema parity, build smoke tests.
- Performance budgets and regression scripts.

---

## 4. Sample Library Strategy

### 4.1 Content targets

| Pack type | Target count | Examples |
|---|---|---|
| Drum kits | 8 kits × 6 lanes | TR-808, TR-909, MPC60, acoustic room, lo-fi tape, trap, boom-bap, stadium |
| Drum one-shots | 80+ | kicks, snares, claps, hats, perc, 808s, foley |
| Bass one-shots | 24 | sub, Reese, upright, Moog, FM |
| Melodic one-shots | 48 | Rhodes, Wurlitzer, Juno, pluck, bell, brass, guitar, mallet |
| Loops | 40 | 8 drum loops, 8 chord loops, 8 bass loops, 8 vocal/chop loops, 8 FX/risers |
| Vocal chops | 24 | dry oohs/aahs, stacked harmonies, processed hooks |
| FX | 32 | risers, downlifters, impacts, vinyl, tape stop, reverse cymbals |

Start with a **core pack** (2–3 drum kits, 16 one-shots, 8 loops, 8 FX) and make the manifest extensible.

### 4.2 Licensing rules

- Only **CC0 / public domain / original generated** audio is bundled.
- Every asset records `license`, `sourceUrl`, `author`, `packId`.
- Do not bundle Spotify-captured audio, commercial sample packs, or "free" packs whose license forbids redistribution.
- Safe sources: generated/synthesized content, CC0 Freesound, public-domain archives, open repositories with explicit CC0 sample licenses.
- The pack manager shows license/source and supports user-imported local packs (not redistributed).

### 4.3 Manifest schema

```ts
interface SamplePack {
  id: string; name: string; version: string;
  description?: string; author?: string;
  license: "CC0-1.0" | "public-domain" | "original" | "user-import";
  sourceUrl?: string;
  assets: SampleAsset[];
}
interface SampleAsset {
  id: string; packId: string; name: string;
  type: "kick" | "snare" | "hat" | "perc" | "808" | "bass" | "keys" | "pluck" | "pad" | "brass" | "vocal" | "fx" | "loop" | "drumkit";
  file: string; // relative path in pack
  durationSec?: number; bpm?: number; key?: string;
  tags: string[]; license: string;
  waveformPeaks?: number[];
  drumLane?: "kick" | "sub808" | "snare" | "hatClosed" | "hatOpen" | "perc";
}
```

---

## 5. Parallel Workstreams

Each workstream gets its own git worktree and a background agent. Agents own their domain, may add features they believe are valuable, and must keep the build green. Shared files (`src/ui/AppShell.tsx`, `src/types.ts`, `src/ui/styles.css`) should receive only localized integration edits; prefer new modules/components.

### Workstream A — Sample Library & Asset Platform
**Worktree:** `wt-library`
**Mission:** Make CrateLab feel stocked. Build the asset platform, library browser, preview engine, search/tags/favorites, pack manager, and a legally clean built-in core pack (drums, one-shots, loops, FX, vocal chops).
**Deliverables:**
- `src/library/*` modules + `SampleBrowser` UI integrated as a Library tab/sidebar.
- Pack manifests and files; built-in core pack with license metadata.
- Import user files/folders; IndexedDB persistence; peaks cache; preview.
- Drag asset → sampler track/library target; double-click preview; favorites/search.
- MCP tools: `list_sample_packs`, `search_samples`, `load_sample`, `get_sample_info`.
- Documentation + license table.
**Acceptance:** browser works with 100+ assets; search <50ms; preview starts <150ms; no copyrighted audio; typecheck/build clean.

### Workstream B — Multi-Sample Clip Engine
**Worktree:** `wt-multisample`
**Mission:** Remove the single-global-buffer limit. Each sampler track/clip can reference a different asset; drag from library to timeline; clip playback/trim/fade; backward-compatible migration.
**Deliverables:**
- Asset registry/project schema, `SampleClip` model, per-track `assetId`.
- AudioEngine voice playback from asset buffers; offline bounce parity.
- DawSequencer timeline clips referencing assets; drag/drop; trim/fade/gain.
- Migration for existing projects (global buffer becomes asset `legacy-main`).
- MCP: `assign_sample_to_track`, `add_sample_clip`.
**Acceptance:** two sampler tracks with two different samples play correctly live and in bounce; existing projects open; typecheck/build.

### Workstream C — Arrangement, MIDI & Automation
**Worktree:** `wt-arrangement`
**Mission:** Make arrangement and editing professional: MIDI import/export, piano-roll editing, automation lanes, markers/sections, per-clip fades, quantize/humanize.
**Deliverables:**
- Zero-dependency SMF parser/writer; import to NovaSynth/drum tracks; export project MIDI.
- Piano-roll note editing (draw/erase/move/resize/velocity), scale lock, ghost notes.
- Automation lanes with point editing for volume/pan/filter/send; live and offline playback.
- Markers/sections, time signature, count-in; clip fades/gain; templates.
- MCP: `import_midi`, `export_midi`, `set_automation`, `add_marker`.
**Acceptance:** MIDI round-trip preserves notes/tempo; automation audible live + bounce; typecheck/build.

### Workstream D — Mixer, Mastering & Export
**Worktree:** `wt-mixer`
**Mission:** Give the project a real mix console and delivery pipeline: channel strips, master metering, stems, selected-range bounce, mix snapshots.
**Deliverables:**
- `Mixer` view: per-track EQ3/comp/sends/pan/width/meters; master LUFS/true-peak/limiter.
- Per-track/bus/stem WAV export; selected-range bounce; normalize/fade options; MP3 optional.
- Sidechain source selection; parallel compression; mono check/dim; A/B snapshots.
- MCP: `export_stems`, `set_channel_strip`, `get_mix_report`.
**Acceptance:** 8-track session exports stems and master; LUFS/peak report matches bounce; live/offline parity; typecheck/build.

### Workstream E — UX, Onboarding & Accessibility
**Worktree:** `wt-ux`
**Mission:** Make the DAW discoverable and comfortable: command palette, onboarding, shortcut sheet, tooltips, resizable panels, themes, accessibility, templates, empty states.
**Deliverables:**
- Command palette (`Ctrl+K`) with actions/search; shortcut cheat-sheet (`?`).
- First-run onboarding + contextual tips; templates (drum loop, Spotify flip, synth beat).
- Resizable/collapsible panels + layout persistence; accent themes; reduced motion.
- Accessibility pass: focus, ARIA, keyboard nav, contrast, status announcements.
- Toast/error center; empty states; loading skeletons.
**Acceptance:** all primary actions reachable via keyboard; palette covers 30+ actions; no layout regressions; typecheck/build.

### Workstream F — Agent/MCP Expansion & QA
**Worktree:** `wt-agent-qa`
**Mission:** Make the new features agent-controllable and prove they work. Expand MCP, add tests/benchmarks, audit licenses and performance.
**Deliverables:**
- MCP tools for library, multi-sample clips, MIDI, automation, mixer/stems, templates; schema/handler parity.
- Test suite: scheduling math, DSP fixtures, persistence round-trips, MCP tool parity, build smoke.
- Performance benchmark script; memory/node-count checks; license audit.
- Updated agent guide/skill/README for new features.
**Acceptance:** tests run via `npm test`; MCP parity test passes; docs match tools; no regressions.

---

## 6. Execution & Merge Plan

1. **Freeze integration points** (this doc + types/contracts) and create worktrees from the same commit.
2. **Wave 1 (parallel):** A (library) + B (multi-sample) + C (arrangement) + D (mixer) + E (UX) + F (agent/QA). Each agent works only in its worktree.
3. **Merge order:** A → B (B consumes A's asset API) → C → D → E → F. Resolve shared-file conflicts in that order; run typecheck/build after each merge.
4. **Integration pass:** install once, verify session restore, library loading, two-sample playback, MIDI round-trip, automation, stems, palette.
5. **Qualification:** performance budget (idle CPU, playback CPU, bounce time), accessibility checklist, license audit, docs.
6. **Release:** version bump, changelog, screenshot/demo refresh, GitHub push only on explicit approval.

---

## 7. Definition of Done

- A new user can open CrateLab, load a built-in drum kit and melodic loop, build an 8-bar idea, automate a filter, mix it, and export a master + stems without reading code.
- Two different samples can play on two sampler tracks simultaneously.
- MIDI imports/exports and automation survive save/load.
- Library has 100+ licensed assets and a working browser.
- All four audit classes (FX routing, transport parity, persistence, performance/MCP) remain green.
- `npx tsc --noEmit`, `npm run build`, and the new test suite pass.
- No bundled audio without license/source metadata.

---

## 8. Backlog Beyond This Roadmap

- Cloud project sync/collaboration.
- Audio warp/time-stretch (phase vocoder / Rubber Band WASM).
- Video sync / scoring.
- Third-party plugin (WAM/VST bridge) support.
- Mobile/tablet layout.
- AI stem remix/bassline generation inside the DAW.
- Marketplace for user packs (with moderation/licensing).
