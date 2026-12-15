#!/usr/bin/env node
/**
 * CrateLab MCP Server (Model Context Protocol — stdio JSON-RPC 2.0)
 *
 * Full-featured AI Beatmaker & Producer MCP Server for CrateLab inside Spotify Desktop:
 *  - Spotify Crate-Digging: search_spotify, play_spotify_track, control_spotify_playback, get_spotify_track_sections
 *  - AI Listening & DSP Ears: analyze_slices, listen_and_analyze (6-band spectrum, loudness, pitch, stereo width, mix notes + saved WAV path)
 *  - Sampling & Slicing: capture_spotify_audio, load_demo_sample, auto_slice, edit_slice, batch_edit_slices, trigger_slice, play_sequence
 *  - Full Multi-Track DAW: set_arrangement, set_drum_pattern, set_synth_pattern, bounce_beat_wav
 *  - Fusion Node FX & Live FX: apply_fx_preset, add_fx_node, update_fx_node, remove_fx_node, connect_fx_nodes, toggle_live_fx
 *  - MCP Resources & Prompts: cratelab://state, cratelab://fx-catalog, flip-spotify-track, live-fx-remix
 */

import readline from "node:readline";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HUB_URL = process.env.CRATELAB_HUB_URL || "http://127.0.0.1:47891";
const SERVER_INFO = { name: "cratelab-mcp", version: "2.1.0" };
const PROTOCOL_VERSION = "2024-11-05";
// Test/ops escape hatch: caps the per-command timeout so a wedged hub cannot
// hold an agent call for the full two-minute audio-render window.
const MAX_COMMAND_TIMEOUT_MS = Math.max(500, Number(process.env.CRATELAB_MCP_TIMEOUT_MS) || 120000);

let hubSpawnAttempted = false;

async function ensureHubRunning() {
  try {
    const res = await fetch(`${HUB_URL}/health`);
    if (res.ok) return true;
  } catch {}

  // Only ever attempt to spawn the hub once per MCP process. Previously every
  // single tool call tried to fork a detached daemon when the hub was down,
  // which could pile up duplicate capture servers racing for the port.
  if (hubSpawnAttempted) return false;
  hubSpawnAttempted = true;

  // Try launching sibling audio-capture-server.mjs (works both in dist/cratelab/server/ and src/)
  const candidates = [
    path.join(__dirname, "audio-capture-server.mjs"),
    path.resolve(__dirname, "../bridge/audio-capture-server.mjs"),
  ];
  for (const script of candidates) {
    try {
      const child = spawn(process.execPath, [script], {
        detached: true,
        stdio: "ignore",
      });
      child.unref();
      // Wait briefly for hub to bind
      for (let i = 0; i < 8; i++) {
        await new Promise((r) => setTimeout(r, 150));
        try {
          const check = await fetch(`${HUB_URL}/health`);
          if (check.ok) return true;
        } catch {}
      }
    } catch {}
  }
  return false;
}

const FX_CATALOG = {
  presets: [
    "stadium_soul",
    "midnight_haze",
    "ethereal_halo",
    "sp404_crate",
    "ghost_drill",
    "neon_tokyo",
    "acid_swirl",
    "dry",
  ],
  nodes: {
    reverb: { params: { space: "hall|plate|dark|shimmer|spring", decay: "0.3..8", predelay: "0..0.15", damping: "0..1", mix: "0..1" } },
    delay: { params: { division: "1/16|1/8|3/16|1/4|3/8|1/2", feedback: "0..0.88", tone: "600..14000", mix: "0..1" } },
    chorus: { params: { rate: "0.1..6", depth: "0.0005..0.012", mix: "0..1" } },
    flanger: { params: { rate: "0.05..4", depth: "0.0005..0.008", feedback: "0..0.85", mix: "0..1" } },
    phaser: { params: { rate: "0.05..5", baseFreq: "200..3000", depth: "50..2000", mix: "0..1" } },
    filter: { params: { mode: "lowpass|highpass|bandpass|notch", freq: "60..18000", q: "0.2..16" } },
    autofilter: { params: { mode: "lowpass|bandpass|highpass", rate: "0.05..8", baseFreq: "120..6000", depth: "50..4000", q: "0.5..12" } },
    eq3: { params: { low: "-18..18", mid: "-18..18", high: "-18..18" } },
    midside: { params: { midGain: "0..2 (center vocals)", sideGain: "0..2 (stereo width)", vocalFocus: "40..800 (HP Hz)" } },
    saturation: { params: { mode: "tape|tube|fuzz|clip", drive: "0.05..1", tone: "1000..18000", mix: "0..1" } },
    lofi: { params: { bits: "3..16", tone: "800..12000", crackle: "0..0.5", wow: "0..0.008" } },
    ringmod: { params: { freq: "20..1600", mix: "0..1" } },
    tremolo: { params: { rate: "0.2..16", depth: "0..1", stereo: "boolean (true=AutoPan)" } },
    compressor: { params: { threshold: "-50..0", ratio: "1..20", attack: "0.001..0.1", release: "0.02..0.6", makeup: "0.5..2.5" } },
    sidechain: { params: { division: "1/4|1/2|1/8", depth: "0..0.95" } },
    gain: { params: { gain: "0..2", pan: "-1..1" } },
    mixer: { params: { balance: "0..1 (A vs B)", gain: "0..1.5" }, inputs: 2 },
    meter: { params: { mode: "wave|fft" } },
  },
};

const SYNTH_VOICE_IDS = [
  "moog808",
  "donSub",
  "acidBass",
  "junoPad",
  "angelChoir",
  "bladeRunner",
  "rhodes",
  "lofiKeys",
  "crystalBell",
  "pluck",
  "brass",
  "travisLead",
];

const TOOLS = [
  // --- Studio & Spotify Crate-Digging ---
  {
    name: "get_studio_state",
    description:
      "Get the full live state of CrateLab inside Spotify: current track, BPM, key, all slices, active Fusion FX node graph, and DAW arrangement status.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "search_spotify",
    description:
      "Search Spotify tracks directly inside Spotify Desktop for crate-digging (e.g. 'Minnie Riperton', 'Julee Cruise', 'Japanese city pop'). Returns URIs, artists, albums, and durations.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "Search query (song, artist, genre, mood)" },
        limit: { type: "integer", minimum: 1, maximum: 20, description: "Max tracks (default 8)" },
      },
    },
  },
  {
    name: "play_spotify_track",
    description:
      "Play a Spotify track URI directly in Spotify Desktop and optionally seek to a starting timestamp (seconds).",
    inputSchema: {
      type: "object",
      required: ["uri"],
      properties: {
        uri: { type: "string", description: "Spotify track URI (e.g. spotify:track:...)" },
        seekSeconds: { type: "number", description: "Optional timestamp in seconds to jump to" },
      },
    },
  },
  {
    name: "control_spotify_playback",
    description: "Control Spotify Desktop playback: play, pause, toggle, next, previous, seek, or volume.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["play", "pause", "toggle", "next", "previous", "seek", "volume"] },
        seekSeconds: { type: "number", description: "Used when action='seek'" },
        volume: { type: "number", minimum: 0, maximum: 1, description: "Used when action='volume'" },
      },
    },
  },
  {
    name: "get_spotify_track_sections",
    description:
      "Fetch Spotify's musical analysis map for a track (BPM, Key, Mode, and every Section's startSec, durationSec, loudnessDb, tempo) so you can intelligently choose the best vocal/melodic passage to capture.",
    inputSchema: {
      type: "object",
      properties: {
        uri: { type: "string", description: "Optional Spotify track URI (defaults to currently playing track)" },
      },
    },
  },
  {
    name: "sync_spotify_track",
    description: "Sync CrateLab with the currently playing Spotify track's title, artist, BPM, and musical key.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "capture_spotify_audio",
    description:
      "Capture live lossless audio directly from Spotify playback for N seconds (optionally seeking first), load the waveform into CrateLab, and auto-slice it by BPM.",
    inputSchema: {
      type: "object",
      properties: {
        durationSeconds: { type: "number", description: "Seconds to record (1 to 30, default 8)" },
        seekSeconds: { type: "number", description: "Optional timestamp in seconds to seek Spotify to before recording" },
      },
    },
  },
  {
    name: "load_demo_sample",
    description: "Load the built-in lush Fm9 soul/vocal demo loop into CrateLab and auto-slice it.",
    inputSchema: {
      type: "object",
      properties: {
        bpm: { type: "number", description: "Optional BPM (default 94)" },
      },
    },
  },

  // --- AI Listening & Acoustic Analysis ("AI Ears") ---
  {
    name: "analyze_slices",
    description:
      "Inspect every slice acoustically: returns RMS loudness, silence flag, spectral brightness (Hz), estimated musical pitch/note (e.g. F4, Ab4), and character ('bright / vocal-air', 'dark / bass-heavy', 'warm / melodic', 'silent') so you can pick the best melodic chops to sequence.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "listen_and_analyze",
    description:
      "Render and LISTEN to what you are making! Computes a full DSP acoustic report (Peak/RMS dBFS, clipping check, crest factor, stereo width %, 6-band spectral energy balance from Sub to Air, spectral centroid, tonal summary, actionable mix notes) AND saves a real .wav file to /tmp/cratelab-renders/ (wavPath) so multimodal agents can directly inspect/listen to the audio.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          enum: ["arrangement", "sample", "slice"],
          description: "What to listen to: 'arrangement' (full beat: chops + FX + drums + synth), 'sample' (full sample through FX), or 'slice' (single chop through FX). Default 'arrangement'.",
        },
        sliceIndex: { type: "integer", minimum: 0, description: "Used when target='slice'" },
        saveWav: { type: "boolean", description: "Save rendered WAV file to /tmp/cratelab-renders/ (default true)" },
      },
    },
  },

  // --- Slicing & Sampler Performance ---
  {
    name: "auto_slice",
    description: "Auto-slice the loaded audio buffer using transient detection, musical BPM grid, or equal divisions.",
    inputSchema: {
      type: "object",
      required: ["mode"],
      properties: {
        mode: { type: "string", enum: ["transients", "bpm", "equal"] },
        sensitivity: { type: "number", description: "For transients: 0.15 to 0.95" },
        beatsPerSlice: { type: "number", description: "For bpm: 0.5, 1, 2, or 4" },
        count: { type: "number", description: "For equal: 4, 8, 16, or 32" },
        bpm: { type: "number" },
      },
    },
  },
  {
    name: "edit_slice",
    description: "Edit a specific chop by its 0-based sliceIndex (pitch, reverse, trim start/end, ADSR, gain, pan, choke group).",
    inputSchema: {
      type: "object",
      required: ["sliceIndex"],
      properties: {
        sliceIndex: { type: "integer", minimum: 0 },
        name: { type: "string" },
        start: { type: "number" },
        end: { type: "number" },
        pitchSemitones: { type: "number", minimum: -24, maximum: 24 },
        detuneCents: { type: "number", minimum: -100, maximum: 100 },
        reverse: { type: "boolean" },
        gain: { type: "number", minimum: 0, maximum: 2 },
        pan: { type: "number", minimum: -1, maximum: 1 },
        attack: { type: "number" },
        decay: { type: "number" },
        sustain: { type: "number" },
        release: { type: "number" },
        triggerMode: { type: "string", enum: ["oneshot", "gate", "loop"] },
        chokeGroup: { type: "integer", minimum: 0, maximum: 4 },
      },
    },
  },
  {
    name: "batch_edit_slices",
    description: "Apply pitch shift, reverse, choke group, or ADSR across ALL slices at once (e.g. +2st Graduation or -2st Don Toliver).",
    inputSchema: {
      type: "object",
      properties: {
        pitchSemitones: { type: "number", minimum: -24, maximum: 24 },
        reverse: { type: "boolean" },
        gain: { type: "number" },
        triggerMode: { type: "string", enum: ["oneshot", "gate", "loop"] },
        chokeGroup: { type: "integer", minimum: 0, maximum: 4 },
      },
    },
  },
  {
    name: "set_playback_speed",
    description: "Speed up or slow down the recorded sample & all slices globally (0.5x half-time to 1.5x sped-up/chipmunk, default 1.0x).",
    inputSchema: {
      type: "object",
      required: ["speed"],
      properties: {
        speed: { type: "number", minimum: 0.5, maximum: 1.5 },
      },
    },
  },
  {
    name: "trigger_slice",
    description: "Audition a single chop immediately through the Fusion FX graph.",
    inputSchema: {
      type: "object",
      required: ["sliceIndex"],
      properties: {
        sliceIndex: { type: "integer", minimum: 0 },
        chromaticOffset: { type: "integer" },
        velocity: { type: "number", minimum: 0.1, maximum: 1 },
      },
    },
  },
  {
    name: "play_sequence",
    description: "Quickly audition a live chop sequence (steps with sliceIndex & beatOffset) without overwriting the DAW arrangement.",
    inputSchema: {
      type: "object",
      required: ["steps"],
      properties: {
        steps: {
          type: "array",
          items: {
            type: "object",
            required: ["sliceIndex", "beatOffset"],
            properties: {
              sliceIndex: { type: "integer", minimum: 0 },
              beatOffset: { type: "number", minimum: 0 },
              chromaticOffset: { type: "integer" },
              velocity: { type: "number", minimum: 0.1, maximum: 1 },
            },
          },
        },
        bpm: { type: "number" },
        lengthBeats: { type: "number" },
        loop: { type: "boolean" },
      },
    },
  },
  {
    name: "stop_audio",
    description: "Stop all playing slices, sequences, preview playback, and optionally backing drums.",
    inputSchema: {
      type: "object",
      properties: {
        stopDrums: { type: "boolean" },
      },
    },
  },

  // --- Full Unlimited Multi-Track DAW Arrangement ---
  {
    name: "add_daw_track",
    description:
      "Add a new track to the multi-track DAW (unlimited Sampler, Drums, or Synth tracks). Returns trackId.",
    inputSchema: {
      type: "object",
      required: ["type"],
      properties: {
        type: { type: "string", enum: ["sampler", "drums", "synth"] },
        name: { type: "string" },
        volume: { type: "number", minimum: 0, maximum: 1.5 },
        pan: { type: "number", minimum: -1, maximum: 1 },
        stereoWidth: { type: "number", minimum: 0, maximum: 2, description: "0 = mono, 1 = natural, 2 = ultra-wide" },
        fxBusId: { type: "string", description: "FX bus id (e.g. 'fx-1') or 'dry'" },
        sendToFx: { type: "boolean", description: "Route this track through the Fusion Node FX graph" },
        synthVoice: { type: "string", enum: SYNTH_VOICE_IDS },
        preset: { type: "string", enum: ["graduation", "dontoliver", "boombap", "empty"] },
      },
    },
  },
  {
    name: "update_daw_track",
    description:
      "Update any track in the multi-track DAW by trackId (volume, pan, stereoWidth, fxBusId, muted, solo, sendToFx, synthVoice, synthPatch, synthSteps, drum preset, mutedBars, or sampler chop events).",
    inputSchema: {
      type: "object",
      required: ["trackId"],
      properties: {
        trackId: { type: "string" },
        name: { type: "string" },
        volume: { type: "number", minimum: 0, maximum: 1.5 },
        pan: { type: "number", minimum: -1, maximum: 1 },
        stereoWidth: { type: "number", minimum: 0, maximum: 2 },
        fxBusId: { type: "string", description: "FX bus id (e.g. 'fx-1') or 'dry'" },
        muted: { type: "boolean" },
        solo: { type: "boolean" },
        sendToFx: { type: "boolean" },
        mutedBars: {
          type: "array",
          items: { type: "integer", minimum: 0 },
          description: "0-based bar indices to mute for arrangement dynamics (Intro/Drop/Outro)",
        },
        synthVoice: { type: "string", enum: SYNTH_VOICE_IDS },
        synthPatch: { type: "object", description: "Partial NovaSynth patch merged onto the current patch" },
        preset: { type: "string", enum: ["graduation", "dontoliver", "boombap", "empty"] },
        events: { type: "array", items: { type: "object" } },
        synthSteps: { type: "array", items: { type: "object" } },
      },
    },
  },
  {
    name: "remove_daw_track",
    description: "Remove a track from the multi-track DAW by trackId.",
    inputSchema: {
      type: "object",
      required: ["trackId"],
      properties: {
        trackId: { type: "string" },
      },
    },
  },
  {
    name: "set_arrangement",
    description:
      "Program a Sampler track's chop timeline (defaults to first Sampler track or specified trackId), set bar length (1-32 bars) / BPM / quantize / swing / loop region / playhead, and start or stop full multi-track arrangement playback.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        bars: {
          type: "integer",
          minimum: 1,
          maximum: 32,
          description: "Arrangement length in bars (UI supports 1-32, e.g. 16 or 20 for full songs)",
        },
        bpm: { type: "number", minimum: 40, maximum: 240 },
        quantize: { type: "string", enum: ["off", "1/16", "1/8", "1/4"] },
        swing: { type: "number", minimum: 0, maximum: 0.65, description: "MPC swing amount (0-0.65)" },
        loopRegion: {
          type: "object",
          description: "Loop brace. startBeat/endBeat are absolute beats (bar 1 beat 0 = 0).",
          properties: {
            enabled: { type: "boolean" },
            startBeat: { type: "number", minimum: 0 },
            endBeat: { type: "number", minimum: 0 },
          },
        },
        seekBeat: { type: "number", minimum: 0, description: "Move the playhead to this absolute beat" },
        play: { type: "boolean", description: "Start (true) or stop (false) full DAW beat playback" },
        events: {
          type: "array",
          items: {
            type: "object",
            required: ["sliceIndex", "beatStart"],
            properties: {
              sliceIndex: { type: "integer", minimum: 0 },
              beatStart: { type: "number", minimum: 0 },
              durationBeats: { type: "number" },
              chromaticOffset: { type: "integer" },
              velocity: { type: "number", minimum: 0.1, maximum: 1 },
            },
          },
        },
      },
    },
  },
  {
    name: "set_drum_pattern",
    description:
      "Program a Drum track (defaults to first Drum track or specified trackId) with a preset or custom grids across 6 lanes (16-step default, multi-bar up to 512 steps).",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        preset: { type: "string", enum: ["graduation", "dontoliver", "boombap", "empty"] },
        grid: { type: "object", description: "Lane id -> boolean/number step array (kick, sub808, snare, hatClosed, hatOpen, perc)" },
        mutedLanes: { type: "array", items: { type: "string" } },
        mutedBars: { type: "array", items: { type: "integer", minimum: 0 } },
        volume: { type: "number", minimum: 0, maximum: 1.5 },
      },
    },
  },
  {
    name: "set_synth_pattern",
    description:
      "Program a Synth track (moog808, donSub, acidBass, junoPad, angelChoir, bladeRunner, rhodes, lofiKeys, crystalBell, pluck, brass, travisLead) with 16th-note MIDI steps across multiple bars (step 0..63+).",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        voice: { type: "string", enum: SYNTH_VOICE_IDS },
        steps: {
          type: "array",
          items: {
            type: "object",
            required: ["step", "midi"],
            properties: {
              step: {
                type: "integer",
                minimum: 0,
                maximum: 255,
                description: "Absolute 16th-note step (16 per bar: bar 2 starts at 16, bar 3 at 32, ...)",
              },
              midi: { type: "integer", minimum: 12, maximum: 108 },
              velocity: { type: "number", minimum: 0.1, maximum: 1 },
              lengthSteps: { type: "integer", minimum: 1, maximum: 64 },
            },
          },
        },
        synthPatch: { type: "object", description: "Partial NovaSynth patch merged onto the current patch" },
        muted: { type: "boolean" },
        mutedBars: { type: "array", items: { type: "integer", minimum: 0 } },
        volume: { type: "number", minimum: 0, maximum: 1.5 },
      },
    },
  },
  {
    name: "set_groove",
    description: "Quickly toggle the simple top-strip backing groove (off, metronome, graduation, dontoliver, boombap).",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", enum: ["off", "metronome", "graduation", "dontoliver", "boombap"] },
        bpm: { type: "number", minimum: 40, maximum: 240 },
        volume: { type: "number", minimum: 0, maximum: 1 },
      },
    },
  },
  {
    name: "bounce_beat_wav",
    description:
      "Render the ENTIRE multi-track DAW arrangement (Chops through Fusion FX + 6-lane Drums + Bass/Synth) offline to a 16-bit WAV file, save it to disk, and optionally trigger browser download.",
    inputSchema: {
      type: "object",
      properties: {
        filename: { type: "string" },
        download: { type: "boolean", description: "Default true" },
      },
    },
  },
  {
    name: "export_slice_wav",
    description: "Render a single slice offline through the Fusion FX graph and save/download as WAV.",
    inputSchema: {
      type: "object",
      required: ["sliceIndex"],
      properties: {
        sliceIndex: { type: "integer", minimum: 0 },
        download: { type: "boolean" },
      },
    },
  },

  // --- Fusion Node FX & Real-Time Live FX ---
  {
    name: "isolate_stems",
    description:
      "Run frontier GPU AI stem separation (BS-RoFormer 12.97 dB SDR on RTX 4060) on the currently loaded sample to cleanly isolate pure Vocals (removing all original drums/instruments) or Instrumental.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["vocals", "instrumental"], description: "Default 'vocals'" },
      },
    },
  },
  {
    name: "load_drum_kit",
    description:
      "Load a real studio WAV drum kit (trap-808, graduation-stadium, boombap-mpc) or switch back to 'synth' drums.",
    inputSchema: {
      type: "object",
      required: ["kitName"],
      properties: {
        kitName: { type: "string", enum: ["trap-808", "graduation-stadium", "boombap-mpc", "synth"] },
      },
    },
  },
  {
    name: "toggle_live_fx",
    description:
      "Enable or disable feedback-free Real-Time Live FX on the unrecorded Spotify song currently playing (routes Spotify's native playback through the isolated PipeWire null-sink into your Fusion Node FX graph).",
    inputSchema: {
      type: "object",
      required: ["enabled"],
      properties: {
        enabled: { type: "boolean" },
        gain: { type: "number", minimum: 0, maximum: 1.4 },
      },
    },
  },
  {
    name: "apply_fx_preset",
    description:
      "Load a 1-click Fusion Node FX preset: stadium_soul (Graduation), midnight_haze (Mike Dean / Don Toliver), ethereal_halo (vocal shimmer), sp404_crate (dusty crate), ghost_drill (UK drill), neon_tokyo (city pop), acid_swirl, or dry.",
    inputSchema: {
      type: "object",
      required: ["presetId"],
      properties: {
        presetId: {
          type: "string",
          enum: FX_CATALOG.presets,
        },
      },
    },
  },
  {
    name: "add_fx_node",
    description:
      "Add any Fusion FX node (reverb, delay, chorus, flanger, phaser, filter, autofilter, eq3, midside, saturation, lofi, ringmod, tremolo, compressor, sidechain, gain, mixer, meter). Auto-positions and splices inline before Master Out by default.",
    inputSchema: {
      type: "object",
      required: ["type"],
      properties: {
        type: { type: "string", enum: Object.keys(FX_CATALOG.nodes) },
        label: { type: "string" },
        params: { type: "object" },
        insertBeforeNodeId: { type: "string" },
        autoWire: { type: "boolean" },
      },
    },
  },
  {
    name: "update_fx_node",
    description: "Update live parameters or toggle bypass on an existing Fusion FX node by nodeId.",
    inputSchema: {
      type: "object",
      required: ["nodeId"],
      properties: {
        nodeId: { type: "string" },
        bypassed: { type: "boolean" },
        params: { type: "object" },
      },
    },
  },
  {
    name: "remove_fx_node",
    description: "Delete a Fusion FX node and heal the cable between its neighbors.",
    inputSchema: {
      type: "object",
      required: ["nodeId"],
      properties: {
        nodeId: { type: "string" },
        reconnectNeighbors: { type: "boolean" },
      },
    },
  },
  {
    name: "select_fx_bus",
    description:
      "Select which FX Return Bus the Fusion Node Editor is editing. Use this to make the visible node graph match the bus a track is routed to.",
    inputSchema: {
      type: "object",
      required: ["busId"],
      properties: { busId: { type: "string" } },
    },
  },
  {
    name: "update_fx_bus",
    description: "Rename, mute, unmute, recolor, or set the return volume of an FX bus.",
    inputSchema: {
      type: "object",
      required: ["busId"],
      properties: {
        busId: { type: "string" },
        name: { type: "string" },
        volume: { type: "number", minimum: 0, maximum: 1.4 },
        muted: { type: "boolean" },
        color: { type: "string" },
      },
    },
  },
  {
    name: "add_fx_bus",
    description: "Add a new FX Return Bus (optionally initialized from a preset graph) and select it in the Node Editor.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        presetId: { type: "string", enum: FX_CATALOG.presets },
        volume: { type: "number", minimum: 0, maximum: 1.4 },
      },
    },
  },
  {
    name: "remove_fx_bus",
    description: "Remove an FX Return Bus. Tracks should be re-routed before or after removal.",
    inputSchema: {
      type: "object",
      required: ["busId"],
      properties: { busId: { type: "string" } },
    },
  },
  {
    name: "add_mod_controller",
    description:
      "Add an LMMS-style modulation controller (LFO, sidechain pump, or custom curve) targeting a track's volume, pan, or synth filter cutoff.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        enabled: { type: "boolean" },
        wave: { type: "string", enum: ["pump", "sine", "triangle", "saw", "square", "custom"] },
        curve: {
          type: "array",
          items: { type: "number", minimum: 0, maximum: 1 },
          description: "Custom 0..1 cycle points (2-64). Setting this forces wave=custom.",
        },
        rateBeats: { type: "number", minimum: 0.25, description: "Cycle length in beats (1 = 1/4, 4 = 1 bar)." },
        depth: { type: "number", minimum: 0, maximum: 1 },
        targetTrackId: { type: "string" },
        targetParam: { type: "string", enum: ["volume", "pan", "filterCutoff"] },
      },
    },
  },
  {
    name: "update_mod_controller",
    description: "Update an existing MOD controller: wave, custom curve, rate, depth, target track/param, or enable state.",
    inputSchema: {
      type: "object",
      required: ["controllerId"],
      properties: {
        controllerId: { type: "string" },
        name: { type: "string" },
        enabled: { type: "boolean" },
        wave: { type: "string", enum: ["pump", "sine", "triangle", "saw", "square", "custom"] },
        curve: { type: "array", items: { type: "number", minimum: 0, maximum: 1 } },
        rateBeats: { type: "number", minimum: 0.25 },
        depth: { type: "number", minimum: 0, maximum: 1 },
        targetTrackId: { type: "string" },
        targetParam: { type: "string", enum: ["volume", "pan", "filterCutoff"] },
      },
    },
  },
  {
    name: "remove_mod_controller",
    description: "Remove a MOD controller by id.",
    inputSchema: {
      type: "object",
      required: ["controllerId"],
      properties: { controllerId: { type: "string" } },
    },
  },
  {
    name: "connect_fx_nodes",
    description: "Connect an output of one Fusion FX node to an input port (0 or 1 for Wet/Dry Merge) of another node.",
    inputSchema: {
      type: "object",
      required: ["fromNodeId", "toNodeId"],
      properties: {
        fromNodeId: { type: "string" },
        toNodeId: { type: "string" },
        toPort: { type: "integer", enum: [0, 1] },
      },
    },
  },
  {
    name: "set_tab",
    description: "Switch CrateLab's visible UI tab (sampler, sequencer, fusion, or split).",
    inputSchema: {
      type: "object",
      required: ["tab"],
      properties: {
        tab: { type: "string", enum: ["sampler", "sequencer", "fusion", "split"] },
      },
    },
  },
  // --- Library & Sample Catalog ---
  {
    name: "get_capabilities",
    description:
      "Return this build's feature flags (library browser, multi-sample clips, MIDI, automation lanes, markers, mixer strips, stems, templates) plus the built-in catalog summary. Call this before planning: unavailable features return code=FEATURE_UNAVAILABLE instead of mutating state.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_runtime_stats",
    description:
      "Runtime census for QA: AudioContext state/sample rate/latency, active voices, FX-bus graph node counts, master graph nodes, heap usage (Chromium), plus arrangement step/note counts. Call after stop_audio to verify voices and graph nodes return to baseline.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_project_summary",
    description:
      "Compact project overview: BPM, bars, audio duration, slice count, tracks (type/volume/mute/solo/bus/note counts), FX buses, controller and marker counts, drum kit.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "validate_project",
    description:
      "Run structural QA on the current project and return { ok, errors, warnings, stats }: stale slice indices, events past the song end, dangling FX buses, invalid loop regions, empty tracks, bad MIDI notes and controller targets.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_sample_packs",
    description:
      "List built-in sample packs with licence metadata and asset counts (CrateLab Originals procedural loop, installed drum kits). The full IndexedDB sample browser is not merged in this build; get_capabilities reports that flag.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "search_samples",
    description:
      "Search the built-in sample catalogue by name, tag or type (kick, snare, hat, perc, 808, loop, drumkit, ...). Returns asset ids usable with load_sample/get_sample_info.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Name/tag/type text (empty returns the catalogue)" },
        type: { type: "string", description: "Filter by asset type" },
        packId: { type: "string", description: "Filter by pack id (e.g. cratelab-drums)" },
        license: { type: "string", description: "Filter by licence string" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Max results (default 25)" },
      },
    },
  },
  {
    name: "get_sample_info",
    description:
      "Get full metadata for a catalog asset id: name, type, tags, licence, source, BPM/key, kit/lane, and load hint.",
    inputSchema: {
      type: "object",
      required: ["assetId"],
      properties: {
        assetId: { type: "string", description: "e.g. demo-fm9-loop, kit:trap-808, kit:trap-808:kick" },
      },
    },
  },
  {
    name: "load_sample",
    description:
      "Load a built-in sample: the procedural Fm9 demo loop (assetId 'demo-fm9-loop', optional bpm) or an installed drum kit (e.g. 'kit:trap-808'). Other catalog entries return FEATURE_UNAVAILABLE until the library workstream lands. Does not change the arrangement.",
    inputSchema: {
      type: "object",
      required: ["assetId"],
      properties: {
        assetId: { type: "string" },
        bpm: { type: "number", minimum: 40, maximum: 240, description: "Only for generated loops (default 94)" },
      },
    },
  },

  // --- Multi-sample clips (capability-gated) ---
  {
    name: "assign_sample_to_track",
    description:
      "Assign a catalog sample to a sampler track. Requires the multi-sample engine; in this build it validates the track/asset then returns code=FEATURE_UNAVAILABLE without changing state. Use load_sample/load_demo_sample + set_arrangement instead.",
    inputSchema: {
      type: "object",
      required: ["trackId", "assetId"],
      properties: {
        trackId: { type: "string" },
        assetId: { type: "string" },
      },
    },
  },
  {
    name: "add_sample_clip",
    description:
      "Add a timeline clip referencing a sample asset. Requires the multi-sample clip engine; returns code=FEATURE_UNAVAILABLE in this build. Use set_arrangement/update_daw_track events for the global sampler buffer.",
    inputSchema: {
      type: "object",
      required: ["trackId", "assetId"],
      properties: {
        trackId: { type: "string" },
        assetId: { type: "string" },
        beatStart: { type: "number", minimum: 0 },
        durationBeats: { type: "number", minimum: 0 },
        offsetSec: { type: "number", minimum: 0 },
        gain: { type: "number", minimum: 0, maximum: 2 },
        fadeIn: { type: "number", minimum: 0 },
        fadeOut: { type: "number", minimum: 0 },
      },
    },
  },

  // --- MIDI import / export ---
  {
    name: "export_midi",
    description:
      "Export the arrangement as a Standard MIDI File (format 1, PPQ 480): sampler events (rhythm + chromatic offset), synth steps as notes, drum grids as GM percussion on channel 10. Returns base64 bytes plus filename; set download:true to also save via the browser.",
    inputSchema: {
      type: "object",
      properties: {
        filename: { type: "string", description: "Optional .mid filename" },
        ppq: { type: "integer", minimum: 24, maximum: 9600, description: "Ticks per quarter note (default 480)" },
        download: { type: "boolean", description: "Trigger a browser download (default false)" },
      },
    },
  },
  {
    name: "import_midi",
    description:
      "Import a Standard MIDI File from base64 or a byte array into one synth track (the densest melodic track) or one drum track (all channel-10 percussion is aggregated). Applies the file tempo unless applyTempo:false and extends the arrangement to fit. Sampler-track/multi-track piano-roll import requires the arrangement workstream and returns FEATURE_UNAVAILABLE.",
    inputSchema: {
      type: "object",
      properties: {
        base64: { type: "string", description: "Base64 SMF bytes (data: URI prefix allowed)" },
        data: { type: "array", items: { type: "integer", minimum: 0, maximum: 255 }, description: "Alternative raw byte array" },
        trackId: { type: "string", description: "Target track id (defaults to first track of the chosen type)" },
        target: { type: "string", enum: ["auto", "synth", "drums", "sampler"], description: "Default auto (melodic -> synth, channel 10 -> drums)" },
        applyTempo: { type: "boolean", description: "Apply the file tempo to the project (default true)" },
      },
    },
  },

  // --- Automation & markers ---
  {
    name: "set_automation",
    description:
      "Create or update MOD-controller automation on a track (param: volume | pan | filterCutoff). Supports wave pump/sine/triangle/saw/square or a custom 2-64 point curve. Drawn automation lanes (points[]) are not merged and return FEATURE_UNAVAILABLE.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        controllerId: { type: "string", description: "Update this controller instead of matching track+param" },
        param: { type: "string", enum: ["volume", "pan", "filterCutoff"] },
        wave: { type: "string", enum: ["pump", "sine", "triangle", "saw", "square", "custom"] },
        curve: { type: "array", items: { type: "number", minimum: 0, maximum: 1 }, description: "Custom 0..1 cycle points (forces wave=custom)" },
        rateBeats: { type: "number", minimum: 0.25, description: "Cycle length in beats (4 = one bar)" },
        depth: { type: "number", minimum: 0, maximum: 1 },
        enabled: { type: "boolean" },
        name: { type: "string" },
        points: { type: "array", items: { type: "object" }, description: "Drawn lane points — unsupported in this build" },
      },
    },
  },
  {
    name: "get_automation",
    description: "List MOD-controller automation (track, param, wave, rate, depth, curve) and report whether drawn automation lanes are available.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "add_marker",
    description: "Add a named arrangement marker at an absolute beat (bar 1 beat 0 = 0). Markers are saved in the session and project JSON.",
    inputSchema: {
      type: "object",
      required: ["name", "beat"],
      properties: {
        name: { type: "string" },
        beat: { type: "number", minimum: 0 },
        color: { type: "string" },
      },
    },
  },
  {
    name: "list_markers",
    description: "List arrangement markers sorted by beat, plus the arrangement length in beats.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "remove_marker",
    description: "Remove an arrangement marker by markerId.",
    inputSchema: {
      type: "object",
      required: ["markerId"],
      properties: { markerId: { type: "string" } },
    },
  },

  // --- Mixer / stems ---
  {
    name: "set_channel_strip",
    description:
      "Set channel-strip values on a track: name, volume, pan, stereoWidth/width, muted, solo, sendToFx, fxBusId. EQ3/compressor/sends are not merged; those keys are reported in `unsupported` and never silently applied.",
    inputSchema: {
      type: "object",
      required: ["trackId"],
      properties: {
        trackId: { type: "string" },
        name: { type: "string" },
        volume: { type: "number", minimum: 0, maximum: 1.5 },
        pan: { type: "number", minimum: -1, maximum: 1 },
        stereoWidth: { type: "number", minimum: 0, maximum: 2 },
        width: { type: "number", minimum: 0, maximum: 2, description: "Alias for stereoWidth" },
        muted: { type: "boolean" },
        solo: { type: "boolean" },
        sendToFx: { type: "boolean" },
        fxBusId: { type: "string", description: "'dry' or an existing bus id" },
        eq3: { type: "object", description: "Unsupported in this build (reported, not applied)" },
        compressor: { type: "object", description: "Unsupported in this build (reported, not applied)" },
      },
    },
  },
  {
    name: "get_mix_report",
    description:
      "Return per-track mix state (effective gain dB, pan, width, mute/solo audibility, FX bus) and the master chain spec. Metring is state-based: LUFS/true peak require a bounce.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "export_stems",
    description:
      "Export per-track/bus stems. Requires the mixer workstream; this build returns code=FEATURE_UNAVAILABLE. Use bounce_beat_wav for the master, or mute/solo tracks and bounce separately.",
    inputSchema: {
      type: "object",
      properties: {
        trackIds: { type: "array", items: { type: "string" } },
        format: { type: "string", enum: ["wav"] },
        normalize: { type: "boolean" },
      },
    },
  },

  // --- Templates ---
  {
    name: "list_templates",
    description: "List built-in arrangement templates (empty, boom-bap, graduation, drill, synth beat) with BPM, bars, swing and track summaries.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "apply_template",
    description:
      "Replace the arrangement with a template (tracks, patterns, BPM, swing, FX preset) while keeping the loaded audio. Undo restores the previous arrangement.",
    inputSchema: {
      type: "object",
      required: ["templateId"],
      properties: {
        templateId: { type: "string" },
        bpm: { type: "number", minimum: 40, maximum: 240 },
        bars: { type: "integer", minimum: 1, maximum: 32 },
        keepAutomation: { type: "boolean", description: "Keep MOD controllers that targeted the previous tracks (default false)" },
        keepMarkers: { type: "boolean", description: "Keep arrangement markers (default false)" },
      },
    },
  },
];

const PROMPTS = [
  {
    name: "flip-spotify-track",
    description:
      "End-to-end AI producer workflow: crate-dig a track on Spotify, inspect sections, capture the best melodic hook, analyze slices acoustically, build a custom Fusion FX chain + drums + bass, listen & refine the mix, and play the finished beat.",
    arguments: [
      { name: "query", description: "Artist, song, or vibe to search on Spotify", required: true },
      { name: "style", description: "Target beat style (e.g. Graduation, Don Toliver, Lo-Fi Boom-Bap)", required: false },
    ],
  },
  {
    name: "live-fx-remix",
    description:
      "Search and play a Spotify track, enable feedback-free Live FX, and sculpt a custom Fusion Node FX chain in real time.",
    arguments: [
      { name: "query", description: "Track to search and remix live", required: true },
      { name: "vibe", description: "FX vibe (e.g. slowed dark reverb, vocal shimmer, dusty vinyl)", required: false },
    ],
  },
];

async function callHubCommand(action, args = {}, timeoutMs = 20000) {
  await ensureHubRunning();
  // The Hub can route a command to one UI surface. Accept the routing hint as a
  // top-level control field instead of forwarding it into the feature handler.
  const target =
    args && (args.target === "spotify" || args.target === "web" || args.target === "all")
      ? args.target
      : undefined;
  const forwardedArgs = { ...(args || {}) };
  delete forwardedArgs.target;

  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort(), Math.max(2500, timeoutMs + 1500));
  try {
    const res = await fetch(`${HUB_URL}/agent/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, args: forwardedArgs, timeoutMs, ...(target ? { target } : {}) }),
      signal: controller.signal,
    });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      // Preserve structured details (code/feature/hint/details) so MCP clients can
      // distinguish FEATURE_UNAVAILABLE from a genuine command failure.
      if (data && typeof data === "object") {
        return { ...data, ok: false, error: data.error || `Hub returned HTTP ${res.status}` };
      }
      return { ok: false, error: `Hub returned HTTP ${res.status}` };
    }
    return data;
  } catch (err) {
    if (err?.name === "AbortError") {
      return {
        ok: false,
        code: "TIMEOUT",
        error: `Command '${action}' timed out after ${timeoutMs}ms (Hub did not respond).`,
      };
    }
    return {
      ok: false,
      error: `Cannot reach CrateLab Hub at ${HUB_URL}. Open CrateLab in Spotify Desktop and ensure cratelab-hub.service is running. Details: ${err.message}`,
    };
  } finally {
    clearTimeout(abortTimer);
  }
}

/**
 * Minimal JSON-Schema guard so malformed calls fail fast with INVALID_ARGUMENT
 * instead of relying on the UI. Covers required/type/enum/min/max: enough to
 * catch agent mistakes without shipping a schema validator dependency.
 */
function validateToolArguments(tool, args) {
  const schema = tool?.inputSchema;
  if (!schema || schema.type !== "object") return null;
  const value = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  if (args !== undefined && (typeof args !== "object" || Array.isArray(args))) {
    return "arguments must be an object";
  }
  const props = schema.properties || {};
  for (const required of schema.required || []) {
    if (value[required] === undefined || value[required] === null) {
      return `missing required argument '${required}'`;
    }
  }
  for (const [key, raw] of Object.entries(value)) {
    const prop = props[key];
    if (!prop) continue; // forward-compatible: unknown keys are ignored
    if (raw === undefined || raw === null) continue;
    const type = prop.type;
    if (type === "string" && typeof raw !== "string") return `'${key}' must be a string`;
    if (type === "boolean" && typeof raw !== "boolean") return `'${key}' must be a boolean`;
    if (type === "number" && (typeof raw !== "number" || !Number.isFinite(raw))) {
      return `'${key}' must be a finite number`;
    }
    if (type === "integer" && (!Number.isInteger(raw))) return `'${key}' must be an integer`;
    if (type === "array" && !Array.isArray(raw)) return `'${key}' must be an array`;
    if (type === "object" && (typeof raw !== "object" || Array.isArray(raw))) {
      return `'${key}' must be an object`;
    }
    if (Array.isArray(prop.enum) && !prop.enum.includes(raw)) {
      return `'${key}' must be one of: ${prop.enum.join(", ")}`;
    }
    if (typeof raw === "number") {
      if (typeof prop.minimum === "number" && raw < prop.minimum) {
        return `'${key}' must be >= ${prop.minimum}`;
      }
      if (typeof prop.maximum === "number" && raw > prop.maximum) {
        return `'${key}' must be <= ${prop.maximum}`;
      }
    }
  }
  return null;
}

async function fetchHubState() {
  await ensureHubRunning();
  try {
    const res = await fetch(`${HUB_URL}/agent/state`);
    return await res.json();
  } catch (err) {
    return { uiConnected: false, error: `Hub unreachable at ${HUB_URL}: ${err.message}` };
  }
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handleRequest(req) {
  const { id, method, params } = req;

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return;
  }

  if (method === "initialize") {
    return reply(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
      serverInfo: SERVER_INFO,
      instructions:
        "CrateLab MCP Rules: (1) Call get_capabilities before planning — features not merged in this build return code=FEATURE_UNAVAILABLE and never mutate state. (2) ALWAYS pass explicit seekSeconds to play_spotify_track and capture_spotify_audio — Spotify resumes from the last pause/end timestamp if omitted. (3) Run isolate_stems(mode:'vocals') on any non-acapella sample so original drums never clash. (4) In set_arrangement events, ALWAYS use 'beatStart' (NOT 'startBeat'). (5) Lock BPM to varispeed phrase length and transpose 808/synth keys by 12*log2(playbackSpeed). (6) The hub routes each command to a single UI surface (Spotify Desktop preferred), so you do not need to close standalone windows; use target:'web' only to deliberately drive the popout. (7) Read cratelab://agent-guide for workflows and cratelab://tool-catalog for the live tool list.",
    });
  }

  if (method === "ping") {
    return reply(id, {});
  }

  if (method === "tools/list") {
    return reply(id, { tools: TOOLS });
  }

  if (method === "prompts/list") {
    return reply(id, { prompts: PROMPTS });
  }

  if (method === "prompts/get") {
    const name = params?.name;
    const args = params?.arguments || {};
    if (name === "flip-spotify-track") {
      return reply(id, {
        description: "End-to-end Spotify sample flip workflow",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Read cratelab://agent-guide first. Then find "${args.query || "beautiful female soul melody"}", play it with explicit seekSeconds using play_spotify_track, capture 14-18s with capture_spotify_audio(durationSeconds, seekSeconds), run isolate_stems(mode: "vocals") if the source has drums, place smooth phrase chops with edit_slice, lock varispeed + BPM + transposed key, design a ${args.style || "Don Toliver / Graduation"} Fusion FX chain, program a 16-20 bar Intro->Drop->Outro arrangement (using beatStart + mutedBars + multi-bar synthSteps), bounce_beat_wav, listen and refine!`,
            },
          },
        ],
      });
    }
    if (name === "live-fx-remix") {
      return reply(id, {
        description: "Live unrecorded Spotify FX remix workflow",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Play "${args.query || "Julee Cruise"}" with play_spotify_track(uri, seekSeconds: 30), enable toggle_live_fx(enabled: true), switch to set_tab("fusion"), and craft a "${args.vibe || "midnight cavernous reverb + warm tape saturation"}" FX graph live.`,
            },
          },
        ],
      });
    }
    return replyError(id, -32602, `Unknown prompt: ${name}`);
  }

  if (method === "resources/list") {
    return reply(id, {
      resources: [
        {
          uri: "cratelab://state",
          name: "Live CrateLab Studio State",
          description: "Current track, slices, Fusion FX graph, and DAW arrangement snapshot",
          mimeType: "application/json",
        },
        {
          uri: "cratelab://fx-catalog",
          name: "Fusion FX Node & Preset Catalog",
          description: "All 18 DSP FX node types, parameter ranges, and 1-click presets",
          mimeType: "application/json",
        },
        {
          uri: "cratelab://agent-guide",
          name: "CrateLab Producer Agent Guide & Common Pitfalls",
          description: "Essential MCP usage rules, seekSeconds discipline, AI vocal isolation, varispeed/BPM/key math, beatStart schema, capability errors, MIDI/automation/mixer workflows and mixing tips",
          mimeType: "text/markdown",
        },
        {
          uri: "cratelab://tool-catalog",
          name: "Live MCP Tool Catalog",
          description: "Generated from the running server: every tool name and description, grouped by domain",
          mimeType: "application/json",
        },
      ],
    });
  }

  if (method === "resources/read") {
    const uri = params?.uri;
    if (uri === "cratelab://fx-catalog") {
      return reply(id, {
        contents: [{ uri, mimeType: "application/json", text: JSON.stringify(FX_CATALOG, null, 2) }],
      });
    }
    if (uri === "cratelab://state") {
      const state = await fetchHubState();
      return reply(id, {
        contents: [{ uri, mimeType: "application/json", text: JSON.stringify(state, null, 2) }],
      });
    }
    if (uri === "cratelab://tool-catalog") {
      return reply(id, {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                count: TOOLS.length,
                tools: TOOLS.map((t) => ({ name: t.name, description: t.description })),
              },
              null,
              2
            ),
          },
        ],
      });
    }
    if (uri === "cratelab://agent-guide") {
      const guideText = [
        "# CrateLab MCP Agent Guide & Common Pitfalls",
        "1. ALWAYS pass explicit `seekSeconds` to `play_spotify_track` AND `capture_spotify_audio` (Spotify resumes from last pause/end position if omitted).",
        "2. Check `uiConnected: true` via `get_studio_state`. The hub dispatches each command to exactly one UI (Spotify Desktop wins over a standalone `/app` popout), so you no longer need to close popout tabs; pass `target: \"web\"` only to deliberately drive a standalone window.",
        "3. Run `isolate_stems(mode: 'vocals')` on any full-mix sample so original drums never clash with DAW drums.",
        "4. In `set_arrangement`, ALWAYS use `beatStart` (NOT `startBeat`), otherwise all clips stack at beat 0.",
        "5. Exact Varispeed Math: `speed = 2^(semitones/12)`, `newKey = origKey + semitones`, `BPM = 240 / ((sliceEnd - sliceStart) / speed)`.",
        "6. Build 16-20 bar songs using `mutedBars` on Drums/808 for Intro -> Drop 1 -> Drop 2 -> Outro dynamics, and use multi-bar `synthSteps` (`step: 0..63+`) & 32-step `drumGrid`.",
        "7. High-pass vocal FX around 240-290Hz, keep sub-808 tracks mono (`stereoWidth: 0`), widen pads (`stereoWidth: 1.5-1.8`), and ALWAYS listen to `bounce_beat_wav` / `listen_and_analyze` before finishing.",
        "8. Capability checks: call `get_capabilities` first. `code: \"FEATURE_UNAVAILABLE\"` means the feature is not merged in this build and project state was NOT changed. Fall back to the documented alternative instead of retrying.",
        "9. Library: `list_sample_packs` / `search_samples` / `get_sample_info` use the built-in catalogue. `load_sample` currently loads `demo-fm9-loop` and installed drum kits (`kit:trap-808`, ...). `assign_sample_to_track` / `add_sample_clip` are capability-gated until the multi-sample engine lands.",
        "10. MIDI: `export_midi` returns base64 SMF (sampler rhythms, synth notes, GM drums on channel 10). `import_midi` accepts base64/data into one synth track (densest melodic track) or one drum track (channel-10 notes aggregated) and applies tempo unless `applyTempo:false`. Sampler/multi-track piano-roll import is unavailable in this build.",
        "11. Automation & markers: `set_automation` manages MOD controllers (volume/pan/filterCutoff, wave or custom curve); drawn `points[]` lanes are unavailable. `add_marker` / `list_markers` / `remove_marker` persist in the session.",
        "12. Mixer & templates: `set_channel_strip` applies volume/pan/width/mute/solo/FX bus (EQ/comp/sends are reported as unsupported). `get_mix_report` is state-based, not a meter. `export_stems` is unavailable; use `bounce_beat_wav`. `list_templates` / `apply_template` swap the arrangement while keeping loaded audio.",
        "13. QA: run `validate_project` after big edits; it flags stale slice indices, events past the song end, dangling FX buses, bad automation targets and empty tracks. Use `get_runtime_stats` to check active voices/FX graph nodes return to baseline after `stop_audio`.",
        "14. Offline QA in the repo: `npm test` (unit + MCP parity + build smoke), `npm run bench`, `npm run audit:licenses`.",
      ].join("\n");
      return reply(id, {
        contents: [{ uri, mimeType: "text/markdown", text: guideText }],
      });
    }
    return replyError(id, -32602, `Unknown resource URI: ${uri}`);
  }

  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments || {};
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) {
      return reply(id, {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ok: false,
              code: "UNKNOWN_TOOL",
              error: `Unknown tool '${name}'. Read cratelab://tool-catalog for the live list.`,
            }),
          },
        ],
        isError: true,
      });
    }
    const argError = validateToolArguments(tool, args);
    if (argError) {
      return reply(id, {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ok: false,
              code: "INVALID_ARGUMENT",
              error: `${name}: ${argError}`,
            }),
          },
        ],
        isError: true,
      });
    }
    const requestedTimeout =
      name === "capture_spotify_audio"
        ? Math.max(15000, (Number(args.durationSeconds || 8) + 8) * 1000)
        : name === "isolate_stems"
        ? 120000
        : name === "listen_and_analyze" || name === "bounce_beat_wav"
        ? 90000
        : 15000;
    const timeoutMs = Math.min(MAX_COMMAND_TIMEOUT_MS, requestedTimeout);

    const result = await callHubCommand(name, args, timeoutMs);
    return reply(id, {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      isError: result.ok === false,
    });
  }

  return replyError(id, -32601, `Method not found: ${method}`);
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed);
    await handleRequest(req);
  } catch (err) {
    process.stderr.write(`[CrateLab MCP] Parse error: ${err.message}\n`);
  }
});

process.stderr.write("[CrateLab MCP] Server v2.1 started on stdio.\n");
