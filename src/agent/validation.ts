import {
  AutomationLane,
  DawTrack,
  FxBus,
  LoopRegion,
  MixRouting,
  ModController,
  ProjectMarker,
  QuantizeGrid,
  Slice,
} from "../types";
import { MAX_BARS, MIN_BARS, totalBeatsForBars } from "../audio/timing";

export interface ProjectValidationInput {
  bpm: number;
  bars: number;
  slices: Slice[];
  tracks: DawTrack[];
  fxBuses: FxBus[];
  routing?: MixRouting;
  controllers: ModController[];
  automation?: AutomationLane[];
  markers?: ProjectMarker[];
  loopRegion?: LoopRegion;
  quantize?: QuantizeGrid;
  hasAudio?: boolean;
}

export interface ProjectValidationIssue {
  code: string;
  message: string;
  trackId?: string;
  index?: number;
}

export interface ProjectValidationResult {
  ok: boolean;
  errors: ProjectValidationIssue[];
  warnings: ProjectValidationIssue[];
  stats: {
    tracks: number;
    samplerTracks: number;
    drumTracks: number;
    synthTracks: number;
    slices: number;
    events: number;
    synthNotes: number;
    markers: number;
    controllers: number;
    fxBuses: number;
    groups: number;
    vcas: number;
    routingConnections: number;
    bars: number;
    bpm: number;
  };
}

/**
 * Pure structural validation of the arrangement. Catches the bugs that make an
 * agent-built project silently wrong (events past the song end, stale slice
 * indices, dangling FX buses, empty tracks, out-of-range loop regions).
 */
export function validateProjectState(input: ProjectValidationInput): ProjectValidationResult {
  const errors: ProjectValidationIssue[] = [];
  const warnings: ProjectValidationIssue[] = [];
  const tracks = Array.isArray(input.tracks) ? input.tracks : [];
  const slices = Array.isArray(input.slices) ? input.slices : [];
  const fxBuses = Array.isArray(input.fxBuses) ? input.fxBuses : [];
  const controllers = Array.isArray(input.controllers) ? input.controllers : [];
  const automation = Array.isArray(input.automation) ? input.automation : [];
  const markers = Array.isArray(input.markers) ? input.markers : [];
  const routing = input.routing;
  const groups = Array.isArray(routing?.groups) ? routing!.groups : [];
  const vcas = Array.isArray(routing?.vcas) ? routing!.vcas : [];
  const routingConnections = Array.isArray(routing?.connections) ? routing!.connections : [];
  const laneConnections = Array.isArray(routing?.laneConnections)
    ? routing!.laneConnections
    : [];
  const bars = Number(input.bars);
  const bpm = Number(input.bpm);
  const totalBeats = totalBeatsForBars(bars);

  if (!Number.isFinite(bars) || bars < MIN_BARS || bars > MAX_BARS) {
    errors.push({ code: "BARS_OUT_OF_RANGE", message: `bars must be ${MIN_BARS}..${MAX_BARS} (got ${input.bars})` });
  }
  if (!Number.isFinite(bpm) || bpm < 40 || bpm > 240) {
    errors.push({ code: "BPM_OUT_OF_RANGE", message: `bpm must be 40..240 (got ${input.bpm})` });
  }
  if (tracks.length === 0) errors.push({ code: "NO_TRACKS", message: "Project has no tracks" });

  const ids = new Set<string>();
  const busIds = new Set(fxBuses.map((b) => b.id));
  let events = 0;
  let synthNotes = 0;

  tracks.forEach((track, i) => {
    if (!track.id) {
      errors.push({ code: "TRACK_ID_MISSING", message: "Track has no id", index: i });
    } else if (ids.has(track.id)) {
      errors.push({ code: "TRACK_ID_DUPLICATE", message: `Duplicate track id '${track.id}'`, trackId: track.id, index: i });
    } else {
      ids.add(track.id);
    }

    if (track.fxBusId && track.fxBusId !== "dry" && !busIds.has(track.fxBusId)) {
      errors.push({
        code: "FX_BUS_MISSING",
        message: `Track '${track.name}' routes to missing FX bus '${track.fxBusId}'`,
        trackId: track.id,
      });
    }
    if (track.volume < 0 || track.volume > 1.5) {
      warnings.push({
        code: "TRACK_VOLUME_RANGE",
        message: `Track '${track.name}' volume ${track.volume} is outside 0..1.5`,
        trackId: track.id,
      });
    }
    if (track.stereoWidth !== undefined && (track.stereoWidth < 0 || track.stereoWidth > 2)) {
      warnings.push({
        code: "TRACK_WIDTH_RANGE",
        message: `Track '${track.name}' stereoWidth ${track.stereoWidth} is outside 0..2`,
        trackId: track.id,
      });
    }

    if (track.type === "sampler") {
      const trackEvents = Array.isArray(track.events) ? track.events : [];
      events += trackEvents.length;
      if (trackEvents.length === 0) {
        warnings.push({ code: "EMPTY_SAMPLER_TRACK", message: `Sampler track '${track.name}' has no events`, trackId: track.id });
      }
      for (const ev of trackEvents) {
        if (!Number.isInteger(ev.sliceIndex) || ev.sliceIndex < 0 || ev.sliceIndex >= slices.length) {
          errors.push({
            code: "SLICE_INDEX_OUT_OF_RANGE",
            message: `Event on '${track.name}' references slice ${ev.sliceIndex} (have ${slices.length})`,
            trackId: track.id,
          });
          break;
        }
        if (ev.beatStart < 0 || ev.beatStart >= totalBeats) {
          warnings.push({
            code: "EVENT_OUTSIDE_ARRANGEMENT",
            message: `Event on '${track.name}' starts at beat ${ev.beatStart} outside 0..${totalBeats}`,
            trackId: track.id,
          });
          break;
        }
      }
    }

    if (track.type === "drums") {
      if (!track.drumGrid) {
        errors.push({ code: "DRUM_GRID_MISSING", message: `Drum track '${track.name}' has no grid`, trackId: track.id });
      } else {
        const lengths = Object.values(track.drumGrid).map((arr) => arr.length);
        if (lengths.length !== 6) {
          errors.push({ code: "DRUM_LANES_INCOMPLETE", message: `Drum track '${track.name}' has ${lengths.length} lanes (expected 6)`, trackId: track.id });
        }
        const unique = new Set(lengths);
        if (unique.size > 1) {
          warnings.push({ code: "DRUM_LANE_LENGTH_MISMATCH", message: `Drum track '${track.name}' lanes have different lengths`, trackId: track.id });
        }
        const songSteps = totalBeats * 4;
        const maxLen = Math.max(0, ...lengths);
        if (maxLen > songSteps) {
          warnings.push({
            code: "DRUM_PATTERN_LONGER_THAN_SONG",
            message: `Drum track '${track.name}' pattern is ${maxLen} steps but the song is ${songSteps}`,
            trackId: track.id,
          });
        }
      }
    }

    if (track.type === "synth") {
      const notes = Array.isArray(track.synthSteps) ? track.synthSteps : [];
      synthNotes += notes.length;
      if (notes.length === 0) {
        warnings.push({ code: "EMPTY_SYNTH_TRACK", message: `Synth track '${track.name}' has no notes`, trackId: track.id });
      }
      for (const note of notes) {
        if (!Number.isFinite(note.midi) || note.midi < 0 || note.midi > 127) {
          errors.push({ code: "MIDI_NOTE_OUT_OF_RANGE", message: `Synth track '${track.name}' has MIDI note ${note.midi}`, trackId: track.id });
          break;
        }
        if (note.slideToMidi !== undefined && (!Number.isFinite(note.slideToMidi) || note.slideToMidi < 12 || note.slideToMidi > 108)) {
          errors.push({ code: "SLIDE_MIDI_OUT_OF_RANGE", message: `Synth track '${track.name}' has slideToMidi ${note.slideToMidi} outside 12..108`, trackId: track.id });
          break;
        }
        if (note.slideCurve !== undefined && !["linear", "exp", "ease", "late"].includes(note.slideCurve)) {
          warnings.push({ code: "SLIDE_CURVE_INVALID", message: `Synth track '${track.name}' has unknown slideCurve '${note.slideCurve}'`, trackId: track.id });
          break;
        }
        if (note.pitchCurve !== undefined && (!Array.isArray(note.pitchCurve) || note.pitchCurve.length < 2 || note.pitchCurve.length > 32 || note.pitchCurve.some((v) => !Number.isFinite(v)))) {
          warnings.push({ code: "PITCH_CURVE_INVALID", message: `Synth track '${track.name}' has invalid pitchCurve (expected 2..32 finite semitone offsets)`, trackId: track.id });
          break;
        }
        if (note.step < 0 || note.step >= totalBeats * 4) {
          warnings.push({
            code: "SYNTH_STEP_OUTSIDE_ARRANGEMENT",
            message: `Synth note on '${track.name}' at step ${note.step} is past the song end`,
            trackId: track.id,
          });
          break;
        }
      }
    }
  });

  const groupIds = new Set<string>();
  for (const group of groups) {
    if (!group.id) {
      errors.push({ code: "GROUP_ID_MISSING", message: "Group bus has no id" });
      continue;
    }
    if (groupIds.has(group.id)) {
      errors.push({ code: "GROUP_ID_DUPLICATE", message: `Duplicate group id '${group.id}'` });
      continue;
    }
    if (ids.has(group.id) || group.id === "master") {
      errors.push({
        code: "GROUP_ID_CONFLICT",
        message: `Group id '${group.id}' collides with a track/master id`,
      });
      continue;
    }
    groupIds.add(group.id);
  }

  const routingTargetExists = (id: string): boolean => id === "master" || groupIds.has(id);
  const groupEdges = new Map<string, string[]>();
  for (const id of groupIds) groupEdges.set(id, []);
  for (const connection of routingConnections) {
    if (!ids.has(connection.sourceId) && !groupIds.has(connection.sourceId)) {
      errors.push({
        code: "ROUTING_SOURCE_MISSING",
        message: `Routing connection ${connection.id} has missing source '${connection.sourceId}'`,
      });
      continue;
    }
    if (!routingTargetExists(connection.targetId)) {
      errors.push({
        code: "ROUTING_TARGET_MISSING",
        message: `Routing connection ${connection.id} targets missing bus '${connection.targetId}'`,
        trackId: connection.sourceId,
      });
      continue;
    }
    if (connection.sourceId === connection.targetId) {
      errors.push({
        code: "ROUTING_SELF_LOOP",
        message: `Routing connection ${connection.id} routes '${connection.sourceId}' into itself`,
        trackId: connection.sourceId,
      });
      continue;
    }
    if (groupIds.has(connection.sourceId) && connection.targetId !== "master") {
      groupEdges.get(connection.sourceId)!.push(connection.targetId);
    }
  }
  const groupReaches = (from: string, to: string, seen = new Set<string>()): boolean => {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return (groupEdges.get(from) ?? []).some((next) => groupReaches(next, to, seen));
  };
  for (const [from, targets] of groupEdges) {
    for (const to of targets) {
      if (from !== to && groupReaches(to, from)) {
        errors.push({
          code: "ROUTING_GROUP_CYCLE",
          message: `Group routing cycle: '${from}' -> '${to}' feeds back into '${from}'`,
        });
        break;
      }
    }
  }

  for (const vca of vcas) {
    for (const memberId of vca.memberIds || []) {
      if (!ids.has(memberId) && !groupIds.has(memberId)) {
        errors.push({
          code: "VCA_MEMBER_MISSING",
          message: `VCA '${vca.name}' contains missing member '${memberId}'`,
        });
      }
    }
  }

  let laneCount = 0;
  for (const lane of laneConnections) {
    laneCount++;
    const track = tracks.find((t) => t.id === lane.trackId);
    if (!track || track.type !== "drums") {
      errors.push({
        code: "LANE_ROUTING_TRACK_MISSING",
        message: `Drum lane output references non-drum track '${lane.trackId}'`,
        trackId: lane.trackId,
      });
    }
    if (!routingTargetExists(lane.targetId)) {
      errors.push({
        code: "LANE_ROUTING_TARGET_MISSING",
        message: `Drum lane output targets missing bus '${lane.targetId}'`,
        trackId: lane.trackId,
      });
    }
  }

  for (const lane of automation) {
    if (!ids.has(lane.trackId)) {
      errors.push({
        code: "AUTOMATION_TRACK_MISSING",
        message: `Automation lane '${lane.id || lane.param}' targets missing track '${lane.trackId}'`,
        trackId: lane.trackId,
      });
    }
  }

  for (const c of controllers) {
    if (!ids.has(c.targetTrackId)) {
      errors.push({
        code: "CONTROLLER_TARGET_MISSING",
        message: `Controller '${c.name}' targets missing track '${c.targetTrackId}'`,
      });
    }
    if (!["volume", "pan", "filterCutoff"].includes(c.targetParam)) {
      errors.push({ code: "CONTROLLER_PARAM_INVALID", message: `Controller '${c.name}' targets '${c.targetParam}'` });
    }
  }

  if (input.loopRegion?.enabled) {
    const { startBeat, endBeat } = input.loopRegion;
    if (!(endBeat > startBeat)) {
      errors.push({ code: "LOOP_REGION_INVALID", message: `Loop end ${endBeat} must be after start ${startBeat}` });
    }
    if (startBeat < 0 || endBeat > totalBeats + 0.001) {
      warnings.push({ code: "LOOP_REGION_OUTSIDE_SONG", message: `Loop ${startBeat}..${endBeat} exceeds song length ${totalBeats}` });
    }
  }

  for (const marker of markers) {
    if (!Number.isFinite(marker.beat) || marker.beat < 0 || marker.beat > totalBeats) {
      warnings.push({ code: "MARKER_OUTSIDE_SONG", message: `Marker '${marker.name}' at beat ${marker.beat} is outside 0..${totalBeats}` });
    }
  }

  if (!input.hasAudio && tracks.some((t) => t.type === "sampler" && (t.events?.length || 0) > 0)) {
    warnings.push({
      code: "SAMPLER_WITHOUT_AUDIO",
      message: "Sampler tracks have events but no audio buffer is loaded; playback will be silent.",
    });
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: {
      tracks: tracks.length,
      samplerTracks: tracks.filter((t) => t.type === "sampler").length,
      drumTracks: tracks.filter((t) => t.type === "drums").length,
      synthTracks: tracks.filter((t) => t.type === "synth").length,
      slices: slices.length,
      events,
      synthNotes,
      markers: markers.length,
      controllers: controllers.length,
      fxBuses: fxBuses.length,
      groups: groupIds.size,
      vcas: vcas.length,
      routingConnections: routingConnections.length + laneCount,
      bars: Number.isFinite(bars) ? bars : 0,
      bpm: Number.isFinite(bpm) ? bpm : 0,
    },
  };
}
