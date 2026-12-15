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
    detail: "Built-in pack catalog with licence metadata (procedural demo loop + local drum kits).",
  },
  libraryFullBrowser: {
    available: false,
    detail: "Full sample-library browser / IndexedDB asset store is not merged in this build.",
  },
  multiSampleClips: {
    available: false,
    detail: "Per-track/per-clip sample buffers are not merged; every sampler track shares the loaded buffer.",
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
    available: false,
    detail: "Drawn per-parameter automation lanes are not merged in this build.",
  },
  markers: {
    available: true,
    detail: "Named arrangement markers are stored in the project session and project JSON.",
  },
  mixerChannelStrip: {
    available: true,
    detail: "Volume, pan, stereo width, mute, solo and FX-bus routing are controllable. EQ/compressor strips are not merged.",
  },
  mixerEqComp: {
    available: false,
    detail: "Per-channel EQ3/compressor strips are not merged in this build.",
  },
  stems: {
    available: false,
    detail: "Per-track/bus stem export is not merged; use bounce_beat_wav for the master.",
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
