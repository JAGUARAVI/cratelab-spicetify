/**
 * Trigger resolution + scheduled choke planning for mapped sampler events.
 *
 * `resolveMappedEvent` is used identically by live playback, the full bounce and
 * stem rendering. It returns concrete zone/buffer/play triples, falling back to
 * the legacy slice voice when no zone matches.
 */

import type { SamplerMapping, SamplerZone, Slice } from "../types";
import {
  RoundRobinState,
  resolvePadPerformance,
  selectPadZones,
  selectZones,
  zonesForSlice,
} from "./mappingModel";
import { resolveZonePlay, type ResolvedZonePlay } from "./zonePlayback";

export interface MappedTick {
  zone: SamplerZone;
  buffer: AudioBuffer;
  play: ResolvedZonePlay;
  /** Choke group resolved for this tick. */
  chokeGroup: number;
}

export interface MappedEventInput {
  mapping: SamplerMapping;
  sliceIndex: number;
  /** MIDI key for key-zone selection; defaults to the mapping's default key. */
  key?: number;
  velocity: number;
  slice: Slice | null;
  /** Track's default chop-bank buffer. */
  defaultBuffer: AudioBuffer | null;
  resolveBuffer: (assetId: string) => AudioBuffer | null;
  playbackSpeed?: number;
  gateSec?: number;
  /** Sequencer clip gain multiplier (1 = unchanged). */
  gain?: number;
  roundRobin: RoundRobinState;
}

/** True when this mapping has zones for the slice (so mapping should be used). */
export function mappingCoversSlice(mapping: SamplerMapping, sliceIndex: number): boolean {
  return mapping.enabled && zonesForSlice(mapping, sliceIndex).length > 0;
}

/** Resolves every zone that sounds for one sequenced/legacy slice trigger. */
export function resolveMappedEvent(input: MappedEventInput): MappedTick[] {
  if (!mappingCoversSlice(input.mapping, input.sliceIndex)) return [];
  const key = input.key ?? input.mapping.defaultKey;
  const zones = selectZones(
    input.mapping,
    { key, velocity: input.velocity, sliceIndex: input.sliceIndex },
    input.roundRobin
  );
  const ticks: MappedTick[] = [];
  for (const zone of zones) {
    const buffer = zone.assetId ? input.resolveBuffer(zone.assetId) : input.defaultBuffer;
    if (!buffer) continue;
    const slice = zone.assetId ? null : input.slice;
    const effective =
      slice && !zone.assetId
        ? {
            ...zone,
            tuningSemitones: zone.tuningSemitones + (slice.pitchSemitones || 0),
            tuningCents: zone.tuningCents + (slice.detuneCents || 0),
          }
        : zone;
    const play = resolveZonePlay(effective, {
      key,
      velocity: input.velocity,
      playbackSpeed: input.playbackSpeed,
      assetDurationSec: buffer.duration,
      slice,
      gateSec: input.gateSec,
    });
    if (!play) continue;
    play.gain = Math.min(4, play.gain * Math.max(0, input.gain ?? 1));
    ticks.push({ zone, buffer, play, chokeGroup: zone.chokeGroup });
  }
  return ticks;
}

export interface MappedPadInput {
  mapping: SamplerMapping;
  padIndex: number;
  velocity?: number;
  chordSetId?: string | null;
  /** Slice bank for slice-based pads. */
  slices: readonly Slice[];
  defaultBuffer: AudioBuffer | null;
  resolveBuffer: (assetId: string) => AudioBuffer | null;
  playbackSpeed?: number;
  /** Held length for a gate pad; undefined = natural/oneshot. */
  gateSec?: number;
  roundRobin: RoundRobinState;
}

export interface MappedPadTick extends MappedTick {
  padIndex: number;
  /** Effective MIDI note after chord-set transposition. */
  key: number;
}

/**
 * Resolves a pad press (including chord-set expansion and drum layering) into
 * voices. Slice-based pads work even when no mapping zones were authored.
 */
export function resolveMappedPad(input: MappedPadInput): MappedPadTick[] {
  const hits = resolvePadPerformance(input.mapping, input.padIndex, {
    velocity: input.velocity,
    chordSetId: input.chordSetId,
  });
  const ticks: MappedPadTick[] = [];
  for (const hit of hits) {
    const zones = selectPadZones(
      input.mapping,
      hit.padIndex,
      { velocity: hit.velocity, key: hit.key },
      input.roundRobin
    );
    for (const zone of zones) {
      const slice =
        zone.sliceIndex !== undefined ? input.slices[zone.sliceIndex] || null : null;
      const buffer = zone.assetId ? input.resolveBuffer(zone.assetId) : input.defaultBuffer;
      if (!buffer) continue;
      const fallbackPad = zone.id.startsWith("pad-slice-");
      const effective =
        slice && !zone.assetId
          ? {
              ...zone,
              tuningSemitones: zone.tuningSemitones + (slice.pitchSemitones || 0),
              tuningCents: zone.tuningCents + (slice.detuneCents || 0),
              gain: zone.gain * (fallbackPad ? slice.gain : 1),
              pan: fallbackPad ? zone.pan + slice.pan : zone.pan,
              chokeGroup: zone.chokeGroup || slice.chokeGroup,
              amp: fallbackPad
                ? {
                    attackSec: slice.attack,
                    decaySec: slice.decay,
                    sustain: slice.sustain,
                    releaseSec: slice.release,
                  }
                : zone.amp,
            }
          : zone;
      const play = resolveZonePlay(effective, {
        key: hit.key,
        velocity: hit.velocity,
        playbackSpeed: input.playbackSpeed,
        assetDurationSec: buffer.duration,
        slice: zone.assetId ? null : slice,
        gateSec: input.gateSec,
      });
      if (!play) continue;
      // Pad gain/pan layer on top of the zone's own values.
      play.gain = Math.min(4, play.gain * Math.max(0, hit.gain));
      play.pan = Math.max(-1, Math.min(1, play.pan + hit.pan));
      ticks.push({
        zone,
        buffer,
        play,
        chokeGroup: hit.chokeGroup || zone.chokeGroup,
        padIndex: hit.padIndex,
        key: hit.key,
      });
    }
  }
  return ticks;
}

export interface PlannedMappedVoice {
  tick: MappedTick;
  /** Absolute event start, seconds on the rendered timeline. */
  startSec: number;
}

/**
 * Applies choke groups to an offline plan: a voice is shortened at the next
 * event that contains a zone in the same choke group. Live playback gets the
 * same result from `AudioEngine.triggerMappedZone` stopping voices at `when`.
 */
export function applyMappedChokeCuts(voices: PlannedMappedVoice[]): void {
  const ordered = [...voices].sort((a, b) => a.startSec - b.startSec);
  for (let i = 0; i < ordered.length; i++) {
    const current = ordered[i];
    if (current.tick.chokeGroup <= 0) continue;
    let cutSec = Infinity;
    for (let j = i + 1; j < ordered.length; j++) {
      const next = ordered[j];
      if (next.startSec < current.startSec - 0.0001) continue;
      if (next.tick.chokeGroup === current.tick.chokeGroup) {
        cutSec = next.startSec;
        break;
      }
    }
    if (Number.isFinite(cutSec)) {
      const maxLen = Math.max(0.005, cutSec - current.startSec);
      if (maxLen < current.tick.play.durationSec) {
        current.tick.play.durationSec = maxLen;
        current.tick.play.gateLimited = true;
      }
    }
  }
}
