# CrateLab

A sampler, multi-track DAW, mix console and agent-controlled studio inside
Spotify Desktop. CrateLab is a Spicetify custom app built on the Web Audio API:
capture a phrase, slice it, play it like hardware, arrange it against drums and
NovaSynth, then mix and deliver WAV masters without leaving Spotify.

**Spotify Desktop · Linux (PipeWire/PulseAudio) · Spicetify · Node.js 20+**

![CrateLab running inside Spotify Desktop](docs/images/hero-spotify.png)

*CrateLab as a Spicetify custom app, with the active Spotify track and session
restored.*

## Demo

**Les Fleurs — user-tweaked graduation flip**  
96 BPM · B♭ major · 20 bars · 54 seconds

<video controls poster="docs/demo/demo-cover.png" width="100%">
  <source src="docs/demo/cratelab-demo.mp4" type="video/mp4">
  <a href="docs/demo/cratelab-demo.mp4">Watch the 28-second studio reel</a>
</video>

<audio controls src="docs/demo/les_fleurs_user_tweaked_demo.mp3">
  <a href="docs/demo/les_fleurs_user_tweaked_demo.mp3">Listen to the demo MP3</a>
</audio>

[Listen to the demo MP3](docs/demo/les_fleurs_user_tweaked_demo.mp3) ·
[Watch the 28-second studio reel](docs/demo/cratelab-demo.mp4) ·
[Demo cover](docs/demo/demo-cover.png) ·
[Demo notes and rights](docs/demo/README.md)

> The demo samples **Minnie Riperton — “Les Fleurs”**. It is provided for
> demonstration only, is **not** covered by the MIT licence, and must not be
> redistributed commercially or included in a sample pack.

## What it does

| Workflow | Capabilities |
|---|---|
| **Sample** | Spotify capture, AI vocal/instrumental isolation, transient/BPM/equal/manual slicing, varispeed and per-slice pitch, reverse, ADSR, choke groups, Web MIDI and QWERTY/MPC layouts; sample intelligence with BPM/beat-grid/key detection, audio-to-MIDI notes, drum lane transcription, groove extraction, auto tags, similarity/duplicates and smart collections |
| **Arrange** | Unlimited sampler, drum and NovaSynth tracks; playlist-style bar clips; multi-select clip editing; 1–128 bars; MIDI import/export; piano roll; drawn automation; markers and meter changes |
| **Mix** | Channel strips with EQ3, compressor, parallel mix, sidechain ducking and sends; master limiter, mono check, dim and LUFS/true-peak metering; A/B snapshots; multiple FX buses and send returns |
| **Design** | Fusion-style node graph with 20 DSP nodes, eight studio chains, scopes, LFO/pump MOD controllers and per-track routing |
| **Deliver** | Delivery dialog with presets, batch naming, metadata and true-peak safety: WAV 16/24-bit and 32-bit float, lossless FLAC 16/24-bit (in-browser encoder), Ogg Opus/AAC where the browser provides a codec, TPDF/noise-shaped dither, BS.1770 LUFS normalisation; master bounce, range bounce, per-track/bus stems and ZIP fallback |
| **Perform** | Pre-master performance render cache with TCP-style adaptive render-ahead (1 → 2 → 4 chunks based on render-vs-playback throughput), Play-time caching, per-chunk ready map, live/performance playback switching, draft/studio quality, per-track freeze with live fader/pan/FX routing, and named-session versions with dated history, and filesystem-persisted sessions/audio in `~/CrateLabSessions` (survives Spotify updates/IndexedDB wipes) |
| **Automate** | 101-tool MCP server, project validation, runtime census, sample-library and sample-intelligence tools, delivery export, MIDI, automation, mixer, stems, render/freeze controls and a bundled producer skill |

## Screenshots

| | |
|---|---|
| ![Sampler](docs/images/sampler.png) | ![Sequencer](docs/images/sequencer.png) |
| Sampler with phrase slices, pads and the slice inspector | Arrangement, sections, automation lanes, FX buses and MOD controllers |
| ![Mix console](docs/images/mixer.png) | ![Node FX](docs/images/node-fx.png) |
| Nine-channel mix console with master strip and returns | Fusion node graph for the Stadium Soul chain |
| ![Sample library](docs/images/library.png) | ![Command palette](docs/images/command-palette.png) |
| 126-asset library with packs, filters and waveform preview | Keyboard-first command palette |

## Quickstart

Requirements:

- Spotify Desktop with [Spicetify](https://spicetify.app/) installed
- Linux with PipeWire or PulseAudio for capture and live FX
- Node.js 20 or newer

```bash
git clone https://github.com/JAGUARAVI/cratelab-spicetify.git
cd cratelab-spicetify
npm ci
npm run install:spicetify
```

The install script builds every bundle, copies the custom app, extension and
local hub into your Spicetify config, enables the background service and runs
`spicetify apply`.

Open CrateLab from Spotify's left sidebar. The standalone popout is available at
`http://127.0.0.1:47891/app` after the hub starts.

### Persistent session storage

Named sessions, autosave and all embedded audio are written to disk by the local
hub, **not** to Spotify's IndexedDB:

- Default folder: `~/CrateLabSessions` (`sessions/*.json` + content-addressed,
  deduplicated `blobs/*.bin`). Writes are atomic; existing blobs/sessions are
  never deleted automatically.
- Specify a different folder with `CRATELAB_SESSION_DIR=/path` in the hub
  environment/service, via `POST /sessions/config` (`{"dir":"/path"}`), or with
  the **Change folder…** button in CrateLab's Sessions menu. Existing sessions
  are copied (not moved) when changing folders.
- On first launch, any legacy IndexedDB-only sessions are imported read-only into
  the filesystem store; IndexedDB is no longer written to.

### Manuals

- [FX Nodes manual](docs/FX-NODES.md) — graph routing, every node/parameter, parallel processing, recipes and troubleshooting
- [MCP reference](docs/MCP.md) — agent tools and workflow notes
- [Persistence and performance](docs/PERFORMANCE.md) — render cache, freeze and readiness details
- [Arrangement, MIDI and automation](docs/ARRANGEMENT-MIDI-AUTOMATION.md) — piano roll, meters, sends and automation

### Agent control

The bundled MCP server exposes the studio over stdio:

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

See [`mcp-config.example.json`](mcp-config.example.json), the agent guide in
[`docs/MCP.md`](docs/MCP.md), and the producer skill in
[`.agents/skills/cratelab-producer/SKILL.md`](.agents/skills/cratelab-producer/SKILL.md).

## Architecture

```mermaid
flowchart LR
  Spotify[Spotify Desktop] --> App[Spicetify custom app]
  App --> UI[React UI shell]
  UI --> Audio[Web Audio engine]
  UI --> Library[IndexedDB sample library]
  UI --> Hub[Local CrateLab Hub]
  Hub --> Sessions[Filesystem sessions ~/CrateLabSessions]
  Hub --> Capture[PipeWire capture]
  Hub --> Isolation[AI stem isolation]
  Agent[MCP client] --> MCP[MCP server]
  MCP --> Hub
  Hub --> UI
```

| Layer | Location | Responsibility |
|---|---|---|
| UI shell | `src/ui/` | Workspace tabs, sampler, sequencer, mixer, node editor, command palette, help and accessibility |
| Audio engine | `src/audio/` | Live transport, offline bounce, Web Audio DSP, mixer/master chain, NovaSynth and drums |
| Sample library | `src/library/` | Built-in packs, IndexedDB assets, search, previews, imports and pack manager |
| Arrangement | `src/arrangement/`, `src/automation/`, `src/midi/` | Meter, markers, templates, automation lanes and Standard MIDI File I/O |
| Multi-sample | `src/samples/` | Asset registry, clips, scheduling, migration and shared clip voices |
| Local hub | `src/bridge/` | Loopback command routing, persistent filesystem session/audio store, audio capture, live FX and render delivery |
| MCP | `src/mcp/` | Tool schemas, validation, resources, prompts and agent guidance |

## Development

```bash
npm run typecheck      # TypeScript
npm run build          # app, extension, popout and bundled servers
npm test               # Node unit/integration, library and multi-sample suites
npm run test:render    # OfflineAudioContext render checks (headless Firefox)
npm run test:ui        # headless Firefox UI tests (including analysis + export)
npm run test:analysis-ui # analysis panel + delivery dialog only
npm run test:ux        # UX and accessibility component tests
npm run test:qa        # MCP parity, build smoke, benchmark and licence tests
npm run bench          # performance benchmark
npm run audit:licenses # audio provenance audit
```

The suite currently covers more than 430 automated Node checks plus the
headless-browser render/UI suites across scheduling,
SMF, automation, mixer/master rendering, stems, project validation, persistence,
the licence audit, MCP parity and the browser render path.

## Documentation

- [Sample library](docs/LIBRARY.md)
- [Sample intelligence](docs/SAMPLE-INTELLIGENCE.md)
- [Delivery export](docs/DELIVERY-EXPORT.md)
- [Multi-sample clips](docs/MULTISAMPLE.md)
- [Arrangement, MIDI and automation](docs/ARRANGEMENT-MIDI-AUTOMATION.md)
- [UX, onboarding and accessibility](docs/UX.md)
- [MCP and QA](docs/MCP.md)
- [Audio licences](docs/AUDIO-LICENSES.md)
- [Roadmap](docs/ROADMAP.md)
- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md)
- [Security](SECURITY.md)

## Supported environment and limitations

- Spotify capture and live FX require Linux with PipeWire/PulseAudio and the
  local hub. The browser-only preview cannot capture Spotify audio.
- Spotify Desktop and Spicetify are external dependencies and can change their
  UI or APIs between releases.
- Delivery ships WAV (16/24-bit, 32-bit float) and FLAC (16/24-bit) natively; Ogg Opus and AAC are available where the browser exposes an encoder. MP3 is not bundled: no royalty-free in-browser encoder exists (LAME is LGPL). See [Delivery export](docs/DELIVERY-EXPORT.md).
- The Les Fleurs demo is a fan derivative and is not cleared for commercial
  distribution.
- Built-in audio is original CrateLab synthesis. User imports stay local and
  are never redistributed.

## Licence

The source code and original built-in sample audio are released under the
[MIT licence](LICENSE). Third-party components and the demo recording are
described in [NOTICE.md](NOTICE.md). The demo audio is not MIT-licensed.
