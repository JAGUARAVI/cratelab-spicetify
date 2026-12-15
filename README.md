# CrateLab — Professional DAW, Sampler & AI Stem Studio for Spotify (Spicetify)

**CrateLab** turns Spotify Desktop into a full-fledged, multi-track Digital Audio Workstation (DAW) and hardware-style sampler — styled with a clean **Spicetify Lucid** acrylic interface and equipped with a bundled background Hub, **AI Vocal Isolation**, **NovaSynth**, **Fusion-style Node FX**, **Multi-FX Buses**, **Modulation Controllers**, **Standalone Popout Window**, **Auto-Save & Session Manager**, and a **64-tool MCP v2.1 server** for AI-assisted beatmaking.

---

## Preview & Live Audio Demo

### Multi-Track DAW Arrangement, Multi-FX Buses & NovaSynth Studio *(Real Screenshot)*
![CrateLab Multi-Track DAW & NovaSynth Studio](docs/images/daw-sequencer-novasynth.png)

### Fusion-Style Node FX Graph *(Real Screenshot)*
![CrateLab Fusion Node FX Graph](docs/images/fusion-node-fx.png)

### 52-Second Beat Demo (Produced Inside CrateLab via MCP)
> **Track:** *"Les Fleurs" Graduation Flip* (`96 BPM` · `B♭ Major` · `20 Bars` · `Intro → Drop 1 → Stadium Peak → Outro`)  
> **Pipeline:** Captured live from Spotify (*Minnie Riperton – "Les Fleurs"*) → AI vocal isolation → `1.2599x` varispeed (`+4st`) with phrase chops locked to the grid → **Stadium Soul** Node FX → **Graduation Stadium** WAV drums (`10%` swing) → **NovaSynth** (Moog sub 808, Angel Choir pad, Rhodes, brass stabs, pluck hook) → Master WAV Bounce.
>
> **[Listen / Download 52s MP3 Demo (`docs/demo/les_fleurs_graduation_cratelab_demo.mp3`)](docs/demo/les_fleurs_graduation_cratelab_demo.mp3)**

---

## Core Features

### 1. Live Spotify Sampling & Hardware-Style Slicing
- **One-click Spotify Audio Capture** via PipeWire/PulseAudio (`parec`) with zero external setup.
- **AI Vocal / Instrumental Isolation** powered by `Kim_Vocal_2.onnx` (`audio-separator`) directly inside the sampler.
- **Transient, BPM, Equal & Manual Slicing** + **Lazy Chop (`Shift+Space`)** while previewing.
- **Varispeed (`0.5x–1.5x`)** & per-slice **Pitch (`±24st`)**, **Detune**, **Reverse**, **Gain**, **Pan**, **ADSR**, **Trigger Mode** (`One-Shot`, `Gate`, `Loop`), and **Choke Groups (`1–4`)**.
- **QWERTY32, MPC16 & Chromatic Keyboard Modes** + **Web MIDI** support.
- **Spotify Keybind Lock** (`Keys Locked`): automatically suppresses Spotify's native shortcuts while playing slices or editing the DAW.
- **Feedback-Free Live FX Passthrough**: apply real-time Fusion FX directly to unrecorded live Spotify playback via isolated PipeWire null-sink routing (`cratelab_spotify_tap`).

### 2. Unlimited Multi-Track DAW Sequencer & Playlist
- **Unlimited Tracks**: stack any number of **Sampler**, **Drum**, and **NovaSynth** tracks with per-track **Volume**, **Pan**, **Mid-Side Stereo Width (`0%` Mono → `200%` Ultra-Wide)**, **Mute**, **Solo**, and **FX Bus Routing**.
- **Up to 32-Bar Full-Song Arrangements** with clickable **FL Studio-style Playlist Bar Clips** (mute/unmute any track per bar for Intro / Verse / Drop / Outro).
- **Interactive Timeline Ruler**:
  - **Draggable Playhead**: scrub and start playback from any beat.
  - **Draggable Loop Region**: drag left/right handles to resize or drag the center brace to move (`L` to toggle).
- **Full Timeline Clip Editing**: multi-select (`Shift+Click`, `Ctrl+A`), drag to move, drag right edge to stretch/trim length, `Ctrl+C` Copy, `Ctrl+V` Paste at playhead, `Ctrl+D` Duplicate, `Delete`/`Backspace` Remove.
- **60-Step Undo / Redo** (`Ctrl+Z` / `Ctrl+Y` or `Ctrl+Shift+Z`), **Space** Play/Pause, **Shift+Space** Stop & Rewind, **MPC Swing (`0–65%`)**, **Metronome Click (`M`)**, and **Tap Tempo**.
- **Real WAV Studio Drum Kits + Custom Sample / Kit Import**: bundled `TR-808 Trap`, `Graduation Stadium`, and `Boom-Bap MPC` kits, plus **Import Kit Samples** (auto-maps multiple WAV/MP3/OGG files to Kick, 808, Snare, Closed Hat, Open Hat, Perc) and per-lane sample swap.

### 3. NovaSynth — Flagship Built-In Polyphonic Synthesizer
- **Dual Oscillators** + **7-Voice Stereo Unison** + **2-Op FM** + **Sub (-1 oct)** + **Air Noise**.
- **Analog Drive Resonant Filter** (`Lowpass`, `Bandpass`, `Highpass`, `Notch`) with dedicated **Filter ADSR** + **Amp ADSR**.
- **Interactive Filter XY Pad** (Cutoff × Resonance), **Multi-Destination LFO** (Filter, Pitch, Pan, Amp), **Portamento Glide**, **Stereo Chorus**, and **Octave Shimmer**.
- **12 Studio Presets**: *Moog Sub 808, Don Reese Sub, 303 Acid Squelch, Juno-106 Lush Pad, Angel Halo Pad, CS-80 Cinema Swell, Vintage Rhodes Mk1, Tape Wurlitzer, FM Glass Bell, Graduation Pluck, Stadium Saw Brass, Utopia Glide Lead*.
- **Octave-Navigable Scale-Highlighted Piano Roll**: `Oct -/+`, `1/2 Oct` view, `Shift+Scroll`, bar switcher, note length, `±12st` transpose, and playable audition keyboard.

### 4. Fusion-Style Node FX Graph, Multi-FX Buses & Mod Controllers
- **18 Web Audio DSP Nodes**: Convolver Reverb (5 procedural IRs), BPM Ping-Pong Delay, Juno Chorus, Flanger, 4-Stage Phaser, SVF Filter, LFO Auto-Filter, 3-Band EQ, Vocal Mid-Side Matrix, Tape/Tube/Fuzz Saturation, SP-404 Vinyl & Bitcrush, Ring Mod, Tremolo/Auto-Pan, Punch Comp, BPM Sidechain Pump, Wet/Dry Merge, Gain/Pan, and inline Scope/FFT.
- **8 Reworked Parallel/Serial Studio FX Chains** + **Save / Delete Custom FX Chains**.
- **Multiple Independent FX Return Buses** (`+ FX Bus`): route any track to `Dry`, `FX 1`, `FX 2`, …, each with its own Node Graph.
- **LMMS-Style Mod Controllers**: BPM-synced Sidechain Pump, Sine, Triangle, Saw, and Gate Square LFOs automating any track's Volume, Pan, or Filter Cutoff.

### 5. Auto-Save, Session Manager & Standalone Popout Window
- **Automatic IndexedDB Auto-Save & Restore**: saves your full session *including captured/AI-isolated WAV audio recordings* automatically so work is never lost on Spotify restarts.
- **Named Sessions**: save, load, and switch between complete sessions with audio, or export/import `.cratelab.json` project files (`Ctrl+S`).
- **Standalone Popout Window (`Popout ↗`)**: open CrateLab full-screen in its own browser window at `http://127.0.0.1:47891/app`.
- **Master WAV Bounce**: offline multi-track WAV export with transparent brickwall limiting.

### 6. Bundled MCP v2.1 Server (64 Tools) & Agent Skill
- Self-contained background Hub (`systemd --user` service `cratelab-hub.service`) and stdio MCP server (`server/cratelab-mcp-server.mjs`) enabling AI agents to control Spotify playback, capture audio, isolate vocals, slice, design FX chains, program multi-track arrangements, analyze audio acoustics (`listen_and_analyze`), and bounce WAV masters.
- **Agent-native project control**: sample-library catalogue (`list_sample_packs`, `search_samples`, `load_sample`), MIDI import/export (zero-dependency SMF), MOD automation (`set_automation`, `get_automation`), arrangement markers, channel-strip/mix reports, arrangement templates, capability discovery (`get_capabilities`), project summaries, runtime voice/graph/heap census (`get_runtime_stats`) and structural QA (`validate_project`).
- **Graceful capability errors**: tools whose backing feature is not merged in a build return `code: "FEATURE_UNAVAILABLE"` with a `hint` and never mutate project state. `get_capabilities` reports the exact flags before an agent plans.
- **Built-In Agent Skill & Pitfall Guide**: Includes [`.agents/skills/cratelab-producer/SKILL.md`](.agents/skills/cratelab-producer/SKILL.md) and MCP resources `cratelab://agent-guide`, `cratelab://tool-catalog`, `cratelab://state`, `cratelab://fx-catalog` (plus `initialize.instructions`) covering `seekSeconds` capture discipline, AI vocal isolation, varispeed/BPM/key transposition math, `beatStart` schema rules, MIDI/automation/mixer workflows and mixing best practices.

### 7. Quality, Tests & Benchmarks
CrateLab ships with a zero-dependency test suite and QA tooling:

```bash
npm test              # unit + MCP parity/integration + build smoke (Node test runner)
npm run bench         # scheduling/SMF/WAV/validation/persistence benchmarks + memory
npm run bench -- --assert   # fail on performance-budget regressions
npm run audit:licenses      # bundled-audio licence/provenance audit
npm run typecheck           # tsc --noEmit
npm run build               # Spicetify app, extension, popout, Hub + MCP server
npm run verify              # typecheck + tests + strict licence audit + benchmark budgets
npm run test:coverage       # Node's experimental coverage report
```

- **Unit coverage**: loop/tempo/scheduling math, swing parity, MOD curve evaluation, SMF reader/writer round-trips and malformed files, WAV header/DC/clipping fixtures, master DC-blocker + limiter spec parity, project validation, catalogue/template invariants, persistence round-trips (mirror/JSON/IndexedDB-absent).
- **Integration coverage**: the MCP server is spawned over stdio and exercised for schema/handler parity, malformed arguments, unknown tools, timeout handling, structured `FEATURE_UNAVAILABLE` propagation, multi-surface `target` routing, missing-UI errors and build-artifact smoke checks.
- **Licence audit**: every catalogue asset must declare licence/source/author, and every audio file in the repo must be declared in [`src/agent/builtin-library.json`](src/agent/builtin-library.json). The demo MP3 is explicitly marked non-redistributable documentation audio.
- See [`docs/AGENT-QA.md`](docs/AGENT-QA.md) for the regression checklist, benchmark budgets and manual UI QA steps.

---

## Installation

```bash
npm install
npm run install:spicetify
```

This builds the Spicetify Custom App, Companion Extension, Standalone Popout Web App, and bundled Hub/MCP servers, installs them into `~/.config/spicetify/`, enables the background `cratelab-hub.service`, and runs `spicetify apply`.

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Space` | Play / Pause arrangement from Playhead |
| `Shift + Space` | Stop & Rewind to Loop Start (or Lazy Chop while previewing) |
| `Ctrl + Z` | Undo (60-step history) |
| `Ctrl + Y` / `Ctrl + Shift + Z` | Redo |
| `Ctrl + C` / `Ctrl + V` / `Ctrl + D` | Copy / Paste at Playhead / Duplicate selected timeline clips |
| `Ctrl + A` / `Delete` | Select all / Delete selected timeline clips |
| `L` / `M` | Toggle Loop Region / Toggle Metronome Click |
| `Ctrl + S` | Export `.cratelab.json` project |
| `Escape` | Panic (stop all voices) |

---

## License
MIT
