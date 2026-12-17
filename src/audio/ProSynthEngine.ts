import { SynthPatch, SynthSlideCurve, SynthStep, SynthVoiceType } from "../types";

export interface SynthPresetMeta {
  id: SynthVoiceType;
  name: string;
  category: "Bass" | "Pad" | "Keys" | "Lead" | "Pluck";
  patch: SynthPatch;
}

const BASE_PATCH: SynthPatch = {
  oscAWave: "sawtooth",
  oscAOctave: 0,
  oscASemi: 0,
  oscADetune: 0,
  oscALevel: 0.75,
  unisonVoices: 3,
  unisonDetune: 12,
  stereoSpread: 0.65,

  oscBWave: "triangle",
  oscBOctave: 0,
  oscBSemi: 0,
  oscBDetune: 5,
  oscBLevel: 0.35,
  fmAmount: 0,
  subLevel: 0.25,
  noiseLevel: 0,

  filterType: "lowpass",
  filterCutoff: 2400,
  filterRes: 1.8,
  filterDrive: 0.15,
  filterEnvAmount: 1800,
  filterAttack: 0.02,
  filterDecay: 0.35,
  filterSustain: 0.35,
  filterRelease: 0.35,

  ampAttack: 0.015,
  ampDecay: 0.25,
  ampSustain: 0.72,
  ampRelease: 0.32,

  lfoRate: 1.8,
  lfoDepth: 0.12,
  lfoTarget: "filter",
  glideMs: 0,
  chorusMix: 0.25,
  shimmerMix: 0,
};

export const SYNTH_PRESET_LIST: SynthPresetMeta[] = [
  {
    id: "moog808",
    name: "Moog Sub 808",
    category: "Bass",
    patch: {
      ...BASE_PATCH,
      oscAWave: "sine",
      oscALevel: 0.9,
      unisonVoices: 1,
      unisonDetune: 0,
      stereoSpread: 0,
      oscBWave: "triangle",
      oscBOctave: 1,
      oscBLevel: 0.28,
      subLevel: 0.55,
      filterCutoff: 260,
      filterRes: 2.2,
      filterDrive: 0.38,
      filterEnvAmount: 650,
      filterAttack: 0.004,
      filterDecay: 0.14,
      filterSustain: 0.1,
      ampAttack: 0.006,
      ampDecay: 0.28,
      ampSustain: 0.72,
      ampRelease: 0.22,
      lfoDepth: 0,
      glideMs: 65,
      chorusMix: 0,
    },
  },
  {
    id: "donSub",
    name: "Don Reese Sub",
    category: "Bass",
    patch: {
      ...BASE_PATCH,
      oscAWave: "supersaw",
      oscALevel: 0.78,
      unisonVoices: 5,
      unisonDetune: 18,
      stereoSpread: 0.45,
      oscBWave: "sawtooth",
      oscBOctave: 0,
      oscBDetune: -11,
      oscBLevel: 0.45,
      subLevel: 0.7,
      filterCutoff: 340,
      filterRes: 2.8,
      filterDrive: 0.42,
      filterEnvAmount: 520,
      filterAttack: 0.04,
      filterDecay: 0.45,
      filterSustain: 0.3,
      ampAttack: 0.03,
      ampDecay: 0.2,
      ampSustain: 0.85,
      ampRelease: 0.35,
      lfoRate: 0.45,
      lfoDepth: 0.22,
      lfoTarget: "filter",
      glideMs: 110,
      chorusMix: 0.22,
    },
  },
  {
    id: "acidBass",
    name: "303 Acid Squelch",
    category: "Bass",
    patch: {
      ...BASE_PATCH,
      oscAWave: "sawtooth",
      unisonVoices: 1,
      stereoSpread: 0,
      oscBWave: "square",
      oscBLevel: 0.2,
      subLevel: 0.3,
      filterCutoff: 280,
      filterRes: 9.5,
      filterDrive: 0.55,
      filterEnvAmount: 3600,
      filterAttack: 0.004,
      filterDecay: 0.16,
      filterSustain: 0.08,
      ampAttack: 0.005,
      ampDecay: 0.2,
      ampSustain: 0.45,
      ampRelease: 0.12,
      glideMs: 55,
      chorusMix: 0,
    },
  },
  {
    id: "junoPad",
    name: "Juno-106 Lush Pad",
    category: "Pad",
    patch: {
      ...BASE_PATCH,
      oscAWave: "supersaw",
      oscALevel: 0.65,
      unisonVoices: 5,
      unisonDetune: 15,
      stereoSpread: 0.85,
      oscBWave: "triangle",
      oscBOctave: 1,
      oscBLevel: 0.3,
      subLevel: 0.12,
      noiseLevel: 0.015,
      filterCutoff: 1450,
      filterRes: 1.4,
      filterDrive: 0.12,
      filterEnvAmount: 950,
      filterAttack: 0.18,
      filterDecay: 0.8,
      filterSustain: 0.5,
      ampAttack: 0.14,
      ampDecay: 0.4,
      ampSustain: 0.82,
      ampRelease: 0.75,
      lfoRate: 0.6,
      lfoDepth: 0.18,
      lfoTarget: "filter",
      chorusMix: 0.68,
      shimmerMix: 0.25,
    },
  },
  {
    id: "angelChoir",
    name: "Angel Halo Pad",
    category: "Pad",
    patch: {
      ...BASE_PATCH,
      oscAWave: "triangle",
      oscALevel: 0.7,
      unisonVoices: 7,
      unisonDetune: 20,
      stereoSpread: 0.95,
      oscBWave: "sine",
      oscBOctave: 1,
      oscBSemi: 7, // Fifth harmonic shimmer
      oscBLevel: 0.32,
      subLevel: 0.08,
      noiseLevel: 0.035,
      filterType: "bandpass",
      filterCutoff: 1350,
      filterRes: 1.1,
      filterEnvAmount: 1400,
      filterAttack: 0.28,
      filterDecay: 1.1,
      filterSustain: 0.65,
      ampAttack: 0.22,
      ampDecay: 0.5,
      ampSustain: 0.85,
      ampRelease: 1.2,
      lfoRate: 0.35,
      lfoDepth: 0.22,
      lfoTarget: "pan",
      chorusMix: 0.75,
      shimmerMix: 0.62,
    },
  },
  {
    id: "bladeRunner",
    name: "CS-80 Cinema Swell",
    category: "Pad",
    patch: {
      ...BASE_PATCH,
      oscAWave: "supersaw",
      oscALevel: 0.72,
      unisonVoices: 7,
      unisonDetune: 22,
      stereoSpread: 0.9,
      oscBWave: "sawtooth",
      oscBOctave: -1,
      oscBLevel: 0.42,
      subLevel: 0.15,
      filterCutoff: 780,
      filterRes: 2.6,
      filterDrive: 0.22,
      filterEnvAmount: 3200,
      filterAttack: 0.35,
      filterDecay: 1.2,
      filterSustain: 0.42,
      ampAttack: 0.24,
      ampDecay: 0.6,
      ampSustain: 0.8,
      ampRelease: 1.1,
      lfoRate: 4.6,
      lfoDepth: 0.14,
      lfoTarget: "pitch",
      glideMs: 80,
      chorusMix: 0.55,
      shimmerMix: 0.35,
    },
  },
  {
    id: "rhodes",
    name: "Vintage Rhodes Mk1",
    category: "Keys",
    patch: {
      ...BASE_PATCH,
      oscAWave: "sine",
      oscALevel: 0.85,
      unisonVoices: 2,
      unisonDetune: 5,
      stereoSpread: 0.55,
      oscBWave: "fmBell",
      oscBOctave: 1,
      oscBLevel: 0.34,
      fmAmount: 85,
      subLevel: 0.08,
      filterCutoff: 2800,
      filterRes: 1.0,
      filterDrive: 0.18,
      filterEnvAmount: 2400,
      filterAttack: 0.003,
      filterDecay: 0.26,
      filterSustain: 0.25,
      ampAttack: 0.005,
      ampDecay: 0.55,
      ampSustain: 0.42,
      ampRelease: 0.48,
      lfoRate: 3.4,
      lfoDepth: 0.22,
      lfoTarget: "pan",
      chorusMix: 0.38,
      shimmerMix: 0.12,
    },
  },
  {
    id: "lofiKeys",
    name: "Tape Wurlitzer",
    category: "Keys",
    patch: {
      ...BASE_PATCH,
      oscAWave: "triangle",
      oscALevel: 0.82,
      unisonVoices: 3,
      unisonDetune: 9,
      stereoSpread: 0.6,
      oscBWave: "sine",
      oscBOctave: 1,
      oscBLevel: 0.26,
      fmAmount: 42,
      noiseLevel: 0.03,
      filterCutoff: 1550,
      filterRes: 1.5,
      filterDrive: 0.32,
      filterEnvAmount: 1400,
      filterAttack: 0.004,
      filterDecay: 0.22,
      filterSustain: 0.22,
      ampAttack: 0.006,
      ampDecay: 0.48,
      ampSustain: 0.35,
      ampRelease: 0.38,
      lfoRate: 1.15,
      lfoDepth: 0.18,
      lfoTarget: "pitch", // Lo-fi tape wow/flutter
      chorusMix: 0.45,
    },
  },
  {
    id: "crystalBell",
    name: "FM Glass Bell",
    category: "Pluck",
    patch: {
      ...BASE_PATCH,
      oscAWave: "fmBell",
      oscALevel: 0.8,
      unisonVoices: 3,
      unisonDetune: 8,
      stereoSpread: 0.8,
      oscBWave: "sine",
      oscBOctave: 2,
      oscBSemi: 7,
      oscBLevel: 0.4,
      fmAmount: 240,
      subLevel: 0,
      filterCutoff: 4800,
      filterRes: 1.6,
      filterEnvAmount: 4200,
      filterAttack: 0.002,
      filterDecay: 0.32,
      filterSustain: 0.12,
      ampAttack: 0.002,
      ampDecay: 0.65,
      ampSustain: 0.08,
      ampRelease: 0.85,
      lfoDepth: 0,
      chorusMix: 0.4,
      shimmerMix: 0.5,
    },
  },
  {
    id: "pluck",
    name: "Graduation Pluck",
    category: "Pluck",
    patch: {
      ...BASE_PATCH,
      oscAWave: "triangle",
      oscAOctave: 1,
      oscALevel: 0.82,
      unisonVoices: 3,
      unisonDetune: 10,
      stereoSpread: 0.7,
      oscBWave: "sawtooth",
      oscBOctave: 1,
      oscBLevel: 0.35,
      subLevel: 0,
      filterCutoff: 650,
      filterRes: 2.8,
      filterDrive: 0.18,
      filterEnvAmount: 5200,
      filterAttack: 0.002,
      filterDecay: 0.19,
      filterSustain: 0.08,
      ampAttack: 0.003,
      ampDecay: 0.26,
      ampSustain: 0.12,
      ampRelease: 0.24,
      chorusMix: 0.32,
      shimmerMix: 0.2,
    },
  },
  {
    id: "brass",
    name: "Stadium Saw Brass",
    category: "Lead",
    patch: {
      ...BASE_PATCH,
      oscAWave: "supersaw",
      oscALevel: 0.82,
      unisonVoices: 5,
      unisonDetune: 16,
      stereoSpread: 0.75,
      oscBWave: "sawtooth",
      oscBOctave: -1,
      oscBLevel: 0.45,
      subLevel: 0.2,
      filterCutoff: 520,
      filterRes: 2.0,
      filterDrive: 0.28,
      filterEnvAmount: 3600,
      filterAttack: 0.075,
      filterDecay: 0.38,
      filterSustain: 0.48,
      ampAttack: 0.045,
      ampDecay: 0.25,
      ampSustain: 0.78,
      ampRelease: 0.28,
      lfoRate: 5.2,
      lfoDepth: 0.08,
      lfoTarget: "pitch",
      chorusMix: 0.35,
    },
  },
  {
    id: "travisLead",
    name: "Utopia Glide Lead",
    category: "Lead",
    patch: {
      ...BASE_PATCH,
      oscAWave: "sawtooth",
      oscALevel: 0.78,
      unisonVoices: 5,
      unisonDetune: 14,
      stereoSpread: 0.8,
      oscBWave: "square",
      oscBOctave: 1,
      oscBLevel: 0.32,
      fmAmount: 35,
      subLevel: 0.15,
      filterCutoff: 1100,
      filterRes: 3.4,
      filterDrive: 0.35,
      filterEnvAmount: 2900,
      filterAttack: 0.015,
      filterDecay: 0.3,
      filterSustain: 0.45,
      ampAttack: 0.012,
      ampDecay: 0.22,
      ampSustain: 0.82,
      ampRelease: 0.42,
      lfoRate: 5.4,
      lfoDepth: 0.16,
      lfoTarget: "pitch",
      glideMs: 95,
      chorusMix: 0.48,
      shimmerMix: 0.28,
    },
  },
];

const PRESET_MAP: Record<SynthVoiceType, SynthPatch> = Object.fromEntries(
  SYNTH_PRESET_LIST.map((p) => [p.id, p.patch])
) as Record<SynthVoiceType, SynthPatch>;

export function getDefaultSynthPatch(voice: SynthVoiceType): SynthPatch {
  return { ...(PRESET_MAP[voice] || PRESET_MAP.junoPad) };
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// Track last played frequency per trackId for true mono/legato portamento glide
const lastFreqByTrack = new Map<string, number>();

/**
 * Clears the portamento memory. Offline bounces call this first so repeated
 * bounces of the same arrangement render identically (no stale glide source).
 */
export function resetSynthGlideState() {
  lastFreqByTrack.clear();
}

const driveCurveCache = new Map<number, Float32Array<ArrayBuffer>>();

function makeDriveCurve(amount: number): Float32Array<ArrayBuffer> {
  const cached = driveCurveCache.get(amount);
  if (cached) return cached;
  const n = 257; // Odd length guarantees exact center sample x=0 -> 0.0 (zero DC offset)
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const k = 1 + amount * 14;
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.tanh(x * k) / Math.tanh(k);
  }
  if (driveCurveCache.size >= 16) {
    const oldest = driveCurveCache.keys().next().value;
    if (oldest !== undefined) driveCurveCache.delete(oldest);
  }
  driveCurveCache.set(amount, curve);
  return curve;
}

function mapOscType(wave: SynthPatch["oscAWave"]): OscillatorType {
  if (wave === "supersaw") return "sawtooth";
  if (wave === "fmBell") return "sine";
  return wave;
}

export interface SynthPitchMod {
  slideToMidi?: number;
  slideCurve?: SynthSlideCurve;
  pitchCurve?: number[];
}

/** Extracts optional per-note pitch-bend/curve fields from a SynthStep. */
export function pitchModFromStep(note: SynthStep): SynthPitchMod | undefined {
  if (note.slideToMidi === undefined && !note.pitchCurve) return undefined;
  return {
    slideToMidi: note.slideToMidi,
    slideCurve: note.slideCurve,
    pitchCurve: note.pitchCurve,
  };
}

export interface DetunePoint {
  timeOffset: number;
  cents: number;
}

const SLIDE_CURVE_SEGMENTS = 20;
const LATE_HOLD_FRAC = 0.55;
const LATE_CURVE_SEGMENTS = 12;

/**
 * Builds relative detune automation points (in cents) over `hold` seconds for
 * per-note `pitchCurve` or `slideToMidi` / `slideCurve`, or null if flat.
 */
export function buildDetuneCurve(
  midi: number,
  hold: number,
  pitchMod?: SynthPitchMod
): DetunePoint[] | null {
  if (!pitchMod || hold <= 0) return null;

  if (Array.isArray(pitchMod.pitchCurve) && pitchMod.pitchCurve.length >= 2) {
    const clean = pitchMod.pitchCurve
      .map((n) => Number(n))
      .filter((n) => Number.isFinite(n))
      .slice(0, 32)
      .map((n) => Math.max(-48, Math.min(48, n)));
    if (clean.length >= 2 && clean.some((s) => Math.abs(s) > 1e-4)) {
      const denom = clean.length - 1;
      return clean.map((semi, i) => ({
        timeOffset: (i / denom) * hold,
        cents: semi * 100,
      }));
    }
  }

  if (typeof pitchMod.slideToMidi === "number" && Number.isFinite(pitchMod.slideToMidi)) {
    const targetMidi = Math.max(12, Math.min(108, pitchMod.slideToMidi));
    const deltaCents = (targetMidi - midi) * 100;
    if (Math.abs(deltaCents) < 0.01) return null;

    const curve = pitchMod.slideCurve || "exp";
    if (curve === "linear") {
      return [
        { timeOffset: 0, cents: 0 },
        { timeOffset: hold, cents: deltaCents },
      ];
    }
    if (curve === "late") {
      const pts: DetunePoint[] = [
        { timeOffset: 0, cents: 0 },
        { timeOffset: hold * LATE_HOLD_FRAC, cents: 0 },
      ];
      const rem = 1 - LATE_HOLD_FRAC;
      for (let i = 1; i <= LATE_CURVE_SEGMENTS; i++) {
        const v = i / LATE_CURVE_SEGMENTS;
        const eased = v * v * (3 - 2 * v);
        pts.push({
          timeOffset: (LATE_HOLD_FRAC + rem * v) * hold,
          cents: deltaCents * eased,
        });
      }
      return pts;
    }

    const expDenom = Math.exp(3) - 1;
    const pts: DetunePoint[] = [];
    for (let i = 0; i <= SLIDE_CURVE_SEGMENTS; i++) {
      const u = i / SLIDE_CURVE_SEGMENTS;
      const shape =
        curve === "ease"
          ? u * u * (3 - 2 * u)
          : (Math.exp(3 * u) - 1) / expDenom;
      pts.push({
        timeOffset: u * hold,
        cents: deltaCents * shape,
      });
    }
    return pts;
  }

  return null;
}

/**
 * NovaSynth — Dual-Osc + 7-Voice Stereo Unison + 2-op FM + Sub + Noise + Analog Drive Filter
 * + Dual ADSR + Multi-Dest LFO + Portamento Glide + Per-Note Pitch Bend + Stereo Chorus/Shimmer.
 * Works seamlessly in both realtime AudioContext and OfflineAudioContext bounces.
 */
export function triggerProSynthVoice(
  ctx: BaseAudioContext,
  dest: AudioNode,
  midi: number,
  voice: SynthVoiceType,
  durationSec: number,
  t: number,
  velocity = 0.75,
  customPatch?: Partial<SynthPatch>,
  trackKey = "default",
  pitchMod?: SynthPitchMod
) {
  const p: SynthPatch = { ...getDefaultSynthPatch(voice), ...(customPatch || {}) };
  const baseFreq = midiToFreq(midi);
  const v = Math.max(0.05, Math.min(1, velocity));
  const hold = Math.max(0.06, durationSec);
  const rel = Math.max(0.02, Math.min(3.5, p.ampRelease));
  const totalEnd = t + hold + rel + 0.08;
  const detuneCurve = buildDetuneCurve(midi, hold, pitchMod);
  const finalSemis = detuneCurve ? detuneCurve[detuneCurve.length - 1].cents / 100 : 0;
  const endFreq = finalSemis !== 0 ? midiToFreq(Math.max(12, Math.min(108, midi + finalSemis))) : baseFreq;

  // Portamento glide from previous note
  const prevFreq = lastFreqByTrack.get(trackKey);
  const glideSec = p.glideMs > 1 && prevFreq && Math.abs(prevFreq - baseFreq) > 0.5 ? p.glideMs / 1000 : 0;
  lastFreqByTrack.set(trackKey, endFreq);

  const isOffline = typeof OfflineAudioContext !== "undefined" && ctx instanceof OfflineAudioContext;

  const oscMix = ctx.createGain();
  oscMix.gain.value = 1;

  // Optional Analog Drive shaper
  let filterInput: AudioNode = oscMix;
  if (p.filterDrive > 0.02) {
    const shaper = ctx.createWaveShaper();
    shaper.curve = makeDriveCurve(p.filterDrive);
    shaper.oversample = isOffline ? "none" : "2x";
    oscMix.connect(shaper);
    filterInput = shaper;
  }

  // Resonant Filter with dedicated Filter ADSR
  const filter = ctx.createBiquadFilter();
  filter.type = p.filterType || "lowpass";
  filter.Q.value = Math.max(0.1, Math.min(18, p.filterRes));

  const baseCut = Math.max(40, Math.min(18000, p.filterCutoff));
  const peakCut = Math.max(40, Math.min(18500, baseCut + p.filterEnvAmount * v));
  const susCut = Math.max(40, Math.min(18500, baseCut + p.filterEnvAmount * p.filterSustain * v));

  filter.frequency.setValueAtTime(baseCut, t);
  filter.frequency.linearRampToValueAtTime(peakCut, t + Math.max(0.002, p.filterAttack));
  filter.frequency.exponentialRampToValueAtTime(
    Math.max(40, susCut),
    t + Math.max(0.002, p.filterAttack) + Math.max(0.02, p.filterDecay)
  );
  filter.frequency.setTargetAtTime(baseCut, t + hold, Math.max(0.02, p.filterRelease * 0.35));

  // Amp ADSR
  const amp = ctx.createGain();
  const peakGain = 0.24 * v;
  const susGain = Math.max(0.0005, peakGain * p.ampSustain);
  const atk = Math.max(0.002, p.ampAttack);
  const dec = Math.max(0.015, p.ampDecay);

  amp.gain.setValueAtTime(0, 0);
  amp.gain.setValueAtTime(0.0001, t);
  amp.gain.linearRampToValueAtTime(peakGain, t + atk);
  amp.gain.exponentialRampToValueAtTime(susGain, t + atk + dec);
  amp.gain.setValueAtTime(susGain, Math.max(t + atk + dec, t + hold));
  amp.gain.exponentialRampToValueAtTime(0.0001, t + hold + rel);

  const outPan = ctx.createStereoPanner();
  outPan.pan.value = 0;

  // Single per-voice output node. Disconnecting it when the voice ends removes the
  // entire oscillator/filter/envelope subtree from the live graph, preventing
  // thousands of dead nodes from accumulating during long playback sessions.
  const voiceBus = ctx.createGain();
  filterInput.connect(filter).connect(amp).connect(outPan).connect(voiceBus);
  voiceBus.connect(dest);
  let cleanupSrc: AudioScheduledSourceNode | null = null;

  // Built-in Stereo Chorus / Shimmer send (lightweight per-voice stereo width).
  // Rendered offline too, so bounces keep the same width as live playback.
  if (p.chorusMix > 0.04) {
    const chL = ctx.createDelay(0.06);
    const chR = ctx.createDelay(0.06);
    chL.delayTime.setValueAtTime(0.013, t);
    chR.delayTime.setValueAtTime(0.021, t);
    const panL = ctx.createStereoPanner();
    const panR = ctx.createStereoPanner();
    panL.pan.value = -0.85;
    panR.pan.value = 0.85;
    const chGain = ctx.createGain();
    chGain.gain.value = p.chorusMix * 0.38;
    amp.connect(chL).connect(panL).connect(chGain).connect(voiceBus);
    amp.connect(chR).connect(panR).connect(chGain).connect(voiceBus);
  }

  // LFO Modulation
  let lfoOsc: OscillatorNode | null = null;
  let lfoPitchGain: GainNode | null = null;
  if (p.lfoDepth > 0.01 && p.lfoRate > 0.02) {
    lfoOsc = ctx.createOscillator();
    lfoOsc.type = "sine";
    lfoOsc.frequency.setValueAtTime(p.lfoRate, t);
    const lfoGain = ctx.createGain();

    if (p.lfoTarget === "filter") {
      lfoGain.gain.value = p.lfoDepth * Math.min(2600, baseCut * 0.75);
      lfoOsc.connect(lfoGain).connect(filter.frequency);
    } else if (p.lfoTarget === "amp") {
      lfoGain.gain.value = p.lfoDepth * peakGain * 0.45;
      lfoOsc.connect(lfoGain).connect(amp.gain);
    } else if (p.lfoTarget === "pan") {
      lfoGain.gain.value = Math.min(0.95, p.lfoDepth * 0.9);
      lfoOsc.connect(lfoGain).connect(outPan.pan);
    } else if (p.lfoTarget === "pitch") {
      lfoGain.gain.value = p.lfoDepth * 35; // up to ±35 cents vibrato
      lfoOsc.connect(lfoGain);
      lfoPitchGain = lfoGain;
    }

    lfoOsc.start(t);
    lfoOsc.stop(totalEnd);
  }

  // Helper to apply glide to an oscillator frequency
  const setFreqWithGlide = (osc: OscillatorNode, mult: number) => {
    const targetF = baseFreq * mult;
    if (glideSec > 0 && prevFreq) {
      osc.frequency.setValueAtTime(prevFreq * mult, t);
      osc.frequency.exponentialRampToValueAtTime(Math.max(12, targetF), t + glideSec);
    } else {
      osc.frequency.setValueAtTime(targetF, t);
    }
  };

  // Apply base detune + per-note pitch-bend/curve via osc.detune (cents) so
  // unison voices, Osc B, FM modulator, sub (-12st) and shimmer (+12st) stay in tune.
  const applyOscDetune = (osc: OscillatorNode, baseDetune = 0) => {
    if (!detuneCurve) {
      if (baseDetune !== 0) osc.detune.setValueAtTime(baseDetune, t);
      return;
    }
    osc.detune.setValueAtTime(baseDetune + detuneCurve[0].cents, t);
    for (let k = 1; k < detuneCurve.length; k++) {
      osc.detune.linearRampToValueAtTime(
        baseDetune + detuneCurve[k].cents,
        t + detuneCurve[k].timeOffset
      );
    }
  };

  // --- OSCILLATOR A (+ Stereo Unison) ---
  const oscAMult = Math.pow(2, p.oscAOctave + p.oscASemi / 12);
  const rawVoices = Math.max(1, Math.min(7, Math.round(p.unisonVoices || 1)));
  // Same unison count live and offline (previously the bounce capped at 3, which
  // changed the timbre and level of wide patches such as the Juno pad).
  const voices = Math.min(5, rawVoices);
  const oscAGainPerVoice = (p.oscALevel || 0) / Math.sqrt(voices);

  // Optional FM modulator from Osc B -> Osc A
  let fmNode: GainNode | null = null;
  if (p.fmAmount > 1) {
    const modOsc = ctx.createOscillator();
    modOsc.type = "sine";
    const modMult = Math.pow(2, p.oscBOctave + p.oscBSemi / 12);
    setFreqWithGlide(modOsc, modMult);
    applyOscDetune(modOsc, 0);
    fmNode = ctx.createGain();
    fmNode.gain.setValueAtTime(p.fmAmount * v, t);
    fmNode.gain.exponentialRampToValueAtTime(Math.max(0.5, p.fmAmount * 0.18), t + Math.max(0.05, p.filterDecay));
    modOsc.connect(fmNode);
    modOsc.start(t);
    modOsc.stop(totalEnd);
  }

  if (p.oscALevel > 0.005) {
    for (let i = 0; i < voices; i++) {
      const norm = voices === 1 ? 0 : (i / (voices - 1)) * 2 - 1; // -1 .. +1
      const osc = ctx.createOscillator();
      osc.type = mapOscType(p.oscAWave);
      setFreqWithGlide(osc, oscAMult);
      applyOscDetune(osc, p.oscADetune + norm * p.unisonDetune);
      if (lfoPitchGain) lfoPitchGain.connect(osc.detune);
      if (fmNode) fmNode.connect(osc.frequency);

      const vg = ctx.createGain();
      vg.gain.value = oscAGainPerVoice;

      if (voices > 1 && p.stereoSpread > 0.02) {
        const vp = ctx.createStereoPanner();
        vp.pan.value = norm * p.stereoSpread;
        osc.connect(vg).connect(vp).connect(oscMix);
      } else {
        osc.connect(vg).connect(oscMix);
      }
      osc.start(t);
      osc.stop(totalEnd);
      if (!cleanupSrc) cleanupSrc = osc;
    }
  }

  // --- OSCILLATOR B ---
  if (p.oscBLevel > 0.005) {
    const oscB = ctx.createOscillator();
    oscB.type = mapOscType(p.oscBWave);
    const oscBMult = Math.pow(2, p.oscBOctave + p.oscBSemi / 12);
    setFreqWithGlide(oscB, oscBMult);
    applyOscDetune(oscB, p.oscBDetune);
    if (lfoPitchGain) lfoPitchGain.connect(oscB.detune);
    const bg = ctx.createGain();
    bg.gain.value = p.oscBLevel * 0.7;
    oscB.connect(bg).connect(oscMix);
    oscB.start(t);
    oscB.stop(totalEnd);
    if (!cleanupSrc) cleanupSrc = oscB;
  }

  // --- SUB OSCILLATOR (-1 Octave Pure Sine) ---
  if (p.subLevel > 0.005) {
    const sub = ctx.createOscillator();
    sub.type = "sine";
    setFreqWithGlide(sub, 0.5);
    applyOscDetune(sub, 0);
    const sg = ctx.createGain();
    sg.gain.value = p.subLevel * 0.72;
    sub.connect(sg).connect(oscMix);
    sub.start(t);
    sub.stop(totalEnd);
    if (!cleanupSrc) cleanupSrc = sub;
  }

  // --- SHIMMER OCTAVE HARMONIC LAYER ---
  if (p.shimmerMix > 0.02) {
    const shim = ctx.createOscillator();
    shim.type = "sine";
    setFreqWithGlide(shim, 2.0); // +1 octave crystalline shimmer
    applyOscDetune(shim, 0);
    const shg = ctx.createGain();
    shg.gain.setValueAtTime(0.0001, t);
    shg.gain.linearRampToValueAtTime(p.shimmerMix * 0.22 * v, t + Math.max(0.06, p.ampAttack * 1.4));
    shg.gain.exponentialRampToValueAtTime(0.0001, t + hold + rel);
    shim.connect(shg).connect(filter);
    shim.start(t);
    shim.stop(totalEnd);
    if (!cleanupSrc) cleanupSrc = shim;
  }

  // --- AIR / VINYL NOISE LAYER ---
  if (p.noiseLevel > 0.005) {
    const len = Math.min(ctx.sampleRate * 2, Math.max(256, Math.floor(ctx.sampleRate * (hold + rel))));
    const nBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = nBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * 0.6;
    const nSrc = ctx.createBufferSource();
    nSrc.buffer = nBuf;
    nSrc.loop = true;
    const nhp = ctx.createBiquadFilter();
    nhp.type = "highpass";
    nhp.frequency.value = 3200;
    const ng = ctx.createGain();
    ng.gain.value = p.noiseLevel * 0.4;
    nSrc.connect(nhp).connect(ng).connect(oscMix);
    nSrc.start(t);
    nSrc.stop(totalEnd);
    if (!cleanupSrc) cleanupSrc = nSrc;
  }

  // Realtime only: tear the whole voice out of the graph once its longest source ends.
  if (!isOffline && cleanupSrc) {
    const lastSrc = cleanupSrc;
    lastSrc.onended = () => {
      try { voiceBus.disconnect(); } catch {}
    };
  }
}
