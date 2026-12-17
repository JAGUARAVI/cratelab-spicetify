/**
 * AudioBuffer-level Auto-Tune Studio API.
 *
 * `psola.ts` owns the DSP; this module adapts decoded project audio to and from
 * the pure channel API, produces a UI-friendly analysis summary, and creates a
 * real AudioBuffer for preview/render. The corrected buffer always has the same
 * duration and channel count as the source, so slice bounds, clip lengths and
 * the project asset graph stay valid.
 */

import { midiName } from "../arrangement/scales";
import {
  AutotuneParams,
  autotuneTargetMidi,
  midiToFrequency,
  nearestAutotuneMidi,
} from "./types";
import {
  PsolaAnalysis,
  PsolaOptions,
  PsolaRegion,
  analyzePsolaPitch,
  medianCorrectedMidiInRegion,
  medianMidiInRegion,
  psolaPitchCorrect,
} from "./psola";

export interface StudioAutotuneAnalysis {
  params: AutotuneParams;
  sampleRate: number;
  durationSec: number;
  length: number;
  channels: number;
  region: PsolaRegion;
  frames: PsolaAnalysis["frames"];
  voicedRatio: number;
  /** Median detected pitch in the analysed region. */
  detectedMidi: number;
  /** Median note/chromatic target before retune smoothing. */
  targetMidi: number;
  /** Median corrected pitch the synthesiser will produce. */
  correctedMidi: number;
  detectedNote: string;
  targetNote: string;
  correctedNote: string;
  /** Detected pitch offset from the nearest un-transposed note, in cents. */
  cents: number;
  monophonic: boolean;
  warnings: string[];
  /** True when there is at least one frame the synthesiser can correct. */
  correctable: boolean;
}

export interface StudioAutotuneResult {
  channels: Float32Array[];
  sampleRate: number;
  length: number;
  analysis: StudioAutotuneAnalysis;
  warnings: string[];
}

export interface StudioAutotuneBufferResult extends StudioAutotuneResult {
  buffer: AudioBuffer;
}

function noteOrDash(midi: number): string {
  return Number.isFinite(midi) ? midiName(Math.round(midi)) : "—";
}

function clampRegion(region: PsolaRegion | undefined, durationSec: number): PsolaRegion {
  const start = Number.isFinite(region?.startSec) ? Math.max(0, region!.startSec) : 0;
  const end = Number.isFinite(region?.endSec)
    ? Math.min(durationSec, Math.max(start, region!.endSec))
    : durationSec;
  return { startSec: start, endSec: end };
}

export function readAudioBufferChannels(buffer: AudioBuffer): Float32Array[] {
  const count = Math.max(1, buffer.numberOfChannels || 1);
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < count; ch++) {
    const data = buffer.getChannelData(ch);
    channels.push(data instanceof Float32Array ? data : new Float32Array(data));
  }
  return channels;
}

export function summarizePsolaAnalysis(
  params: AutotuneParams,
  analysis: PsolaAnalysis,
  channels: number,
  region: PsolaRegion
): StudioAutotuneAnalysis {
  const detectedMidi = medianMidiInRegion(analysis, region.startSec, region.endSec);
  const correctedMidi = medianCorrectedMidiInRegion(analysis, region.startSec, region.endSec);

  const targetValues: number[] = [];
  let correctable = false;
  for (const frame of analysis.frames) {
    if (frame.timeSec < region.startSec || frame.timeSec > region.endSec) continue;
    if (!frame.voiced) continue;
    if (Number.isFinite(frame.correctedMidi)) correctable = true;
    if (Number.isFinite(frame.targetMidi)) targetValues.push(frame.targetMidi);
  }
  targetValues.sort((a, b) => a - b);
  const targetMidi =
    targetValues.length > 0 ? targetValues[targetValues.length >> 1] : Number.NaN;
  const nearestNote = nearestAutotuneMidi(detectedMidi, params);
  const cents =
    Number.isFinite(detectedMidi) && Number.isFinite(nearestNote)
      ? (detectedMidi - nearestNote) * 100
      : 0;

  const warnings = analysis.warnings.slice();
  if (
    !analysis.monophonic &&
    !warnings.some((warning) => /monophonic/i.test(warning))
  ) {
    warnings.unshift(
      "This source is not reliably monophonic. Auto-Tune Studio only corrects a single voice/instrument at a time."
    );
  }

  return {
    params,
    sampleRate: analysis.sampleRate,
    durationSec: analysis.durationSec,
    length: Math.round(analysis.durationSec * analysis.sampleRate),
    channels,
    region,
    frames: analysis.frames,
    voicedRatio: analysis.voicedRatio,
    detectedMidi,
    targetMidi,
    correctedMidi,
    detectedNote: noteOrDash(detectedMidi),
    targetNote: noteOrDash(targetMidi),
    correctedNote: noteOrDash(correctedMidi),
    cents,
    monophonic: analysis.monophonic,
    warnings,
    correctable,
  };
}

/** Analyses a decoded buffer and returns the exact pitch track the UI draws. */
export function analyzeStudioBuffer(
  buffer: AudioBuffer,
  params: AutotuneParams,
  options: Pick<PsolaOptions, "region" | "onProgress"> = {}
): StudioAutotuneAnalysis {
  const channels = readAudioBufferChannels(buffer);
  const sampleRate = buffer.sampleRate;
  const durationSec = buffer.duration || (channels[0]?.length ?? 0) / Math.max(1, sampleRate);
  const region = clampRegion(options.region, durationSec);
  const analysis = analyzePsolaPitch(channels, sampleRate, params, {
    region,
    onProgress: options.onProgress,
  });
  return summarizePsolaAnalysis(params, analysis, channels.length, region);
}

/** Pure channel render (used by tests and non-Web-Audio callers). */
export function renderStudioAutotuneChannels(
  channels: Float32Array[],
  sampleRate: number,
  params: AutotuneParams,
  options: Pick<PsolaOptions, "region" | "onProgress"> = {}
): StudioAutotuneResult {
  const durationSec =
    (channels[0]?.length ?? 0) / Math.max(1, sampleRate);
  const region = clampRegion(options.region, durationSec);
  const result = psolaPitchCorrect(channels, sampleRate, params, {
    region,
    onProgress: options.onProgress,
  });
  const analysis = summarizePsolaAnalysis(
    params,
    result.analysis,
    Math.max(1, channels.length),
    region
  );
  return {
    channels: result.channels,
    sampleRate,
    length: result.length,
    analysis,
    warnings: analysis.warnings,
  };
}

/**
 * Renders a corrected AudioBuffer. Same length and channel count as `source`,
 * so callers can swap assets without touching slice/clip timing.
 */
export function renderStudioAutotunedBuffer(
  ctx: BaseAudioContext,
  source: AudioBuffer,
  params: AutotuneParams,
  options: Pick<PsolaOptions, "region" | "onProgress"> = {}
): StudioAutotuneBufferResult {
  const sourceChannels = readAudioBufferChannels(source);
  const rendered = renderStudioAutotuneChannels(
    sourceChannels,
    source.sampleRate,
    params,
    options
  );
  const buffer = ctx.createBuffer(
    Math.max(1, rendered.channels.length),
    Math.max(1, rendered.length),
    source.sampleRate
  );
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    buffer.getChannelData(ch).set(rendered.channels[ch] || new Float32Array(rendered.length));
  }
  return { ...rendered, buffer };
}

/** Target lookup exposed for UI hints (same contract as the live/MIDI paths). */
export function studioTargetForMidi(
  detectedMidi: number,
  params: AutotuneParams
): number | null {
  return autotuneTargetMidi(detectedMidi, params, 1);
}

/** Frequency helper used by tuner readouts. */
export function studioMidiToHz(midi: number): number {
  return midiToFrequency(midi);
}
