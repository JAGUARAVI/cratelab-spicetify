# CrateLab — Professional DAW, Sampler & AI Stem Studio for Spotify (Spicetify)

**CrateLab** turns Spotify Desktop into a full-fledged, multi-track Digital Audio Workstation (DAW) and hardware-style sampler — styled with a clean **Spicetify Lucid** acrylic interface and equipped with a bundled background Hub, **AI Vocal Isolation**, **NovaSynth**, **Fusion-style Node FX**, **Multi-FX Buses**, **Modulation Controllers**, **MIDI import/export**, **drawn automation**, **mix console/mastering/stems**, **Standalone Popout Window**, **Auto-Save & Session Manager**, a **126-asset Sample Library**, independent per-track samples and clips, and a bundled **MCP server** for agent-assisted production.

---

## Preview & Live Audio Demo

### Multi-Track DAW Arrangement, Multi-FX Buses & NovaSynth Studio *(Real Screenshot)*
![CrateLab Multi-Track DAW & NovaSynth Studio](docs/images/daw-sequencer-novasynth.png)

### Fusion-Style Node FX Graph *(Real Screenshot)*
![CrateLab Fusion Node FX Graph](docs/images/fusion-node-fx.png)

### Sample Library & Pack Browser *(Real Screenshot)*
![CrateLab Sample Library](docs/images/sample-library.png)

### 54-Second Beat Demo — User-Tweaked Les Fleurs
> **Track:** *“Les Fleurs” — Graduation flip* (`96 BPM` · `B♭ Major` · `20 Bars` · `Intro → Drop → Peak → Outro`)  
> **Pipeline:** Spotify capture (*Minnie Riperton – “Les Fleurs”*) → AI vocal isolation → `1.2599x` varispeed (`+4st`) with manually placed phrase slices → **Stadium Soul** Node FX → **Boom-Bap MPC** drums → **NovaSynth** (Moog sub 808, Angel Choir pad, Rhodes, FM bell, brass) → Hook A layer → master WAV bounce.
>
> **[Listen / Download the 54s MP3 demo](docs/demo/les_fleurs_user_tweaked_demo.mp3)**
>
> *Demo only: this track samples a commercial recording and is not covered by the MIT license. Do not redistribute commercially. See [docs/demo/README.md](docs/demo/README.md).*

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
- **Multi-Sample Clip Engine**: every sampler track has its own default sample asset and independent timeline clips (per-clip trim/offset, gain, fades, transpose, loop/reverse). Drag a sample from the browser onto a track header (assign) or clip lane (create clip); old projects load unchanged via the `legacy-main` asset. Verified live + bounce — see [docs/MULTISAMPLE.md](docs/MULTISAMPLE.md).

### 3. NovaSynth — Flagship Built-In Polyphonic Synthesizer
- **Dual Oscillators** + **7-Voice Stereo Unison** + **2-Op FM** + **Sub (-1 oct)** + **Air Noise**.
- **Analog Drive Resonant Filter** (`Lowpass`, `Bandpass`, `Highpass`, `Notch`) with dedicated **Filter ADSR** + **Amp ADSR**.
- **Interactive Filter XY Pad** (Cutoff × Resonance), **Multi-Destination LFO** (Filter, Pitch, Pan, Amp), **Portamento Glide**, **Stereo Chorus**, and **Octave Shimmer**.
- **12 Studio Presets**: *Moog Sub 808, Don Reese Sub, 303 Acid Squelch, Juno-106 Lush Pad, Angel Halo Pad, CS-80 Cinema Swell, Vintage Rhodes Mk1, Tape Wurlitzer, FM Glass Bell, Graduation Pluck, Stadium Saw Brass, Utopia Glide Lead*.
- **Octave-Navigable Scale-Highlighted Piano Roll** (see Arrangement/MIDI/Automation below), plus a playable audition keyboard.

### 4. Arrangement, MIDI & Automation (pro editing)
- **Zero-dependency Standard MIDI File I/O**: import format 0/1 `.mid` files (any PPQ, running status, overlapping notes) — GM percussion lands on the 6-lane drum grid, melodic tracks become NovaSynth tracks, and tempo/meter/markers/arrangement length are applied. Export the whole arrangement as a format-1 file with a conductor track (tempo, time signature, markers) plus sampler, drum and synth tracks.
- **Professional Piano Roll**: draw / erase / select tools, multi-note drag, right-edge resize, marquee + shift-click multi-select, copy / paste / duplicate / duplicate-to-next-bar, arrow-key nudge, velocity lane with drag painting, scale lock + highlighting, ghost notes from other synth tracks, quantize and musical humanize.
- **Drawn Automation Lanes**: per-track envelopes for Volume, Pan, Filter Cutoff (synth) and FX Send with add / move / delete points, linear / eased / hold segments, live continuous playback **and** sample-accurate offline rendering; LFO/pump controllers keep working for parameters without an envelope.
- **Structure**: markers and colored sections on the ruler, project time signature (4/4, 3/4, 5/4, 6/8, 7/8, 12/8…), metronome count-in, per-clip gain + fade in/out, and complete one-click arrangement templates (boom-bap, trap, lo-fi, 3/4 waltz, empty).
- **Tested core**: `npm test` runs 57 Node unit/render tests over SMF parsing/writing, MIDI mapping/round-trips, meter math, automation evaluation, templates, session persistence and the new arrangement UI components.

### 5. Fusion-Style Node FX Graph, Multi-FX Buses & Mod Controllers
- **18 Web Audio DSP Nodes**: Convolver Reverb (5 procedural IRs), BPM Ping-Pong Delay, Juno Chorus, Flanger, 4-Stage Phaser, SVF Filter, LFO Auto-Filter, 3-Band EQ, Vocal Mid-Side Matrix, Tape/Tube/Fuzz Saturation, SP-404 Vinyl & Bitcrush, Ring Mod, Tremolo/Auto-Pan, Punch Comp, BPM Sidechain Pump, Wet/Dry Merge, Gain/Pan, and inline Scope/FFT.
- **8 Reworked Parallel/Serial Studio FX Chains** + **Save / Delete Custom FX Chains**.
- **Multiple Independent FX Return Buses** (`+ FX Bus`): route any track to `Dry`, `FX 1`, `FX 2`, …, each with its own Node Graph.
- **LMMS-Style Mod Controllers**: BPM-synced Sidechain Pump, Sine, Triangle, Saw, and Gate Square LFOs automating any track's Volume, Pan, or Filter Cutoff.

### 6. Auto-Save, Session Manager & Standalone Popout Window
- **Automatic IndexedDB Auto-Save & Restore**: saves your full session *including captured/AI-isolated WAV audio recordings* automatically so work is never lost on Spotify restarts.
- **Named Sessions**: save, load, and switch between complete sessions with audio, or export/import `.cratelab.json` project files (`Ctrl+S`).
- **Standalone Popout Window (`Popout ↗`)**: open CrateLab full-screen in its own browser window at `http://127.0.0.1:47891/app`.
- **Master WAV Bounce**: offline multi-track WAV export with transparent brickwall limiting.

### 7. Mix Console, Mastering & Stem Delivery
- **Channel strips** for every track: input/output trim, 3-band EQ (low shelf, sweepable mid bell, high shelf), compressor with attack/release/makeup and a **parallel mix** knob, **sidechain key selection** (kick → bass pump; keys derive from the kick lane, 808 lane, sampler clips or synth notes), and post-fader sends to dedicated **reverb and delay returns**.
- **Master strip**: input trim, brickwall limiter with ceiling/release, **mono check**, **dim**, LUFS-I / true-peak readout, per-channel + master meters.
- **A/B mix snapshots** capture faders, pans, widths, mute/solo, all strips, master and returns.
- **Routing** beyond FX buses: dry/master or any FX return bus per track, plus two send returns with level/mute/size/damping/feedback.
- **Delivery**: master bounce, selected-beat-range bounce (with pre-roll so tails survive the cut), per-track stems, per-bus stems, 16/24-bit WAV, peak or LUFS normalization, fades, and a ZIP package when the Hub is offline (Hub-online renders land in the CrateLab renders folder). Tracks that share a nonlinear FX bus should be delivered as **bus stems** when an exact reconstruction of the master is required.
- **Live/offline parity**: live playback and every bounce build the same EQ3 → compressor/parallel → width/pan → FX bus → send-return → master chain; sidechain duck curves and ModControllers are shared code.
- **MP3 is intentionally not offered** — no zero-dependency encoder is bundled; delivery is WAV.


### 8. Bundled MCP Server & Agent Skill
- Self-contained background Hub (`systemd --user` service `cratelab-hub.service`) and stdio MCP server (`server/cratelab-mcp-server.mjs`) enabling AI agents to control Spotify playback, capture audio, isolate vocals, slice, design FX chains, program multi-track arrangements, analyze audio acoustics (`listen_and_analyze`), and bounce WAV masters.
- **Built-In Agent Skill & Pitfall Guide**: Includes [`.agents/skills/cratelab-producer/SKILL.md`](.agents/skills/cratelab-producer/SKILL.md) and MCP resource `cratelab://agent-guide` (plus `initialize.instructions`) covering `seekSeconds` capture discipline, AI vocal isolation, varispeed/BPM/key transposition math, `beatStart` schema rules, and mixing best practices.
- **Library-aware tools**: `list_sample_packs`, `search_samples`, `get_sample_info`, `load_sample` and `get_library_stats` let agents browse and load licensed samples, whole drum kits or individual drum lanes without capturing Spotify.

### 7. Sample Library & Asset Platform (126 Licensed Assets)
- **Browse & audition**: a dedicated **Library** tab with packs, categories, type/key/BPM/tag/favorites filters, instant search, sortable list/grid views and peaks-based waveform previews.
- **Load any way you like**: audition with the play button, **double-click** to load into the Sampler, drag onto the workspace, or drop onto one of six **drum-lane targets**. Loops are sliced on the bar grid at their native BPM.
- **6 drum kits × 6 lanes**: TR-808 Trap, TR-909 House, MPC60 Boom-Bap, Acoustic Room, Lo-Fi Tape and Stadium 808; plus **42 basses/keys/plucks/pads/brass one-shots**, **12 loops**, **18 FX** and **12 vocal chops**.
- **Legally clean & offline**: every built-in WAV is original CrateLab synthesis (`scripts/generate-library-audio.py`) with `license`/`source`/`author` metadata; audio is embedded at build time so no network or asset server is needed.
- **Local imports & pack manager**: import files, folders or pack JSON (companion files or embedded base64), tag them `user-import`, persist audio blobs + waveform peaks in IndexedDB, and manage/delete packs with storage-quota reporting. Imports are never redistributed.
- **Docs & tests**: see the [Sample Library guide](docs/LIBRARY.md) and the generated [license table](src/library/packs/LICENSES.md), with manifest examples in [`docs/manifests/`](docs/manifests). Run `npm test` for the manifest/WAV suite plus the headless-browser integration suite.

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
| `Space` / `F` (focused Library row) | Preview sample / toggle favorite |
| `Enter` (focused Library row) | Load sample into the Sampler |
| Double-click (Library row) | Load sample into the Sampler |

---

## Verification

```bash
npm test              # 30-check Node harness (generated WAVs, scheduling, migration, cache)
npm run build
npm run test:engine   # headless Chrome: real live transport + OfflineAudioContext bounce proof
```

The engine test generates two tones, assigns them to two sampler tracks, plays
them through the live transport (MediaRecorder capture) and bounces them
offline, asserting both render independently. See
[docs/MULTISAMPLE.md](docs/MULTISAMPLE.md).

---

## License
MIT
