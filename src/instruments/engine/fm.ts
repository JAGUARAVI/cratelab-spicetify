import { FM_ALGORITHMS, FM_OPERATOR_SETS, fmAlgorithm } from "../definitions";
import { InstrumentError } from "../errors";
import { clamp, clamp01, midiToFreq, semitonesToRatio } from "../music";
import type {
  FmAlgorithm,
  FmContent,
  FmOperator,
  InstrumentNote,
  InstrumentVoiceControl,
  ResolvedInstrument,
} from "../types";
import {
  applyStaticMods,
  createLfo,
  createVoiceControl,
  paramNumber,
  paramString,
  safeFilterFrequency,
  scheduleAmpEnvelope,
  scheduleFilterEnvelope,
  voiceGain,
} from "./shared";

/** Returns an error message when an algorithm's graph is not playable. */
export function validateFmAlgorithm(algorithm: FmAlgorithm): string | null {
  if (algorithm.carriers.length === 0) return "algorithm has no carriers";
  const opIds = new Set(algorithm.carriers);
  for (const [from, to] of algorithm.edges) {
    if (from < 1 || from > 6 || to < 1 || to > 6) return "operator index outside 1..6";
    if (from === to) return "self-modulation is not a valid edge";
    opIds.add(from);
    opIds.add(to);
  }
  // Cycle detection (the native graph must be acyclic).
  const adjacency = new Map<number, number[]>();
  for (const [from, to] of algorithm.edges) {
    const list = adjacency.get(from) || [];
    list.push(to);
    adjacency.set(from, list);
  }
  const state = new Map<number, 0 | 1 | 2>();
  const visit = (node: number): boolean => {
    const current = state.get(node) || 0;
    if (current === 1) return false;
    if (current === 2) return true;
    state.set(node, 1);
    for (const next of adjacency.get(node) || []) {
      if (!visit(next)) return false;
    }
    state.set(node, 2);
    return true;
  };
  for (const id of opIds) {
    if (!visit(id)) return "algorithm contains a cycle";
  }
  return null;
}

function resolveOperators(
  content: FmContent,
  resolved: ResolvedInstrument
): FmOperator[] {
  const setKey = paramString(resolved.params, "fmOperatorSet", "");
  const base = setKey && FM_OPERATOR_SETS[setKey] ? FM_OPERATOR_SETS[setKey] : content.operators;
  if (base.length !== 6) {
    throw new InstrumentError("invalid-fm-algorithm", "FM presets need exactly six operators");
  }
  return base.map((source, index) => {
    const n = index + 1;
    const read = (key: string, fallback: number) => paramNumber(resolved.params, key, fallback);
    return {
      ...source,
      ratio: read(`fmOp${n}Ratio`, source.ratio),
      fixedHz: read(`fmOp${n}FixedHz`, source.fixedHz || 0) || undefined,
      level: read(`fmOp${n}Level`, source.level),
      attack: read(`fmOp${n}Attack`, source.attack),
      decay: read(`fmOp${n}Decay`, source.decay),
      sustain: read(`fmOp${n}Sustain`, source.sustain),
      release: read(`fmOp${n}Release`, source.release),
      velocitySensitivity: read(`fmOp${n}VelocitySens`, source.velocitySensitivity),
      keyScale: read(`fmOp${n}KeyScale`, source.keyScale),
      detuneCents: read(`fmOp${n}Detune`, source.detuneCents),
      pan: read(`fmOp${n}Pan`, source.pan),
    };
  });
}

export interface FmVoice {
  endTime: number;
  algorithmId: number;
  carriers: number[];
  operators: FmOperator[];
  control: InstrumentVoiceControl;
}

/**
 * Six-operator phase-modulation voice. Each operator has its own oscillator,
 * envelope, level, detune and pan; edges feed an operator's frequency input
 * through an index gain. This is genuine FM/PM synthesis (no samples involved).
 */
export function triggerFmVoice(
  ctx: BaseAudioContext,
  dest: AudioNode,
  resolved: ResolvedInstrument,
  content: FmContent,
  note: InstrumentNote
): FmVoice {
  const mods = applyStaticMods(resolved.params, resolved, note);
  const params = mods.params;
  const algorithmId = Math.round(paramNumber(params, "fmAlgorithm", content.algorithmId));
  const algorithm = fmAlgorithm(algorithmId);
  const algorithmError = validateFmAlgorithm(algorithm);
  if (algorithmError) {
    throw new InstrumentError("invalid-fm-algorithm", `FM algorithm ${algorithmId}: ${algorithmError}`, {
      algorithmId,
    });
  }
  const operators = resolveOperators(content, { ...resolved, params });
  const t = Math.max(0, note.startTime);
  const release = clamp(paramNumber(params, "ampRelease", content.ampRelease), 0.02, 8);
  const end = t + Math.max(0.02, note.durationSec) + release + 0.05;
  const midi = clamp(note.midi, 0, 127);
  const baseFreq = midiToFreq(midi) * semitonesToRatio((note.detuneCents || 0) / 100);
  const indexScale = clamp(paramNumber(params, "fmIndexScale", 1), 0, 4);
  const isOffline =
    typeof OfflineAudioContext !== "undefined" && ctx instanceof OfflineAudioContext;

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.Q.value = clamp(paramNumber(params, "filterRes", content.filterRes), 0.1, 22);
  const keyTrack = clamp(paramNumber(params, "keyTrack", 0), 0, 2);
  scheduleFilterEnvelope(
    ctx,
    filter,
    t,
    note.durationSec,
    safeFilterFrequency(
      ctx,
      paramNumber(params, "filterCutoff", content.filterCutoff) * Math.pow(2, ((midi - 60) / 12) * keyTrack)
    ),
    paramNumber(params, "filterEnvAmount", content.filterEnvAmount),
    paramNumber(params, "filterAttack", content.filterAttack),
    paramNumber(params, "filterDecay", content.filterDecay),
    paramNumber(params, "filterSustain", content.filterSustain),
    paramNumber(params, "filterRelease", content.filterRelease)
  );

  const amp = ctx.createGain();
  const peak = voiceGain(params, note.velocity, 0.5);
  scheduleAmpEnvelope(
    ctx,
    amp.gain,
    t,
    note.durationSec,
    paramNumber(params, "ampAttack", content.ampAttack),
    paramNumber(params, "ampDecay", content.ampDecay),
    paramNumber(params, "ampSustain", content.ampSustain),
    release,
    Math.max(1e-5, peak)
  );
  const voiceControl = createVoiceControl(ctx, dest, release);
  const panner = ctx.createStereoPanner();
  panner.pan.value = clamp(paramNumber(params, "pan", 0), -1, 1);
  const carrierMix = ctx.createGain();
  carrierMix.gain.value = 1;
  carrierMix.connect(filter).connect(amp).connect(panner).connect(voiceControl.output);
  voiceControl.timbre.connect(filter.frequency);

  const oscillators: OscillatorNode[] = [];
  const opOutputs = new Map<number, GainNode>();
  const opFreqs = new Map<number, number>();
  const carrierNodes: AudioNode[] = [];

  operators.forEach((op, index) => {
    const n = index + 1;
    const freq = op.fixedHz && op.fixedHz > 0
      ? clamp(op.fixedHz, 1, ctx.sampleRate / 2)
      : clamp(baseFreq * Math.max(0.01, op.ratio), 0.5, ctx.sampleRate / 2);
    opFreqs.set(n, freq);
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, t);
    osc.detune.setValueAtTime(op.detuneCents, t);
    const opGain = ctx.createGain();
    const velocityScale = 1 - clamp01(op.velocitySensitivity) + clamp01(op.velocitySensitivity) * clamp01(note.velocity);
    const keyScale = clamp(Math.pow(2, (-op.keyScale * (midi - 60)) / 12), 0.05, 8);
    const level = clamp(op.level * velocityScale * keyScale, 0, 4);
    scheduleAmpEnvelope(
      ctx,
      opGain.gain,
      t,
      note.durationSec,
      op.attack,
      op.decay,
      op.sustain,
      Math.max(release, op.release),
      Math.max(1e-5, level)
    );
    osc.connect(opGain);
    voiceControl.detune.connect(osc.detune);
    opOutputs.set(n, opGain);
    oscillators.push(osc);
    if (algorithm.carriers.includes(n)) {
      const carrierPan = ctx.createStereoPanner();
      carrierPan.pan.value = clamp(op.pan, -1, 1);
      opGain.connect(carrierPan).connect(carrierMix);
      carrierNodes.push(carrierPan);
    }
  });

  for (const [from, to] of algorithm.edges) {
    const source = opOutputs.get(from);
    const targetOsc = oscillators[to - 1];
    if (!source || !targetOsc) continue;
    const modFreq = opFreqs.get(from) || baseFreq;
    const edge = ctx.createGain();
    // Modulation index: deviation = index * modulator frequency. 2.6 is a
    // musical base index; the preset's fmIndexScale shapes it.
    edge.gain.setValueAtTime(clamp(modFreq * 2.6 * indexScale, 0.01, 18000), t);
    source.connect(edge).connect(targetOsc.frequency);
  }

  const lfoDepth = clamp01(paramNumber(params, "lfoDepth", content.lfoDepth));
  const lfoRate = paramNumber(params, "lfoRate", content.lfoRate);
  const lfoTarget = paramString(params, "lfoTarget", content.lfoTarget);
  if (lfoDepth > 0.002) {
    if (lfoTarget === "pitch") {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(clamp(lfoRate, 0.02, 30), t);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(lfoDepth * 45, t);
      osc.connect(gain);
      for (const o of oscillators) gain.connect(o.detune);
      osc.start(t);
      osc.stop(end);
    } else if (lfoTarget === "filter") {
      createLfo(ctx, t, end, lfoRate, lfoDepth, "filter", filter.frequency);
    } else if (lfoTarget === "pan") {
      createLfo(ctx, t, end, lfoRate, lfoDepth, "pan", panner.pan);
    } else {
      createLfo(ctx, t, end, lfoRate, lfoDepth, "amp", amp.gain, peak);
    }
  }

  for (const osc of oscillators) {
    osc.start(t);
    osc.stop(end);
  }
  if (!isOffline) {
    const first = oscillators[0];
    if (first) {
      first.onended = () => {
        try {
          voiceControl.output.disconnect();
        } catch {}
      };
    }
  }
  return {
    endTime: end,
    algorithmId,
    carriers: [...algorithm.carriers],
    operators,
    control: voiceControl.control,
  };
}

/** Exposed for the FM editor and tests. */
export const FM_ALGORITHM_LIST = FM_ALGORITHMS;

export function fmOperatorPeak(
  operators: FmOperator[],
  index: number,
  velocity: number
): number {
  const op = operators[index];
  if (!op) return 0;
  const sens = clamp01(op.velocitySensitivity);
  return op.level * (1 - sens + sens * clamp01(velocity));
}
