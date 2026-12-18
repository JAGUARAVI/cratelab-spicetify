#!/usr/bin/env node
/**
 * CrateLab MCP Server (Model Context Protocol — stdio JSON-RPC 2.0)
 *
 * Full-featured AI Beatmaker & Producer MCP Server for CrateLab inside Spotify Desktop:
 *  - Spotify Crate-Digging: search_spotify, play_spotify_track, control_spotify_playback, get_spotify_track_sections
 *  - AI Listening & DSP Ears: analyze_slices, listen_and_analyze (6-band spectrum, loudness, pitch, stereo width, mix notes + saved WAV path)
 *  - Sample Library: list_sample_packs, search_samples, get_sample_info, load_sample, get_library_stats
 *  - Sampling & Slicing: capture_spotify_audio, load_demo_sample, auto_slice, edit_slice, batch_edit_slices, trigger_slice, play_sequence
 *  - Full Multi-Track DAW: set_arrangement, set_drum_pattern, set_synth_pattern, bounce_beat_wav
 *  - Arrangement / MIDI / Automation: import_midi, export_midi, set_automation,
 *    set_automation_mode, set_automation_clip, create_macro, set_macro, remove_macro,
 *    set_mod_route, remove_mod_route, link_parameter, remove_parameter_link,
 *    add_marker, remove_marker, set_time_signature, set_count_in, set_clip_fades, apply_template
 *  - Composition & Groove: get_chord_track, set_chord_track, generate_chords, detect_chords,
 *    save_chord_set, arpeggiate, strum_notes, note_repeat, quantize_notes, humanize_notes,
 *    set_note_expression, fit_notes_to_scale, extract_groove, apply_groove, list_grooves,
 *    set_drum_dynamics
 *  - Mix Console & Mastering: set_channel_strip, set_master_strip, set_send_return, get_mix_report, A/B snapshots
 *  - Delivery: bounce_master, bounce_selection, export_stems (track/bus stems, WAV 16/24-bit)
 *  - Fusion Node FX & Live FX: apply_fx_preset, add_fx_node, update_fx_node, remove_fx_node, connect_fx_nodes, toggle_live_fx
 *  - MCP Resources & Prompts: cratelab://state, cratelab://fx-catalog, flip-spotify-track, live-fx-remix
 */

import readline from "node:readline";
import { spawn } from "node:child_process";
import fs from "node:fs";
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
    autotune: {
      params: {
        mode: "scale|chromatic",
        key: "0..11 (C=0)",
        scale: "chromatic|major|minor|dorian|phrygian|lydian|mixolydian|harmonicMinor|pentatonic|minorPent|blues",
        retuneMs: "0..250 (time to 50% of target)",
        transitionMs: "0..250 (note glide)",
        humanize: "0..1",
        vibrato: "0..1 (preserve)",
        rangeSemitones: "1..12 (correction range)",
        transposeSemitones: "-12..12",
        tracking: "0..1 (detector sensitivity)",
        mix: "0..1",
      },
    },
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
{
    name: "list_sample_packs",
    description:
      "List every pack in the CrateLab sample library (built-in original packs plus local user imports) with license, author, asset counts and audio size. Use this to discover drums, instruments, loops, FX and vocal chops before loading them.",
    inputSchema: { type: "object", properties: {} },
  },
{
    name: "search_samples",
    description:
      "Search the sample library by name/tag text and filter by type, category, pack, musical key, BPM range, tags or favorites. Returns stable asset ids plus BPM/key/duration/license metadata for each match. Example: search_samples(query: 'rhodes', type: 'keys', bpmMax: 100).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Free-text query over names, tags, packs, keys and descriptions" },
        type: {
          type: "string",
          enum: ["kick", "snare", "hat", "perc", "808", "bass", "keys", "pluck", "pad", "brass", "vocal", "fx", "loop", "drumkit", "other"],
          description: "Exact sample type filter",
        },
        types: {
          type: "array",
          items: { type: "string", enum: ["kick", "snare", "hat", "perc", "808", "bass", "keys", "pluck", "pad", "brass", "vocal", "fx", "loop", "drumkit", "other"] },
          description: "Match any of these sample types (alternative to singular type)",
        },
        category: {
          type: "string",
          enum: ["drums", "kits", "bass", "melodic", "vocals", "loops", "fx", "other"],
          description: "High-level category filter",
        },
        packId: { type: "string", description: "Only search one pack (e.g. 'cratelab-core-drums')" },
        key: { type: "string", description: "Exact musical key or root note (e.g. 'F Minor', 'C3')" },
        bpmMin: { type: "number", description: "Minimum BPM (loops only; tempo-less one-shots are excluded)" },
        bpmMax: { type: "number", description: "Maximum BPM" },
        tags: { type: "array", items: { type: "string" }, description: "Require all of these tags" },
        favoritesOnly: { type: "boolean", description: "Only return favorited samples" },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "Max results (default 40)" },
      },
    },
  },
{
    name: "get_sample_info",
    description:
      "Get the full record for one library sample by id or name: type, BPM, key, duration, tags, license, author, source, waveform peaks, drum lane and (for kits) the lane-to-asset mapping.",
    inputSchema: {
      type: "object",
      properties: {
        sampleId: { type: "string", description: "Stable asset id from search_samples/list_sample_packs" },
        id: { type: "string", description: "Alias for sampleId" },
        name: { type: "string", description: "Sample name (used when sampleId is omitted; fuzzy match)" },
      },
    },
  },
{
    name: "load_sample",
    description:
      "Load a library sample into CrateLab. Without `lane`: one-shots replace the sampler source as one chop and loops are sliced on the bar grid at their native BPM. With `lane`: assign the sample to that drum lane. Passing a drum-kit asset loads all six lanes and switches the live drum bank. Use search_samples first to find ids.",
    inputSchema: {
      type: "object",
      properties: {
        sampleId: { type: "string", description: "Stable asset id from search_samples" },
        id: { type: "string", description: "Alias for sampleId" },
        name: { type: "string", description: "Sample name (used when sampleId is omitted)" },
        trackId: { type: "string", description: "Optional sampler track id to load the sample onto (defaults to the active sampler track)" },
        lane: {
          type: "string",
          enum: ["kick", "sub808", "snare", "hatClosed", "hatOpen", "perc"],
          description: "Optional drum lane to assign the sample to instead of loading the sampler",
        },
      },
    },
  },
{
    name: "get_library_stats",
    description:
      "Report library totals (assets, built-in vs imported audio, favorites, counts by type/category), storage quota usage and the pack list. Useful before/after importing packs.",
    inputSchema: { type: "object", properties: {} },
  },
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
        trackId: { type: "string", description: "Optional sampler track id to slice (defaults to the active sampler track)" },
      },
    },
  },
{
    name: "edit_slice",
    description: "Edit a specific chop by its 0-based sliceIndex (pitch, reverse, trim start/end, ADSR, gain, pan, choke group, stable slice ordinal and keyboard trigger key).",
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
        ordinal: { type: "integer", minimum: 1, maximum: 999, description: "Stable display number; assigning a used number swaps owners" },
        keyBinding: { type: "string", maxLength: 1, description: "Single keyboard trigger key (lowercase); assigning a used key swaps owners, empty string clears it" },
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
    name: "select_track",
    description:
      "Select a DAW track by id. Selecting a Sampler track also makes it the active target for slice editing, auto_slice, edit_slice and the Sampler tab.",
    inputSchema: {
      type: "object",
      required: ["trackId"],
      properties: {
        trackId: { type: "string", description: "Track id from get_studio_state or add_daw_track" },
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
        events: {
          type: "array",
          description: "Sampler chop events (sliceIndex/beatStart/durationBeats/chromaticOffset/velocity/gain/fadeInBeats/fadeOutBeats)",
          items: {
            type: "object",
            required: ["sliceIndex", "beatStart"],
            properties: {
              sliceIndex: { type: "integer", minimum: 0 },
              beatStart: { type: "number", minimum: 0 },
              durationBeats: { type: "number", minimum: 0.05 },
              chromaticOffset: { type: "integer", minimum: -48, maximum: 48 },
              velocity: { type: "number", minimum: 0.1, maximum: 1 },
              gain: { type: "number", minimum: 0, maximum: 4 },
              fadeInBeats: { type: "number", minimum: 0, maximum: 64 },
              fadeOutBeats: { type: "number", minimum: 0, maximum: 64 },
            },
          },
        },
        synthSteps: {
          type: "array",
          description:
            "Synth 16th-note steps across multiple bars (step 0..2047, midi 12..108, velocity, lengthSteps, optional slideToMidi/slideCurve/pitchCurve)",
          items: {
            type: "object",
            required: ["step", "midi"],
            properties: {
              step: { type: "integer", minimum: 0, maximum: 2047 },
              midi: { type: "integer", minimum: 12, maximum: 108 },
              velocity: { type: "number", minimum: 0.1, maximum: 1 },
              lengthSteps: { type: "integer", minimum: 1, maximum: 2048 },
              slideToMidi: {
                type: "number",
                minimum: 12,
                maximum: 108,
                description: "Optional target MIDI note (12..108) to bend/glide toward during the note",
              },
              slideCurve: {
                type: "string",
                enum: ["linear", "exp", "ease", "late"],
                description:
                  "Glide shape when slideToMidi is set (default 'exp'; 'late' holds flat for ~55% of the note then bends smoothly)",
              },
              pitchCurve: {
                type: "array",
                minItems: 2,
                maxItems: 32,
                items: { type: "number", minimum: -48, maximum: 48 },
                description:
                  "Optional array of 2..32 semitone offsets from midi interpolated smoothly across the note duration (e.g. [0, 0, 2, 7])",
              },
            },
          },
        },
        assetId: {
          type: "string",
          description: "Sampler tracks only: default sample asset id (use 'legacy-main' for the main captured sample)",
        },
        clips: {
          type: "array",
          items: { type: "object" },
          description: "Sampler tracks only: replace the track's sample clips (assetId/startBeat/endBeat/offsetSec/gain/fadeInSec/fadeOutSec)",
        },
        clearClips: { type: "boolean", description: "Sampler tracks only: remove every sample clip" },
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
    name: "assign_sample_to_track",
    description:
      "Assign an independent sample asset to a sampler track (its default sample). Unlike the legacy single-buffer model, every sampler track can point at a different asset. Omit assetId and pass source:'tone' to synthesize a test sample, or source:'demo' to load the built-in demo loop as a new asset.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string", description: "Sampler track id (defaults to the first sampler track)" },
        assetId: { type: "string", description: "Project asset id, e.g. from list_track_samples / create_test_sample" },
        source: { type: "string", enum: ["legacy", "demo", "tone"], description: "Create/choose an asset when assetId is omitted" },
        frequency: { type: "number", minimum: 20, maximum: 12000, description: "source:'tone' frequency (Hz)" },
        seconds: { type: "number", minimum: 0.05, maximum: 30, description: "source:'tone' duration" },
        bpm: { type: "number", minimum: 40, maximum: 240, description: "source:'demo' tempo" },
      },
    },
  },
{
    name: "add_sample_clip",
    description:
      "Place an independent sample clip on a sampler track's timeline. Clips carry their own assetId, timeline start/end (beats), source offset (seconds), gain and fade in/out (seconds). Use create_test_sample + add_sample_clip twice to prove two sampler tracks play different audio live and in the bounce.",
    inputSchema: {
      type: "object",
      required: ["beatStart"],
      properties: {
        trackId: { type: "string", description: "Sampler track id (defaults to the first sampler track)" },
        assetId: { type: "string", description: "Asset to play (defaults to the track's assigned sample)" },
        beatStart: { type: "number", minimum: 0, description: "Timeline start in beats (bar 1 = 0)" },
        durationBeats: { type: "number", minimum: 0.03125, description: "Clip length in beats (defaults to the sample's natural length)" },
        offsetSec: { type: "number", minimum: 0, description: "Start position inside the sample, seconds" },
        gain: { type: "number", minimum: 0, maximum: 2 },
        fadeInSec: { type: "number", minimum: 0 },
        fadeOutSec: { type: "number", minimum: 0 },
        pitchSemitones: { type: "number", minimum: -48, maximum: 48 },
        reverse: { type: "boolean" },
        loop: { type: "boolean", description: "Loop the source if the clip is longer than the sample" },
        name: { type: "string" },
      },
    },
  },
{
    name: "list_track_samples",
    description:
      "List every sampler track with its default sample asset and sample clips, plus all project assets (duration, sample rate, decoded/loaded state) and decoded-buffer cache usage.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string", description: "Limit to one sampler track" },
      },
    },
  },
{
    name: "import_sample_audio",
    description:
      "Import a local audio file (WAV/MP3/OGG/FLAC/M4A/AIFF) into the sample library as a user-import pack and register its decoded buffer as a project asset usable by assign_sample_to_track and add_sample_clip. Pass filePath (read by the MCP process) or dataBase64 plus fileName.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: { type: "string", description: "Local audio file path readable by the MCP process" },
        dataBase64: { type: "string", description: "Base64 audio bytes (alternative to filePath)" },
        fileName: { type: "string", description: "Filename used for type inference (e.g. dark-choir-c3.wav)" },
        name: { type: "string", description: "Alias for fileName when fileName is omitted" },
        packName: { type: "string", description: "Library pack name (default Online CC0 Samples)" },
        source: { type: "string", description: "Provenance note stored on the project asset" },
        author: { type: "string", description: "Author or source credit" },
      },
    },
  },
{
    name: "create_test_sample",
    description:
      "Synthesize a deterministic, license-free tone/noise sample and register it as a project asset. Useful for verifying multi-sample playback (e.g. 220 Hz on track A, 660 Hz on track B) without external files.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        frequency: { type: "number", minimum: 20, maximum: 12000, description: "Default 440" },
        seconds: { type: "number", minimum: 0.05, maximum: 30, description: "Default 1" },
        waveform: { type: "string", enum: ["sine", "square", "saw", "noise"] },
        channels: { type: "integer", enum: [1, 2] },
        gain: { type: "number", minimum: 0, maximum: 1 },
      },
    },
  },
{
    name: "verify_multisample_engine",
    description:
      "End-to-end self-test inside the live CrateLab engine: synthesizes two tones, assigns them to two sampler tracks, renders the offline bounce (mix + one solo stem per track) and reports Goertzel power ratios proving both tracks play different audio. Does not modify the user's arrangement.",
    inputSchema: {
      type: "object",
      properties: {
        frequencyA: { type: "number", minimum: 40, maximum: 6000, description: "Default 220" },
        frequencyB: { type: "number", minimum: 40, maximum: 6000, description: "Default 660" },
        bpm: { type: "number", minimum: 40, maximum: 240, description: "Default 120" },
        live: {
          type: "boolean",
          description: "Also play the two tones through the live transport and analyze a MediaRecorder capture (~5 s audible)",
        },
      },
    },
  },
{
    name: "set_arrangement",
    description:
      "Program a Sampler track's chop timeline (defaults to first Sampler track or specified trackId), set bar length (1-128 bars) / BPM / quantize / swing / loop region / playhead, and start or stop full multi-track arrangement playback.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        bars: {
          type: "integer",
          minimum: 1,
          maximum: 128,
          description: "Arrangement length in bars (UI supports 1-128, e.g. 16, 32, 56 or 64 for full songs)",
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
              gain: { type: "number", minimum: 0, maximum: 4 },
              fadeInBeats: { type: "number", minimum: 0, maximum: 64 },
              fadeOutBeats: { type: "number", minimum: 0, maximum: 64 },
            },
          },
        },
      },
    },
  },
{
    name: "set_drum_pattern",
    description:
      "Program a Drum track (defaults to first Drum track or specified trackId) with a preset or custom grids across 6 lanes (16-step default, multi-bar up to 2048 steps).",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        preset: { type: "string", enum: ["graduation", "dontoliver", "boombap", "empty"] },
        grid: {
          type: "object",
          description: "Lane id -> boolean/number step array (kick, sub808, snare, hatClosed, hatOpen, perc), 16..2048 steps for multi-bar patterns",
          additionalProperties: { type: "array", items: { type: ["boolean", "number"] }, minItems: 1, maxItems: 2048 },
        },
        mutedLanes: { type: "array", items: { type: "string" } },
        mutedBars: { type: "array", items: { type: "integer", minimum: 0 } },
        volume: { type: "number", minimum: 0, maximum: 1.5 },
      },
    },
  },
{
    name: "set_synth_pattern",
    description:
      "Program a Synth track (moog808, donSub, acidBass, junoPad, angelChoir, bladeRunner, rhodes, lofiKeys, crystalBell, pluck, brass, travisLead) with 16th-note MIDI steps across multiple bars (step 0..2047, up to 128 bars).",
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
                maximum: 2047,
                description: "Absolute 16th-note step (16 per bar: bar 2 starts at 16, bar 3 at 32; up to 128 bars)",
              },
              midi: { type: "integer", minimum: 12, maximum: 108 },
              velocity: { type: "number", minimum: 0.1, maximum: 1 },
              lengthSteps: { type: "integer", minimum: 1, maximum: 2048 },
              slideToMidi: {
                type: "number",
                minimum: 12,
                maximum: 108,
                description: "Optional target MIDI note (12..108) to bend/glide toward during the note",
              },
              slideCurve: {
                type: "string",
                enum: ["linear", "exp", "ease", "late"],
                description:
                  "Glide shape when slideToMidi is set (default 'exp'; 'late' holds flat for ~55% of the note then bends smoothly)",
              },
              pitchCurve: {
                type: "array",
                minItems: 2,
                maxItems: 32,
                items: { type: "number", minimum: -48, maximum: 48 },
                description:
                  "Optional array of 2..32 semitone offsets from midi interpolated smoothly across the note duration (e.g. [0, 0, 2, 7])",
              },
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
      "Add any Fusion FX node (autotune, reverb, delay, chorus, flanger, phaser, filter, autofilter, eq3, midside, saturation, lofi, ringmod, tremolo, compressor, sidechain, gain, mixer, meter). Auto-positions and splices inline before Master Out by default.",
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
    description: "Update an existing Fusion FX node by nodeId: rename its label, change live parameters, or toggle bypass.",
    inputSchema: {
      type: "object",
      required: ["nodeId"],
      properties: {
        nodeId: { type: "string" },
        label: { type: "string", description: "New display label for the node" },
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
      properties: {
        controllerId: { type: "string" },
        id: { type: "string", description: "Alias for controllerId" },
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
      properties: {
        controllerId: { type: "string" },
        id: { type: "string", description: "Alias for controllerId" },
      },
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
    name: "set_channel_strip",
    description:
      "Set a track's channel strip: input/output trim, 3-band EQ, compressor (threshold/ratio/attack/release/makeup/parallel mix), sidechain key source + duck depth, and reverb/delay sends. Partial patches are merged over the current strip.",
    inputSchema: {
      type: "object",
      required: ["trackId"],
      properties: {
        trackId: { type: "string" },
        inputTrimDb: { type: "number", minimum: -24, maximum: 12 },
        outputTrimDb: { type: "number", minimum: -24, maximum: 12 },
        eq: {
          type: "object",
          properties: {
            enabled: { type: "boolean" },
            low: { type: "number", minimum: -18, maximum: 18 },
            mid: { type: "number", minimum: -18, maximum: 18 },
            high: { type: "number", minimum: -18, maximum: 18 },
            midFreq: { type: "number", minimum: 200, maximum: 6000 },
          },
        },
        comp: {
          type: "object",
          properties: {
            enabled: { type: "boolean" },
            threshold: { type: "number", minimum: -60, maximum: 0 },
            ratio: { type: "number", minimum: 1, maximum: 20 },
            attack: { type: "number", minimum: 0.001, maximum: 0.2 },
            release: { type: "number", minimum: 0.02, maximum: 1 },
            makeupDb: { type: "number", minimum: 0, maximum: 18 },
            mix: { type: "number", minimum: 0, maximum: 1, description: "0=dry, 1=fully compressed; ~0.4 = parallel compression" },
            sidechainTrackId: { type: ["string", "null"], description: "Key source track id (e.g. kick) or null" },
            sidechainDepth: { type: "number", minimum: 0, maximum: 0.95 },
            sidechainRelease: { type: "number", minimum: 0.03, maximum: 1.2 },
          },
        },
        sends: {
          type: "object",
          properties: {
            reverb: { type: "number", minimum: 0, maximum: 1 },
            delay: { type: "number", minimum: 0, maximum: 1 },
          },
        },
        eqLow: { type: "number", minimum: -18, maximum: 18 },
        eqMid: { type: "number", minimum: -18, maximum: 18 },
        eqHigh: { type: "number", minimum: -18, maximum: 18 },
        midFreq: { type: "number", minimum: 200, maximum: 6000 },
        compThreshold: { type: "number", minimum: -60, maximum: 0 },
        compRatio: { type: "number", minimum: 1, maximum: 20 },
        compAttack: { type: "number", minimum: 0.001, maximum: 0.2 },
        compRelease: { type: "number", minimum: 0.02, maximum: 1 },
        compMakeupDb: { type: "number", minimum: 0, maximum: 18 },
        compMix: { type: "number", minimum: 0, maximum: 1 },
        sidechainTrackId: { type: ["string", "null"] },
        sidechainDepth: { type: "number", minimum: 0, maximum: 0.95 },
        sidechainRelease: { type: "number", minimum: 0.03, maximum: 1.2 },
        reverbSend: { type: "number", minimum: 0, maximum: 1 },
        delaySend: { type: "number", minimum: 0, maximum: 1 },
      },
    },
  },
{
    name: "set_master_strip",
    description:
      "Set the master strip: input trim, limiter on/off + ceiling + release, mono check, dim + amount, and the LUFS normalization target.",
    inputSchema: {
      type: "object",
      properties: {
        inputTrimDb: { type: "number", minimum: -24, maximum: 12 },
        limiterEnabled: { type: "boolean" },
        ceilingDb: { type: "number", minimum: -6, maximum: 0 },
        limiterRelease: { type: "number", minimum: 0.02, maximum: 0.5 },
        mono: { type: "boolean" },
        dim: { type: "boolean" },
        dimDb: { type: "number", minimum: 0, maximum: 24 },
        targetLufs: { type: "number", minimum: -24, maximum: -6 },
        master: { type: "object", description: "Optional object with any of the above fields" },
      },
    },
  },
{
    name: "set_send_return",
    description:
      "Adjust a send return beyond the FX buses ('verb' or 'delay'): level, mute, reverb size, damping / delay tone, and delay feedback.",
    inputSchema: {
      type: "object",
      properties: {
        returnId: { type: "string", enum: ["verb", "delay"] },
        id: { type: "string", enum: ["verb", "delay"], description: "Alias for returnId" },
        level: { type: "number", minimum: 0, maximum: 1.4 },
        muted: { type: "boolean" },
        decay: { type: "number", minimum: 0.05, maximum: 8, description: "Reverb size in seconds or delay time in seconds" },
        tone: { type: "number", minimum: 0, maximum: 14000, description: "Reverb damping 0..1 or delay low-pass Hz" },
        feedback: { type: "number", minimum: 0, maximum: 0.85 },
      },
    },
  },
{
    name: "get_mix_report",
    description:
      "Return the mix report: every track's fader/pan/width/bus and channel strip, master strip, send returns, A/B snapshots, and (optionally) a freshly rendered LUFS-I / true-peak / crest measurement for the master and each stem.",
    inputSchema: {
      type: "object",
      properties: {
        render: { type: "boolean", description: "Render the mix to measure LUFS-I / true peak (default true; slower)" },
        includeStems: { type: "boolean", description: "Also render and measure every track stem" },
      },
    },
  },
{
    name: "export_stems",
    description:
      "Export per-track and/or per-FX-bus WAV stems with the channel strips, bus FX and send returns, no master processing. Saves to the hub renders folder when online; otherwise downloads a ZIP. Optional normalization, fades and 16/24-bit depth.",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["tracks", "buses", "both"] },
        busId: { type: "string", description: "Limit bus stem export to one FX bus id" },
        format: { type: "string", enum: ["wav16", "wav24"] },
        normalize: { type: "string", enum: ["off", "peak", "lufs"] },
        targetLufs: { type: "number", minimum: -24, maximum: -6 },
        fadeInSec: { type: "number", minimum: 0, maximum: 30 },
        fadeOutSec: { type: "number", minimum: 0, maximum: 30 },
      },
    },
  },
{
    name: "bounce_master",
    description:
      "Bounce the full mix through the master strip (limiter, mono/dim, trims) with optional LUFS/peak normalization, fades, and WAV 16/24-bit. Saves via the hub or downloads.",
    inputSchema: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["wav16", "wav24"] },
        normalize: { type: "string", enum: ["off", "peak", "lufs"] },
        targetLufs: { type: "number", minimum: -24, maximum: -6 },
        fadeInSec: { type: "number", minimum: 0, maximum: 30 },
        fadeOutSec: { type: "number", minimum: 0, maximum: 30 },
        filename: { type: "string" },
        download: { type: "boolean" },
      },
    },
  },
{
    name: "bounce_selection",
    description:
      "Bounce a selected beat range (bar/beat units, e.g. 16..32) through the master strip with normalize/fade options.",
    inputSchema: {
      type: "object",
      required: ["startBeat", "endBeat"],
      properties: {
        startBeat: { type: "number", minimum: 0 },
        endBeat: { type: "number", minimum: 0 },
        format: { type: "string", enum: ["wav16", "wav24"] },
        normalize: { type: "string", enum: ["off", "peak", "lufs"] },
        targetLufs: { type: "number", minimum: -24, maximum: -6 },
        fadeInSec: { type: "number", minimum: 0, maximum: 30 },
        fadeOutSec: { type: "number", minimum: 0, maximum: 30 },
        filename: { type: "string" },
        download: { type: "boolean" },
      },
    },
  },
{
    name: "get_render_status",
    description:
      "Report playback state (live vs performance), render progress, cache readiness per beat chunk, render quality, total cache bytes, recent render errors and which tracks are frozen.",
    inputSchema: { type: "object", properties: {} },
  },
{
    name: "render_performance_mix",
    description:
      "Render the arrangement (or its loop/section plan) into the render cache so playback uses low-CPU cached audio. Waits for completion by default; a newer render or clear_render_cache cancels it.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["full", "sections"], description: "Render the whole arrangement or only its section plan (default 'full')" },
        quality: { type: "string", enum: ["draft", "studio"], description: "Draft for fast iteration, studio for delivery (default 'studio')" },
        chunkBars: { type: "integer", minimum: 1, maximum: 16, description: "Beat-chunk size in bars (default engine value)" },
        wait: { type: "boolean", description: "Block until the render finishes (default true)" },
      },
    },
  },
{
    name: "set_playback_mode",
    description:
      "Compatibility control for cached playback. CrateLab now uses hybrid playback automatically: cached sections play from the performance render while uncached sections continue through the live engine. 'performance' enables the available cached segments; 'live' temporarily disables them until the next cache update.",
    inputSchema: {
      type: "object",
      required: ["mode"],
      properties: {
        mode: { type: "string", enum: ["live", "performance"] },
      },
    },
  },
{
    name: "clear_render_cache",
    description:
      "Clear performance, section and track-freeze cached audio, stop cached playback, and return the bytes freed and the number of cache entries removed.",
    inputSchema: { type: "object", properties: {} },
  },
{
    name: "freeze_track",
    description:
      "Render one sampler/drums/synth track's source + channel strip into the cache and use it for arrangement playback while keeping live fader/pan/FX routing. Waits by default.",
    inputSchema: {
      type: "object",
      required: ["trackId"],
      properties: {
        trackId: { type: "string", description: "DAW track id to freeze" },
        quality: { type: "string", enum: ["draft", "studio"], description: "Draft for fast iteration, studio for delivery (default 'studio')" },
        wait: { type: "boolean", description: "Block until the freeze finishes (default true)" },
      },
    },
  },
{
    name: "unfreeze_track",
    description: "Remove a track freeze and return that track to live synthesis.",
    inputSchema: {
      type: "object",
      required: ["trackId"],
      properties: {
        trackId: { type: "string", description: "DAW track id to unfreeze" },
      },
    },
  },
{
    name: "create_mix_snapshot",
    description:
      "Capture the current track faders/pans/widths/mutes/solos, channel strips and master strip as mix snapshot A or B (or a named snapshot).",
    inputSchema: {
      type: "object",
      properties: {
        slot: { type: "string", enum: ["A", "B"] },
        name: { type: "string" },
      },
    },
  },
{
    name: "recall_mix_snapshot",
    description: "Recall a saved mix snapshot by id, or by slot name A/B, restoring faders, strips and master.",
    inputSchema: {
      type: "object",
      properties: {
        snapshotId: { type: "string" },
        name: { type: "string", enum: ["A", "B"] },
      },
    },
  },
{
    name: "import_midi",
    description:
      "Import a Standard MIDI File (format 0/1, PPQ-based) into the arrangement. Melodic tracks become NovaSynth tracks (auto voice by register), channel-10/GM percussion becomes a 6-lane drum grid, tempo/meter/markers are applied, and the arrangement grows to cover the file (max 128 bars). Reads a local .mid file when filePath is given, or accepts dataBase64.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: { type: "string", description: "Absolute path to a .mid/.midi file readable by the MCP process" },
        dataBase64: { type: "string", description: "Base64 Standard MIDI File bytes (alternative to filePath)" },
        data: { type: "array", items: { type: "integer", minimum: 0, maximum: 255 }, description: "Raw SMF byte array (alternative to dataBase64)" },
        mode: {
          type: "string",
          enum: ["replace", "merge"],
          description: "replace (default) swaps the synth tracks for the imported ones; merge appends",
        },
        trackId: {
          type: "string",
          description: "Optional existing synth/drum track to receive the imported material",
        },
        useFileTempo: { type: "boolean", description: "Apply the MIDI tempo (default true)" },
        maxBars: { type: "integer", minimum: 1, maximum: 128 },
      },
    },
  },
{
    name: "export_midi",
    description:
      "Export the whole arrangement as a Standard MIDI File (format 1: conductor track with tempo/meter/markers + sampler/drum/synth tracks). Returns the file as base64, downloads it in the UI, saves it to the local Hub renders folder, and writes it to outputPath when provided.",
    inputSchema: {
      type: "object",
      properties: {
        filename: { type: "string", description: "e.g. MyBeat_94bpm.mid" },
        outputPath: {
          type: "string",
          description: "Absolute path for the MCP process to write the .mid file",
        },
        includeData: { type: "boolean", description: "Include base64 bytes in the response (default true)" },
        download: { type: "boolean", description: "Also trigger a browser download (default true)" },
      },
    },
  },
{
    name: "set_automation",
    description:
      "Create/edit a drawn automation lane for a track parameter ('volume' | 'pan' | 'filterCutoff' | 'send'). Points are {beat, value, curve?} with curve linear|ease|hold. Replaces the lane's points unless clear:true. Values are raw parameter units (volume 0-1.4, pan -1..1, cutoff Hz 40-18000, send 0-1). Automation is heard live and in the WAV bounce.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        param: { type: "string", enum: ["volume", "pan", "filterCutoff", "send"] },
        points: {
          type: "array",
          items: {
            type: "object",
            required: ["beat", "value"],
            properties: {
              beat: { type: "number", minimum: 0 },
              value: { type: "number" },
              curve: { type: "string", enum: ["linear", "ease", "hold"] },
            },
          },
        },
        beat: { type: "number", minimum: 0, description: "Single-point shorthand" },
        value: { type: "number", description: "Single-point shorthand" },
        curve: { type: "string", enum: ["linear", "ease", "hold"] },
        enabled: { type: "boolean" },
        clear: { type: "boolean", description: "Delete this lane instead of editing it" },
      },
      required: ["param"],
    },
  },
// --- Automation recording, clips, macros, links and modulation matrix ---
{
    name: "set_automation_mode",
    description:
      "Set the automation record mode: read (never writes), write (replaces from the first touch), latch (keeps writing the last value after release), touch (writes while held, restores the previous curve), trim (shifts the existing envelope by a normalized offset). Mode affects live control moves on mixer faders, pans, sends and synth filter cutoff.",
    inputSchema: {
      type: "object",
      required: ["mode"],
      properties: {
        mode: { type: "string", enum: ["read", "write", "latch", "touch", "trim"] },
      },
    },
  },
{
    name: "set_automation_clip",
    description:
      "Create/replace a self-contained automation clip. Points use local beats 0..lengthBeats and the clip repeats `repeats` times from `startBeat`. Values are raw parameter units (volume 0-1.4, pan -1..1, cutoff Hz 40-18000, send 0-1). clear:true removes the clip (by id or by track/param). Undoable.",
    inputSchema: {
      type: "object",
      required: ["param"],
      properties: {
        id: { type: "string" },
        trackId: { type: "string" },
        param: { type: "string", enum: ["volume", "pan", "filterCutoff", "send"] },
        startBeat: { type: "number", minimum: 0 },
        lengthBeats: { type: "number", minimum: 0.25 },
        repeats: { type: "integer", minimum: 1, maximum: 64 },
        enabled: { type: "boolean" },
        points: {
          type: "array",
          items: {
            type: "object",
            required: ["beat", "value"],
            properties: {
              beat: { type: "number", minimum: 0 },
              value: { type: "number" },
              curve: { type: "string", enum: ["linear", "ease", "hold"] },
            },
          },
        },
        clear: { type: "boolean" },
      },
    },
  },
{
    name: "create_macro",
    description: "Create a macro knob that can drive per-track parameter ranges. Add targets with set_macro. Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        value: { type: "number", minimum: 0, maximum: 1 },
      },
    },
  },
{
    name: "set_macro",
    description:
      "Update a macro by id or name: value 0..1, name, and/or targets [{trackId,param,min,max,curve:'linear'|'log'}]. Macro values override the static base parameter unless a drawn lane/clip is active. Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        value: { type: "number", minimum: 0, maximum: 1 },
        targets: {
          type: "array",
          items: {
            type: "object",
            required: ["trackId", "param", "min", "max"],
            properties: {
              trackId: { type: "string" },
              param: { type: "string", enum: ["volume", "pan", "filterCutoff", "send"] },
              min: { type: "number" },
              max: { type: "number" },
              curve: { type: "string", enum: ["linear", "log"] },
            },
          },
        },
      },
    },
  },
{
    name: "remove_macro",
    description: "Remove a macro knob (by id or name) and every modulation route fed by it. Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
      },
    },
  },
{
    name: "set_mod_route",
    description:
      "Create/replace a modulation-matrix route from an LFO or macro into a track parameter. Modes: add (bipolar offset), multiply, replace (crossfade). Applied live and in every offline render. Undoable.",
    inputSchema: {
      type: "object",
      required: ["targetParam"],
      properties: {
        id: { type: "string" },
        targetTrackId: { type: "string" },
        targetParam: { type: "string", enum: ["volume", "pan", "filterCutoff", "send"] },
        amount: { type: "number", minimum: 0, maximum: 1 },
        mode: { type: "string", enum: ["add", "multiply", "replace"] },
        source: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["lfo", "macro"] },
            macroId: { type: "string" },
            wave: { type: "string", enum: ["sine", "triangle", "saw", "square", "pump"] },
            rateBeats: { type: "number", minimum: 0.25, maximum: 64 },
            phase: { type: "number", minimum: 0, maximum: 1 },
          },
        },
        macroId: { type: "string" },
        wave: { type: "string", enum: ["sine", "triangle", "saw", "square", "pump"] },
        rateBeats: { type: "number", minimum: 0.25, maximum: 64 },
      },
    },
  },
{
    name: "remove_mod_route",
    description: "Remove a modulation-matrix route by id. Undoable.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" } },
    },
  },
{
    name: "link_parameter",
    description:
      "Make one track parameter follow another (one-way, normalized, no recursive chains). amount is bipolar -1..1. Applied live and offline. Undoable.",
    inputSchema: {
      type: "object",
      required: ["sourceParam", "targetParam"],
      properties: {
        id: { type: "string" },
        sourceTrackId: { type: "string" },
        sourceParam: { type: "string", enum: ["volume", "pan", "filterCutoff", "send"] },
        targetTrackId: { type: "string" },
        targetParam: { type: "string", enum: ["volume", "pan", "filterCutoff", "send"] },
        amount: { type: "number", minimum: -1, maximum: 1 },
      },
    },
  },
{
    name: "remove_parameter_link",
    description: "Remove a parameter link by id. Undoable.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" } },
    },
  },
{
    name: "add_marker",
    description:
      "Add an arrangement marker or section (kind 'section' shows as a colored band). Beat defaults to the playhead.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        kind: { type: "string", enum: ["marker", "section"] },
        beat: { type: "number", minimum: 0 },
        endBeat: { type: "number", minimum: 0, description: "Sections only (defaults to 4 bars)" },
        color: { type: "string" },
      },
    },
  },
{
    name: "remove_marker",
    description: "Remove a marker/section by id, exact name, or beat.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        beat: { type: "number", minimum: 0 },
      },
    },
  },
{
    name: "set_time_signature",
    description: "Set the project meter (e.g. 4/4, 3/4, 6/8, 7/8). Bar length and the drum/synth grids follow the meter.",
    inputSchema: {
      type: "object",
      properties: {
        numerator: { type: "integer", minimum: 1, maximum: 16 },
        denominator: { type: "integer", enum: [4, 8, 16] },
      },
      required: ["numerator"],
    },
  },
{
    name: "set_count_in",
    description: "Set metronome count-in bars before playback starts (0, 1 or 2).",
    inputSchema: {
      type: "object",
      properties: {
        bars: { type: "integer", minimum: 0, maximum: 2 },
        countInBars: { type: "integer", minimum: 0, maximum: 2, description: "Alias for bars" },
      },
    },
  },
{
    name: "set_clip_fades",
    description:
      "Set per-clip gain and fade in/out (in beats) for sampler clips, on one track and optional eventIds or beat range. Affects live playback and the WAV bounce.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        eventIds: { type: "array", items: { type: "string" } },
        fromBeat: { type: "number", minimum: 0 },
        toBeat: { type: "number", minimum: 0 },
        gain: { type: "number", minimum: 0, maximum: 4 },
        fadeInBeats: { type: "number", minimum: 0, maximum: 64 },
        fadeOutBeats: { type: "number", minimum: 0, maximum: 64 },
      },
    },
  },
{
    name: "apply_template",
    description:
      "Replace the arrangement with a complete starter template (boombap-90, trap-808-140, lofi-82, empty-8, waltz-3-4). Resets speed to 1x, clears stale slice modulation, FX graph/buses, controllers, automation, markers, loop and mix strips. Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        templateId: { type: "string" },
        id: { type: "string", description: "Alias for templateId" },
      },
    },
  },
{
    name: "set_tab",
    description: "Switch CrateLab's visible UI tab (sampler, library, sequencer, mixer, fusion, or split).",
    inputSchema: {
      type: "object",
      required: ["tab"],
      properties: {
        tab: { type: "string", enum: ["sampler", "library", "sequencer", "mixer", "fusion", "split"] },
      },
    },
  },
// --- Composition: chord track, groove editing, note transforms ---
{
    name: "get_chord_track",
    description:
      "Read the project chord track: key, scale, chord events, pad-perform pads, progression presets and saved chord sets.",
    inputSchema: { type: "object", properties: {} },
  },
{
    name: "set_chord_track",
    description:
      "Set the chord track key/scale, enable state, pad mode, chord sets or explicit chord events. A chord event is {beat, durationBeats, chord:'Cmaj7'} or {root, quality, inversion, octave}. Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: ["number", "string"] },
        scale: {
          type: "string",
          enum: ["chromatic", "major", "minor", "dorian", "phrygian", "lydian", "mixolydian", "harmonicMinor", "pentatonic", "minorPent", "blues"],
        },
        enabled: { type: "boolean" },
        padMode: { type: "string", enum: ["set", "degrees"] },
        activeSetId: { type: "string" },
        clear: { type: "boolean" },
        events: {
          type: "array",
          items: {
            type: "object",
            properties: {
              beat: { type: "number", minimum: 0 },
              durationBeats: { type: "number", minimum: 0.25 },
              chord: { type: "string" },
              root: { type: "integer", minimum: 0, maximum: 11 },
              quality: { type: "string", enum: ["maj", "min", "dim", "aug", "sus2", "sus4", "power", "maj7", "min7", "dom7", "m7b5", "dim7", "minMaj7", "maj6", "min6", "dom9", "maj9", "min9", "add9"] },
              inversion: { type: "integer", minimum: 0, maximum: 3 },
              octave: { type: "integer", minimum: 0, maximum: 7 },
            },
          },
        },
      },
    },
  },
{
    name: "generate_chords",
    description:
      "Deterministically generate a chord progression on a synth track (defaults to the selected/first synth, creates one if needed). Uses scale degrees or a progression preset (pop-1564, pop-6415, jazz-251, jazz-turnaround, pop-pachelbel, minor-iVIiiv, minor-andalusian, minor-neosoul, blues-12, modal-dorian), a rhythm (hold/pulse/stab/arpUp/arpDown), voice leading and seeded inversions. Same args => identical notes. Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        key: { type: ["number", "string"] },
        scale: { type: "string" },
        progression: { type: "string" },
        presetId: { type: "string" },
        degrees: { type: "array", items: { type: "integer", minimum: -7, maximum: 14 } },
        seventh: { type: "boolean" },
        barsPerChord: { type: "integer", minimum: 1, maximum: 16 },
        bars: { type: "integer", minimum: 1, maximum: 128 },
        startBeat: { type: "number", minimum: 0 },
        octave: { type: "integer", minimum: 0, maximum: 7 },
        inversionStrategy: { type: "string", enum: ["root", "voiceLead", "seeded"] },
        seed: { type: ["number", "string"] },
        rhythm: { type: "string", enum: ["hold", "pulse", "stab", "arpUp", "arpDown"] },
        pulseSteps: { type: "integer", minimum: 1, maximum: 16 },
        gateSteps: { type: "integer", minimum: 1, maximum: 64 },
        velocity: { type: "number", minimum: 0.05, maximum: 1 },
        bass: { type: "boolean" },
        replace: { type: "boolean" },
        writeSteps: { type: "boolean" },
      },
    },
  },
{
    name: "detect_chords",
    description:
      "Detect chords from sounding notes on a synth track (per-bar windows) and write them to the chord track. Returns detected chord symbols. Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        startBeat: { type: "number", minimum: 0 },
        endBeat: { type: "number", minimum: 0 },
        windowBeats: { type: "number", minimum: 0.25, maximum: 16 },
        minConfidence: { type: "number", minimum: 0, maximum: 1 },
        octave: { type: "integer", minimum: 0, maximum: 7 },
        append: { type: "boolean" },
      },
    },
  },
{
    name: "save_chord_set",
    description: "Save the current chord-track progression as a reusable chord set (pad perform can play it).",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" } },
    },
  },
{
    name: "arpeggiate",
    description:
      "Expand held notes in a range into an arpeggio (up/down/updown/downup/asPlayed/random) with rate, octaves and gate. Deterministic per seed. Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        pattern: { type: "string", enum: ["up", "down", "updown", "downup", "asPlayed", "random"] },
        rateSteps: { type: "integer", minimum: 1, maximum: 16 },
        octaves: { type: "integer", minimum: 1, maximum: 4 },
        gate: { type: "number", minimum: 0.1, maximum: 1 },
        velocity: { type: "number", minimum: 0.05, maximum: 1 },
        startBeat: { type: "number", minimum: 0 },
        endBeat: { type: "number", minimum: 0 },
        seed: { type: ["number", "string"] },
      },
    },
  },
{
    name: "strum_notes",
    description:
      "Strum simultaneous chord notes by delaying each note within the step (up/down/random) with optional velocity spread. Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        spreadSteps: { type: "number", minimum: 0, maximum: 1 },
        order: { type: "string", enum: ["up", "down", "random"] },
        velocitySpread: { type: "number", minimum: 0, maximum: 1 },
        startBeat: { type: "number", minimum: 0 },
        endBeat: { type: "number", minimum: 0 },
        seed: { type: ["number", "string"] },
      },
    },
  },
{
    name: "note_repeat",
    description: "Repeat notes at a fixed division with velocity decay (note-repeat rolls). Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        divisionSteps: { type: "integer", minimum: 1, maximum: 16 },
        repeats: { type: "integer", minimum: 1, maximum: 32 },
        velocityDecay: { type: "number", minimum: 0, maximum: 0.95 },
        startBeat: { type: "number", minimum: 0 },
        endBeat: { type: "number", minimum: 0 },
      },
    },
  },
{
    name: "quantize_notes",
    description:
      "Quantize notes in a range with grid (1/16 steps), variable strength (0-1) and optional swing that delays odd 16ths. Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        grid: { type: "number", minimum: 0.25, maximum: 16 },
        strength: { type: "number", minimum: 0, maximum: 1 },
        swing: { type: "number", minimum: 0, maximum: 0.65 },
        startBeat: { type: "number", minimum: 0 },
        endBeat: { type: "number", minimum: 0 },
      },
    },
  },
{
    name: "humanize_notes",
    description:
      "Apply deterministic timing and velocity humanization (seeded) to notes in a range. Same seed => identical result. Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        timingSteps: { type: "number", minimum: 0, maximum: 0.5 },
        velocity: { type: "number", minimum: 0, maximum: 1 },
        seed: { type: ["number", "string"] },
        startBeat: { type: "number", minimum: 0 },
        endBeat: { type: "number", minimum: 0 },
      },
    },
  },
{
    name: "set_note_expression",
    description:
      "Set per-note performance expression in a range: probability (deterministic per song position, identical live/offline), ratchet (1-8 retriggers), flam (0-0.75 steps) or baked per-note swing (0-0.65). Undoable.",
    inputSchema: {
      type: "object",
      required: ["field"],
      properties: {
        trackId: { type: "string" },
        field: { type: "string", enum: ["probability", "ratchet", "flam", "swing"] },
        probability: { type: "number", minimum: 0, maximum: 1 },
        ratchet: { type: "integer", minimum: 1, maximum: 8 },
        flam: { type: "number", minimum: 0, maximum: 0.75 },
        swing: { type: "number", minimum: 0, maximum: 0.65 },
        startBeat: { type: "number", minimum: 0 },
        endBeat: { type: "number", minimum: 0 },
      },
    },
  },
{
    name: "fit_notes_to_scale",
    description: "Snap note pitches in a range to a key/scale (nearest, up or down). Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        root: { type: "integer", minimum: 0, maximum: 11 },
        scale: { type: "string" },
        fitMode: { type: "string", enum: ["nearest", "up", "down"] },
        startBeat: { type: "number", minimum: 0 },
        endBeat: { type: "number", minimum: 0 },
      },
    },
  },
{
    name: "extract_groove",
    description:
      "Extract a groove template (per-16th timing deviations + velocities) from a synth track or drum grid and save it to the project. Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        kind: { type: "string", enum: ["synth", "drums"] },
        sizeCells: { type: "integer", minimum: 1, maximum: 64 },
        name: { type: "string" },
        save: { type: "boolean" },
        fromBeat: { type: "number", minimum: 0 },
        toBeat: { type: "number", minimum: 0 },
      },
    },
  },
{
    name: "apply_groove",
    description:
      "Apply a groove template (built-in preset id from list_grooves, saved template id, or inline {cells}) to a synth track or drum grid with timing/velocity strength. Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        trackId: { type: "string" },
        kind: { type: "string", enum: ["synth", "drums"] },
        templateId: { type: "string" },
        template: {
          type: "object",
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            sizeCells: { type: "integer", minimum: 1, maximum: 64 },
            cells: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  offsetSteps: { type: "number", minimum: -0.5, maximum: 0.5 },
                  velocity: { type: "number", minimum: 0.05, maximum: 1 },
                  hits: { type: "integer", minimum: 0 },
                },
              },
            },
          },
        },
        strength: { type: "number", minimum: 0, maximum: 1 },
        timingAmount: { type: "number", minimum: 0, maximum: 1 },
        velocityAmount: { type: "number", minimum: 0, maximum: 1 },
      },
    },
  },
{
    name: "list_grooves",
    description: "List built-in groove presets (straight, MPC 54/58/62, triplet, boom-bap, trap) and project-saved groove templates.",
    inputSchema: { type: "object", properties: {} },
  },
{
    name: "set_drum_dynamics",
    description:
      "Set per-step drum velocity, probability or micro-timing for one lane. Pass arrays (one value per step) or a number plus step. Applied live and in every offline render. Undoable.",
    inputSchema: {
      type: "object",
      required: ["lane"],
      properties: {
        trackId: { type: "string" },
        lane: { type: "string", enum: ["kick", "sub808", "snare", "hatClosed", "hatOpen", "perc"] },
        step: { type: "integer", minimum: 0 },
        velocity: { type: ["number", "array"], items: { type: "number" } },
        probability: { type: ["number", "array"], items: { type: "number" } },
        offsetSteps: { type: ["number", "array"], items: { type: "number" } },
      },
    },
  },
// --- Agent capabilities, QA & summaries ---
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
      "Compact project overview: BPM, tempo map (points/range/fixed-vs-variable/duration), bars, audio duration, slice count, tracks (type/volume/mute/solo/bus/note counts), FX buses, controller and marker counts, drum kit.",
    inputSchema: { type: "object", properties: {} },
  },
{
    name: "validate_project",
    description:
      "Run structural QA on the current project and return { ok, errors, warnings, stats }: stale slice indices, events past the song end, dangling FX buses, invalid loop regions, empty tracks, bad MIDI notes and controller targets.",
    inputSchema: { type: "object", properties: {} },
  },
{
    name: "get_automation",
    description: "List MOD-controller automation (track, param, wave, rate, depth, curve) and report whether drawn automation lanes are available.",
    inputSchema: { type: "object", properties: {} },
  },
{
    name: "get_tempo_map",
    description: "Read the project tempo map: points [{beat,bpm,curve}], base projectBpm, min/max BPM, fixed-vs-variable state, arrangement duration in seconds and the BPM at the current playhead.",
    inputSchema: { type: "object", properties: {} },
  },
{
    name: "set_tempo_map",
    description: "Replace the global tempo map. Points are [{beat,bpm,curve:'step'|'linear'}] on the beat timeline; curve describes the transition from the previous point (linear = ramp, step = jump). `bpm` sets the project/base tempo. `clear:true` (or an empty points array) resets to a fixed tempo. Tempo edits apply through the same live/offline scheduling path as the Tempo lane and invalidate affected render caches.",
    inputSchema: {
      type: "object",
      properties: {
        bpm: { type: "number", minimum: 40, maximum: 240, description: "Base/project tempo used as the fallback and for a fixed reset" },
        points: {
          type: "array",
          description: "Tempo points on the song beat timeline (a point at beat 0 is guaranteed)",
          items: {
            type: "object",
            properties: {
              beat: { type: "number", minimum: 0 },
              bpm: { type: "number", minimum: 40, maximum: 240 },
              curve: { type: "string", enum: ["linear", "step"] },
            },
            required: ["beat", "bpm"],
          },
        },
        clear: { type: "boolean", description: "Reset to a single fixed tempo at `bpm`" },
      },
    },
  },
{
    name: "list_markers",
    description: "List arrangement markers sorted by beat, plus the arrangement length in beats.",
    inputSchema: { type: "object", properties: {} },
  },
{
    name: "list_saved_sessions",
    description: "List named CrateLab persistent filesystem sessions (saved outside Spotify/IndexedDB) with version metadata (id, name, version, versionGroup, previousVersionId, savedAt, bars, bpm, hasAudio) plus grouped version stacks. Legacy same-name records are normalized into versions automatically.",
    inputSchema: { type: "object", properties: {} },
  },
{
    name: "save_named_session",
    description: "Save the full current studio session (audio recording, tracks, clips, FX, mixer, automation, markers) under a name in the persistent filesystem session store. Saving an existing name creates the next version in that name's group and returns id, version, versionGroup and previousVersionId.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "Session name (defaults to '<track> (<bpm> BPM)'); reusing a name creates a new version" } },
    },
  },
{
    name: "load_named_session",
    description: "Load a named session by id, or by name (latest version by default; pass version to load a specific version), restoring audio, arrangement, FX, mixer, automation and markers.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        version: { type: "integer", minimum: 1, description: "Specific version of the named session (defaults to latest)" },
      },
    },
  },
{
    name: "delete_named_session",
    description: "Delete a saved session version by id, or by name (latest version by default; pass version for a specific version, or allVersions:true to delete the whole group).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        version: { type: "integer", minimum: 1 },
        allVersions: { type: "boolean", description: "With name, delete every version in that name group" },
      },
    },
  },
{
    name: "export_project_json",
    description: "Export the current project as a .cratelab.json document (arrangement, tracks, clips, FX, mixer, markers, automation and optionally embedded base64 WAV assets). Returns JSON text and optionally writes it to outputPath via the MCP process.",
    inputSchema: {
      type: "object",
      properties: {
        outputPath: { type: "string", description: "Local path for the MCP process to write the project JSON" },
        includeAudio: { type: "boolean", description: "Embed decoded project asset audio as base64 WAV (default true)" },
        includeData: { type: "boolean", description: "Return projectJson in the response (default true unless outputPath is set)" },
      },
    },
  },
{
    name: "load_project_json",
    description: "Load a .cratelab.json project document from a local filePath (read by the MCP process) or a JSON string. Restores tracks, assets, FX, mixer, automation and markers.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: { type: "string", description: "Local path to a .cratelab.json file" },
        json: { type: "string", description: "Raw .cratelab.json text (alternative to filePath)" },
      },
    },
  },
{
    name: "set_project_info",
    description:
      "Set the project's display metadata (name, artist, key, source BPM) used in session lists, stem filenames and screenshots. Does not change the DAW projectBpm.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        artist: { type: "string" },
        key: { type: "string" },
        bpm: { type: "number", minimum: 40, maximum: 240 },
      },
    },
  },
{
    name: "list_templates",
    description: "List built-in arrangement templates (empty, boom-bap, graduation, drill, synth beat) with BPM, bars, swing and track summaries.",
    inputSchema: { type: "object", properties: {} },
  }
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
  // Only strip `target` when it was actually a surface-routing control value.
  // Tools like listen_and_analyze use `target: "sample" | "slice" | "arrangement"`
  // as a real feature argument and must receive it intact.
  if (target !== undefined) delete forwardedArgs.target;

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
        "CrateLab MCP Rules: (1) ALWAYS pass explicit seekSeconds to play_spotify_track and capture_spotify_audio — Spotify resumes from the last pause/end timestamp if omitted. (2) Run isolate_stems(mode:'vocals') on any non-acapella sample so original drums never clash. (3) In set_arrangement events, ALWAYS use 'beatStart' (NOT 'startBeat'). (4) Lock BPM to varispeed phrase length and transpose 808/synth keys by 12*log2(playbackSpeed). (5) The hub routes each command to a single UI surface (Spotify Desktop preferred), so you do not need to close standalone windows. (6) Sampler tracks are multi-sample: use create_test_sample / assign_sample_to_track / add_sample_clip / list_track_samples. `legacy-main` is the main captured sample, so existing projects keep working. (7) Prefer the licensed built-in library (list_sample_packs / search_samples / load_sample). (8) MIDI: import_midi(filePath|dataBase64) maps GM percussion to drums and melodic tracks to NovaSynth; export_midi(outputPath) writes a format-1 file with tempo/meter/markers. (9) set_automation creates drawn envelopes (volume/pan/filterCutoff/send) that play live and in bounce_beat_wav. (10) Call get_capabilities and validate_project before planning or delivering; unavailable features fail closed with code=FEATURE_UNAVAILABLE. (11) Read resource cratelab://agent-guide for full workflow & pitfalls. (12) Performance: on heavy arrangements call render_performance_mix; cached sections are used automatically while uncached sections continue live, so no playback-mode switch is required. Cached playback is pre-master, so the live master strip still applies; freeze_track caches a track's source+channel strip pre-routing, keeping faders/pans/bus FX live. Use get_render_status to check per-chunk readiness and clear_render_cache to reclaim bytes; any edit invalidates the affected cache. (13) Composition: generate_chords writes deterministic, voice-led progressions to a synth track; extract_groove/apply_groove move real timing/velocity tables between tracks; probability is resolved deterministically per song step so bounced WAVs match live playback; all composition and automation edits are undoable. (14) Automation: set_automation_mode enables write/latch/touch/trim recording of live fader, pan, send and filter moves; automation clips repeat local-beat envelopes; macros, parameter links and the modulation matrix resolve identically live and in offline renders.",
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
          description: "All 20 DSP FX node types, parameter ranges, and 1-click presets",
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
        "8. Prefer the licensed built-in library over re-capturing Spotify: `list_sample_packs` -> `search_samples` (type/category/BPM/tags) -> `get_sample_info` -> `load_sample`. Loading a drum-kit asset registers all six lanes; pass `lane` to load_sample to replace a single drum lane. All built-in audio is original CrateLab synthesis (license: original); user imports are local-only (`user-import`).",
        "9. Multi-sample engine: every sampler track owns a default `assetId`, its own chop bank (`track.slices`) and independent `SampleClip`s (`assetId`, `startBeat`, `endBeat`, `offsetSec`, `gain`, `fadeInSec`, `fadeOutSec`, `pitchSemitones`, `loop`, `reverse`). `legacy-main` is the old global buffer. `load_sample({sampleId, trackId})` loads a library sample onto a specific sampler track (loops are sliced on the bar grid, one-shots become one chop); `select_track({trackId})` makes any sampler track the active target for `auto_slice`, `edit_slice`, `batch_edit_slices`, `trigger_slice`, `analyze_slices` and `export_slice_wav`. `edit_slice` accepts `ordinal` (stable slice number) and `keyBinding` (single keyboard trigger); duplicates swap owners. Use `create_test_sample` + `assign_sample_to_track` + `add_sample_clip` for generated samples, `list_track_samples` to inspect assets/clips/cache, and `verify_multisample_engine` to prove two tracks render differently in mix + solo bounces.",
        "10. MIDI: `import_midi` reads a local `.mid` via `filePath` (format 0/1, any PPQ), maps channel 10 / GM drum notes onto the 6 drum lanes, creates a NovaSynth track per melodic channel (voice picked by register), applies tempo/meter/markers and grows the arrangement to fit (max 128 bars). `export_midi` writes a format-1 file with a conductor track (tempo, time signature, markers) and one track per arrangement track; sampler chops export as C1+sliceIndex notes.",
        "11. Automation: `set_automation` with `{trackId, param, points:[{beat,value,curve}]}` creates a drawn envelope for volume/pan/filterCutoff/send. Points use raw units (volume 0-1.4, pan -1..1, cutoff 40-18000 Hz, send 0-1). Drawn automation overrides LFO controllers for that parameter and is rendered identically in `bounce_beat_wav`.",
        "12. Structure: `add_marker` (`kind: 'section'` for colored bands), `set_time_signature`, `set_count_in`, `set_clip_fades` (gain + fadeInBeats/fadeOutBeats per clip), and `apply_template` for complete starter arrangements.",
        "13. Mix console: set faders via `update_daw_track`, tone/dynamics via `set_channel_strip` (EQ3, compressor, parallel `comp.mix`, sends), and master via `set_master_strip`. Use `get_mix_report(render:true)` to check LUFS-I / true peak before delivery.",
        "14. Sidechain pump: `set_channel_strip({trackId: bassId, comp:{enabled:true, sidechainTrackId: kickTrackId, sidechainDepth:0.6, sidechainRelease:0.18, mix:1}})`. Parallel compression: `comp.mix` around 0.4 with makeup.",
        "15. Delivery: `export_stems(scope:'both')` for track + bus stems, `bounce_master` for the limited master, `bounce_selection` for a range. WAV 16/24-bit only (no bundled MP3 encoder). Hub-online renders land in the CrateLab renders folder.",
        "16. Capabilities & QA: call `get_capabilities` before planning. Features that are absent return `code: FEATURE_UNAVAILABLE` and never mutate state; do not retry them. Use `get_runtime_stats` after `stop_audio` to verify voices and graph nodes return to baseline, and `validate_project` before a bounce or hand-off. `get_project_summary`, `get_automation`, `list_markers` and `list_templates` are read-only.",
        "17. Sessions and project files: `list_saved_sessions` returns flat sessions plus version groups. `save_named_session({name})` saves a new version automatically when the name already exists (v1, v2, ...); `load_named_session({id})` or `{name, version?}` (latest by default) restores audio, tracks, clips, FX, mixer, automation and markers; `delete_named_session({id})` or `{name, version?|allVersions?}` deletes individual versions or a whole group. Saved sessions live on disk in the CrateLab session folder (default ~/CrateLabSessions) and survive Spotify updates/IndexedDB wipes; legacy same-name sessions are normalized into versions and legacy IndexedDB records are imported read-only on boot without touching their audio. `export_project_json({outputPath?, includeAudio?, includeData?})` writes/returns a `.cratelab.json` document; `load_project_json({filePath|json})` restores one.",
        "18. Performance & render cache: on a heavy arrangement run `render_performance_mix({mode:'full'|'sections', quality:'draft'|'studio', chunkBars, wait})`; cached sections are used automatically while uncached sections render live. Cached playback is pre-master and the live master strip still applies. `set_playback_mode` remains available for compatibility, but no manual mode switch is required. `get_render_status` shows live-vs-performance playback, render progress, per-beat-chunk cache readiness, quality, cache bytes, errors and frozen tracks. `freeze_track({trackId})` caches that track's source + channel strip pre-routing, so faders, pans and bus FX stay live; `unfreeze_track({trackId})` returns it to live synthesis. `clear_render_cache` stops cached playback and reclaims bytes. Any edit invalidates the affected cache.",
        "19. Tempo map: `get_tempo_map` / `set_tempo_map({bpm, points:[{beat,bpm,curve:'step'|'linear'}], clear})` control the global variable-BPM map (one point at beat 0 = fixed tempo). Note timing stays beat-based; sampler/drum/synth events, metronome, swing and note gates follow the map, and MIDI export writes tempo events at map points. Audio clips are NOT automatically time-stretched in this phase: their playback rate never changes, so changing tempo does not warp the source audio (clip beat bounds gate how much audio is used).",
        "20. Composition: `get_chord_track` / `set_chord_track` manage the project chord track (key, scale, events as symbols or root/quality, reusable chord sets, pad perform). `generate_chords` writes a deterministic, voice-led progression from a preset or scale degrees to a synth track; `detect_chords` reads sustained notes back into chord events. Note tools: `arpeggiate`, `strum_notes`, `note_repeat`, `quantize_notes` (strength + swing), `humanize_notes` (seeded), `set_note_expression` (probability/ratchet/flam/swing) and `fit_notes_to_scale`. Grooves: `list_grooves`, `extract_groove`, `apply_groove` (synth notes or drum grids). `set_drum_dynamics` controls per-step velocity, probability and micro-timing. All expression is deterministic per absolute song step so bounced WAVs match live playback.",
        "21. Automation modes, clips, macros and modulation: `set_automation_mode` selects read/write/latch/touch/trim recording for live fader/pan/send/filter moves. `set_automation_clip` creates repeating local-beat automation blocks (override drawn lanes inside their range). `create_macro`/`set_macro`/`remove_macro` map one knob to track parameter ranges (linear/log); `set_mod_route` routes an LFO or macro into a parameter with add/multiply/replace; `link_parameter` makes one parameter follow another. `get_automation` returns all of these, and `validate_project` checks track references and ranges.",
      ].join("\n");
      return reply(id, {
        contents: [{ uri, mimeType: "text/markdown", text: guideText }],
      });
    }
    return replyError(id, -32602, `Unknown resource URI: ${uri}`);
  }

  if (method === "tools/call") {
    const name = params?.name;
    const args = { ...(params?.arguments || {}) };

    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) {
      return reply(id, {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              { ok: false, code: "UNKNOWN_TOOL", error: `Unknown tool '${name}'.` },
              null,
              2
            ),
          },
        ],
        isError: true,
      });
    }
    const argError = validateToolArguments(tool, params?.arguments);
    if (argError) {
      return reply(id, {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              { ok: false, code: "INVALID_ARGUMENT", tool: name, error: argError },
              null,
              2
            ),
          },
        ],
        isError: true,
      });
    }

    // Node-side file bridging for MIDI: the browser UI cannot read local paths,
    // so the MCP process reads the file and forwards base64.
    if (name === "import_midi" && args.filePath) {
      try {
        args.dataBase64 = fs.readFileSync(String(args.filePath)).toString("base64");
      } catch (err) {
        return reply(id, {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ok: false,
                error: `Cannot read MIDI file '${args.filePath}': ${err.message}`,
              }),
            },
          ],
          isError: true,
        });
      }
      delete args.filePath;
    }
    if (name === "load_project_json" && args.filePath) {
      try {
        args.json = fs.readFileSync(String(args.filePath), "utf8");
        delete args.filePath;
      } catch (err) {
        return reply(id, {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { ok: false, code: "INVALID_ARGUMENT", error: `Cannot read project file: ${err.message}` },
                null,
                2
              ),
            },
          ],
          isError: true,
        });
      }
    }
    if (name === "export_project_json" && args.outputPath && args.includeData === undefined) {
      args.includeData = false;
    }
    if (name === "import_sample_audio" && args.filePath) {
      try {
        const filePath = String(args.filePath);
        args.dataBase64 = fs.readFileSync(filePath).toString("base64");
        if (!args.fileName) args.fileName = path.basename(filePath);
        delete args.filePath;
      } catch (err) {
        return reply(id, {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { ok: false, code: "INVALID_ARGUMENT", error: `Cannot read audio file: ${err.message}` },
                null,
                2
              ),
            },
          ],
          isError: true,
        });
      }
    }
    if (name === "export_midi" && args.outputPath && args.includeData === false) {
      // The UI has to send the bytes back for us to write them to disk.
      delete args.includeData;
    }

    const toolTimeoutMs =
      name === "capture_spotify_audio"
        ? Math.max(15000, (Number(args.durationSeconds || 8) + 8) * 1000)
        : name === "isolate_stems"
        ? 120000
        : name === "listen_and_analyze" ||
          name === "bounce_beat_wav" ||
          name === "bounce_master" ||
          name === "bounce_selection" ||
          name === "export_stems" ||
          name === "get_mix_report" ||
          name === "render_performance_mix" ||
          name === "freeze_track"
        ? 180000
        : 15000;
    const timeoutMs = Math.min(toolTimeoutMs, MAX_COMMAND_TIMEOUT_MS);

    const result = await callHubCommand(name, args, timeoutMs);

    if (name === "export_project_json" && result.ok !== false && args.outputPath && result.projectJson) {
      try {
        fs.writeFileSync(String(args.outputPath), result.projectJson);
        result.outputPath = args.outputPath;
      } catch (err) {
        result.outputWriteError = String(err);
      }
      if (args.includeData === false) delete result.projectJson;
    }
    if (name === "export_midi" && result.ok !== false && args.outputPath && result.dataBase64) {
      try {
        fs.writeFileSync(String(args.outputPath), Buffer.from(result.dataBase64, "base64"));
        result.outputPath = args.outputPath;
      } catch (err) {
        result.outputWriteError = String(err);
      }
      if (args.includeData === false) delete result.dataBase64;
    }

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
