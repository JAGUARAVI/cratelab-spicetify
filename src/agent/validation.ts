import {
  AutomationClip,
  AutomationLane,
  ChordTrackState,
  DawTrack,
  FxBus,
  LauncherState,
  LoopRegion,
  MixRouting,
  MacroKnob,  ModController,
  ModRoute,
  ParameterLink,
  ProjectMarker,
  QuantizeGrid,
  Slice,
  TempoMap,
} from "../types";
import { MAX_BARS, MIN_BARS, totalBeatsForBars } from "../audio/timing";
import { tempoMapRange } from "../arrangement/tempoMap";

export interface ProjectValidationInput {
  bpm: number;
  tempoMap?: TempoMap;
  bars: number;
  slices: Slice[];
  tracks: DawTrack[];
  fxBuses: FxBus[];
  routing?: MixRouting;
  controllers: ModController[];
  automation?: AutomationLane[];
  automationClips?: AutomationClip[];
  macros?: MacroKnob[];
  modRoutes?: ModRoute[];
  parameterLinks?: ParameterLink[];
  chordTrack?: ChordTrackState;
  markers?: ProjectMarker[];
  loopRegion?: LoopRegion;
  quantize?: QuantizeGrid;
  hasAudio?: boolean;
  launcher?: LauncherState;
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
    tempoPoints: number;
    tempoMin: number;
    tempoMax: number;
    patterns: number;
    patternClips: number;
    scenes: number;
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
  const tempoMap = Array.isArray(input.tempoMap) ? input.tempoMap : [];
  if (tempoMap.length > 0) {
    if (Math.abs(tempoMap[0].beat) > 1e-6) {
      errors.push({
        code: "TEMPO_MAP_NO_ORIGIN",
        message: "Tempo map must start with a point at beat 0",
      });
    }
    let previousBeat = -Infinity;
    tempoMap.forEach((point, index) => {
      if (!Number.isFinite(point.beat) || point.beat < 0) {
        errors.push({
          code: "TEMPO_POINT_BEAT_INVALID",
          message: `Tempo point ${index} has invalid beat ${point.beat}`,
          index,
        });
      } else if (point.beat <= previousBeat + 1e-9) {
        errors.push({
          code: "TEMPO_POINT_ORDER",
          message: `Tempo points must be strictly increasing (beat ${point.beat} after ${previousBeat})`,
          index,
        });
      }
      previousBeat = point.beat;
      if (!Number.isFinite(point.bpm) || point.bpm < 40 || point.bpm > 240) {
        errors.push({
          code: "TEMPO_POINT_BPM_INVALID",
          message: `Tempo point ${index} BPM ${point.bpm} is outside 40..240`,
          index,
        });
      }
      if (point.beat > totalBeats + 1e-6) {
        warnings.push({
          code: "TEMPO_POINT_OUTSIDE_SONG",
          message: `Tempo point at beat ${point.beat} is past the song end (${totalBeats})`,
          index,
        });
      }
    });
  }
  if (tracks.length === 0) errors.push({ code: "NO_TRACKS", message: "Project has no tracks" });

  const ids = new Set<string>();
  const busIds = new Set(fxBuses.map((b) => b.id));
  let events = 0;
  let synthNotes = 0;
  let patternCount = 0;
  let patternClipCount = 0;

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
        if (track.drumDynamics) {
          for (const [lane, dynamics] of Object.entries(track.drumDynamics)) {
            if (!dynamics) continue;
            const laneLength = track.drumGrid?.[lane as keyof typeof track.drumGrid]?.length || 0;
            for (const [field, values] of Object.entries(dynamics)) {
              if (!values || !Array.isArray(values)) continue;
              if (laneLength > 0 && values.length !== laneLength) {
                warnings.push({
                  code: "DRUM_DYNAMICS_LENGTH_MISMATCH",
                  message: `Drum track '${track.name}' ${lane}.${field} has ${values.length} steps (lane has ${laneLength})`,
                  trackId: track.id,
                });
              }
              const bad = values.some((value) => !Number.isFinite(value));
              if (bad) {
                errors.push({
                  code: "DRUM_DYNAMICS_NOT_FINITE",
                  message: `Drum track '${track.name}' ${lane}.${field} contains a non-finite value`,
                  trackId: track.id,
                });
              }
            }
          }
        }
      }
    }

    // Named pattern libraries and their arrangement clips.
    const patterns = Array.isArray(track.patterns) ? track.patterns : [];
    if (patterns.length > 0) {
      const patternIds = new Set<string>();
      for (const pattern of patterns) {
        patternCount++;
        if (!pattern.id) {
          errors.push({ code: "PATTERN_ID_MISSING", message: `Track '${track.name}' has a pattern without an id`, trackId: track.id });
        } else if (patternIds.has(pattern.id)) {
          errors.push({ code: "PATTERN_ID_DUPLICATE", message: `Track '${track.name}' has duplicate pattern id '${pattern.id}'`, trackId: track.id });
        } else {
          patternIds.add(pattern.id);
        }
        if (!(pattern.lengthBeats > 0)) {
          errors.push({ code: "PATTERN_LENGTH_INVALID", message: `Pattern '${pattern.name}' on '${track.name}' has length ${pattern.lengthBeats}`, trackId: track.id });
        }
        for (const lane of pattern.automation || []) {
          if (!["volume", "pan", "filterCutoff", "send"].includes(lane.param)) {
            errors.push({ code: "PATTERN_AUTOMATION_PARAM_INVALID", message: `Pattern '${pattern.name}' has lane param '${lane.param}'`, trackId: track.id });
          }
        }
      }
      const clips = Array.isArray(track.patternClips) ? track.patternClips : [];
      for (const clip of clips) {
        patternClipCount++;
        if (!patternIds.has(clip.patternId)) {
          errors.push({ code: "PATTERN_CLIP_PATTERN_MISSING", message: `Clip '${clip.id}' on '${track.name}' references missing pattern '${clip.patternId}'`, trackId: track.id });
        }
        if (!(clip.endBeat > clip.startBeat)) {
          errors.push({ code: "PATTERN_CLIP_RANGE_INVALID", message: `Clip '${clip.id}' on '${track.name}' has invalid range ${clip.startBeat}..${clip.endBeat}`, trackId: track.id });
        }
        if (clip.startBeat < 0 || clip.endBeat > totalBeats + 0.001) {
          warnings.push({ code: "PATTERN_CLIP_OUTSIDE_SONG", message: `Clip '${clip.id}' on '${track.name}' is outside 0..${totalBeats}`, trackId: track.id });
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
        if (
          note.probability !== undefined &&
          (!Number.isFinite(note.probability) || note.probability < 0 || note.probability > 1)
        ) {
          errors.push({
            code: "NOTE_PROBABILITY_OUT_OF_RANGE",
            message: `Synth track '${track.name}' has note probability ${note.probability} outside 0..1`,
            trackId: track.id,
          });
          break;
        }
        if (
          note.ratchet !== undefined &&
          (!Number.isInteger(note.ratchet) || note.ratchet < 1 || note.ratchet > 8)
        ) {
          errors.push({
            code: "NOTE_RATCHET_OUT_OF_RANGE",
            message: `Synth track '${track.name}' has ratchet ${note.ratchet} outside 1..8`,
            trackId: track.id,
          });
          break;
        }
        if (note.flam !== undefined && (!Number.isFinite(note.flam) || note.flam < 0 || note.flam > 0.75)) {
          errors.push({
            code: "NOTE_FLAM_OUT_OF_RANGE",
            message: `Synth track '${track.name}' has flam ${note.flam} outside 0..0.75`,
            trackId: track.id,
          });
          break;
        }
        if (
          note.offsetSteps !== undefined &&
          (!Number.isFinite(note.offsetSteps) || note.offsetSteps < -4 || note.offsetSteps > 4)
        ) {
          errors.push({
            code: "NOTE_OFFSET_OUT_OF_RANGE",
            message: `Synth track '${track.name}' has micro-timing offset ${note.offsetSteps} outside -4..4`,
            trackId: track.id,
          });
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

  for (const clip of input.automationClips || []) {
    if (!ids.has(clip.trackId)) {
      errors.push({
        code: "AUTOMATION_CLIP_TRACK_MISSING",
        message: `Automation clip '${clip.id}' targets missing track '${clip.trackId}'`,
        trackId: clip.trackId,
      });
      continue;
    }
    if (!(clip.lengthBeats > 0) || clip.repeats < 1 || clip.repeats > 64) {
      errors.push({
        code: "AUTOMATION_CLIP_RANGE",
        message: `Automation clip '${clip.id}' has invalid length/repeats`,
        trackId: clip.trackId,
      });
    }
    for (const point of clip.points) {
      if (!Number.isFinite(point.beat) || point.beat < 0 || point.beat > clip.lengthBeats + 1e-6) {
        errors.push({
          code: "AUTOMATION_CLIP_POINT_RANGE",
          message: `Automation clip '${clip.id}' has a point outside its local 0..${clip.lengthBeats} range`,
          trackId: clip.trackId,
        });
        break;
      }
    }
  }

  const macroIds = new Set((input.macros || []).map((macro) => macro.id));
  for (const macro of input.macros || []) {
    if (!(macro.value >= 0 && macro.value <= 1)) {
      errors.push({
        code: "MACRO_VALUE_RANGE",
        message: `Macro '${macro.name}' value ${macro.value} is outside 0..1`,
      });
    }
    for (const target of macro.targets) {
      if (!ids.has(target.trackId)) {
        errors.push({
          code: "MACRO_TARGET_TRACK_MISSING",
          message: `Macro '${macro.name}' targets missing track '${target.trackId}'`,
          trackId: target.trackId,
        });
      }
      if (!(target.max >= target.min)) {
        warnings.push({
          code: "MACRO_TARGET_RANGE",
          message: `Macro '${macro.name}' target ${target.param} max ${target.max} is below min ${target.min}`,
          trackId: target.trackId,
        });
      }
    }
  }

  for (const route of input.modRoutes || []) {
    if (!ids.has(route.targetTrackId)) {
      errors.push({
        code: "MOD_ROUTE_TARGET_MISSING",
        message: `Modulation route '${route.id}' targets missing track '${route.targetTrackId}'`,
        trackId: route.targetTrackId,
      });
    }
    if (route.source.type === "macro" && !macroIds.has(route.source.macroId || "")) {
      errors.push({
        code: "MOD_ROUTE_MACRO_MISSING",
        message: `Modulation route '${route.id}' references missing macro '${route.source.macroId}'`,
      });
    }
  }

  for (const link of input.parameterLinks || []) {
    if (!ids.has(link.sourceTrackId) || !ids.has(link.targetTrackId)) {
      errors.push({
        code: "PARAMETER_LINK_TRACK_MISSING",
        message: `Parameter link '${link.id}' references a missing track`,
      });
    }
    if (!(link.amount >= -1 && link.amount <= 1)) {
      errors.push({
        code: "PARAMETER_LINK_AMOUNT",
        message: `Parameter link '${link.id}' amount ${link.amount} is outside -1..1`,
      });
    }
  }

  if (input.chordTrack) {
    let previousBeat = -Infinity;
    for (const event of input.chordTrack.events) {
      if (!Number.isFinite(event.beat) || event.beat < 0 || event.beat > totalBeats) {
        warnings.push({
          code: "CHORD_OUTSIDE_SONG",
          message: `Chord at beat ${event.beat} is outside 0..${totalBeats}`,
        });
        break;
      }
      if (event.beat < previousBeat - 1e-6) {
        warnings.push({ code: "CHORD_UNSORTED", message: "Chord track events are not sorted by beat" });
        break;
      }
      previousBeat = event.beat;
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

  const scenes = Array.isArray(input.launcher?.scenes) ? input.launcher!.scenes : [];
  const sceneIds = new Set<string>();
  for (const scene of scenes) {
    if (!scene.id || sceneIds.has(scene.id)) {
      errors.push({ code: "SCENE_ID_INVALID", message: `Scene '${scene.name}' has a missing/duplicate id` });
    } else {
      sceneIds.add(scene.id);
    }
    for (const [trackId, slot] of Object.entries(scene.slots || {})) {
      if (!ids.has(trackId)) {
        warnings.push({ code: "SCENE_SLOT_TRACK_MISSING", message: `Scene '${scene.name}' references missing track '${trackId}'` });
        continue;
      }
      if (!slot?.patternId) continue;
      const track = tracks.find((entry) => entry.id === trackId);
      if (!track || !(track.patterns || []).some((pattern) => pattern.id === slot.patternId)) {
        errors.push({
          code: "SCENE_SLOT_PATTERN_MISSING",
          message: `Scene '${scene.name}' references missing pattern '${slot.patternId}' on track '${trackId}'`,
        });
      }
      if (
        slot.follow &&
        !["none", "next", "previous", "random", "stop", "sceneNext", "scenePrevious"].includes(
          slot.follow.action
        )
      ) {
        errors.push({
          code: "SCENE_FOLLOW_INVALID",
          message: `Scene '${scene.name}' has follow action '${slot.follow.action}'`,
        });
      }
    }
  }
  if (
    input.launcher?.quantizeBeats !== undefined &&
    (!(input.launcher.quantizeBeats > 0) || input.launcher.quantizeBeats > 32)
  ) {
    errors.push({
      code: "LAUNCH_QUANTIZE_INVALID",
      message: `Launcher quantum ${input.launcher.quantizeBeats} is outside 0.25..32 beats`,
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
      tempoPoints: tempoMap.length,
      tempoMin: tempoMapRange(tempoMap, Number.isFinite(bpm) ? bpm : 94).min,
      tempoMax: tempoMapRange(tempoMap, Number.isFinite(bpm) ? bpm : 94).max,
      patterns: patternCount,
      patternClips: patternClipCount,
      scenes: scenes.length,
    },
  };
}
