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
  projectValidation: {
    available: true,
    detail: "Structural project checks (slice indices, buses, bars, patterns).",
  },
  runtimeStats: {
    available: true,
    detail: "Voice/FX-graph/heap census for leak checks (get_runtime_stats).",
  },
  notation: {
    available: true,
    detail:
      "Score/notation editor with MIDI round-trip, MusicXML 4.0/SVG export and printing (get_score, export_score).",
  },
  videoSync: {
    available: true,
    detail:
      "Local video import, frame-accurate transport sync, offset/scrub and audio-for-video BWF + cue-sheet export (get_video_state, set_video_sync, export_video_audio).",
  },
  multichannelExport: {
    available: true,
    detail:
      "Multichannel WAV export with WAVE speaker masks and open AmbiX (ACN/SN3D) ambisonics 1st–3rd order. Dolby Atmos object authoring/certification is not available.",
  },
  localLoopLibrary: {
    available: true,
    detail: "Local-only loop import/tag/search/audition/load; no cloud marketplace.",
  },
  controllerPresets: {
    available: true,
    detail:
      "Web MIDI controller presets, learn and monitor for common hardware (list_controller_presets).",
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
