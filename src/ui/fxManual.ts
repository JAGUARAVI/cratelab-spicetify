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
  creative: "Creative & Pitch",
};

export const FX_CATEGORY_ORDER: NodeCategory[] = [
  "routing",
  "space",
  "tone",
  "character",
  "dynamics",
  "creative",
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
  dyneq: {
    summary: "Three-band dynamic EQ with per-band threshold, ratio and range.",
    use: "Tame boomy lows, boxy mids or harsh air only when the band exceeds its threshold; quiet material passes untouched.",
    tips: [
      "Range caps how far a band can cut, which keeps the move musical.",
      "Band toggles let you audition one detector at a time without deleting the band.",
      "The per-band gain-reduction readout is live in the inspector.",
    ],
  },
  multiband: {
    summary: "Linkwitz-Riley 3-band compressor with independent band controls.",
    use: "Glue a full mix or control one problem range without pumping the whole signal. Each band has its own threshold, ratio, attack, release, makeup and gain-reduction meter.",
    tips: [
      "Set the splits around the material: 120 Hz / 2.5 kHz is a good full-mix start.",
      "Solo a band by pulling its makeup down and listening to the rest — or watch the per-band GR meters.",
      "Mix below 1 for parallel multiband compression.",
    ],
  },
  transient: {
    summary: "Transient attack and sustain shaper.",
    use: "Add snap to drums, shorten roomy tails, or soften an over-picked guitar without changing level.",
    tips: [
      "Attack raises the leading edge; Sustain with a positive value shortens the body.",
      "Fast/Slow set the two envelope detectors; keep Fast around 1–3 ms and Slow around 50–100 ms for drums.",
    ],
  },
  deesser: {
    summary: "Split or broadband de-esser.",
    use: "Reduce sibilance around 5–9 kHz. Split mode only ducks the sibilance band, keeping the vocal body intact.",
    tips: [
      "Split is the transparent default; Broadband behaves like a full-band vocal duck.",
      "Set the frequency to the centre of the harshness, not the highest audible hiss.",
    ],
  },
  gate: {
    summary: "Gate / downward expander with hysteresis, hold and sidechain HPF.",
    use: "Remove bleed between hits, tighten room mics, or expand quiet noise downward.",
    tips: [
      "Hysteresis stops chatter around the threshold; Hold keeps fast decays open.",
      "Gate mode closes to −Range; Expander mode uses the ratio for a gentler slope.",
    ],
  },
  limiter: {
    summary: "Lookahead true-peak limiter with 4× inter-sample detection.",
    use: "Final ceiling for a bus or master. Reports real gain reduction and the measured output true peak.",
    tips: [
      "Leave 4–6 ms of lookahead for transparent peaks; shorter lookahead is punchier but can dull transients.",
      "The ceiling is dBTP, not sample peak — it catches inter-sample overs that a sample meter misses.",
    ],
  },
  mastering: {
    summary: "Mastering chain: trim → shelves → glue compressor → M/S width → true-peak limiter.",
    use: "One-node final polish for a finished mix, with a real loudness/peak stage instead of a chain of approximations.",
    tips: [
      "Use small shelf moves (≤3 dB) and 1–3 dB of glue reduction.",
      "Width 0 collapses to dual mono; 2 is very wide.",
      "The limiter reports gain reduction and output dBTP to the inspector.",
    ],
  },
  convolution: {
    summary: "Convolution reverb loaded with real measured impulse responses.",
    use: "Place a source in an actual hotel ballroom, the Pantheon, a metal plate or a spring tank. IR Length shortens the captured tail; Damping and Low Cut shape it after convolution.",
    tips: [
      "These are real captures, not generated noise. Pre-Delay keeps the dry transient clear before the room speaks.",
      "For a send, set Wet Mix high and use the bus fader; for an insert, 20–35% is usually plenty.",
      "Shorten IR Length for a tighter room and less CPU; the tail is truncated with a click-free fade.",
    ],
  },
  tape: {
    summary: "Tape saturation with head bump, HF loss and wow/flutter.",
    use: "Warm up drums and buses, add harmonic density, or emulate a worn cassette.",
    tips: [
      "Drive sets the nonlinear amount; the output is compensated so the level stays usable.",
      "Wow and Flutter modulate a real delay line — keep them tiny for glue, larger for lo-fi wobble.",
    ],
  },
  console: {
    summary: "Console-style preamp saturation with transformer weight and air.",
    use: "Add iron/transformer color, gentle low-mid weight and a lifted top on a bus or vocal.",
    tips: [
      "Transformer adds low-end weight; Air adds a high shelf after the nonlinear stage.",
      "Blend with Wet Mix for parallel console grit instead of committing the whole signal.",
    ],
  },
  amp: {
    summary: "Guitar/bass amp simulator with a real 4x12 cabinet IR.",
    use: "Turn a DI or sampler output into an amplified tone: input gain → tube preamp → tone stack → power-amp clip → cabinet convolution.",
    tips: [
      "The 4x12 IR is a real SM57 capture of a Vintage-30 cabinet; Direct / No Cab is useful for bass or when you will add your own cab.",
      "Lower Input Gain for clean edge, raise it and pull Mid for high-gain sounds. Master controls the output level.",
      "Amp output is loud; trim with Master before the bus fader.",
    ],
  },
  bitcrusher: {
    summary: "Bit-depth quantisation plus sample-rate reduction and dither.",
    use: "8-bit grit, telephone bandwidth, digital dust and glitch textures.",
    tips: [
      "Sample Divide lowers the effective sample rate; Bit Depth sets the quantisation steps.",
      "Raise Dither to soften the quantisation noise instead of leaving hard stair-steps.",
    ],
  },
  vocoder: {
    summary: "Two-input channel vocoder with a real filter bank.",
    use: "Input 0 is the carrier (synth/noise), input 1 is the modulator (voice). Leave input 1 unpatched to self-vocode the carrier for a robotic tone.",
    tips: [
      "More bands = more intelligible, fewer bands = chunkier and more robotic.",
      "Formant Shift moves the carrier bands without moving the modulator envelopes; use it to fit a voice to a different register.",
    ],
  },
  pitchcorrect: {
    summary: "YIN pitch detection with scale snap and real pitch shifting.",
    use: "Correct a vocal or instrument to a key/scale, or hard-tune it as an effect. The node reports the detected pitch and target note.",
    tips: [
      "Strength blends the correction; Speed sets how quickly the shifter follows. High speed + full strength gives the classic instant snap.",
      "Tolerance ignores small deviations so natural vibrato survives. Chromatic disables scale snapping.",
      "Pitch correction is monophonic: polyphonic material will produce unstable detection.",
    ],
  },
  granular: {
    summary: "Stereo granular cloud with grain size, density, pitch and spray.",
    use: "Turn sustained material into clouds, stutters, octave shimmer and texture.",
    tips: [
      "Position scans the rolling buffer; lower values reach further back in time.",
      "Short grains + high density = stutter; long grains + low density = smeared cloud.",
      "Spray randomises grain start times for a wider, less periodic cloud.",
    ],
  },
  spectral: {
    summary: "STFT spectral freeze, smear, robot phase and spectral shift.",
    use: "Freeze a moment into a pad, smear transients into air, flatten phase for a robot voice, or shift the spectrum by semitones.",
    tips: [
      "Freeze blends the held spectrum; at 100% the input’s spectrum is frozen (output still evolves through overlap-add).",
      "Larger FFT sizes are smoother and more latent; 512 is snappier for rhythmic material.",
      "Spectral Shift moves energy by semitones without changing duration — great for octave ghosts.",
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
  {
    name: "Real room send",
    steps:
      "Input → IR Convolution (Royal Ballroom), Wet Mix 100%, Return Gain 1 → Master Out. Feed it from a bus send and keep the dry track fader untouched so the room stays behind the source.",
  },
  {
    name: "Hard-tune vocal",
    steps:
      "Input → Pitch Correction (Key of the song, Major/Minor, Strength 100%, Speed 0.8, Tolerance 5¢) → Console Preamp → Master Out. Open the inspector’s Pitch Report to confirm the detected/target note.",
  },
  {
    name: "Granular texture",
    steps:
      "Input → Granular Cloud (Position 0.6, Size 100 ms, Density 24, Spray 0.25) → IR Convolution (Vintage Plate, 30%) → Master Out. Automate Position or Wet Mix for evolving clouds.",
  },
];

export const FX_SIGNAL_FLOW_STEPS: string[] = [
  "Node FX edits one FX bus at a time. Choose the bus above the graph, then patch left to right.",
  "The Sampler In node is the wet signal arriving from tracks routed to this bus. The Master Out node is the bus return to the song.",
  "Drag an output dot to an input dot to patch. Outputs can fan out; two-input nodes (Wet/Dry Merge) accept A and B.",
  "Bypass a node to compare instantly; delete heals the chain. Open a node to edit its parameters in the inspector.",
];

export const FX_NODE_COUNT = Object.keys(NODE_DEFINITIONS).length;
