/**
 * Human-facing copy for the Fusion FX node manual. Parameters, defaults,
 * ranges and options come from NODE_DEFINITIONS so the in-app guide can never
 * drift out of sync with what the engine actually builds.
 */

import { NODE_DEFINITIONS } from "../audio/NodeDefinitions";
import type { NodeCategory, NodeType } from "../types";

export interface FxManualEntry {
  /** One-line description shown in the collapsed node header. */
  summary: string;
  /** What the node is useful for. */
  use: string;
  tips?: string[];
}

export const FX_CATEGORY_LABELS: Record<NodeCategory, string> = {
  routing: "Routing & I/O",
  space: "Space & Modulation",
  tone: "Filters & Tone",
  character: "Character & Grit",
  dynamics: "Dynamics",
};

export const FX_CATEGORY_ORDER: NodeCategory[] = [
  "routing",
  "space",
  "tone",
  "character",
  "dynamics",
];

export const FX_MANUAL_ENTRIES: Record<NodeType, FxManualEntry> = {
  input: {
    summary: "The audio entering this FX bus.",
    use: "Start every graph here. Tracks routed to this FX bus arrive at this node.",
    tips: ["A bus graph can have several branches; this output can feed more than one input."],
  },
  output: {
    summary: "The processed bus return to the song.",
    use: "Finish every graph here. It sums the processed wet path and returns it to the main mix.",
    tips: [
      "Master is the FX-bus return level, not the song's master fader.",
      "Soft Limiter catches spikes; leave it on unless you are deliberately clipping a parallel path.",
    ],
  },
  gain: {
    summary: "Clean utility gain and stereo pan.",
    use: "Trim level before a nonlinear node, or place a signal in the stereo field.",
    tips: ["Use it before saturation or compression when the drive amount depends on input level."],
  },
  mixer: {
    summary: "Two-input equal-power blend for parallel processing.",
    use: "Merge Input A and Input B. Patch dry audio into A and the processed duplicate into B — or use any two parallel chains you want to blend.",
    tips: [
      "A ↔ B is equal-power: 0 = A only, 0.5 = equal blend, 1 = B only.",
      "Keep one path truly dry and the other genuinely processed to avoid comb filtering.",
      "For simple per-effect wet/dry, the effect's own Wet Mix is usually enough. Use this node when you need separate chains.",
    ],
  },
  meter: {
    summary: "Pass-through oscilloscope or spectrum analyser.",
    use: "Watch the signal at any point without changing the sound.",
    tips: ["Meters can sit on a branch and do not need to feed Master Out."],
  },
  reverb: {
    summary: "Convolution reverb with five spaces and a wet/dry mix.",
    use: "Add room, plate, cave, shimmer or spring space. Damping darkens the tail; Pre-Delay keeps transients dry.",
    tips: [
      "For a clean parallel reverb, set this node's Wet Mix to 1 and blend the whole chain with a Wet/Dry Merge.",
      "Long decay + low damping can build up low-mid energy. High-pass or EQ before the reverb if needed.",
    ],
  },
  delay: {
    summary: "Tempo-synced stereo ping-pong delay.",
    use: "Echoes locked to the project tempo. Sync sets the note value; Feedback creates repeats; Hi-Cut darkens each pass.",
    tips: ["Dotted values create movement; keep feedback below the point where repeats run together."],
  },
  chorus: {
    summary: "Juno-style stereo chorus.",
    use: "Widen and thicken pads, keys and vocals without a long tail.",
    tips: ["Subtle depth and 35–55% Wet Mix is usually enough; more can smear transients."],
  },
  flanger: {
    summary: "Short modulated delay with feedback.",
    use: "Jet sweeps, metallic movement and dramatic stereo motion.",
    tips: ["Feedback high + slow rate makes a strong jet; ease off on busy arrangements."],
  },
  phaser: {
    summary: "Four-stage all-pass phase sweep.",
    use: "Psychedelic swirls, vocal movement and liquid pads.",
    tips: ["Center sets the sweep's home frequency; Sweep sets how far it travels."],
  },
  filter: {
    summary: "One state-variable filter: low-pass, high-pass, band-pass or notch.",
    use: "Shape tone, remove rumble, isolate a band or create a resonant peak.",
    tips: ["High resonance can self-emphasize a note; automate or use modest Q on broad material."],
  },
  autofilter: {
    summary: "LFO-driven filter sweep.",
    use: "Rhythmic or breathing movement on pads, loops and buses.",
    tips: ["The LFO runs free and is not tempo-synced; use slower rates for ambience, faster rates for movement."],
  },
  eq3: {
    summary: "Fixed three-band EQ.",
    use: "Fast tone shaping: Low 120 Hz, Mid 1.2 kHz and High 6.5 kHz.",
    tips: ["Small moves add up. Cut before boosting when a bus feels muddy or harsh."],
  },
  midside: {
    summary: "True mid/side matrix with center and side gain.",
    use: "Focus vocals, widen synths, or tame a wide reverb without collapsing the center.",
    tips: [
      "Center (Vocals) controls the mono mid; Sides (Width) controls the stereo difference.",
      "Vocal Air HP high-passes the mid path — raise it to clear low rumble while keeping the center present.",
    ],
  },
  saturation: {
    summary: "Tape, tube, fuzz or hard-clip saturation.",
    use: "Add harmonic density, glue and edge. Drive sets the amount; Tone LP tames the top.",
    tips: ["Use a Wet/Dry Merge around a hot saturation chain for parallel grit without losing the clean transient."],
  },
  lofi: {
    summary: "Bitcrush, dust low-pass, vinyl crackle and tape wobble.",
    use: "Dusty SP-404 colour, degraded loops and lo-fi atmosphere.",
    tips: [
      "Vinyl Noise is gated while the live engine is silent, so it will not hiss on pause.",
      "Lower Bit Depth and Dust LP together for obvious destruction; use crackle gently.",
    ],
  },
  ringmod: {
    summary: "Ring modulation with a tunable carrier.",
    use: "Metallic, robotic and bell-like sidebands.",
    tips: ["Carrier sets the sideband spacing. Keep Wet Mix low if you want the original pitch to stay readable."],
  },
  tremolo: {
    summary: "Amplitude tremolo or stereo auto-pan.",
    use: "Rhythmic volume movement or left/right motion.",
    tips: ["With Auto-Pan on, Depth controls pan movement; with it off, Depth controls amplitude tremolo."],
  },
  compressor: {
    summary: "Punch compressor with threshold, ratio and makeup.",
    use: "Control dynamics, glue a bus or increase density.",
    tips: [
      "For parallel compression, put this on one branch and blend against the dry branch with Wet/Dry Merge.",
      "Attack faster than ~5 ms can soften transients; slower attacks preserve punch.",
    ],
  },
  autotune: {
    summary: "Real-time monophonic pitch correction to a key and scale.",
    use: "Correct vocals, vocal chops and monophonic bass/lead/flute lines. Pick Key + Scale (or Chromatic), then set Retune Speed, Humanize and Vibrato Preserve.",
    tips: [
      "Monophonic only: chords and polyphonic material are not detected reliably and should use the Studio Auto-Tune path instead.",
      "Short Retune Speed is the hard-tune sound; longer settings glide like natural corrective tuning. Note Transition controls the glide between target notes.",
      "Correction Range is the maximum distance from the nearest allowed note. Notes outside it pass through cleanly.",
      "Live mode uses a pitch-synchronous delay line and does not shift formants; use the Studio Auto-Tune path for formant-preserving correction of a slice or sample.",
      "The node adds about 512 frames of ScriptProcessor buffering plus a fraction of the detected period of latency. It runs the same DSP in live playback and offline bounce.",
    ],
  },
  sidechain: {
    summary: "Tempo-synced ducking pump.",
    use: "Create the classic kick-driven pumping effect on pads, basses or full buses.",
    tips: [
      "This is an LFO-shaped pump, not a keyed compressor — it ducks on a musical division even when no kick is present.",
      "Use a parallel merge with a dry path if you want the pump without losing all the body.",
    ],
  },
};

export interface FxManualRecipe {
  name: string;
  steps: string;
}

export const FX_MANUAL_RECIPES: FxManualRecipe[] = [
  {
    name: "Parallel compression",
    steps:
      "Split the bus: dry → Merge A; dry → Punch Comp → Merge B. Blend A ↔ B around 0.35–0.55, then trim Out Gain.",
  },
  {
    name: "Vocal halo",
    steps:
      "Input → Vocal / Mid-Side → Convolver Reverb (shimmer or hall) → Merge B; dry → Merge A. Keep mostly dry (0.2–0.35) and use a little chorus on the wet path for width.",
  },
  {
    name: "Dub throw",
    steps:
      "Input → SVF Filter (band-pass) → Ping-Pong Delay (3/16 or 3/8) → Convolver Reverb → Master Out. Increase Feedback for longer throws.",
  },
  {
    name: "Dusty crate loop",
    steps:
      "Input → Vinyl & Bitcrush → 3-Band EQ → Punch Comp → Master Out. Keep Bit Depth around 10–12 and crackle subtle.",
  },
  {
    name: "Pumping pad bus",
    steps:
      "Input → Sidechain Pump → Master Out for full pump, or blend a dry branch with a Wet/Dry Merge to keep the pad's attack.",
  },
  {
    name: "Stereo fix",
    steps:
      "Input → Vocal / Mid-Side → 3-Band EQ → Master Out. Raise Center until the vocal sits, then widen Sides carefully.",
  },
];

export const FX_SIGNAL_FLOW_STEPS: string[] = [
  "Node FX edits one FX bus at a time. Choose the bus above the graph, then patch left to right.",
  "The Sampler In node is the wet signal arriving from tracks routed to this bus. The Master Out node is the bus return to the song.",
  "Drag an output dot to an input dot to patch. Outputs can fan out; two-input nodes (Wet/Dry Merge) accept A and B.",
  "Bypass a node to compare instantly; delete heals the chain. Open a node to edit its parameters in the inspector.",
];

export const FX_NODE_COUNT = Object.keys(NODE_DEFINITIONS).length;
