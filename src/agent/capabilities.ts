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
  samplerMapping: {
    available: true,
    detail:
      "Multisample zones with velocity layers, round robin, key/velocity ranges, crossfade loops, per-zone filter/LFO/start-end modulation, granular mode (fixed/scan/cloud, grain/spray/pitch/reverse/window/pan), drum layering, choke groups, pad performance, chord sets and JSON/SFZ import/export.",
  },
  sampleTools: {
    available: true,
    detail:
      "Offline non-destructive sample editing: WSOLA/phase-vocoder time-stretch, pitch shift, formant shift, band-limited resample, TPDF/noise-shaped dither and a command stack applied from the sampler UI.",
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
    detail: "A/B mix snapshots capture and recall faders, strips, master, returns and the routing matrix.",
  },
  routingGroups: {
    available: true,
    detail: "Nested group buses, VCA faders, a per-source routing matrix, solo/mute propagation and drum multi-out lane routing.",
  },
  delayCompensation: {
    available: true,
    detail: "Declared strip/group insert latency is materialized and every shorter serial/parallel/nested path is delay-compensated in live playback and offline bounces.",
  },
  mastering: {
    available: true,
    detail: "Master chain with DC blocker, limiter, LUFS metering, normalization and true-peak ceiling.",
  },
  dynamicsDsp: {
    available: true,
    detail:
      "Real AudioWorklet dynamics: dynamic EQ, 3-band compressor, transient shaper, de-esser, gate/expander, lookahead true-peak limiter and mastering chain. Requires an AudioWorklet-capable context; otherwise the call fails with DYNAMICS_WORKLET_UNAVAILABLE.",
  },
  dynamicsMetering: {
    available: true,
    detail:
      "Spectrum, phase correlation, mid/side, dynamic range, per-band levels, true peak and per-node gain reduction; get_dynamics_report returns the rendered master analysis.",
  },
  creativeFx: {
    available: true,
    detail:
      "IR convolution with five real licensed impulse responses, tape/console, amp simulation with a real 4x12 cabinet IR, bitcrusher, channel vocoder, pitch correction with live report, granular and spectral AudioWorklets. Requires an AudioWorklet-capable context; otherwise calls fail with CREATIVE_WORKLET_UNAVAILABLE.",
  },
  fxParamAutomation: {
    available: true,
    detail:
      "Beat-based automation for every numeric FX-node parameter, evaluated live and scheduled for offline renders (native AudioParams plus a per-quantum timeline for the dynamics worklet).",
  },
  stems: {
    available: true,
    detail: "Per-track and per-bus WAV stems, 16/24-bit, plus range bounces.",
  },
  templates: {
    available: true,
    detail: "Five arrangement templates that only use shipping features.",
  },
  patternsAndScenes: {
    available: true,
    detail:
      "Named per-track pattern libraries, pattern arrangement clips with per-clip overrides/automation, scene launcher with quantized launch/stop and follow actions, performance mode and scene capture.",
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
    detail: "LFO/macro routes into any track parameter plus one-way parameter links, resolved live and offline.",  },
  projectValidation: {
    available: true,
    detail: "Structural project checks (slice indices, buses, bars, patterns, note expression, automation ranges).",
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
  sampleIntelligence: {
    available: true,
    detail:
      "BPM/beat-grid (downbeat, meter, confidence, alternatives), key (Krumhansl-Kessler major/minor + tuning + mode-ambiguity), monophonic audio-to-MIDI notes, drum lane transcription, groove/swing extraction, loudness/spectral summary, auto tags and role. Analyse single samples or the whole library; results persist per asset.",
  },
  smartCollections: {
    available: true,
    detail:
      "Automatic smart collections derived from stored analyses (loops, one-shots, drum families, bass/keys/pads/vocals/fx, tempo bands, keys, bright/dark, swung, mono/wide), plus harmonic/timbral similarity and exact/near duplicate detection.",
  },
  deliveryFormats: {
    available: true,
    detail:
      "In-browser delivery: WAV 16/24-bit PCM and 32-bit float, FLAC 16/24-bit (bit-exact encoder verified against the reference flac decoder), Ogg Opus and AAC-LC where the browser exposes a codec; true-peak limiting, BS.1770 LUFS normalisation, TPDF/noise-shaped dither, WAV LIST/INFO + FLAC VORBIS_COMMENT metadata, presets and batch naming. MP3 is unavailable (no royalty-free in-browser encoder; LAME is LGPL and not vendored) and fails closed with FEATURE_UNAVAILABLE.",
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
