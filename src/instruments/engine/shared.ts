import { clamp, clamp01, finiteOr, makeRng, velocityGain } from "../music";
import type {
  InstrumentNote,
  InstrumentParams,
  InstrumentVoiceControl,
  ResolvedInstrument,
} from "../types";

export function paramNumber(params: InstrumentParams, key: string, fallback: number): number {
  const value = params[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function paramString(params: InstrumentParams, key: string, fallback: string): string {
  const value = params[key];
  return typeof value === "string" ? value : fallback;
}

export function paramBool(params: InstrumentParams, key: string, fallback: boolean): boolean {
  const value = params[key];
  return typeof value === "boolean" ? value : fallback;
}

export function nyquist(ctx: BaseAudioContext): number {
  return Math.max(1000, ctx.sampleRate / 2);
}

export function safeFilterFrequency(ctx: BaseAudioContext, hz: number): number {
  return clamp(hz, 20, nyquist(ctx) * 0.92);
}

/** Exponential envelope value at time t (used for pre-scheduled releases). */
function envelopeAt(
  time: number,
  attack: number,
  decay: number,
  sustain: number,
  peak: number
): number {
  if (time <= 0) return 0;
  if (time < attack) return peak * (time / Math.max(1e-5, attack));
  const over = time - attack;
  const s = clamp01(sustain);
  const tau = Math.max(0.01, decay / 3);
  return peak * (s + (1 - s) * Math.exp(-over / tau));
}

/**
 * Schedules a full ADSR on an AudioParam and returns the time the voice is
 * fully silent. The same function is used live and offline.
 */
export function scheduleAmpEnvelope(
  ctx: BaseAudioContext,
  gain: AudioParam,
  t: number,
  durationSec: number,
  attack: number,
  decay: number,
  sustain: number,
  release: number,
  peak: number
): number {
  const a = clamp(attack, 0.001, 8);
  const d = clamp(decay, 0.005, 8);
  const s = clamp01(sustain);
  const r = clamp(release, 0.01, 10);
  const p = Math.max(1e-5, peak);
  const noteEnd = Math.max(t + 0.02, t + durationSec);
  const releaseStart = Math.max(noteEnd, t + a + 0.002);
  const held = envelopeAt(releaseStart - t, a, d, s, p);

  gain.cancelScheduledValues(t);
  gain.setValueAtTime(0, t);
  gain.linearRampToValueAtTime(p, t + a);
  gain.setTargetAtTime(p * s, t + a, Math.max(0.005, d / 3));
  if (typeof (gain as AudioParam & { cancelAndHoldAtTime?: unknown }).cancelAndHoldAtTime === "function") {
    gain.cancelAndHoldAtTime(releaseStart);
  } else {
    gain.setValueAtTime(held, releaseStart);
  }
  gain.linearRampToValueAtTime(0.0001, releaseStart + r);
  return releaseStart + r + 0.02;
}

export function scheduleFilterEnvelope(
  ctx: BaseAudioContext,
  filter: BiquadFilterNode,
  t: number,
  durationSec: number,
  baseCutoff: number,
  envAmount: number,
  attack: number,
  decay: number,
  sustain: number,
  release: number
): void {
  const base = safeFilterFrequency(ctx, baseCutoff);
  const peak = safeFilterFrequency(ctx, base + envAmount);
  const sus = safeFilterFrequency(ctx, base + envAmount * clamp01(sustain));
  const a = clamp(attack, 0.001, 4);
  const d = clamp(decay, 0.005, 6);
  const r = clamp(release, 0.01, 6);
  const noteEnd = t + Math.max(0.02, durationSec);
  filter.frequency.cancelScheduledValues(t);
  filter.frequency.setValueAtTime(base, t);
  filter.frequency.linearRampToValueAtTime(peak, t + a);
  filter.frequency.exponentialRampToValueAtTime(Math.max(20, sus), t + a + d);
  filter.frequency.setValueAtTime(Math.max(20, sus), Math.max(noteEnd, t + a + d));
  filter.frequency.exponentialRampToValueAtTime(Math.max(20, base), Math.max(noteEnd, t + a + d) + r);
}

export interface LfoNodes {
  osc: OscillatorNode;
  gain: GainNode;
  stop: (at: number) => void;
}

/**
 * Creates an LFO wired to a destination AudioParam. The caller owns stopping
 * the oscillator; `target` decides the natural unit of the depth parameter.
 */
export function createLfo(
  ctx: BaseAudioContext,
  t: number,
  end: number,
  rate: number,
  depth: number,
  target: "pitch" | "filter" | "amp" | "pan",
  destination: AudioParam,
  ampPeak = 0.2
): LfoNodes | null {
  const d = clamp(depth, 0, 1);
  if (d < 0.002) return null;
  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime(clamp(rate, 0.02, 40), t);
  const gain = ctx.createGain();
  const amount =
    target === "filter"
      ? d * 2600
      : target === "pitch"
        ? d * 45
        : target === "pan"
          ? d * 0.9
          : d * ampPeak * 0.5;
  gain.gain.setValueAtTime(amount, t);
  osc.connect(gain).connect(destination);
  osc.start(t);
  osc.stop(end);
  return {
    osc,
    gain,
    stop: (at: number) => {
      try {
        osc.stop(at);
      } catch {}
    },
  };
}

export interface StaticModResult {
  params: InstrumentParams;
  detuneCents: number;
  pitchFactor: number;
}

function macroBipolar(routeSource: string, resolved: ResolvedInstrument): number | null {
  if (!routeSource.startsWith("macro:")) return null;
  const macroId = routeSource.slice("macro:".length);
  const value = resolved.macros[macroId];
  return typeof value === "number" ? (clamp01(value) - 0.5) * 2 : null;
}

/**
 * Applies modulation routes whose source is note-static (velocity, keytrack,
 * macro, envelope). LFO routes stay in the audio graph. Returns adjusted
 * numeric params plus a pitch offset.
 */
export function applyStaticMods(
  params: InstrumentParams,
  resolved: ResolvedInstrument,
  note: InstrumentNote
): StaticModResult {
  const next: InstrumentParams = { ...params };
  let detuneCents = note.detuneCents || 0;
  for (const route of resolved.modMatrix) {
    let source: number;
    if (route.source === "velocity") source = clamp01(note.velocity) * 2 - 1;
    else if (route.source === "keytrack") source = (note.midi - 60) / 36;
    else if (route.source === "envelope") source = 1;
    else {
      const macro = macroBipolar(route.source, resolved);
      if (macro === null) continue;
      source = macro;
    }
    const amount = clamp(route.amount, -1, 1) * clamp(source, -1, 1);
    if (Math.abs(amount) < 1e-5) continue;
    switch (route.target) {
      case "filterCutoff":
        next.filterCutoff = paramNumber(next, "filterCutoff", 12000) * Math.pow(2, amount * 4);
        break;
      case "level":
        next.level = Math.max(0, paramNumber(next, "level", 1) * (1 + amount));
        break;
      case "pan":
        next.pan = clamp(paramNumber(next, "pan", 0) + amount, -1, 1);
        break;
      case "wtPosition":
        next.wtPosition = clamp01(paramNumber(next, "wtPosition", 0.2) + amount);
        break;
      case "grainPosition":
        next.grainPosition = clamp01(paramNumber(next, "grainPosition", 0.3) + amount);
        break;
      case "grainDensity":
        next.grainDensity = Math.max(
          0.5,
          paramNumber(next, "grainDensity", 24) * Math.pow(2, amount * 2)
        );
        break;
      case "fmIndexScale":
        next.fmIndexScale = Math.max(0, paramNumber(next, "fmIndexScale", 1) * (1 + amount));
        break;
      case "pitch":
        detuneCents += amount * 1200;
        break;
      default:
        break;
    }
  }
  return { params: next, detuneCents, pitchFactor: Math.pow(2, detuneCents / 1200) };
}

/** Velocity-scaled voice gain shared by all engines. */
export function voiceGain(
  params: InstrumentParams,
  velocity: number,
  extraPeak = 1
): number {
  const sens = clamp01(paramNumber(params, "velocitySensitivity", 0.8));
  const curve = 1 + (1 - sens) * 0.6;
  const v = velocityGain(velocity, curve);
  const level = clamp(paramNumber(params, "level", 1), 0, 2);
  const sampleDb = paramNumber(params, "sampleGainDb", 0);
  return v * level * extraPeak * Math.pow(10, sampleDb / 20);
}

/** Deterministic noise buffer shared per context. */
const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();

export function noiseBuffer(ctx: BaseAudioContext, seconds = 2): AudioBuffer {
  const cached = noiseCache.get(ctx);
  if (cached) return cached;
  const frames = Math.max(256, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  // Seeded noise keeps offline bounces bit-identical between runs.
  const rng = makeRng(0x9e3779b9);
  for (let i = 0; i < frames; i++) data[i] = rng() * 2 - 1;
  noiseCache.set(ctx, buffer);
  return buffer;
}

export function nowOr(value: number | undefined, fallback: number): number {
  return finiteOr(value, fallback);
}

export interface VoiceControlNodes {
  control: InstrumentVoiceControl;
  /** Voice output: engines connect their panner/envelope here, never to dest. */
  output: GainNode;
  /** Zero-valued gain whose input is a cents offset summed into every oscillator. */
  detune: GainNode;
  /** Zero-valued gain whose input is a Hz offset summed into the voice filter. */
  timbre: GainNode;
}

/**
 * Creates the expression/note-off stage shared by every engine. Held MIDI notes
 * release through `control.release`; offline renders simply keep the nodes.
 */
export function createVoiceControl(
  ctx: BaseAudioContext,
  dest: AudioNode,
  releaseSec = 0.08
): VoiceControlNodes {
  const output = ctx.createGain();
  output.gain.value = 1;
  output.connect(dest);
  const detune = ctx.createGain();
  detune.gain.value = 0;
  const timbre = ctx.createGain();
  timbre.gain.value = 0;
  let released = false;
  const control: InstrumentVoiceControl = {
    detune: detune.gain,
    gain: output.gain,
    timbre: timbre.gain,
    release: (atTime: number, holdSec = releaseSec) => {
      if (released) return;
      released = true;
      const at = Math.max(0, atTime);
      const r = Math.max(0.005, holdSec);
      try {
        output.gain.cancelScheduledValues(at);
        output.gain.setValueAtTime(Math.max(0.0001, output.gain.value), at);
        output.gain.exponentialRampToValueAtTime(0.0001, at + r);
      } catch {
        output.gain.value = 0;
      }
      const isOffline =
        typeof OfflineAudioContext !== "undefined" && ctx instanceof OfflineAudioContext;
      if (!isOffline && typeof setTimeout === "function") {
        const timer = setTimeout(() => {
          try {
            output.disconnect();
            detune.disconnect();
            timbre.disconnect();
          } catch {}
        }, Math.max(30, (at - ctx.currentTime + r) * 1000 + 80)) as unknown as {
          unref?: () => void;
        };
        if (typeof timer.unref === "function") timer.unref();
      }
    },
  };
  return { control, output, detune, timbre };
}
