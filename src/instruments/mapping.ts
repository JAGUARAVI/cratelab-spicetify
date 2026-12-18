import type { InstrumentZone, SampledInstrumentContent } from "./types";
import { clamp } from "./music";

export interface ZoneMatch {
  zone: InstrumentZone;
  /** Zones that cover the same key/velocity with a different round robin. */
  roundRobinGroup: InstrumentZone[];
  rrIndex: number;
}

export interface ZoneValidationIssue {
  zoneKey: string;
  message: string;
}

/** Human-readable identity for a round-robin group. */
export function roundRobinGroupKey(zone: InstrumentZone): string {
  return `${zone.rootNote}:${zone.velocityLow}:${zone.velocityHigh}`;
}

/**
 * Validates a sampled instrument mapping. Real content bugs (missing asset
 * ids, inverted ranges, non-contiguous key coverage) are surfaced instead of
 * silently falling back to another sample.
 */
export function validateZones(content: SampledInstrumentContent): ZoneValidationIssue[] {
  const issues: ZoneValidationIssue[] = [];
  if (content.zones.length === 0) {
    issues.push({ zoneKey: "*", message: "no zones" });
    return issues;
  }
  const seenRoundRobin = new Set<string>();
  for (const zone of content.zones) {
    const key = `${zone.assetId}`;
    if (!zone.assetId) issues.push({ zoneKey: key, message: "missing asset id" });
    if (!Number.isFinite(zone.rootNote) || zone.rootNote < 0 || zone.rootNote > 127) {
      issues.push({ zoneKey: key, message: `invalid root note ${zone.rootNote}` });
    }
    if (zone.keyLow > zone.keyHigh) issues.push({ zoneKey: key, message: "keyLow > keyHigh" });
    if (zone.velocityLow > zone.velocityHigh) {
      issues.push({ zoneKey: key, message: "velocityLow > velocityHigh" });
    }
    if (zone.keyLow < 0 || zone.keyHigh > 127) {
      issues.push({ zoneKey: key, message: "key range outside 0..127" });
    }
    if (zone.velocityLow < 1 || zone.velocityHigh > 127) {
      issues.push({ zoneKey: key, message: "velocity range outside 1..127" });
    }
    if (zone.loopStartSec !== undefined && zone.loopEndSec !== undefined) {
      if (zone.loopStartSec >= zone.loopEndSec) {
        issues.push({ zoneKey: key, message: "loop start >= loop end" });
      }
    } else if (zone.loopStartSec !== undefined || zone.loopEndSec !== undefined) {
      issues.push({ zoneKey: key, message: "only one loop point supplied" });
    }
    const group = `${roundRobinGroupKey(zone)}:${zone.roundRobin}`;
    if (seenRoundRobin.has(group)) {
      issues.push({ zoneKey: key, message: "duplicate round robin slot" });
    }
    seenRoundRobin.add(group);
  }

  // Every velocity layer must cover the same playable key range. Otherwise a
  // note can fall into a hole and sound at a wildly different level.
  const byVelocity = new Map<number, InstrumentZone[]>();
  for (const zone of content.zones) {
    const list = byVelocity.get(zone.velocityLow) || [];
    list.push(zone);
    byVelocity.set(zone.velocityLow, list);
  }
  const coverages = Array.from(byVelocity.entries()).map(([velocity, zones]) => {
    const sorted = [...zones].sort((a, b) => a.keyLow - b.keyLow);
    const groups: Array<[number, number]> = [];
    for (const zone of sorted) {
      const last = groups[groups.length - 1];
      if (last && zone.keyLow <= last[1] + 1) {
        last[1] = Math.max(last[1], zone.keyHigh);
      } else {
        groups.push([zone.keyLow, zone.keyHigh]);
      }
    }
    return { velocity, groups };
  });
  const reference = coverages[0]?.groups;
  if (reference) {
    for (const coverage of coverages.slice(1)) {
      if (coverage.groups.length !== reference.length) {
        issues.push({
          zoneKey: `velocity:${coverage.velocity}`,
          message: "velocity layer key coverage differs from the first layer",
        });
        continue;
      }
      for (let i = 0; i < reference.length; i++) {
        if (
          coverage.groups[i][0] !== reference[i][0] ||
          coverage.groups[i][1] !== reference[i][1]
        ) {
          issues.push({
            zoneKey: `velocity:${coverage.velocity}`,
            message: "velocity layer key coverage differs from the first layer",
          });
          break;
        }
      }
    }
  }
  return issues;
}

/** Picks the velocity layer that owns this velocity (clamped to the nearest). */
export function velocityLayerFor(
  zones: InstrumentZone[],
  velocity: number
): { low: number; high: number; distance: number } {
  const v = clamp(velocity, 1, 127);
  const layers = Array.from(
    new Map(zones.map((z) => [z.velocityLow, { low: z.velocityLow, high: z.velocityHigh }])).values()
  ).sort((a, b) => a.low - b.low);
  let best = layers[0];
  let bestDistance = Infinity;
  for (const layer of layers) {
    const distance = v < layer.low ? layer.low - v : v > layer.high ? v - layer.high : 0;
    if (distance < bestDistance) {
      best = layer;
      bestDistance = distance;
    }
  }
  return { ...best, distance: bestDistance };
}

/**
 * Selects the zone for a note. Key ranges are authoritative; when a note is
 * outside every zone the nearest root is used (with transposition) so extreme
 * notes still play rather than silently vanishing.
 */
export function selectZone(
  content: SampledInstrumentContent,
  midi: number,
  velocity: number,
  roundRobinIndex: number
): ZoneMatch {
  const v = clamp(velocity, 1, 127);
  const layer = velocityLayerFor(content.zones, v);
  let candidates = content.zones.filter(
    (z) => z.velocityLow === layer.low && z.velocityHigh === layer.high && midi >= z.keyLow && midi <= z.keyHigh
  );
  if (candidates.length === 0) {
    // Nearest zone in the chosen velocity layer, then any layer.
    const sorted = [...content.zones]
      .filter((z) => z.velocityLow === layer.low)
      .sort((a, b) => Math.abs(a.rootNote - midi) - Math.abs(b.rootNote - midi));
    candidates = sorted.slice(0, 1);
  }
  if (candidates.length === 0) candidates = [...content.zones];
  const group = content.zones
    .filter(
      (z) =>
        z.velocityLow === layer.low &&
        z.velocityHigh === layer.high &&
        z.keyLow <= midi &&
        z.keyHigh >= midi
    )
    .sort((a, b) => a.roundRobin - b.roundRobin);
  const rrGroup = group.length > 0 ? group : candidates.slice(0, 1);
  const rrIndex = Math.abs(Math.floor(roundRobinIndex)) % rrGroup.length;
  return { zone: rrGroup[rrIndex], roundRobinGroup: rrGroup, rrIndex };
}

const rrCounters = new Map<string, number>();

/** Advances and returns a deterministic round-robin slot for one zone group. */
export function nextRoundRobin(scope: string, groupSize: number): number {
  if (groupSize <= 0) return 0;
  const current = rrCounters.get(scope) || 0;
  rrCounters.set(scope, current + 1);
  return current % groupSize;
}

export function resetRoundRobinState(): void {
  rrCounters.clear();
}

/** Debug helper used by the mapping editor: which zones overlap a note? */
export function zonesAtNote(
  content: SampledInstrumentContent,
  midi: number,
  velocity: number
): InstrumentZone[] {
  const v = clamp(velocity, 1, 127);
  return content.zones.filter(
    (z) =>
      midi >= z.keyLow &&
      midi <= z.keyHigh &&
      v >= z.velocityLow &&
      v <= z.velocityHigh
  );
}

export function zoneKeyRange(content: SampledInstrumentContent): { low: number; high: number } {
  let low = 127;
  let high = 0;
  for (const zone of content.zones) {
    low = Math.min(low, zone.keyLow);
    high = Math.max(high, zone.keyHigh);
  }
  return content.zones.length === 0 ? { low: 60, high: 60 } : { low, high };
}

/** Stable id for the sample file in a zone (used in fingerprints/tests). */
export function zoneFileName(zone: InstrumentZone): string {
  return zone.assetId.split(".").slice(-1)[0] || zone.assetId;
}
