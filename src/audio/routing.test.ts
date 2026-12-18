import test from "node:test";
import assert from "node:assert/strict";
import { DawTrack, MixRouting, MixState } from "../types";
import {
  computeRoutingPlan,
  createMixGroup,
  createMixVca,
  normalizeMixRouting,
  routingTopologySignature,
  trackReachesGroup,
} from "./routing";
import {
  captureMixSnapshot,
  createDefaultMixState,
  ensureMixState,
  normalizeChannelStrip,
} from "./MixerEngine";

function track(id: string, patch: Partial<DawTrack> = {}): DawTrack {
  return {
    id,
    name: id,
    type: "synth",
    color: "#fff",
    volume: 1,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    synthVoice: "moog808",
    synthSteps: [{ step: 0, midi: 40, velocity: 1, lengthSteps: 1 }],
    ...patch,
  };
}

function mixWith(tracks: DawTrack[], routing: Partial<MixRouting>): MixState {
  return ensureMixState(
    {
      ...createDefaultMixState(tracks),
      routing: { groups: [], vcas: [], connections: [], laneConnections: [], ...routing },
    },
    tracks
  );
}

test("legacy mixes without routing normalize to an empty matrix", () => {
  const tracks = [track("a"), track("b")];
  const legacy = createDefaultMixState(tracks);
  delete (legacy as Partial<MixState>).routing;
  const normalized = ensureMixState(legacy, tracks);
  assert.deepEqual(normalized.routing, {
    groups: [],
    vcas: [],
    connections: [],
    laneConnections: [],
  });
  const plan = computeRoutingPlan(tracks, normalized);
  assert.equal(plan.totalLatencySamples, 0);
  assert.deepEqual(plan.connectionsBySource.get("a"), [
    {
      id: "implicit:a",
      sourceId: "a",
      targetId: "master",
      gain: 1,
      tap: "postFader",
      implicit: true,
    },
  ]);
});

test("nested groups resolve summing order and track membership", () => {
  const tracks = [track("a"), track("b"), track("out")];
  const routing = mixWith(tracks, {
    groups: [
      createMixGroup("Inner", "g-inner"),
      createMixGroup("Outer", "g-outer"),
    ],
    connections: [
      { id: "c1", sourceId: "a", targetId: "g-inner", gain: 1, tap: "postFader" },
      { id: "c2", sourceId: "b", targetId: "g-inner", gain: 0.8, tap: "postFader" },
      { id: "c3", sourceId: "g-inner", targetId: "g-outer", gain: 1, tap: "postFader" },
      { id: "c4", sourceId: "g-outer", targetId: "master", gain: 1, tap: "postFader" },
    ],
  });
  const plan = computeRoutingPlan(tracks, routing);
  assert.ok(plan.groupOrder.indexOf("g-inner") < plan.groupOrder.indexOf("g-outer"));
  assert.deepEqual(plan.tracksByGroup.get("g-inner"), ["a", "b"]);
  assert.deepEqual(plan.tracksByGroup.get("g-outer"), ["a", "b"]);
  assert.equal(trackReachesGroup(plan, "a", "g-outer"), true);
  assert.equal(trackReachesGroup(plan, "out", "g-outer"), false);
  // Every path is already aligned at 0 latency.
  assert.equal(plan.totalLatencySamples, 0);
  assert.equal(plan.delaysByConnectionId.get("c3"), 0);
  assert.equal(plan.delaysByConnectionId.get("c4"), 0);
});

test("PDC aligns mixed serial and nested latency paths towards the master", () => {
  const tracks = [track("direct"), track("grouped")];
  const base = mixWith(tracks, {
    groups: [createMixGroup("Bus", "g")],
    connections: [
      { id: "direct-out", sourceId: "direct", targetId: "master", gain: 1, tap: "postFader" },
      { id: "grouped-out", sourceId: "grouped", targetId: "g", gain: 1, tap: "postFader" },
      { id: "g-out", sourceId: "g", targetId: "master", gain: 1, tap: "postFader" },
    ],
  });
  base.strips.direct = { ...normalizeChannelStrip(undefined, "direct"), latencySamples: 256 };
  base.strips.grouped = { ...normalizeChannelStrip(undefined, "grouped"), latencySamples: 64 };
  base.strips.g = { ...normalizeChannelStrip(undefined, "g"), latencySamples: 32 };

  const plan = computeRoutingPlan(tracks, base);
  // direct = 256; grouped path = 64 + 32 = 96; master input max = 256.
  assert.equal(plan.sourceLatencySamples.get("direct"), 256);
  assert.equal(plan.groupOutputLatencySamples.get("g"), 96);
  assert.equal(plan.masterInputLatencySamples, 256);
  assert.equal(plan.delaysByConnectionId.get("direct-out"), 0);
  assert.equal(plan.delaysByConnectionId.get("grouped-out"), 0);
  assert.equal(plan.delaysByConnectionId.get("g-out"), 256 - 96);

  // Arrival time at master is identical for both paths once the edge delays
  // are added to the declared process latency.
  const groupOwnLatency = plan.sourceLatencySamples.get("g")! - plan.groupInputLatencySamples.get("g")!;
  const groupedArrival =
    (plan.sourceLatencySamples.get("grouped") ?? 0) +
    (plan.delaysByConnectionId.get("grouped-out") ?? 0) +
    groupOwnLatency +
    (plan.delaysByConnectionId.get("g-out") ?? 0);
  const directArrival =
    (plan.sourceLatencySamples.get("direct") ?? 0) +
    (plan.delaysByConnectionId.get("direct-out") ?? 0);
  assert.equal(groupedArrival, 256);
  assert.equal(directArrival, 256);
});

test("parallel outputs from one source receive independent PDC delays", () => {
  const tracks = [track("a"), track("dry")];
  const routing = mixWith(tracks, {
    groups: [createMixGroup("Delayed", "g")],
    connections: [
      { id: "a-direct", sourceId: "a", targetId: "master", gain: 0.5, tap: "postFader" },
      { id: "a-parallel", sourceId: "a", targetId: "g", gain: 0.5, tap: "postFader" },
      { id: "dry-out", sourceId: "dry", targetId: "master", gain: 1, tap: "postFader" },
      { id: "g-out", sourceId: "g", targetId: "master", gain: 1, tap: "postFader" },
    ],
  });
  routing.strips.g = { ...normalizeChannelStrip(undefined, "g"), latencySamples: 128 };
  const plan = computeRoutingPlan(tracks, routing);
  // Group out introduces 128 samples; the direct parallel tap is delayed to
  // match it, and the unrelated dry track is aligned to the longest path.
  assert.equal(plan.delaysByConnectionId.get("g-out"), 0);
  assert.equal(plan.delaysByConnectionId.get("a-parallel"), 0);
  assert.equal(plan.delaysByConnectionId.get("a-direct"), 128);
  assert.equal(plan.delaysByConnectionId.get("dry-out"), 128);
});

test("solo and mute propagate through nested groups and VCAs", () => {
  const tracks = [track("a"), track("b"), track("outside")];
  const routing = mixWith(tracks, {
    groups: [
      createMixGroup("Inner", "g-inner"),
      createMixGroup("Outer", "g-outer"),
    ],
    connections: [
      { id: "a-in", sourceId: "a", targetId: "g-inner", gain: 1, tap: "postFader" },
      { id: "b-in", sourceId: "b", targetId: "g-inner", gain: 1, tap: "postFader" },
      { id: "i-o", sourceId: "g-inner", targetId: "g-outer", gain: 1, tap: "postFader" },
      { id: "o-m", sourceId: "g-outer", targetId: "master", gain: 1, tap: "postFader" },
    ],
  });

  let plan = computeRoutingPlan(tracks, routing);
  assert.deepEqual(Array.from(plan.audibleTracks).sort(), ["a", "b", "outside"]);

  routing.routing!.groups.find((g) => g.id === "g-inner")!.muted = true;
  plan = computeRoutingPlan(tracks, routing);
  assert.deepEqual(Array.from(plan.audibleTracks).sort(), ["outside"]);
  assert.equal(plan.audibleGroups.has("g-outer"), true); // outer still has no audible child
  assert.equal(plan.audibleGroups.has("g-inner"), false);

  routing.routing!.groups.find((g) => g.id === "g-inner")!.muted = false;
  routing.routing!.groups.find((g) => g.id === "g-outer")!.solo = true;
  plan = computeRoutingPlan(tracks, routing);
  assert.deepEqual(Array.from(plan.audibleTracks).sort(), ["a", "b"]);

  routing.routing!.groups.find((g) => g.id === "g-outer")!.solo = false;
  routing.routing!.vcas = [
    { ...createMixVca("Drums", "vca-1"), memberIds: ["a"], gainDb: 6 },
  ];
  plan = computeRoutingPlan(tracks, routing);
  assert.equal(plan.vcaGain.get("a"), Math.pow(10, 6 / 20));
  routing.routing!.vcas[0].muted = true;
  plan = computeRoutingPlan(tracks, routing);
  assert.deepEqual(Array.from(plan.audibleTracks).sort(), ["b", "outside"]);

  routing.routing!.vcas[0].muted = false;
  routing.routing!.vcas[0].solo = true;
  plan = computeRoutingPlan(tracks, routing);
  assert.deepEqual(Array.from(plan.audibleTracks).sort(), ["a"]);
});

test("group cycles are rejected and zero-gain cells explicitly silence a source", () => {
  const tracks = [track("a")];
  const routing = mixWith(tracks, {
    groups: [createMixGroup("A", "ga"), createMixGroup("B", "gb")],
    connections: [
      { id: "a-ga", sourceId: "a", targetId: "ga", gain: 1, tap: "postFader" },
      { id: "ga-gb", sourceId: "ga", targetId: "gb", gain: 1, tap: "postFader" },
      { id: "gb-ga", sourceId: "gb", targetId: "ga", gain: 1, tap: "postFader" },
      { id: "mute", sourceId: "a", targetId: "master", gain: 0, tap: "postFader" },
    ],
  });
  const normalized = routing.routing!;
  assert.equal(normalized.connections.some((c) => c.id === "gb-ga"), false);
  assert.equal(normalized.connections.some((c) => c.id === "mute"), true);
  const plan = computeRoutingPlan(tracks, normalized ? { ...routing, routing: normalized } : routing);
  // Explicit connections exist (including a zero gain), so there is no implicit
  // unity fallback to master.
  assert.equal(plan.connectionsBySource.get("a")?.some((c) => c.id.startsWith("implicit")), false);
  assert.equal(plan.connectionsBySource.get("a")?.find((c) => c.id === "mute")?.gain, 0);
});

test("drum lane multi-out gets its own PDC delays and topology signature", () => {
  const tracks = [
    track("drums", {
      type: "drums",
      synthSteps: undefined,
      drumGrid: {
        kick: [true, false, false, false],
        sub808: [false, false, false, false],
        snare: [false, false, false, false],
        hatClosed: [false, false, false, false],
        hatOpen: [false, false, false, false],
        perc: [false, false, false, false],
      },
    }),
    track("other"),
  ];
  const routing = mixWith(tracks, {
    groups: [createMixGroup("Drum Bus", "gd")],
    connections: [
      { id: "drums-main", sourceId: "drums", targetId: "master", gain: 1, tap: "postFader" },
      { id: "other-main", sourceId: "other", targetId: "master", gain: 1, tap: "postFader" },
      { id: "gd-out", sourceId: "gd", targetId: "master", gain: 1, tap: "postFader" },
    ],
    laneConnections: [
      { id: "lane-kick", trackId: "drums", lane: "kick", targetId: "gd", gain: 1 },
    ],
  });
  routing.strips.gd = { ...normalizeChannelStrip(undefined, "gd"), latencySamples: 32 };
  const plan = computeRoutingPlan(tracks, routing);
  const lane = plan.laneConnectionsByTrack.get("drums")?.get("kick");
  assert.ok(lane && lane.length === 1);
  assert.equal(plan.delaysByLaneConnectionId.get("lane-kick"), 0);
  assert.equal(plan.delaysByConnectionId.get("gd-out"), 0);
  // The lane is an output path: group membership/stems and solo propagation
  // must see it even when the instrument also keeps a master connection.
  assert.equal(trackReachesGroup(plan, "drums", "gd"), true);
  routing.routing!.groups.find((g) => g.id === "gd")!.solo = true;
  const soloPlan = computeRoutingPlan(tracks, routing);
  assert.equal(soloPlan.audibleTracks.has("drums"), true);
  assert.equal(soloPlan.audibleTracks.has("other"), false);
  routing.routing!.groups.find((g) => g.id === "gd")!.solo = false;
  routing.routing!.laneConnections[0].gain = 0;
  const mutedLanePlan = computeRoutingPlan(tracks, routing);
  assert.equal(mutedLanePlan.audibleTracks.has("drums"), true, "track still owns a master path");

  const sig = routingTopologySignature(routing.routing!);
  const wider = {
    ...routing.routing!,
    connections: routing.routing!.connections.map((c) =>
      c.id === "drums-main" ? { ...c, gain: 0.25 } : c
    ),
  };
  assert.equal(routingTopologySignature(wider), sig, "gain-only edits must not rebuild the bus");
  const retargeted = {
    ...routing.routing!,
    connections: routing.routing!.connections.map((c) =>
      c.id === "drums-main" ? { ...c, targetId: "gd" } : c
    ),
  };
  assert.notEqual(routingTopologySignature(retargeted), sig);
});

test("multi-out lanes receive delay compensation against other group inputs", () => {
  const tracks = [
    track("drums", {
      type: "drums",
      synthSteps: undefined,
      drumGrid: {
        kick: [true, false, false, false],
        sub808: [false, false, false, false],
        snare: [false, false, false, false],
        hatClosed: [false, false, false, false],
        hatOpen: [false, false, false, false],
        perc: [false, false, false, false],
      },
    }),
    track("other"),
  ];
  const routing = mixWith(tracks, {
    groups: [createMixGroup("Drum Bus", "gd")],
    connections: [
      { id: "other-gd", sourceId: "other", targetId: "gd", gain: 1, tap: "postFader" },
      { id: "gd-out", sourceId: "gd", targetId: "master", gain: 1, tap: "postFader" },
    ],
    laneConnections: [
      { id: "lane-kick", trackId: "drums", lane: "kick", targetId: "gd", gain: 1 },
    ],
  });
  routing.strips.other = { ...normalizeChannelStrip(undefined, "other"), latencySamples: 128 };
  routing.strips.gd = { ...normalizeChannelStrip(undefined, "gd"), latencySamples: 32 };
  const plan = computeRoutingPlan(tracks, routing);
  // other = 128, lane = 0 -> the lane is delayed 128 samples into the group;
  // the group output then adds its own 32-sample latency.
  assert.equal(plan.groupInputLatencySamples.get("gd"), 128);
  assert.equal(plan.delaysByLaneConnectionId.get("lane-kick"), 128);
  assert.equal(plan.delaysByConnectionId.get("other-gd"), 0);
  assert.equal(plan.groupOutputLatencySamples.get("gd"), 160);
  assert.equal(plan.delaysByConnectionId.get("gd-out"), 0);
});

test("mix snapshots capture and restore group/VCA/matrix state", () => {
  const tracks = [track("a")];
  const mix = mixWith(tracks, {
    groups: [createMixGroup("Bus", "g", { volume: 0.5 })],
    vcas: [{ ...createMixVca("VCA", "v"), memberIds: ["a"], gainDb: -3 }],
    connections: [
      { id: "c", sourceId: "a", targetId: "g", gain: 0.75, tap: "preFader" },
      { id: "o", sourceId: "g", targetId: "master", gain: 1, tap: "postFader" },
    ],
  });
  const snapshot = captureMixSnapshot(mix, tracks, "Routing");
  assert.ok(snapshot.routing);
  assert.equal(snapshot.routing!.groups[0].volume, 0.5);
  assert.equal(snapshot.routing!.vcas[0].gainDb, -3);
  assert.equal(snapshot.routing!.connections[0].tap, "preFader");
});

test("group strips are created and removed with the routing", () => {
  const tracks = [track("a")];
  const routing = normalizeMixRouting(
    {
      groups: [createMixGroup("Bus", "g")],
      vcas: [],
      connections: [{ id: "c", sourceId: "a", targetId: "g", gain: 1, tap: "postFader" }],
      laneConnections: [],
    },
    tracks
  );
  const ensured = ensureMixState({ ...createDefaultMixState(tracks), routing }, tracks);
  assert.ok(ensured.strips.g);
  assert.equal(ensured.strips.g.trackId, "g");
  const removed = ensureMixState(
    { ...ensured, routing: { ...routing, groups: [], connections: [] } },
    tracks
  );
  assert.equal(removed.strips.g, undefined);
});
