export interface Capability {
  available: boolean;
  detail: string;
}

/**
 * Honest feature flags for the current build. `get_capabilities` exposes this to
 * MCP clients so an agent can plan around features that have not merged yet
 * instead of discovering them through failed calls.
 */
export const AGENT_CAPABILITIES: Record<string, Capability> = {
  libraryCatalog: {
    available: true,
    detail: "126 original built-in assets in five packs, each with licence, source and author metadata.",
  },
  libraryFullBrowser: {
    available: true,
    detail: "Full sample-library browser with packs, search, preview, imports and IndexedDB persistence (named sessions + audio use the persistent filesystem store).",
  },
  multiSampleClips: {
    available: true,
    detail: "Per-track and per-clip sample assets, timeline clips, fades and live/offline playback.",
  },
  midiExport: {
    available: true,
    detail: "Exports the current arrangement (sampler, synth and drum tracks) as a Standard MIDI File.",
  },
  midiImport: {
    available: true,
    detail: "Imports SMF notes into synth tracks or GM drum notes into drum tracks.",
  },
  automationControllers: {
    available: true,
    detail: "LFO/pump MOD controllers target volume, pan or synth filter cutoff.",
  },
  automationLanes: {
    available: true,
    detail: "Drawn volume/pan/filter/send automation lanes play live and in bounces.",
  },
  tempoMap: {
    available: true,
    detail:
      "Global variable-BPM tempo map (step/ramp points) drives live and offline beat-based scheduling, MIDI tempo export and render-cache invalidation. Audio clips are not auto-warped in this phase.",
  },
  markers: {
    available: true,
    detail: "Named arrangement markers are stored in the project session and project JSON.",
  },
  mixerChannelStrip: {
    available: true,
    detail: "Trim, EQ3, compressor, sends, fader, pan, width, mute, solo and FX-bus routing.",
  },
  mixerEqComp: {
    available: true,
    detail: "Per-channel EQ3 and compressor strips, sidechain ducking and send returns.",
  },
  mixSnapshots: {
    available: true,
    detail: "A/B mix snapshots capture and recall faders, strips, master and returns.",
  },
  mastering: {
    available: true,
    detail: "Master chain with DC blocker, limiter, LUFS metering, normalization and true-peak ceiling.",
  },
  stems: {
    available: true,
    detail: "Per-track and per-bus WAV stems, 16/24-bit, plus range bounces.",
  },
  templates: {
    available: true,
    detail: "Five arrangement templates that only use shipping features.",
  },
  chordTrack: {
    available: true,
    detail: "Chord track with key/scale, reusable chord sets, pad perform and live chord audition.",
  },
  chordGeneration: {
    available: true,
    detail: "Deterministic chord progression generation from scale-degree presets with voice leading, rhythm patterns and seeded inversions.",
  },
  chordDetection: {
    available: true,
    detail: "Detects chords from sounding synth notes and writes them to the chord track.",
  },
  grooveTemplates: {
    available: true,
    detail: "Groove extraction from synth notes/drum grids, built-in MPC/triplet/boom-bap templates and apply with timing/velocity strength.",
  },
  noteTransforms: {
    available: true,
    detail: "Arpeggiator, strum, note repeat, probability, ratchet/flam, per-note swing, deterministic humanize, strength quantize and scale fitting.",
  },
  drumDynamics: {
    available: true,
    detail: "Per-step drum velocity, probability and micro-timing that play live and in every offline render.",
  },
  automationRecording: {
    available: true,
    detail: "Write/latch/touch/trim automation recording into drawn envelopes, with read mode as a strict no-op.",
  },
  automationClips: {
    available: true,
    detail: "Self-contained repeating automation blocks with local beat points and repeat counts.",
  },
  macroControls: {
    available: true,
    detail: "Macro knobs mapped to per-track parameter ranges with linear or logarithmic curves.",
  },
  modulationMatrix: {
    available: true,
    detail: "LFO/macro routes into any track parameter plus one-way parameter links, resolved live and offline.",
  },
  projectValidation: {
    available: true,
    detail: "Structural project checks (slice indices, buses, bars, patterns, note expression, automation ranges).",
  },
  runtimeStats: {
    available: true,
    detail: "Voice/FX-graph/heap census for leak checks (get_runtime_stats).",
  },
};

export function capabilitySnapshot() {
  return {
    version: "2.1.0",
    features: AGENT_CAPABILITIES,
    notes: [
      "Unavailable features return code=FEATURE_UNAVAILABLE and never mutate project state.",
      "Use get_studio_state for live state and get_capabilities for build capabilities.",
    ],
  };
}
