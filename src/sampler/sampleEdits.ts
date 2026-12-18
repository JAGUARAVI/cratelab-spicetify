/**
 * Non-destructive sample-editing command stack.
 *
 * A `SampleEdit` describes an operation; `applySampleEdits` applies the list to
 * a copy of the source channels. The original `Float32Array`/`AudioBuffer` is
 * never mutated, so the UI can add, remove and reorder commands, preview the
 * result, and render a new asset without losing the source.
 *
 * All commands are pure PCM operations (no Web Audio), which makes them
 * deterministic in Node tests and identical to the browser render.
 */

import {
  TimeStretchMethod,
  formantShiftChannels,
  measureChannels,
  pitchShiftChannels,
  resampleChannels,
  timeStretchChannels,
} from "./timeStretch";
import { DitherMode, quantizeChannels } from "./quantize";

export type SampleEdit =
  | { id: string; type: "trim"; startSec: number; endSec: number }
  | { id: string; type: "gain"; db: number }
  | { id: string; type: "normalize"; peakDb?: number }
  | {
      id: string;
      type: "fade";
      fadeInSec: number;
      fadeOutSec: number;
      curve: "linear" | "equal-power";
    }
  | { id: string; type: "reverse" }
  | { id: string; type: "timeStretch"; ratio: number; method: TimeStretchMethod }
  | { id: string; type: "pitchShift"; semitones: number; method: TimeStretchMethod }
  | { id: string; type: "formantShift"; semitones: number; method: TimeStretchMethod }
  | { id: string; type: "resample"; targetRate: number }
  | { id: string; type: "quantize"; bits: 8 | 16 | 24 | 32; dither: DitherMode; seed?: number };

export interface SampleEditResult {
  channels: Float32Array[];
  sampleRate: number;
  /** Source is never mutated; this is always a fresh channel array. */
  edits: readonly SampleEdit[];
  peak: number;
  rms: number;
  durationSec: number;
}

let editCounter = 0;

export function makeSampleEditId(prefix = "edit"): string {
  editCounter = (editCounter + 1) % 1_000_000;
  return `${prefix}-${Date.now().toString(36)}-${editCounter.toString(36)}`;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function clone(channels: Float32Array[]): Float32Array[] {
  return channels.map((channel) => channel.slice());
}

function sliceChannels(
  channels: Float32Array[],
  sampleRate: number,
  startSec: number,
  endSec: number
): Float32Array[] {
  const length = channels[0]?.length ?? 0;
  const start = clamp(Math.round(startSec * sampleRate), 0, Math.max(0, length - 1));
  const end = clamp(Math.round(endSec * sampleRate), start + 1, length);
  return channels.map((channel) => channel.slice(start, end));
}

function applyGain(channels: Float32Array[], db: number): Float32Array[] {
  const gain = Math.pow(10, clamp(db, -96, 24) / 20);
  return channels.map((channel) => {
    const out = new Float32Array(channel.length);
    for (let i = 0; i < channel.length; i++) out[i] = channel[i] * gain;
    return out;
  });
}

function applyNormalize(channels: Float32Array[], peakDb: number): Float32Array[] {
  const measure = measureChannels(channels);
  if (measure.peak < 1e-7) return clone(channels);
  const target = Math.pow(10, clamp(peakDb, -24, 0) / 20);
  return applyGain(channels, 20 * Math.log10(target / measure.peak));
}

function applyFade(
  channels: Float32Array[],
  sampleRate: number,
  fadeInSec: number,
  fadeOutSec: number,
  curve: "linear" | "equal-power"
): Float32Array[] {
  const length = channels[0]?.length ?? 0;
  const inSamples = clamp(Math.round(fadeInSec * sampleRate), 0, length);
  const outSamples = clamp(Math.round(fadeOutSec * sampleRate), 0, length);
  return channels.map((channel) => {
    const out = channel.slice();
    for (let i = 0; i < inSamples; i++) {
      const phase = inSamples > 1 ? i / (inSamples - 1) : 1;
      out[i] *= curve === "equal-power" ? Math.sin(phase * Math.PI * 0.5) : phase;
    }
    for (let i = 0; i < outSamples; i++) {
      const index = length - 1 - i;
      if (index < 0) break;
      const phase = outSamples > 1 ? i / (outSamples - 1) : 1;
      out[index] *= curve === "equal-power" ? Math.sin(phase * Math.PI * 0.5) : phase;
    }
    return out;
  });
}

function reverseChannels(channels: Float32Array[]): Float32Array[] {
  return channels.map((channel) => {
    const out = new Float32Array(channel.length);
    for (let i = 0, len = channel.length; i < len; i++) out[i] = channel[len - 1 - i];
    return out;
  });
}

/** Applies one edit to a fresh copy. */
export function applySampleEdit(
  channels: Float32Array[],
  sampleRate: number,
  edit: SampleEdit
): { channels: Float32Array[]; sampleRate: number } {
  switch (edit.type) {
    case "trim":
      return {
        channels: sliceChannels(channels, sampleRate, edit.startSec, edit.endSec),
        sampleRate,
      };
    case "gain":
      return { channels: applyGain(channels, edit.db), sampleRate };
    case "normalize":
      return { channels: applyNormalize(channels, edit.peakDb ?? -1), sampleRate };
    case "fade":
      return {
        channels: applyFade(
          channels,
          sampleRate,
          edit.fadeInSec,
          edit.fadeOutSec,
          edit.curve
        ),
        sampleRate,
      };
    case "reverse":
      return { channels: reverseChannels(channels), sampleRate };
    case "timeStretch": {
      const ratio = clamp(edit.ratio, 0.1, 10);
      return {
        channels: timeStretchChannels(channels, sampleRate, ratio, { method: edit.method }),
        sampleRate,
      };
    }
    case "pitchShift":
      return {
        channels: pitchShiftChannels(channels, sampleRate, edit.semitones, {
          method: edit.method,
        }),
        sampleRate,
      };
    case "formantShift":
      return {
        channels: formantShiftChannels(channels, sampleRate, edit.semitones, {
          method: edit.method,
        }),
        sampleRate,
      };
    case "resample": {
      const target = clamp(edit.targetRate, 8000, 192000);
      return resampleChannels(channels, sampleRate, target);
    }
    case "quantize": {
      const pcm = quantizeChannels(channels, {
        bits: edit.bits,
        dither: edit.dither,
        seed: edit.seed,
      });
      const scale = 1 / pcm.fullScale;
      return {
        channels: pcm.data.map((data) => {
          const out = new Float32Array(data.length);
          for (let i = 0; i < data.length; i++) out[i] = data[i] * scale;
          return out;
        }),
        sampleRate,
      };
    }
    default:
      return { channels: clone(channels), sampleRate };
  }
}

/** Applies a non-destructive command list in order. */
export function applySampleEdits(
  sourceChannels: Float32Array[],
  sourceRate: number,
  edits: readonly SampleEdit[]
): SampleEditResult {
  let channels = clone(sourceChannels);
  let sampleRate = sourceRate;
  for (const edit of edits) {
    const result = applySampleEdit(channels, sampleRate, edit);
    channels = result.channels;
    sampleRate = result.sampleRate;
  }
  const measure = measureChannels(channels);
  return {
    channels,
    sampleRate,
    edits: edits.slice(),
    peak: measure.peak,
    rms: measure.rms,
    durationSec: channels[0]?.length ? channels[0].length / sampleRate : 0,
  };
}

/** Reads PCM from a decoded buffer without sharing its backing store. */
export function readChannelsFromBuffer(buffer: AudioBuffer): Float32Array[] {
  const count = Math.max(1, buffer.numberOfChannels || 1);
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < count; ch++) {
    const data = buffer.getChannelData(ch);
    channels.push(data instanceof Float32Array ? data.slice() : new Float32Array(data));
  }
  return channels;
}

/** Creates a real AudioBuffer from edited channels (copies the data). */
export function createAudioBufferFromChannels(
  ctx: BaseAudioContext,
  channels: Float32Array[],
  sampleRate: number,
  durationSec?: number
): AudioBuffer {
  const length = Math.max(
    1,
    Math.round((durationSec ?? (channels[0]?.length ?? 0) / sampleRate) * sampleRate)
  );
  const buffer = ctx.createBuffer(Math.max(1, channels.length), length, sampleRate);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const source = channels[ch] ?? channels[0] ?? new Float32Array(length);
    buffer.getChannelData(ch).set(source.subarray(0, length));
  }
  return buffer;
}

/** Human-readable command label for the editor list. */
export function describeSampleEdit(edit: SampleEdit): string {
  switch (edit.type) {
    case "trim":
      return `Trim ${edit.startSec.toFixed(3)}s → ${edit.endSec.toFixed(3)}s`;
    case "gain":
      return `Gain ${edit.db > 0 ? "+" : ""}${edit.db.toFixed(1)} dB`;
    case "normalize":
      return `Normalize to ${(edit.peakDb ?? -1).toFixed(1)} dBFS`;
    case "fade":
      return `Fade ${edit.fadeInSec.toFixed(3)}s / ${edit.fadeOutSec.toFixed(3)}s (${edit.curve})`;
    case "reverse":
      return "Reverse";
    case "timeStretch":
      return `Time stretch ${edit.ratio.toFixed(3)}× (${edit.method})`;
    case "pitchShift":
      return `Pitch ${edit.semitones > 0 ? "+" : ""}${edit.semitones.toFixed(2)} st (${edit.method})`;
    case "formantShift":
      return `Formant ${edit.semitones > 0 ? "+" : ""}${edit.semitones.toFixed(2)} st`;
    case "resample":
      return `Resample to ${(edit.targetRate / 1000).toFixed(1)} kHz`;
    case "quantize":
      return `Quantize ${edit.bits}-bit (${edit.dither})`;
    default:
      return "Edit";
  }
}

/** Immutable undo/redo stack for the sample editor. */
export class SampleEditStack {
  private edits: SampleEdit[] = [];
  private redoStack: SampleEdit[] = [];

  list(): readonly SampleEdit[] {
    return this.edits;
  }

  canUndo(): boolean {
    return this.edits.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  push(edit: SampleEdit): readonly SampleEdit[] {
    this.edits.push(edit);
    this.redoStack = [];
    return this.edits;
  }

  undo(): readonly SampleEdit[] {
    const last = this.edits.pop();
    if (last) this.redoStack.push(last);
    return this.edits;
  }

  redo(): readonly SampleEdit[] {
    const last = this.redoStack.pop();
    if (last) this.edits.push(last);
    return this.edits;
  }

  clear(): readonly SampleEdit[] {
    this.edits = [];
    this.redoStack = [];
    return this.edits;
  }
}
