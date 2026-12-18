import {
  DawTrack,
  DrumLaneId,
  LaneRoutingConnection,
  MixGroup,
  MixRouting,
  MixState,
  MixVca,
  RoutingConnection,
  RoutingTap,
  RoutingTargetId,
  TrackFolder,
} from "../types";
import { folderChain } from "../arrangement/takes";

/**
 * Pure routing/PDC model shared by the live transport, the offline mixer and
 * the UI/MCP. Keeping one graph resolver is what makes a live play and a bounce
 * agree on gains, audibility and delay-compensation times.
 */

export const MASTER_ROUTING_TARGET = "master" as const;
export const MAX_CHANNEL_LATENCY_SAMPLES = 96000;

const NO_CONNECTIONS: RoutingConnection[] = [];
const NO_LANE_CONNECTIONS: LaneRoutingConnection[] = [];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function finite(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function newRoutingGroupId(now = Date.now()): string {
  return `grp-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function newRoutingVcaId(now = Date.now()): string {
  return `vca-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function newRoutingConnectionId(now = Date.now()): string {
  return `rte-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function newLaneRoutingConnectionId(now = Date.now()): string {
  return `lrt-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function defaultMixRouting(): MixRouting {
  return { groups: [], vcas: [], connections: [], laneConnections: [] };
}

export function createMixGroup(
  name: string,
  id = newRoutingGroupId(),
  patch: Partial<MixGroup> = {}
): MixGroup {
  return {
    id,
    name: name.trim() || "Group",
    color: patch.color || "#7dd3fc",
    volume: clamp(finite(patch.volume, 1), 0, 1.5),
    pan: clamp(finite(patch.pan, 0), -1, 1),
    stereoWidth: clamp(finite(patch.stereoWidth, 1), 0, 2),
    muted: Boolean(patch.muted),
    solo: Boolean(patch.solo),
  };
}

export function createMixVca(
  name: string,
  id = newRoutingVcaId(),
  patch: Partial<MixVca> = {}
): MixVca {
  return {
    id,
    name: name.trim() || "VCA",
    color: patch.color || "#fbbf24",
    gainDb: clamp(finite(patch.gainDb, 0), -60, 12),
    muted: Boolean(patch.muted),
    solo: Boolean(patch.solo),
    memberIds: Array.isArray(patch.memberIds)
      ? Array.from(new Set(patch.memberIds.filter((m): m is string => typeof m === "string" && m.length > 0)))
      : [],
  };
}

export interface NormalizeRoutingOptions {
  /** Existing track ids; used to drop dangling matrix lanes/members. */
  tracks: DawTrack[];
}

/**
 * Sanitizes persisted or UI-edited routing. Dangling ids are dropped, gains are
 * clamped, duplicate cells collapse (last one wins) and group -> group feedback
 * loops are broken by dropping the offending connection. The result is always
 * a valid acyclic matrix.
 */
export function normalizeMixRouting(
  input: Partial<MixRouting> | undefined,
  tracks: DawTrack[]
): MixRouting {
  const trackIds = new Set(tracks.map((t) => t.id));
  const trackById = new Map(tracks.map((t) => [t.id, t]));
  const groups: MixGroup[] = [];
  const groupIds = new Set<string>();
  const seenGroupIds = new Set<string>();

  for (const raw of Array.isArray(input?.groups) ? input!.groups : []) {
    if (!raw || typeof raw !== "object") continue;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id || id === MASTER_ROUTING_TARGET || trackIds.has(id) || seenGroupIds.has(id)) continue;
    seenGroupIds.add(id);
    const group = createMixGroup(
      typeof raw.name === "string" && raw.name.trim() ? raw.name : `Group ${groups.length + 1}`,
      id,
      raw
    );
    groups.push(group);
    groupIds.add(id);
  }

  const groupById = new Map(groups.map((g) => [g.id, g]));
  const adjacency = new Map<string, Set<string>>();
  for (const g of groups) adjacency.set(g.id, new Set());

  const validTarget = (id: unknown): id is string =>
    id === MASTER_ROUTING_TARGET ||
    (typeof id === "string" && groupIds.has(id));

  const wouldCreateGroupCycle = (sourceId: string, targetId: string): boolean => {
    if (!groupIds.has(sourceId) || !groupIds.has(targetId)) return false;
    if (sourceId === targetId) return true;
    // Adding source -> target loops when target already reaches source.
    const stack = [targetId];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (id === sourceId) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      const next = adjacency.get(id);
      if (!next) continue;
      for (const n of next) stack.push(n);
    }
    return false;
  };

  const connections: RoutingConnection[] = [];
  const seenCells = new Set<string>();
  const rawConnections = Array.isArray(input?.connections) ? input!.connections : [];
  for (const raw of rawConnections) {
    if (!raw || typeof raw !== "object") continue;
    const sourceId = typeof raw.sourceId === "string" ? raw.sourceId : "";
    const targetId = raw.targetId;
    if (!trackIds.has(sourceId) && !groupIds.has(sourceId)) continue;
    if (!validTarget(targetId)) continue;
    if (sourceId === targetId) continue;
    // Zero-gain cells are legal: they explicitly silence a source instead of
    // letting it fall back to the implicit unity route to master.
    const gain = clamp(finite(raw.gain, 0), 0, 1.5);
    const tap: RoutingTap = raw.tap === "preFader" ? "preFader" : "postFader";
    const cell = `${sourceId}\u0000${targetId}`;
    if (seenCells.has(cell)) continue;
    if (wouldCreateGroupCycle(sourceId, targetId)) continue;
    seenCells.add(cell);
    if (groupIds.has(sourceId) && targetId !== MASTER_ROUTING_TARGET) {
      adjacency.get(sourceId)!.add(targetId as string);
    }
    connections.push({
      id:
        typeof raw.id === "string" && raw.id.length > 0
          ? raw.id
          : newRoutingConnectionId(),
      sourceId,
      targetId: targetId as RoutingTargetId,
      gain,
      tap: groupIds.has(sourceId) ? "postFader" : tap,
    });
  }

  const laneConnections: LaneRoutingConnection[] = [];
  const seenLanes = new Set<string>();
  const validLanes = new Set<DrumLaneId>(["kick", "sub808", "snare", "hatClosed", "hatOpen", "perc"]);
  for (const raw of Array.isArray(input?.laneConnections) ? input!.laneConnections : []) {
    if (!raw || typeof raw !== "object") continue;
    const trackId = typeof raw.trackId === "string" ? raw.trackId : "";
    const track = trackById.get(trackId);
    if (!track || track.type !== "drums") continue;
    if (!validLanes.has(raw.lane)) continue;
    if (!validTarget(raw.targetId)) continue;
    const gain = clamp(finite(raw.gain, 0), 0, 1.5);
    if (gain <= 0.0005) continue;
    const key = `${trackId}\u0000${raw.lane}\u0000${raw.targetId}`;
    if (seenLanes.has(key)) continue;
    seenLanes.add(key);
    laneConnections.push({
      id:
        typeof raw.id === "string" && raw.id.length > 0
          ? raw.id
          : newLaneRoutingConnectionId(),
      trackId,
      lane: raw.lane,
      targetId: raw.targetId as RoutingTargetId,
      gain,
    });
  }

  const vcas: MixVca[] = [];
  const seenVcaIds = new Set<string>();
  const memberUniverse = new Set([...trackIds, ...groupIds]);
  for (const raw of Array.isArray(input?.vcas) ? input!.vcas : []) {
    if (!raw || typeof raw !== "object") continue;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id || seenGroupIds.has(id) || seenVcaIds.has(id)) continue;
    seenVcaIds.add(id);
    const members = Array.isArray(raw.memberIds)
      ? Array.from(new Set(raw.memberIds.filter((m): m is string => typeof m === "string" && memberUniverse.has(m))))
      : [];
    vcas.push({
      ...createMixVca(
        typeof raw.name === "string" && raw.name.trim() ? raw.name : `VCA ${vcas.length + 1}`,
        id,
        raw
      ),
      memberIds: members,
    });
  }

  // Keep referenced-but-empty group strips from being garbage-collected by
  // ensuring the caller always sees the normalized group list.
  void groupById;
  return { groups, vcas, connections, laneConnections };
}

export interface ResolvedRoutingConnection extends RoutingConnection {
  /** True for the implicit unity route to master used by legacy sources. */
  implicit: boolean;
}

export interface ResolvedLaneConnection extends LaneRoutingConnection {
  implicit: false;
}

export interface RoutingPlan {
  routing: MixRouting;
  groupsById: Map<string, MixGroup>;
  /** All outgoing connections per track/group, including the implicit master route. */
  connectionsBySource: Map<string, ResolvedRoutingConnection[]>;
  laneConnectionsByTrack: Map<string, Map<DrumLaneId, ResolvedLaneConnection[]>>;
  /** Compensation delay in samples for every connection edge. */
  delaysByConnectionId: Map<string, number>;
  delaysByLaneConnectionId: Map<string, number>;
  /** Declared insert latency (samples) for each track/group strip. */
  sourceLatencySamples: Map<string, number>;
  groupInputLatencySamples: Map<string, number>;
  groupOutputLatencySamples: Map<string, number>;
  /** Longest source latency arriving at the master summing node. */
  masterInputLatencySamples: number;
  /** The mix's total look-ahead latency after PDC. */
  totalLatencySamples: number;
  vcaGain: Map<string, number>;
  vcaMuted: Set<string>;
  vcaSolo: Set<string>;
  soloActive: boolean;
  audibleTracks: Set<string>;
  audibleGroups: Set<string>;
  /** Topologically ordered group ids (sources before their destinations). */
  groupOrder: string[];
  /** Track ids whose output reaches each group (itself or a nested child). */
  tracksByGroup: Map<string, string[]>;
}

function stripLatencySamples(mix: MixState, id: string): number {
  const raw = mix.strips?.[id]?.latencySamples;
  return clamp(finite(raw, 0), 0, MAX_CHANNEL_LATENCY_SAMPLES);
}

function connectionSetForSource(
  sourceId: string,
  explicitBySource: Map<string, ResolvedRoutingConnection[]>
): ResolvedRoutingConnection[] {
  const explicit = explicitBySource.get(sourceId);
  if (explicit && explicit.length > 0) return explicit;
  return [
    {
      id: `implicit:${sourceId}`,
      sourceId,
      targetId: MASTER_ROUTING_TARGET,
      gain: 1,
      tap: "postFader",
      implicit: true,
    },
  ];
}

/**
 * Resolves the routing matrix into per-edge gains/delays, VCA scaling and
 * effective solo/mute audibility. This is the single source of truth used by
 * both playback paths.
 */
export function computeRoutingPlan(
  tracks: DawTrack[],
  mix: MixState,
  folders: TrackFolder[] = []
): RoutingPlan {
  const routing = normalizeMixRouting(mix.routing, tracks);
  const groupsById = new Map(routing.groups.map((g) => [g.id, g]));
  const trackIds = new Set(tracks.map((t) => t.id));

  const explicitBySource = new Map<string, ResolvedRoutingConnection[]>();
  for (const c of routing.connections) {
    if (!trackIds.has(c.sourceId) && !groupsById.has(c.sourceId)) continue;
    const list = explicitBySource.get(c.sourceId);
    const resolved: ResolvedRoutingConnection = { ...c, implicit: false };
    if (list) list.push(resolved);
    else explicitBySource.set(c.sourceId, [resolved]);
  }

  const connectionsBySource = new Map<string, ResolvedRoutingConnection[]>();
  for (const track of tracks) {
    connectionsBySource.set(
      track.id,
      connectionSetForSource(track.id, explicitBySource)
    );
  }
  for (const group of routing.groups) {
    connectionsBySource.set(
      group.id,
      connectionSetForSource(group.id, explicitBySource)
    );
  }

  const laneConnectionsByTrack = new Map<string, Map<DrumLaneId, ResolvedLaneConnection[]>>();
  for (const lc of routing.laneConnections) {
    let byLane = laneConnectionsByTrack.get(lc.trackId);
    if (!byLane) {
      byLane = new Map();
      laneConnectionsByTrack.set(lc.trackId, byLane);
    }
    const list = byLane.get(lc.lane);
    const resolved: ResolvedLaneConnection = { ...lc, implicit: false };
    if (list) list.push(resolved);
    else byLane.set(lc.lane, [resolved]);
  }

  // --- VCA control ---------------------------------------------------------
  const vcaGain = new Map<string, number>();
  const vcaMuted = new Set<string>();
  const vcaSolo = new Set<string>();
  let soloActive = false;
  for (const vca of routing.vcas) {
    const gain = Math.pow(10, clamp(vca.gainDb, -60, 12) / 20);
    for (const memberId of vca.memberIds) {
      vcaGain.set(memberId, (vcaGain.get(memberId) ?? 1) * gain);
      if (vca.muted) vcaMuted.add(memberId);
      if (vca.solo) {
        vcaSolo.add(memberId);
        soloActive = true;
      }
    }
  }

  // --- Group dependency order (source groups before their destinations) ----
  const incomingGroupEdges = new Map<string, number>();
  const outgoingGroupTargets = new Map<string, string[]>();
  for (const g of routing.groups) {
    incomingGroupEdges.set(g.id, 0);
    outgoingGroupTargets.set(g.id, []);
  }
  for (const [sourceId, conns] of connectionsBySource) {
    if (!groupsById.has(sourceId)) continue;
    for (const c of conns) {
      if (c.targetId === MASTER_ROUTING_TARGET || !groupsById.has(c.targetId)) continue;
      incomingGroupEdges.set(c.targetId, (incomingGroupEdges.get(c.targetId) ?? 0) + 1);
      outgoingGroupTargets.get(sourceId)!.push(c.targetId);
    }
  }
  const queue: string[] = [];
  for (const [id, count] of incomingGroupEdges) if (count === 0) queue.push(id);
  const groupOrder: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    groupOrder.push(id);
    for (const target of outgoingGroupTargets.get(id) ?? []) {
      const remaining = (incomingGroupEdges.get(target) ?? 0) - 1;
      incomingGroupEdges.set(target, remaining);
      if (remaining === 0) queue.push(target);
    }
  }
  // normalizeMixRouting already removes cycles; this is a final safety net for
  // externally constructed plans.
  for (const g of routing.groups) if (!groupOrder.includes(g.id)) groupOrder.push(g.id);

  const sourceLatencySamples = new Map<string, number>();
  for (const t of tracks) sourceLatencySamples.set(t.id, stripLatencySamples(mix, t.id));

  const groupInputLatencySamples = new Map<string, number>();
  const groupOutputLatencySamples = new Map<string, number>();
  const delaysByConnectionId = new Map<string, number>();
  const delaysByLaneConnectionId = new Map<string, number>();
  const masterIncoming: Array<{ latency: number; apply: (delay: number) => void }> = [];

  const incomingForGroup = (groupId: string) => {
    const incoming: Array<{ latency: number; apply: (delay: number) => void }> = [];
    for (const [sourceId, conns] of connectionsBySource) {
      const sourceLatency = sourceLatencySamples.get(sourceId) ?? 0;
      for (const c of conns) {
        if (c.targetId !== groupId) continue;
        incoming.push({
          latency: sourceLatency,
          apply: (delay) => delaysByConnectionId.set(c.id, delay),
        });
      }
    }
    for (const lc of routing.laneConnections) {
      if (lc.targetId !== groupId) continue;
      // Multi-out instrument lanes bypass the track strip; their audio starts
      // at the voice, so the declared track insert latency does not apply.
      incoming.push({
        latency: 0,
        apply: (delay) => delaysByLaneConnectionId.set(lc.id, delay),
      });
    }
    return incoming;
  };

  for (const groupId of groupOrder) {
    const incoming = incomingForGroup(groupId);
    let max = 0;
    for (const item of incoming) if (item.latency > max) max = item.latency;
    groupInputLatencySamples.set(groupId, max);
    for (const item of incoming) item.apply(Math.max(0, max - item.latency));
    // The group's own strip latency is applied after its input summing, so it
    // adds to (never participates in) the incoming alignment max.
    const ownLatency = stripLatencySamples(mix, groupId);
    const outputLatency = max + ownLatency;
    groupOutputLatencySamples.set(groupId, outputLatency);
    sourceLatencySamples.set(groupId, outputLatency);
  }

  // Master summing node: every source path is aligned to the longest one.
  for (const [sourceId, conns] of connectionsBySource) {
    const latency = sourceLatencySamples.get(sourceId) ?? 0;
    for (const c of conns) {
      if (c.targetId !== MASTER_ROUTING_TARGET) continue;
      masterIncoming.push({
        latency,
        apply: (delay) => delaysByConnectionId.set(c.id, delay),
      });
    }
  }
  for (const lc of routing.laneConnections) {
    if (lc.targetId !== MASTER_ROUTING_TARGET) continue;
    masterIncoming.push({
      latency: 0,
      apply: (delay) => delaysByLaneConnectionId.set(lc.id, delay),
    });
  }
  let masterInputLatencySamples = 0;
  for (const item of masterIncoming) {
    if (item.latency > masterInputLatencySamples) masterInputLatencySamples = item.latency;
  }
  for (const item of masterIncoming) {
    item.apply(Math.max(0, masterInputLatencySamples - item.latency));
  }

  // --- Solo/mute propagation ----------------------------------------------
  const chainFor = (track: DawTrack) => folderChain(track.folderId, folders);
  const effectivelyMuted = (track: DawTrack) =>
    track.muted || chainFor(track).some((folder) => folder.muted);
  const effectivelySolo = (track: DawTrack) =>
    track.solo || chainFor(track).some((folder) => folder.solo);
  for (const t of tracks) if (effectivelySolo(t)) soloActive = true;
  for (const f of folders) if (f.solo) soloActive = true;
  for (const g of routing.groups) if (g.solo) soloActive = true;

  const parentTargets = (groupId: string): string[] =>
    (outgoingGroupTargets.get(groupId) ?? []).filter((id) => groupsById.has(id));

  /**
   * A group's summed signal can fan out to several parents. Its output path to
   * the master is open when the group itself is unmuted and at least one of its
   * destinations still reaches master (a muted sibling parent does not silence
   * the other branch).
   */
  const groupPathOpen = (groupId: string, seen = new Set<string>()): boolean => {
    if (seen.has(groupId)) return false;
    seen.add(groupId);
    const group = groupsById.get(groupId);
    if (!group) return false;
    if (group.muted || vcaMuted.has(groupId)) return false;
    for (const c of connectionsBySource.get(groupId) ?? NO_CONNECTIONS) {
      if (c.targetId === MASTER_ROUTING_TARGET) return true;
      if (groupsById.has(c.targetId) && groupPathOpen(c.targetId, seen)) return true;
    }
    return false;
  };

  const groupSoloReachable = (groupId: string, seen = new Set<string>()): boolean => {
    if (seen.has(groupId)) return false;
    seen.add(groupId);
    const group = groupsById.get(groupId);
    if (!group) return false;
    if (group.solo || vcaSolo.has(groupId)) return true;
    // A soloed parent bus keeps everything feeding it alive.
    return parentTargets(groupId).some((parent) => groupSoloReachable(parent, seen));
  };

  const audibleTracks = new Set<string>();
  for (const track of tracks) {
    const conns = connectionsBySource.get(track.id) ?? NO_CONNECTIONS;
    const laneTargets = routing.laneConnections
      .filter((lc) => lc.trackId === track.id)
      .map((lc) => lc.targetId);
    const outputTargets = [
      ...conns.map((c) => c.targetId),
      ...laneTargets,
    ];
    const baseBlocked = effectivelyMuted(track) || vcaMuted.has(track.id);
    let reachable = false;
    if (!soloActive) {
      reachable = true;
    } else if (effectivelySolo(track) || vcaSolo.has(track.id)) {
      reachable = true;
    } else {
      // Multi-out lanes are output paths too: a soloed group fed only by a
      // drum lane must keep that drum track (and its lane) audible.
      for (const targetId of outputTargets) {
        if (targetId !== MASTER_ROUTING_TARGET && groupsById.has(targetId)) {
          if (groupSoloReachable(targetId)) {
            reachable = true;
            break;
          }
        }
      }
    }
    if (!reachable) continue;
    // Mute wins over solo, but a track is audible when at least one of its
    // output paths reaches an unmuted bus.
    if (baseBlocked) continue;
    let anyPathOpen = false;
    for (const targetId of outputTargets) {
      if (targetId === MASTER_ROUTING_TARGET) {
        anyPathOpen = true;
        break;
      }
      if (groupsById.has(targetId) && groupPathOpen(targetId)) {
        anyPathOpen = true;
        break;
      }
    }
    if (anyPathOpen) audibleTracks.add(track.id);
  }

  // A group passes audio when at least one audible track flows through it and
  // the group itself is not muted by its own switch, a VCA or a parent bus.
  const tracksByGroup = new Map<string, Set<string>>();
  for (const g of routing.groups) tracksByGroup.set(g.id, new Set());
  const parentMap = new Map<string, string[]>();
  for (const g of routing.groups) {
    parentMap.set(
      g.id,
      (connectionsBySource.get(g.id) ?? []).map((c) => c.targetId).filter((id) => id !== MASTER_ROUTING_TARGET)
    );
  }
  const pathHitsGroup = (targetId: string, groupId: string, seen = new Set<string>()): boolean => {
    if (targetId === groupId) return true;
    if (seen.has(targetId)) return false;
    seen.add(targetId);
    return (parentMap.get(targetId) ?? []).some((parent) => pathHitsGroup(parent, groupId, seen));
  };
  for (const track of tracks) {
    if (!audibleTracks.has(track.id)) continue;
    const conns = connectionsBySource.get(track.id) ?? NO_CONNECTIONS;
    const targets = [
      ...conns.map((c) => c.targetId),
      ...routing.laneConnections
        .filter((lc) => lc.trackId === track.id)
        .map((lc) => lc.targetId),
    ];
    for (const targetId of targets) {
      if (targetId === MASTER_ROUTING_TARGET) continue;
      if (!groupsById.has(targetId)) continue;
      for (const g of routing.groups) {
        if (pathHitsGroup(targetId, g.id)) tracksByGroup.get(g.id)!.add(track.id);
      }
    }
  }
  const audibleGroups = new Set<string>();
  for (const g of routing.groups) {
    const hasAudibleChild = (tracksByGroup.get(g.id)?.size ?? 0) > 0;
    if (!groupPathOpen(g.id)) continue;
    if (!soloActive) {
      audibleGroups.add(g.id);
    } else if (groupSoloReachable(g.id) || hasAudibleChild) {
      audibleGroups.add(g.id);
    }
  }

  return {
    routing,
    groupsById,
    connectionsBySource,
    laneConnectionsByTrack,
    delaysByConnectionId,
    delaysByLaneConnectionId,
    sourceLatencySamples,
    groupInputLatencySamples,
    groupOutputLatencySamples,
    masterInputLatencySamples,
    totalLatencySamples: masterInputLatencySamples,
    vcaGain,
    vcaMuted,
    vcaSolo,
    soloActive,
    audibleTracks,
    audibleGroups,
    groupOrder,
    tracksByGroup: new Map(
      Array.from(tracksByGroup.entries()).map(([id, set]) => [id, Array.from(set)])
    ),
  };
}

/** True when the track's audio reaches `groupId` through any output path. */
export function trackReachesGroup(plan: RoutingPlan, trackId: string, groupId: string): boolean {
  return (plan.tracksByGroup.get(groupId) ?? []).includes(trackId);
}

/** All connections feeding one destination (used by graph builders/UI). */
export function connectionsInto(
  plan: RoutingPlan,
  targetId: RoutingTargetId
): Array<ResolvedRoutingConnection | ResolvedLaneConnection> {
  const out: Array<ResolvedRoutingConnection | ResolvedLaneConnection> = [];
  for (const conns of plan.connectionsBySource.values()) {
    for (const c of conns) if (c.targetId === targetId) out.push(c);
  }
  for (const byLane of plan.laneConnectionsByTrack.values()) {
    for (const conns of byLane.values()) {
      for (const c of conns) if (c.targetId === targetId) out.push(c);
    }
  }
  return out;
}

/**
 * Structural signature for live graph reuse. Parameter-only changes (fader,
 * pan, mute, connection gain, PDC delay) update nodes in place; topology changes
 * (add/remove group, change destination, change width) rebuild the bus.
 */
export function routingTopologySignature(routing: MixRouting): string {
  const groups = routing.groups
    .map((g) => `${g.id}:${Math.round((g.stereoWidth ?? 1) * 1000)}`)
    .sort()
    .join(",");
  const connections = routing.connections
    .map((c) => `${c.id}>${c.sourceId}>${c.targetId}`)
    .sort()
    .join(",");
  const lanes = routing.laneConnections
    .map((c) => `${c.id}>${c.trackId}>${c.lane}>${c.targetId}`)
    .sort()
    .join(",");
  return `${groups}|${connections}|${lanes}`;
}

export { NO_CONNECTIONS, NO_LANE_CONNECTIONS };
