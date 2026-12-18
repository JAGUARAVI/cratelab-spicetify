import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DRUM_LANES, drumSampleNames, getCustomDrumKitNames } from "../audio/DrumSynth";
import {
  AutomationClip,
  AutomationLane,
  AutomationMode,
  ChordTrackState,
  DawTrack,
  DawTrackType,
  DrumLaneId,
  FxBus,
  GrooveTemplate,
  LoopRegion,
  MacroKnob,
  Marker,
  ModController,
  ModControllerParam,
  ModControllerWave,
  ModRoute,
  ParameterLink,
  QuantizeGrid,
  SequencerEvent,
  Slice,
  SynthStep,
  TempoMap,
  TimeSignature,
  TrackFolder,
  TakeLane,
  Take,
  Crossfade,
} from "../types";
import { SavedSessionMeta } from "../store/persistence";
import { evalModController } from "../audio/DawTransport";
import type { ProjectAsset } from "../samples/assetContract";
import { SampleClip } from "../samples/clipModel";
import { LEGACY_ASSET_ID } from "../samples/clipModel";
import { hasSampleDrag, readSampleDrop, SampleDropPayload } from "../samples/clipDrag";
import {
  IconChevron,
  IconDownload,
  IconLoop,
  IconMetronome,
  IconPause,
  IconPlay,
  IconRecord,
  IconStop,
  IconTrash,
} from "./Icons";
import { SampleClipInspector, SampleClipLane } from "./SampleClipLane";
import { TakeLaneEditor } from "./TakeLaneEditor";
import { buildTrackRows, folderTrackCount } from "../arrangement/folders";
import { SynthStudio } from "./SynthStudio";
import InstrumentTrackPanel from "./InstrumentTrackPanel";
import { beatsPerBar, stepsPerBar } from "../arrangement/meter";
import { SectionStrip, ArrangementSettings } from "./ArrangementExtras";
import { AutomationLanes } from "./AutomationLanes";
import { AutomationModulationPanel } from "./AutomationModulationPanel";
import { ChordTrackPanel } from "./ChordTrackPanel";
import { GROOVE_PRESETS } from "../composition/groove";
import { TempoLane } from "./TempoLane";
import { normalizeTempoMap, tempoAtBeat } from "../arrangement/tempoMap";
import { EditableNumber } from "./EditableNumber";
import { Tip } from "./Tooltip";
import { announce } from "./a11y";
import { PlayheadCursor, TransportPosition } from "./Playhead";
import { ReadyMap } from "./ReadyMap";
import { RenderStatusBar } from "./RenderStatusBar";
import { SessionMenu } from "./SessionMenu";
import type { RenderStatusUi, TrackFreezeUi } from "./renderUiTypes";
import { playheadStore, readPlayheadBeat, usePlayhead } from "./playheadStore";
import { setCollapsed, useUiPreferences } from "./uiPreferences";
import { AutotuneMidiPanel, AutotuneMidiPreview } from "./AutotuneMidiPanel";
import {
  AutotuneMidiSnapSettings,
  AutotuneTargetNote,
  DEFAULT_AUTOTUNE_MIDI_SETTINGS,
  autotuneMidiScaleLabel,
  buildTargetTimelineFromSamplerEvents,
  chordPitchClassesFromNotes,
  samplerEventMidi,
  sanitizeAutotuneMidiSettings,
  snapAutotuneSamplerEvents,
} from "../autotune/midi";
import {
  clearAutotuneMidiFollow,
  setAutotuneMidiFollowFromTrack,
} from "../autotune/midiFollow";

interface DawSequencerProps {
  isPlaying: boolean;
  isRecordingPattern: boolean;
  /** Optional: when omitted the sequencer reads the shared playhead store. */
  currentBeat?: number;
  currentStep16?: number;
  bars: number;
  bpm: number;
  /** Optional for legacy callers; missing = fixed tempo at `bpm`. */
  tempoMap?: TempoMap;
  onTempoMapChange?: (next: TempoMap) => void;
  quantize: QuantizeGrid;
  loopRegion: LoopRegion;
  swing: number;
  metronome: boolean;
  timeSignature: TimeSignature;
  markers: Marker[];
  automation: AutomationLane[];
  automationMode?: AutomationMode;
  automationClips?: AutomationClip[];
  macros?: MacroKnob[];
  modRoutes?: ModRoute[];
  parameterLinks?: ParameterLink[];
  chordTrack?: ChordTrackState;
  grooveTemplates?: GrooveTemplate[];
  countInBars: number;
  onUpdateAutomation: (lanes: AutomationLane[]) => void;
  onChangeAutomationMode?: (mode: AutomationMode) => void;
  onChangeAutomationClips?: (clips: AutomationClip[]) => void;
  onChangeMacros?: (macros: MacroKnob[]) => void;
  onChangeModRoutes?: (routes: ModRoute[]) => void;
  onChangeParameterLinks?: (links: ParameterLink[]) => void;
  onUpdateChordTrack?: (patch: Partial<ChordTrackState>) => void;
  onGenerateChords?: (options: {
    presetId: string;
    barsPerChord: number;
    rhythm: "hold" | "pulse" | "stab" | "arpUp" | "arpDown";
    octave: number;
    bars: number;
    seed: string;
    replace: boolean;
  }) => void;
  onDetectChords?: () => void;
  onSaveChordSet?: () => void;
  onAuditionChordNote?: (midi: number) => void;
  onStampChordPad?: (notes: number[], beat: number) => void;
  onSaveGroove?: (template: GrooveTemplate) => void;
  onSetDrumDynamics?: (
    trackId: string,
    lane: DrumLaneId,
    patch: { step?: number; velocity?: number; probability?: number; offsetSteps?: number }
  ) => void;
  onApplyGrooveToTrack?: (trackId: string, templateId: string, strength: number) => void;
  onExtractGrooveFromTrack?: (trackId: string) => void;
  onUpdateMarkers: (markers: Marker[]) => void;
  onAddMarker: (kind: Marker["kind"]) => void;
  onChangeTimeSignature: (sig: TimeSignature) => void;
  onChangeCountIn: (bars: number) => void;
  onApplyTemplate: (id: string) => void;
  onBeginArrangementEdit: () => void;
  onImportMidi: (file: File) => void;
  onExportMidi: () => void;
  canUndo: boolean;
  canRedo: boolean;
  savedSessions: SavedSessionMeta[];
  activeSessionName?: string | null;
  activeSessionVersion?: number;
  sessionDirty?: boolean;
  onSaveNamedSession: () => void;
  onLoadNamedSession: (id: string) => void;
  onDeleteNamedSession: (id: string) => void;
  onDeleteNamedSessionGroup?: (key: string) => void;
  renderStatus?: RenderStatusUi;
  trackFreezeStates?: Record<string, TrackFreezeUi>;
  onRenderPerformance?: (opts?: { mode?: "full" | "sections" }) => void;
  onCancelRender?: () => void;
  onClearRenderCache?: () => void;
  onRenderQualityChange?: (quality: "draft" | "studio") => void;
  onRenderChunkBarsChange?: (bars: number) => void;
  onToggleAutoRender?: () => void;
  onFreezeTrack?: (trackId: string) => void;
  onUnfreezeTrack?: (trackId: string) => void;
  fxBuses: FxBus[];
  activeFxBusId: string;
  controllers: ModController[];
  onAddFxBus: () => void;
  onSelectFxBus: (busId: string, openNodesTab?: boolean) => void;
  onUpdateFxBus: (busId: string, patch: Partial<FxBus>) => void;
  onRemoveFxBus: (busId: string) => void;
  onAddController: () => void;
  onUpdateController: (id: string, patch: Partial<ModController>) => void;
  onRemoveController: (id: string) => void;
  slices: Slice[];
  selectedSliceIndex: number;
  tracks: DawTrack[];
  selectedTrackId: string;
  onSelectTrack: (id: string) => void;
  onAddTrack: (type: DawTrackType) => void;
  onDuplicateTrack: (id: string) => void;
  onRemoveTrack: (id: string) => void;
  onUpdateTrack: (id: string, patch: Partial<DawTrack>) => void;
  onTogglePlay: () => void;
  onStopRewind: () => void;
  onSeekBeat: (beat: number) => void;
  onLoopRegionChange: (lr: LoopRegion) => void;
  onSwingChange: (swing: number) => void;
  onToggleMetronome: () => void;
  onTapTempo: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSaveProject: () => void;
  onLoadProject: (file: File) => void;
  onToggleRecordPattern: () => void;
  onBarsChange: (bars: number) => void;
  onQuantizeChange: (q: QuantizeGrid) => void;
  onAddSamplerEvent: (trackId: string, beatStart: number, sliceIndex: number) => void;
  onRemoveSamplerEvent: (trackId: string, eventId: string) => void;
  /** Multi-sample clip engine (assets are referenced, never copied). */
  assets: ProjectAsset[];
  playbackSpeed: number;
  onAddSampleClip: (
    trackId: string,
    assetId: string,
    beatStart: number,
    durationBeats?: number
  ) => void;
  onUpdateSampleClip: (trackId: string, clipId: string, patch: Partial<SampleClip>) => void;
  onRemoveSampleClip: (trackId: string, clipId: string) => void;
  onDropSampleOnTrack: (
    trackId: string,
    payload: SampleDropPayload,
    beatStart?: number
  ) => void;
  onAssignTrackAsset: (trackId: string, assetId: string) => void;
  /** Arrangement folders. */
  folders: TrackFolder[];
  onAddTrackFolder: () => void;
  onUpdateTrackFolder: (folderId: string, patch: Partial<TrackFolder>) => void;
  onRemoveTrackFolder: (folderId: string) => void;
  onAssignTrackFolder: (trackId: string, folderId: string | null) => void;
  /** Ripple editing. */
  rippleEnabled: boolean;
  onToggleRipple: () => void;
  onRippleDeleteRange: (startBeat: number, endBeat: number) => void;
  onRippleInsertBars: (count?: number) => void;
  /** Take lanes / comping. */
  recordingTakeTrackId: string | null;
  recordingTakeStatus: string;
  onStartTakeRecording: (trackId: string) => void;
  onStopTakeRecording: () => void;
  onImportTakeFile: (trackId: string, file: File) => void;
  onSetActiveTake: (trackId: string, laneId: string, takeId: string) => void;
  onCompRange: (
    trackId: string,
    laneId: string,
    takeId: string,
    startBeat: number,
    endBeat: number
  ) => void;
  onClearComp: (trackId: string, laneId: string) => void;
  onUpdateTake: (trackId: string, laneId: string, takeId: string, patch: Partial<Take>) => void;
  onRemoveTake: (trackId: string, laneId: string, takeId: string) => void;
  onUpdateTakeLane: (trackId: string, laneId: string, patch: Partial<TakeLane>) => void;
  onRemoveTakeLane: (trackId: string, laneId: string) => void;
  onSetCrossfade: (
    trackId: string,
    leftClipId: string,
    rightClipId: string,
    lengthBeats: number,
    curve?: Crossfade["curve"]
  ) => void;
  onRemoveCrossfade: (trackId: string, leftClipId: string, rightClipId: string) => void;
  onUndoSamplerEvent: (trackId: string) => void;
  onClearSamplerEvents: (trackId: string) => void;
  onToggleDrumStep: (trackId: string, lane: DrumLaneId, step: number) => void;
  onToggleDrumMute: (trackId: string, lane: DrumLaneId) => void;
  onLoadDrumPreset: (trackId: string, preset: "graduation" | "dontoliver" | "boombap" | "empty") => void;
  drumKit: string;
  onLoadDrumKit: (kitName: string) => void;
  onLoadCustomDrumSample: (lane: DrumLaneId, file: File) => void;
  onImportDrumKitFiles: (files: FileList) => void;
  onToggleSynthStep: (trackId: string, step: number, midi: number) => void;
  onClearSynthSteps: (trackId: string) => void;
  onBounceWav: () => void;
  onVerifyMultisample: () => void;
}

const MOD_CURVE_POINTS = 17;

function makeDefaultModCurve(ctrl: ModController): number[] {
  const rate = Math.max(0.25, ctrl.rateBeats || 4);
  const base: ModController = {
    ...ctrl,
    wave: ctrl.wave === "custom" ? "sine" : ctrl.wave,
    curve: undefined,
  };
  return Array.from({ length: MOD_CURVE_POINTS }, (_, i) =>
    evalModController(base, (i / (MOD_CURVE_POINTS - 1)) * rate)
  );
}

const ModCurveEditor: React.FC<{
  ctrl: ModController;
  onUpdate: (patch: Partial<ModController>) => void;
}> = ({ ctrl, onUpdate }) => {
  const pts = useMemo(
    () => (ctrl.curve && ctrl.curve.length >= 2 ? ctrl.curve : makeDefaultModCurve(ctrl)),
    [ctrl]
  );
  const [drag, setDrag] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const W = 240;
  const H = 58;
  const pad = 4;
  const x = (i: number) => pad + (i / (pts.length - 1)) * (W - pad * 2);
  const y = (v: number) => H - pad - Math.max(0, Math.min(1, v)) * (H - pad * 2);

  const commitPoint = (i: number, value: number) => {
    const next = pts.slice();
    next[i] = Math.max(0, Math.min(1, value));
    onUpdate({ wave: "custom", curve: next });
  };

  return (
    <div className="cl-mod-curve-wrap">
      <div className="cl-mod-curve-hdr">
        <span>Custom LFO Graph</span>
        <span>{pts.length} points · drag to shape</span>
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="cl-mod-curve"
        onPointerMove={(e) => {
          if (drag === null) return;
          const rect = svgRef.current?.getBoundingClientRect();
          if (!rect) return;
          commitPoint(drag, 1 - (e.clientY - rect.top) / rect.height);
        }}
        onPointerUp={() => setDrag(null)}
        onPointerLeave={() => setDrag(null)}
      >
        {[0.25, 0.5, 0.75].map((g) => (
          <line key={g} x1={pad} x2={W - pad} y1={H * g} y2={H * g} className="cl-mod-grid" />
        ))}
        <polyline
          points={pts.map((v, i) => `${x(i)},${y(v)}`).join(" ")}
          className="cl-mod-line"
        />
        {pts.map((v, i) => (
          <circle
            key={i}
            cx={x(i)}
            cy={y(v)}
            r={3.4}
            className={`cl-mod-point ${drag === i ? "active" : ""}`}
            onPointerDown={(e) => {
              e.preventDefault();
              setDrag(i);
              (e.currentTarget.ownerSVGElement as SVGSVGElement | null)?.setPointerCapture?.(
                e.pointerId
              );
            }}
          />
        ))}
      </svg>
      <div className="cl-mod-curve-actions">
        <button className="cl-chip" onClick={() => onUpdate({ wave: "custom", curve: makeDefaultModCurve({ ...ctrl, wave: "sine" }) })}>
          Sine
        </button>
        <button className="cl-chip" onClick={() => onUpdate({ wave: "custom", curve: makeDefaultModCurve({ ...ctrl, wave: "pump" }) })}>
          Pump
        </button>
        <button className="cl-chip" onClick={() => onUpdate({ wave: "custom", curve: Array.from({ length: MOD_CURVE_POINTS }, () => 1) })}>
          Flat
        </button>
      </div>
    </div>
  );
};

/**
 * Subscribes to the shared playhead and feeds SynthStudio at 16th-note
 * resolution. Because SynthStudio is memoized, its (large) piano-roll tree
 * only re-renders when the active step or bar actually changes — not on every
 * 30 fps playhead tick.
 */
const LiveSynthStudio: React.FC<{
  track: DawTrack;
  bars: number;
  stepsPerBar: number;
  perBar: number;
  isPlaying: boolean;
  onUpdateTrack: (patch: Partial<DawTrack>) => void;
  onBeginEdit: () => void;
  ghostSteps: SynthStep[];
  onSeekBeat?: (beat: number) => void;
  currentBeat?: number;
  currentStep16?: number;
  chordTrack?: ChordTrackState;
  grooves?: GrooveTemplate[];
  onSaveGroove?: (template: GrooveTemplate) => void;
}> = (props) => {
  const { perBar, currentBeat, currentStep16, ...rest } = props;
  const live = usePlayhead();
  const controlled = currentBeat !== undefined && currentStep16 !== undefined;
  const beat = controlled ? currentBeat : live.beat;
  const step16 = controlled ? currentStep16 : live.step16;
  const bar = Math.floor(beat / perBar);
  return (
    <SynthStudio
      {...rest}
      currentBeat={bar * perBar + step16 * 0.25}
      currentStep16={step16}
      currentBar={bar}
    />
  );
};

/**
 * Live wrapper for the instrument/synth detail surface. It mirrors
 * LiveSynthStudio's playhead subscription so the instrument editor receives the
 * same 16th-note clock without re-rendering on every transport tick.
 */
const LiveInstrumentTrackPanel: React.FC<{
  track: DawTrack;
  bars: number;
  stepsPerBar: number;
  perBar: number;
  isPlaying: boolean;
  onUpdateTrack: (patch: Partial<DawTrack>) => void;
  onBeginEdit: () => void;
  ghostSteps: SynthStep[];
  onSeekBeat?: (beat: number) => void;
  currentBeat?: number;
  currentStep16?: number;
  chordTrack?: ChordTrackState;
  grooves?: GrooveTemplate[];
  onSaveGroove?: (template: GrooveTemplate) => void;
}> = (props) => {
  const { perBar, currentBeat, currentStep16, ...rest } = props;
  const live = usePlayhead();
  const controlled = currentBeat !== undefined && currentStep16 !== undefined;
  const beat = controlled ? currentBeat : live.beat;
  const step16 = controlled ? currentStep16 : live.step16;
  const bar = Math.floor(beat / perBar);
  return (
    <InstrumentTrackPanel
      {...rest}
      currentBeat={bar * perBar + step16 * 0.25}
      currentStep16={step16}
      currentBar={bar}
    />
  );
};

/**
 * Toggles the `.now` class on the active drum step cells straight through the
 * DOM on playhead ticks, so the 6 x 16 step matrix never re-renders at 30 fps.
 */
function useDrumStepHighlight(
  containerRef: React.RefObject<HTMLDivElement | null>,
  enabled: boolean,
  isPlaying: boolean,
  beatProp: number | undefined,
  stepProp: number | undefined,
  perBar: number,
  patternBars: number,
  editBar: number
): void {
  useEffect(() => {
    if (!enabled) return;
    let prevActive = -1;
    const apply = (beat: number, step16: number) => {
      const active =
        isPlaying && Math.floor(beat / perBar) % patternBars === editBar ? step16 : -1;
      const root = containerRef.current;
      if (!root) return;
      if (active === -1 && prevActive === -1) return;
      if (prevActive >= 0) {
        root
          .querySelectorAll<HTMLElement>(".cl-step-cell.now")
          .forEach((el) => el.classList.remove("now"));
      }
      if (active >= 0) {
        root
          .querySelectorAll<HTMLElement>(`.cl-step-cell[data-step="${active}"]`)
          .forEach((el) => el.classList.add("now"));
      }
      prevActive = active;
    };
    if (beatProp !== undefined && stepProp !== undefined) {
      apply(beatProp, stepProp);
      return;
    }
    const initial = playheadStore.getSnapshot();
    apply(initial.beat, initial.step16);
    return playheadStore.subscribe(() => {
      const snap = playheadStore.getSnapshot();
      apply(snap.beat, snap.step16);
    });
  }, [
    containerRef,
    enabled,
    isPlaying,
    beatProp,
    stepProp,
    perBar,
    patternBars,
    editBar,
  ]);
}

const SectionCollapseButton: React.FC<{
  collapsed: boolean;
  onClick: () => void;
  label: string;
}> = ({ collapsed, onClick, label }) => (
  <button
    type="button"
    className={`cl-section-collapse ${collapsed ? "is-collapsed" : ""}`}
    aria-expanded={!collapsed}
    aria-label={collapsed ? `Expand ${label}` : `Collapse ${label}`}
    title={collapsed ? `Expand ${label}` : `Collapse ${label}`}
    onClick={onClick}
  >
    <IconChevron size={12} className={collapsed ? "cl-chevron-collapsed" : "cl-chevron-expanded"} />
  </button>
);

/**
 * Current BPM leaf. Subscribes to the playhead itself so the (large) sequencer
 * tree is not re-rendered at 30 fps just to update one number.
 */
const TempoTransportReadout: React.FC<{
  tempoMap: TempoMap;
  bpm: number;
  beat?: number;
  className?: string;
}> = ({ tempoMap, bpm, beat, className }) => {
  const live = usePlayhead();
  const current = beat ?? live.beat;
  const value = tempoAtBeat(tempoMap, current, bpm);
  return (
    <span
      className={className || "cl-transport-bpm"}
      title="Tempo at the playhead (global tempo map)"
      aria-label={`Current tempo ${value.toFixed(1)} beats per minute`}
    >
      {value.toFixed(1)}
      <span className="cl-transport-bpm-unit"> BPM</span>
    </span>
  );
};

export const DawSequencer: React.FC<DawSequencerProps> = ({
  isPlaying,
  isRecordingPattern,
  currentBeat,
  currentStep16,
  bars,
  bpm,
  tempoMap,
  onTempoMapChange,
  quantize,
  loopRegion,
  swing,
  metronome,
  timeSignature,
  markers,
  automation,
  automationMode = "read",
  automationClips = [],
  macros = [],
  modRoutes = [],
  parameterLinks = [],
  chordTrack,
  grooveTemplates = [],
  countInBars,
  onUpdateAutomation,
  onChangeAutomationMode = () => {},
  onChangeAutomationClips = () => {},
  onChangeMacros = () => {},
  onChangeModRoutes = () => {},
  onChangeParameterLinks = () => {},
  onUpdateChordTrack = () => {},
  onGenerateChords = () => {},
  onDetectChords = () => {},
  onSaveChordSet = () => {},
  onAuditionChordNote = () => {},
  onStampChordPad = () => {},
  onSaveGroove = () => {},
  onSetDrumDynamics = () => {},
  onApplyGrooveToTrack = () => {},
  onExtractGrooveFromTrack = () => {},
  onUpdateMarkers,
  onAddMarker,
  onChangeTimeSignature,
  onChangeCountIn,
  onApplyTemplate,
  onBeginArrangementEdit,
  onImportMidi,
  onExportMidi,
  canUndo,
  canRedo,
  savedSessions,
  activeSessionName,
  activeSessionVersion,
  sessionDirty = false,
  onSaveNamedSession,
  onLoadNamedSession,
  onDeleteNamedSession,
  onDeleteNamedSessionGroup,
  renderStatus,
  trackFreezeStates = {},
  onRenderPerformance,
  onCancelRender,
  onClearRenderCache,
  onRenderQualityChange,
  onRenderChunkBarsChange,
  onToggleAutoRender,
  onFreezeTrack,
  onUnfreezeTrack,
  fxBuses,
  activeFxBusId,
  controllers,
  onAddFxBus,
  onSelectFxBus,
  onUpdateFxBus,
  onRemoveFxBus,
  onAddController,
  onUpdateController,
  onRemoveController,
  slices,
  selectedSliceIndex,
  tracks,
  selectedTrackId,
  onSelectTrack,
  onAddTrack,
  onDuplicateTrack,
  onRemoveTrack,
  onUpdateTrack,
  onTogglePlay,
  onStopRewind,
  onSeekBeat,
  onLoopRegionChange,
  onSwingChange,
  onToggleMetronome,
  onTapTempo,
  onUndo,
  onRedo,
  onSaveProject,
  onLoadProject,
  onToggleRecordPattern,
  onBarsChange,
  onQuantizeChange,
  onAddSamplerEvent,
  onRemoveSamplerEvent,
  assets,
  playbackSpeed,
  onAddSampleClip,
  onUpdateSampleClip,
  onRemoveSampleClip,
  onDropSampleOnTrack,
  onAssignTrackAsset,
  folders = [],
  onAddTrackFolder,
  onUpdateTrackFolder,
  onRemoveTrackFolder,
  onAssignTrackFolder,
  rippleEnabled,
  onToggleRipple,
  onRippleDeleteRange,
  onRippleInsertBars,
  recordingTakeTrackId,
  recordingTakeStatus,
  onStartTakeRecording,
  onStopTakeRecording,
  onImportTakeFile,
  onSetActiveTake,
  onCompRange,
  onClearComp,
  onUpdateTake,
  onRemoveTake,
  onUpdateTakeLane,
  onRemoveTakeLane,
  onSetCrossfade,
  onRemoveCrossfade,
  onUndoSamplerEvent,
  onClearSamplerEvents,
  onToggleDrumStep,
  onToggleDrumMute,
  onLoadDrumPreset,
  drumKit,
  onLoadDrumKit,
  onLoadCustomDrumSample,
  onImportDrumKitFiles,
  onBounceWav,
  onVerifyMultisample,
}) => {
  const prefs = useUiPreferences();
  const cachePanelCollapsed = prefs.collapsed["sequencer.cachePanel"] ?? true;
  const arrangementCollapsed = prefs.collapsed["sequencer.arrangement"] ?? false;
  const arrangementSetupCollapsed = prefs.collapsed["sequencer.arrangementSetup"] ?? true;
  const tempoCollapsed = prefs.collapsed["sequencer.tempo"] ?? false;
  const fxBusesCollapsed = prefs.collapsed["sequencer.fxBuses"] ?? false;
  const modControllersCollapsed = prefs.collapsed["sequencer.modControllers"] ?? false;
  const perBar = beatsPerBar(timeSignature);
  const barSteps = stepsPerBar(timeSignature);
  const totalBeats = bars * perBar;
  const resolvedTempoMap = useMemo(
    () => normalizeTempoMap(tempoMap, bpm, totalBeats),
    [tempoMap, bpm, totalBeats]
  );
  const trackRows = useMemo(() => buildTrackRows(tracks, folders), [tracks, folders]);
  const [takeLanesHidden, setTakeLanesHidden] = useState<Set<string>>(() => new Set());
  const [takeLanesForced, setTakeLanesForced] = useState<Set<string>>(() => new Set());
  const toggleTakeLanes = (trackId: string, open: boolean) => {
    setTakeLanesHidden((prev) => {
      const next = new Set(prev);
      if (open) next.delete(trackId);
      else next.add(trackId);
      return next;
    });
    setTakeLanesForced((prev) => {
      const next = new Set(prev);
      if (open) next.add(trackId);
      else next.delete(trackId);
      return next;
    });
  };
  const handleTempoMapChange = onTempoMapChange ?? (() => {});
  const [timelineZoom, setTimelineZoom] = useState(1);
  // Finer multiplicative steps + a much deeper range for sample-level editing.
  const ZOOM_MIN = 1;
  const ZOOM_MAX = 64;
  const ZOOM_BUTTON_STEP = 1.15;
  const ZOOM_WHEEL_STEP = 1.08;
  const setZoomStep = (direction: 1 | -1, step = ZOOM_BUTTON_STEP) => {
    setTimelineZoom((z) =>
      Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z * Math.pow(step, direction)))
    );
  };
  const [timelineView, setTimelineView] = useState(0); // 0..1 fraction of the full timeline
  const transportRef = useRef<HTMLDivElement | null>(null);
  const [rulerWidth, setRulerWidth] = useState(0);
  const cacheTriggerRef = useRef<HTMLButtonElement | null>(null);
  const cachePanelRef = useRef<HTMLDivElement | null>(null);
  const [cachePanelPos, setCachePanelPos] = useState({ top: 0, left: 0, width: 0 });
  const [transportHeight, setTransportHeight] = useState(0);
  const [rulerStuck, setRulerStuck] = useState(false);
  const cachePanelOpen = Boolean(renderStatus && !cachePanelCollapsed);
  const maxTimelineView = Math.max(0, 1 - 1 / timelineZoom);
  const viewStart = Math.min(timelineView, maxTimelineView);
  const visibleBeats = totalBeats / timelineZoom;
  const timelineInnerStyle: React.CSSProperties = {
    width: `${timelineZoom * 100}%`,
    transform: `translateX(-${viewStart * 100}%)`,
  };
  const barLabelEvery = useMemo(() => {
    if (bars <= 0 || rulerWidth <= 0) return 1;
    const barPx = (rulerWidth * timelineZoom) / bars;
    let every = 1;
    while (every < 16 && barPx * every < 16) every *= 2;
    return every;
  }, [bars, rulerWidth, timelineZoom]);
  useEffect(() => {
    setTimelineView((v) => Math.min(v, Math.max(0, 1 - 1 / timelineZoom)));
  }, [timelineZoom]);

  const selectedTrack = tracks.find((t) => t.id === selectedTrackId) || tracks[0] || null;
  const selectedTrackSlices = selectedTrack
    ? Array.isArray(selectedTrack.slices)
      ? selectedTrack.slices
      : slices
    : slices;

  // Ghost notes for the piano roll: other synth tracks' steps, so the user can
  // write counter-lines against the rest of the arrangement.
  const ghostSteps: SynthStep[] = useMemo(
    () =>
      tracks
        .filter((t) => t.type === "synth" && t.id !== selectedTrackId)
        .flatMap((t) => t.synthSteps || []),
    [tracks, selectedTrackId]
  );

  const updateTrackRef = useRef(onUpdateTrack);
  updateTrackRef.current = onUpdateTrack;
  const selectedTrackIdRef = useRef(selectedTrack?.id);
  selectedTrackIdRef.current = selectedTrack?.id;
  const stableSynthUpdate = React.useCallback((patch: Partial<DawTrack>) => {
    const id = selectedTrackIdRef.current;
    if (id) updateTrackRef.current(id, patch);
  }, []);

  const rulerRef = useRef<HTMLDivElement | null>(null);
  const dragModeRef = useRef<"none" | "playhead" | "loopStart" | "loopEnd" | "loopMove">("none");
  const windowDragCleanupRef = useRef<(() => void) | null>(null);

  // Selection/timeline UI state must be declared before the effects and the
  // selected-clip lookup below. Declaring `selectedSampleClipId` after the
  // `.find()` callback that reads it triggers a TDZ ReferenceError as soon as
  // the selected track owns any clips (e.g. after multi-sample editing).
  const [selectedClipIds, setSelectedClipIds] = useState<Set<string>>(new Set());
  const [selectedSampleClipId, setSelectedSampleClipId] = useState<string | null>(null);
  const [dropTrackId, setDropTrackId] = useState<string | null>(null);
  const [clipboardClips, setClipboardClips] = useState<SequencerEvent[]>([]);
  const [curveEditorId, setCurveEditorId] = useState<string | null>(null);
  const [drumEditBar, setDrumEditBar] = useState(0);
  const [dynLane, setDynLane] = useState<DrumLaneId>("kick");
  const [dynField, setDynField] = useState<"velocity" | "probability" | "offsetSteps">("velocity");
  const [drumGrooveId, setDrumGrooveId] = useState(GROOVE_PRESETS[0].id);
  const [drumGrooveStrength, setDrumGrooveStrength] = useState(1);
  const dynPaintRef = useRef<HTMLDivElement | null>(null);

  /** Pointer painting for the per-step drum dynamics lane. */
  const beginDynamicsPaint = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!selectedTrack || selectedTrack.type !== "drums") return;
    const el = dynPaintRef.current;
    if (!el) return;
    e.preventDefault();
    el.setPointerCapture?.(e.pointerId);
    const update = (clientX: number, clientY: number) => {
      const rect = el.getBoundingClientRect();
      const relX = Math.max(0, Math.min(0.999999, (clientX - rect.left) / Math.max(1, rect.width)));
      const relY = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
      const slot = Math.floor(relX * barSteps);
      const step = drumStepOffset + slot;
      if (dynField === "offsetSteps") {
        const value = Math.max(-1, Math.min(1, (0.5 - relY) * 2));
        onSetDrumDynamics(selectedTrack.id, dynLane, { step, offsetSteps: Number(value.toFixed(3)) });
      } else if (dynField === "probability") {
        const value = Math.max(0, Math.min(1, 1 - relY));
        onSetDrumDynamics(selectedTrack.id, dynLane, { step, probability: Number(value.toFixed(3)) });
      } else {
        const value = Math.max(0.05, Math.min(1, 0.05 + (1 - relY) * 0.95));
        onSetDrumDynamics(selectedTrack.id, dynLane, { step, velocity: Number(value.toFixed(3)) });
      }
    };
    update(e.clientX, e.clientY);
    const onMove = (me: PointerEvent) => update(me.clientX, me.clientY);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  const [autotuneOpen, setAutotuneOpen] = useState(false);
  const [autotuneSettings, setAutotuneSettings] = useState<AutotuneMidiSnapSettings>(() =>
    sanitizeAutotuneMidiSettings({
      ...DEFAULT_AUTOTUNE_MIDI_SETTINGS,
      key: 0,
      scale: "minor",
      mode: "scale",
    })
  );
  const [autotuneFollow, setAutotuneFollow] = useState(false);
  const [autotuneFollowSource, setAutotuneFollowSource] = useState<"track" | "selection">("track");
  const [autotuneMessage, setAutotuneMessage] = useState("");

  const samplerAutotuneEvents =
    selectedTrack && selectedTrack.type === "sampler" ? selectedTrack.events || [] : [];

  const samplerAutotunePreview: AutotuneMidiPreview = useMemo(() => {
    const empty: AutotuneMidiPreview = {
      selectionChanged: 0,
      trackChanged: 0,
      selectionTotal: 0,
      trackTotal: 0,
      outsideRange: 0,
    };
    if (!selectedTrack || selectedTrack.type !== "sampler") return empty;
    if (!autotuneOpen) return empty;
    const events = selectedTrack.events || [];
    const selectionResult = snapAutotuneSamplerEvents(events, autotuneSettings, {
      scope: "selection",
      selection: selectedClipIds,
    });
    const trackResult = snapAutotuneSamplerEvents(events, autotuneSettings, { scope: "track" });
    return {
      selectionChanged: selectionResult.changed,
      trackChanged: trackResult.changed,
      selectionTotal: selectionResult.examined,
      trackTotal: trackResult.examined,
      outsideRange:
        selectionResult.examined > 0 ? selectionResult.outsideRange : trackResult.outsideRange,
    };
  }, [autotuneOpen, selectedTrack, autotuneSettings, selectedClipIds]);

  const samplerAutotunePitchClasses = useMemo(() => {
    if (!selectedTrack || selectedTrack.type !== "sampler" || selectedClipIds.size === 0) {
      return [];
    }
    const events = selectedTrack.events || [];
    const source = events.filter((event) => selectedClipIds.has(event.id));
    return chordPitchClassesFromNotes(
      source.map((event) => ({ midi: samplerEventMidi(event) }))
    );
  }, [selectedTrack, selectedClipIds]);

  const samplerAutotuneFollowNotes: AutotuneTargetNote[] = useMemo(() => {
    if (!autotuneFollow || !selectedTrack || selectedTrack.type !== "sampler") {
      return [];
    }
    const events = selectedTrack.events || [];
    const source =
      autotuneFollowSource === "selection"
        ? events.filter((event) => selectedClipIds.has(event.id))
        : events;
    return buildTargetTimelineFromSamplerEvents(source, {
      transitionMs: autotuneSettings.transitionMs,
    });
  }, [
    autotuneFollow,
    autotuneFollowSource,
    selectedTrack,
    selectedClipIds,
    autotuneSettings.transitionMs,
  ]);

  const samplerAutotuneOwner = `sampler:${selectedTrack?.id || "none"}`;
  useEffect(() => {
    if (!autotuneFollow || !selectedTrack || selectedTrack.type !== "sampler") {
      clearAutotuneMidiFollow(samplerAutotuneOwner);
      return;
    }
    setAutotuneMidiFollowFromTrack(selectedTrack, {
      owner: samplerAutotuneOwner,
      enabled: true,
      source: autotuneFollowSource,
      key: autotuneSettings.key,
      scale: autotuneSettings.scale,
      mode: autotuneSettings.mode,
      transitionMs: autotuneSettings.transitionMs,
      selectedEventIds: new Set(selectedClipIds),
    });
    return () => clearAutotuneMidiFollow(samplerAutotuneOwner);
  }, [
    autotuneFollow,
    autotuneFollowSource,
    samplerAutotuneOwner,
    selectedTrack,
    selectedClipIds,
    autotuneSettings.key,
    autotuneSettings.scale,
    autotuneSettings.mode,
    autotuneSettings.transitionMs,
  ]);

  const updateAutotuneSettings = (patch: Partial<AutotuneMidiSnapSettings>) => {
    setAutotuneSettings((prev) => sanitizeAutotuneMidiSettings({ ...prev, ...patch }));
    setAutotuneMessage("");
  };

  const applySamplerAutotune = (scope: "selection" | "track") => {
    if (!selectedTrack || selectedTrack.type !== "sampler") return;
    const result = snapAutotuneSamplerEvents(selectedTrack.events || [], autotuneSettings, {
      scope,
      selection: selectedClipIds,
    });
    if (result.examined === 0) {
      setAutotuneMessage(
        scope === "selection" ? "Select clips first" : "This track has no clips"
      );
      return;
    }
    if (result.changed === 0) {
      setAutotuneMessage(
        `Already in ${autotuneMidiScaleLabel({
          mode: autotuneSettings.mode,
          key: autotuneSettings.key,
          scale: autotuneSettings.scale,
        })}`
      );
      return;
    }
    onBeginArrangementEdit();
    onUpdateTrack(selectedTrack.id, { events: result.after });
    setAutotuneMessage(
      `Auto-Tuned ${result.changed} clip${result.changed === 1 ? "" : "s"} to ${autotuneMidiScaleLabel(
        {
          mode: autotuneSettings.mode,
          key: autotuneSettings.key,
          scale: autotuneSettings.scale,
        }
      )}`
    );
  };

  useEffect(() => {
    const el = rulerRef.current;
    if (!el) return;
    const update = () => setRulerWidth(el.getBoundingClientRect().width);
    update();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(el);
    window.addEventListener("resize", update);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [arrangementCollapsed]);

  useEffect(() => {
    const el = transportRef.current;
    if (!el) return;
    const update = () => setTransportHeight(el.getBoundingClientRect().height);
    update();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(el);
    window.addEventListener("resize", update);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, []);

  // The cache panel is a real popover: it lives outside the scroll container
  // so it stays anchored to the sticky Cache trigger instead of scrolling away.
  useLayoutEffect(() => {
    if (!cachePanelOpen) return;
    const update = () => {
      const trigger = cacheTriggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const root = trigger.closest(".cl-root") as HTMLElement | null;
      const rootRect = root?.getBoundingClientRect();
      const available = rootRect ? rootRect.width - 16 : window.innerWidth - 16;
      const width = Math.max(280, Math.min(520, available));
      const minLeft = rootRect ? rootRect.left + 8 : 8;
      const maxLeft = rootRect
        ? rootRect.right - width - 8
        : window.innerWidth - width - 8;
      const next = {
        top: Math.round(rect.bottom + 6),
        left: Math.round(Math.max(minLeft, Math.min(maxLeft, rect.left))),
        width: Math.round(width),
      };
      setCachePanelPos((prev) =>
        prev.top === next.top && prev.left === next.left && prev.width === next.width
          ? prev
          : next
      );
    };
    update();
    window.addEventListener("resize", update);
    document.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      document.removeEventListener("scroll", update, true);
    };
  }, [cachePanelOpen, transportHeight]);

  useEffect(() => {
    if (!cachePanelOpen) return;
    const close = () => setCollapsed("sequencer.cachePanel", true);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (cachePanelRef.current?.contains(target)) return;
      if (cacheTriggerRef.current?.contains(target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
      cacheTriggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    // Capture phase so the app's global shortcut handler cannot swallow Escape
    // before the popover closes.
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [cachePanelOpen]);

  useEffect(() => {
    const workspace = transportRef.current?.closest(".cl-workspace") as HTMLElement | null;
    const update = () => {
      const transport = transportRef.current;
      const ruler = rulerRef.current;
      if (!transport || !ruler) {
        setRulerStuck(false);
        return;
      }
      const t = transport.getBoundingClientRect();
      const r = ruler.getBoundingClientRect();
      setRulerStuck(r.top <= t.bottom + 1);
    };
    update();
    workspace?.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      workspace?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [arrangementCollapsed, transportHeight]);

  useEffect(() => {
    setDrumEditBar(0);
  }, [selectedTrackId]);

  useEffect(() => () => {
    windowDragCleanupRef.current?.();
  }, []);

  // Selection is per track: switching tracks must not leave an inspector open
  // for a clip that is no longer visible.
  useEffect(() => {
    setSelectedSampleClipId(null);
    setDropTrackId(null);
  }, [selectedTrackId]);

  const selectedSampleClip =
    (selectedTrack?.clips || []).find((c) => c.id === selectedSampleClipId) || null;
  const loopMoveOffsetRef = useRef<{ offsetBeats: number; spanBeats: number }>({ offsetBeats: 0, spanBeats: 4 });
  const arrangementRef = useRef<HTMLDivElement | null>(null);

  // Native non-passive wheel handler: React's onWheel is passive in Chromium,
  // so preventDefault there cannot stop Spotify from page-zooming on Ctrl+wheel.
  useEffect(() => {
    const el = arrangementRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        const factor = e.deltaY < 0 ? ZOOM_WHEEL_STEP : 1 / ZOOM_WHEEL_STEP;
        setTimelineZoom((z) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z * factor)));
      } else if (e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        setTimelineView((v) =>
          Math.max(0, Math.min(1 - 1 / timelineZoom, v + e.deltaY / 900))
        );
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [timelineZoom]);


  // Interactive Chop Timeline Selection, Copy/Paste/Duplicate/Delete, Drag-Move & Drag-Resize
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const clipDragHappenedRef = useRef(false);

  const snapStepBeats = quantize === "off" ? 0.125 : quantize === "1/16" ? 0.25 : quantize === "1/8" ? 0.5 : 1.0;

  const copySelectedClips = () => {
    if (!selectedTrack || selectedTrack.type !== "sampler" || selectedClipIds.size === 0) return;
    const picked = (selectedTrack.events || []).filter((e) => selectedClipIds.has(e.id));
    if (picked.length > 0) setClipboardClips(picked.map((e) => ({ ...e })));
  };

  const pasteClipsAtPlayhead = () => {
    if (!selectedTrack || selectedTrack.type !== "sampler" || clipboardClips.length === 0) return;
    const minBeat = Math.min(...clipboardClips.map((c) => c.beatStart));
    const pasteOrigin = Math.round(readPlayheadBeat(currentBeat) / snapStepBeats) * snapStepBeats;
    const pasted: SequencerEvent[] = clipboardClips.map((c, i) => ({
      ...c,
      id: `ev-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 4)}`,
      beatStart: Math.max(0, Math.min(totalBeats - 0.25, pasteOrigin + (c.beatStart - minBeat))),
    }));
    onUpdateTrack(selectedTrack.id, { events: [...(selectedTrack.events || []), ...pasted] });
    setSelectedClipIds(new Set(pasted.map((p) => p.id)));
  };

  const duplicateSelectedClips = () => {
    if (!selectedTrack || selectedTrack.type !== "sampler" || selectedClipIds.size === 0) return;
    const picked = (selectedTrack.events || []).filter((e) => selectedClipIds.has(e.id));
    if (picked.length === 0) return;
    const minStart = Math.min(...picked.map((c) => c.beatStart));
    const maxEnd = Math.max(...picked.map((c) => c.beatStart + c.durationBeats));
    const span = Math.max(snapStepBeats, maxEnd - minStart);
    const duped: SequencerEvent[] = picked.map((c, i) => ({
      ...c,
      id: `ev-${Date.now().toString(36)}-d${i}-${Math.random().toString(36).slice(2, 4)}`,
      beatStart: Math.min(totalBeats - 0.25, c.beatStart + span),
    }));
    onUpdateTrack(selectedTrack.id, { events: [...(selectedTrack.events || []), ...duped] });
    setSelectedClipIds(new Set(duped.map((p) => p.id)));
  };

  const duplicateSelectedClipsToNextBar = () => {
    if (!selectedTrack || selectedTrack.type !== "sampler" || selectedClipIds.size === 0) return;
    const picked = (selectedTrack.events || []).filter((e) => selectedClipIds.has(e.id));
    if (picked.length === 0) return;
    onBeginArrangementEdit();
    const base = Date.now().toString(36);
    const duped: SequencerEvent[] = picked
      .map((c, i) => ({
        ...c,
        id: `ev-${base}-nb${i}-${Math.random().toString(36).slice(2, 4)}`,
        beatStart: c.beatStart + perBar,
      }))
      .filter((c) => c.beatStart < totalBeats);
    if (duped.length === 0) return;
    onUpdateTrack(selectedTrack.id, { events: [...(selectedTrack.events || []), ...duped] });
    setSelectedClipIds(new Set(duped.map((p) => p.id)));
  };

  const deleteSelectedClips = () => {
    if (!selectedTrack || selectedTrack.type !== "sampler" || selectedClipIds.size === 0) return;
    onUpdateTrack(selectedTrack.id, {
      events: (selectedTrack.events || []).filter((e) => !selectedClipIds.has(e.id)),
    });
    setSelectedClipIds(new Set());
  };

  const selectedClipList = (selectedTrack?.events || []).filter((e) => selectedClipIds.has(e.id));
  const selectedClip = selectedClipList[0] || null;
  const patchSelectedClips = (patch: Partial<SequencerEvent>, undo = true) => {
    if (!selectedTrack || selectedTrack.type !== "sampler" || selectedClipIds.size === 0) return;
    if (undo) onBeginArrangementEdit();
    onUpdateTrack(selectedTrack.id, {
      events: (selectedTrack.events || []).map((e) =>
        selectedClipIds.has(e.id) ? { ...e, ...patch } : e
      ),
    });
  };

  // Timeline keyboard shortcuts: Ctrl+C / Ctrl+V / Ctrl+D / Ctrl+A / Delete
  // Handlers live in a ref so the window listener is attached exactly once
  // instead of being torn down and re-added on every render (the DAW re-renders
  // at ~30 fps during playback).
  const timelineKbRef = useRef({
    selectedTrack,
    selectedClipIds,
    clipboardClips,
    copySelectedClips,
    pasteClipsAtPlayhead,
    duplicateSelectedClips,
    duplicateSelectedClipsToNextBar,
    deleteSelectedClips,
    setSelectedClipIds,
  });
  timelineKbRef.current = {
    selectedTrack,
    selectedClipIds,
    clipboardClips,
    copySelectedClips,
    pasteClipsAtPlayhead,
    duplicateSelectedClips,
    duplicateSelectedClipsToNextBar,
    deleteSelectedClips,
    setSelectedClipIds,
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const h = timelineKbRef.current;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) return;
      if (!h.selectedTrack || h.selectedTrack.type !== "sampler") return;
      const k = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (k === "c" && h.selectedClipIds.size > 0) {
          e.preventDefault();
          h.copySelectedClips();
        } else if (k === "v" && h.clipboardClips.length > 0) {
          e.preventDefault();
          h.pasteClipsAtPlayhead();
        } else if (k === "d" && h.selectedClipIds.size > 0) {
          e.preventDefault();
          h.duplicateSelectedClips();
        } else if (k === "b" && h.selectedClipIds.size > 0) {
          e.preventDefault();
          h.duplicateSelectedClipsToNextBar();
        } else if (k === "a") {
          e.preventDefault();
          h.setSelectedClipIds(new Set((h.selectedTrack.events || []).map((ev) => ev.id)));
        }
      } else if ((e.key === "Delete" || e.key === "Backspace") && h.selectedClipIds.size > 0) {
        e.preventDefault();
        h.deleteSelectedClips();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const startClipDrag = (
    e: React.MouseEvent,
    ev: SequencerEvent,
    mode: "move" | "resize"
  ) => {
    if (!selectedTrack || selectedTrack.type !== "sampler" || !timelineRef.current) return;
    e.stopPropagation();
    onBeginArrangementEdit();
    const rect = timelineRef.current.getBoundingClientRect();
    const startX = e.clientX;
    const origEvents = (selectedTrack.events || []).map((item) => ({ ...item }));
    const activeIds = selectedClipIds.has(ev.id) ? new Set(selectedClipIds) : new Set([ev.id]);
    if (!selectedClipIds.has(ev.id) && !e.shiftKey) {
      setSelectedClipIds(new Set([ev.id]));
    }
    clipDragHappenedRef.current = false;

    const onMove = (me: MouseEvent) => {
      const dx = me.clientX - startX;
      if (Math.abs(dx) > 3) clipDragHappenedRef.current = true;
      if (!clipDragHappenedRef.current) return;
      const deltaBeatsRaw = (dx / rect.width) * visibleBeats;
      const deltaBeats = Math.round(deltaBeatsRaw / snapStepBeats) * snapStepBeats;

      const updated = origEvents.map((item) => {
        if (mode === "move" && activeIds.has(item.id)) {
          const nextStart = Math.max(0, Math.min(totalBeats - 0.25, item.beatStart + deltaBeats));
          return { ...item, beatStart: nextStart };
        }
        if (mode === "resize" && item.id === ev.id) {
          const nextDur = Math.max(0.25, Math.min(totalBeats - item.beatStart, item.durationBeats + deltaBeats));
          return { ...item, durationBeats: nextDur };
        }
        return item;
      });
      onUpdateTrack(selectedTrack.id, { events: updated });
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      windowDragCleanupRef.current = null;
    };
    windowDragCleanupRef.current?.();
    windowDragCleanupRef.current = onUp;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Drag/resize chop events directly on the arrangement track lanes.
  const startLaneClipDrag = (
    e: React.MouseEvent,
    trk: DawTrack,
    ev: SequencerEvent,
    mode: "move" | "resize"
  ) => {
    if (trk.type !== "sampler") return;
    e.stopPropagation();
    const blockEl = e.currentTarget as HTMLElement;
    const laneEl = blockEl.closest(".cl-lane-inner") as HTMLElement | null;
    if (!laneEl) return;
    onSelectTrack(trk.id);
    onBeginArrangementEdit();
    const rect = laneEl.getBoundingClientRect();
    const startX = e.clientX;
    const origEvents = (trk.events || []).map((item) => ({ ...item }));
    clipDragHappenedRef.current = false;

    const onMove = (me: MouseEvent) => {
      const dx = me.clientX - startX;
      if (Math.abs(dx) > 3) clipDragHappenedRef.current = true;
      if (!clipDragHappenedRef.current) return;
      const deltaBeatsRaw = (dx / Math.max(1, rect.width)) * totalBeats;
      const deltaBeats = Math.round(deltaBeatsRaw / snapStepBeats) * snapStepBeats;
      const updated = origEvents.map((item) => {
        if (item.id !== ev.id) return item;
        if (mode === "move") {
          const nextStart = Math.max(
            0,
            Math.min(totalBeats - 0.25, item.beatStart + deltaBeats)
          );
          return { ...item, beatStart: nextStart };
        }
        const nextDur = Math.max(
          0.25,
          Math.min(totalBeats - item.beatStart, item.durationBeats + deltaBeats)
        );
        return { ...item, durationBeats: nextDur };
      });
      onUpdateTrack(trk.id, { events: updated });
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      windowDragCleanupRef.current = null;
    };
    windowDragCleanupRef.current?.();
    windowDragCleanupRef.current = onUp;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const beatFromClientX = (clientX: number, snapStep = 0.5) => {
    const el = rulerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const rel = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const raw = (viewStart + rel / timelineZoom) * totalBeats;
    return Math.round(raw / snapStep) * snapStep;
  };

  const attachRulerWindowDrag = () => {
    const onMove = (ev: MouseEvent) => {
      const mode = dragModeRef.current;
      if (mode === "none") return;
      if (mode === "playhead") {
        const b = beatFromClientX(ev.clientX, 0.25);
        onSeekBeat(Math.min(totalBeats - 0.25, b));
      } else if (mode === "loopStart") {
        const b = Math.max(0, Math.min(loopRegion.endBeat - 1, beatFromClientX(ev.clientX, 1)));
        onLoopRegionChange({ ...loopRegion, enabled: true, startBeat: b });
      } else if (mode === "loopEnd") {
        const b = Math.max(loopRegion.startBeat + 1, Math.min(totalBeats, beatFromClientX(ev.clientX, 1)));
        onLoopRegionChange({ ...loopRegion, enabled: true, endBeat: b });
      } else if (mode === "loopMove") {
        const { offsetBeats, spanBeats } = loopMoveOffsetRef.current;
        const b = beatFromClientX(ev.clientX, 1) - offsetBeats;
        const clampedStart = Math.max(0, Math.min(totalBeats - spanBeats, Math.round(b)));
        onLoopRegionChange({
          enabled: true,
          startBeat: clampedStart,
          endBeat: Math.min(totalBeats, clampedStart + spanBeats),
        });
      }
    };
    const onUp = () => {
      dragModeRef.current = "none";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      windowDragCleanupRef.current = null;
    };
    windowDragCleanupRef.current?.();
    windowDragCleanupRef.current = onUp;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const beginChartPlayheadDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragModeRef.current = "playhead";
    onSeekBeat(Math.min(totalBeats - 0.25, beatFromClientX(e.clientX, 0.25)));
    attachRulerWindowDrag();
  };

  const toggleTrackBarMute = (trk: DawTrack, barIdx: number) => {
    const cur = new Set(trk.mutedBars || []);
    if (cur.has(barIdx)) cur.delete(barIdx);
    else cur.add(barIdx);
    onUpdateTrack(trk.id, { mutedBars: Array.from(cur).sort((a, b) => a - b) });
  };

  const loopLeftPct = (Math.max(0, loopRegion.startBeat) / totalBeats) * 100;
  const loopWidthPct = (Math.max(0.5, Math.min(totalBeats, loopRegion.endBeat) - Math.max(0, loopRegion.startBeat)) / totalBeats) * 100;
  const customKits = getCustomDrumKitNames();
  const drumPatternLength = selectedTrack?.drumGrid
    ? Math.max(1, ...DRUM_LANES.map((l) => selectedTrack.drumGrid?.[l.id]?.length ?? 0))
    : barSteps;
  const drumPatternBars = Math.max(1, Math.ceil(drumPatternLength / barSteps));
  const safeDrumBar = Math.min(drumEditBar, drumPatternBars - 1);
  const drumStepOffset = safeDrumBar * barSteps;
  const drumMatrixRef = useRef<HTMLDivElement | null>(null);
  useDrumStepHighlight(
    drumMatrixRef,
    Boolean(selectedTrack && selectedTrack.type === "drums"),
    isPlaying,
    currentBeat,
    currentStep16,
    perBar,
    drumPatternBars,
    safeDrumBar
  );

  useEffect(() => {
    setDrumEditBar((b) => Math.min(b, Math.max(0, drumPatternBars - 1)));
  }, [drumPatternBars]);

  const renderChunkCount = renderStatus?.chunks?.length ?? 0;
  const renderReadyCount = renderStatus?.chunks?.filter((chunk) => chunk.state === "ready").length ?? 0;
  const cacheButtonLabel = renderStatus
    ? `Cache ${renderReadyCount}/${renderChunkCount}`
    : "Cache";
  const cacheRatio = renderChunkCount > 0 ? renderReadyCount / renderChunkCount : 0;
  const cacheRenderProgress = renderStatus ? Math.max(0, Math.min(1, renderStatus.progress)) : 0;
  const cacheFillPercent = Math.round(
    (renderStatus?.rendering ? Math.max(cacheRatio, cacheRenderProgress) : cacheRatio) * 100
  );
  const cachePercentLabel = renderStatus?.rendering
    ? `${Math.round(cacheRenderProgress * 100)}%`
    : `${Math.round(cacheRatio * 100)}%`;

  return (
    <div
      className={`cl-daw-wrap ${rulerStuck ? "is-ruler-stuck" : ""}`}
      style={{ "--cl-daw-transport-h": `${transportHeight}px` } as React.CSSProperties}
    >
      {/* Master DAW transport. Session and project actions live in the topbar
          so the sticky bar stays focused on playback and the timeline. */}
      <div className="cl-daw-transport" ref={transportRef}>
        <div className="cl-transport-row">
          <div className="cl-transport-primary">
            <button
              className="cl-transport-btn"
              onClick={onStopRewind}
              aria-label="Stop and return to loop start"
              title="Stop & return to Loop Start (Shift+Space)"
            >
              <IconStop size={11} />
            </button>
            <button
              className={`cl-transport-btn cl-transport-play ${isPlaying ? "is-playing" : ""}`}
              onClick={onTogglePlay}
              aria-pressed={isPlaying}
              aria-label={isPlaying ? "Pause playback" : "Play from playhead"}
              title="Play / Pause from Playhead (Space)"
            >
              {isPlaying ? <IconPause size={13} /> : <IconPlay size={13} />}
              <span className="cl-sr-only">{isPlaying ? "Pause" : "Play"}</span>
            </button>
            <TransportPosition
              perBar={perBar}
              beat={currentBeat}
              className="cl-pos-readout cl-transport-time"
              title="Current Bar : Beat"
            />
            <TempoTransportReadout tempoMap={resolvedTempoMap} bpm={bpm} beat={currentBeat} />

            {renderStatus ? (
              <button
                ref={cacheTriggerRef}
                type="button"
                className={`cl-cache-trigger ${renderStatus.rendering ? "is-rendering" : ""} ${
                  !cachePanelCollapsed ? "is-open" : ""
                } ${renderChunkCount > 0 && renderReadyCount >= renderChunkCount ? "is-complete" : ""}`}
                aria-expanded={!cachePanelCollapsed}
                aria-haspopup="dialog"
                aria-controls="cl-cache-panel"
                aria-label={`${cacheButtonLabel}. ${cachePercentLabel} ready. Open render-cache controls.`}
                onClick={() => setCollapsed("sequencer.cachePanel", !cachePanelCollapsed)}
                title={`Render cache — ${renderReadyCount}/${renderChunkCount} sections ready${
                  renderStatus.rendering ? `, caching ${Math.round(cacheRenderProgress * 100)}%` : ""
                }. Click to open render-cache controls.`}
              >
                <span className="cl-cache-top">
                  <span className="cl-cache-dot" aria-hidden="true" />
                  <span className="cl-cache-label">{cacheButtonLabel}</span>
                  <span className="cl-cache-pct">{cachePercentLabel}</span>
                </span>
                <span className="cl-cache-bar" aria-hidden="true">
                  <span className="cl-cache-fill" style={{ width: `${cacheFillPercent}%` }} />
                </span>
              </button>
            ) : null}

            <div className="cl-transport-toggles">
              <button
                className={`cl-transport-btn ${loopRegion.enabled ? "is-active" : ""}`}
                onClick={() => onLoopRegionChange({ ...loopRegion, enabled: !loopRegion.enabled })}
                aria-pressed={loopRegion.enabled}
                aria-label="Toggle loop region"
                title="Toggle Loop Region (L)"
              >
                <IconLoop size={13} />
              </button>
              <button
                className={`cl-transport-btn ${metronome ? "is-active" : ""}`}
                onClick={onToggleMetronome}
                aria-pressed={metronome}
                aria-label="Toggle metronome"
                title="Toggle Metronome Click (M)"
              >
                <IconMetronome size={13} />
              </button>
              <button
                className="cl-transport-btn cl-transport-tap"
                onClick={onTapTempo}
                title="Tap repeatedly to set BPM"
              >
                TAP
              </button>
            </div>
          </div>

          <div className="cl-transport-settings">
            <label className="cl-transport-field">
              <span>Bars</span>
              <select
                className="cl-select cl-select-xs"
                aria-label="Arrangement length in bars"
                value={bars}
                onChange={(e) => onBarsChange(Number(e.target.value))}
              >
                {![1, 2, 4, 8, 12, 16, 20, 24, 32, 48, 56, 64, 96, 128].includes(bars) && (
                  <option value={bars}>{bars}</option>
                )}
                {[1, 2, 4, 8, 12, 16, 20, 24, 32, 48, 56, 64, 96, 128].map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </label>
            <label className="cl-transport-field">
              <span>Snap</span>
              <select
                className="cl-select cl-select-xs"
                aria-label="Recording quantize grid"
                value={quantize}
                onChange={(e) => onQuantizeChange(e.target.value as QuantizeGrid)}
              >
                <option value="off">Off</option>
                <option value="1/16">1/16</option>
                <option value="1/8">1/8</option>
                <option value="1/4">1/4</option>
              </select>
            </label>
            <label className="cl-transport-field cl-transport-swing">
              <span>Swing</span>
              <Tip label={`MPC swing ${Math.round(swing * 100)}% — delays every second 16th`}>
                <input
                  type="range"
                  className="cl-mini-slider"
                  min={0}
                  max={0.65}
                  step={0.05}
                  value={swing}
                  aria-label="MPC swing amount"
                  onChange={(e) => onSwingChange(Number(e.target.value))}
                />
              </Tip>
              <EditableNumber
                className="cl-transport-value"
                value={swing}
                min={0}
                max={0.65}
                step={0.05}
                scale={100}
                suffix="%"
                ariaLabel="MPC swing percentage"
                onChange={onSwingChange}
              />
            </label>
            <button
              className={`cl-transport-record ${isRecordingPattern ? "is-armed" : ""}`}
              onClick={onToggleRecordPattern}
              aria-pressed={isRecordingPattern}
              aria-label="Arm MIDI recording onto the active sampler track"
              title="Arm MIDI recording — capture keyboard hits into the Sequencer"
            >
              <IconRecord size={9} />
              <span>{isRecordingPattern ? "Recording" : "MIDI Rec"}</span>
            </button>
          </div>
        </div>
      </div>

      {cachePanelOpen && typeof document !== "undefined"
        ? createPortal(
            <div
              className="cl-render-cache-shell cl-cache-panel"
              id="cl-cache-panel"
              ref={cachePanelRef}
              role="dialog"
              aria-label="Render cache"
              style={{
                top: cachePanelPos.top,
                left: cachePanelPos.left,
                width: cachePanelPos.width || 420,
              }}
            >
              <div className="cl-cache-panel-head">
                <span className="cl-cache-panel-title">Render cache</span>
                <button
                  type="button"
                  className="cl-icon-btn cl-cache-panel-close"
                  aria-label="Close render cache"
                  onClick={() => {
                    setCollapsed("sequencer.cachePanel", true);
                    cacheTriggerRef.current?.focus();
                  }}
                >
                  ×
                </button>
              </div>
              <RenderStatusBar
                status={renderStatus!}
                onRender={(opts) => onRenderPerformance?.(opts)}
                onCancel={() => onCancelRender?.()}
                onClearCache={() => onClearRenderCache?.()}
                onQualityChange={(quality) => onRenderQualityChange?.(quality)}
                onChunkBarsChange={(bars) => onRenderChunkBarsChange?.(bars)}
                onToggleAutoRender={onToggleAutoRender}
              />
              <ReadyMap status={renderStatus!} loopRegion={loopRegion} height={10} showLabels />
            </div>,
            document.body
          )
        : null}

      {/* Multi-Track Arrangement & Mixer Stack */}
      <div className="cl-daw-section" ref={arrangementRef}>
        <div className="cl-daw-sec-hdr">
          <SectionCollapseButton
            collapsed={arrangementCollapsed}
            onClick={() => setCollapsed("sequencer.arrangement", !arrangementCollapsed)}
            label="arrangement"
          />
          <span className="cl-daw-sec-title">Arrangement &amp; Playlist ({tracks.length} tracks · {bars} bars)</span>
          <div className="cl-timeline-zoom">
            <button
              className="cl-btn cl-btn-xs"
              aria-expanded={!arrangementSetupCollapsed}
              onClick={() =>
                setCollapsed("sequencer.arrangementSetup", !arrangementSetupCollapsed)
              }
              title="Show or hide arrangement meter, length and template setup"
            >
              {arrangementSetupCollapsed ? "Setup" : "Hide setup"}
            </button>
            <button
              className="cl-icon-mini"
              title="Zoom timeline out (fine step)"
              onClick={() => setZoomStep(-1)}
            >
              −
            </button>
            <span
              className="cl-zoom-label"
              title="Double-click to reset zoom and pan"
              onDoubleClick={() => {
                setTimelineZoom(1);
                setTimelineView(0);
              }}
            >
              {timelineZoom.toFixed(2)}×
            </span>
            <button
              className="cl-icon-mini"
              title="Zoom timeline in (fine step)"
              onClick={() => setZoomStep(1)}
            >
              +
            </button>
            <input
              type="range"
              className="cl-timeline-pan"
              min={0}
              max={Math.max(0, maxTimelineView * 100)}
              step={0.5}
              value={viewStart * 100}
              disabled={maxTimelineView <= 0}
              title="Pan the zoomed timeline (or Shift + wheel)"
              onChange={(e) => setTimelineView(Number(e.target.value) / 100)}
            />
            <button
              className="cl-btn cl-btn-xs"
              title="Fit the whole timeline"
              onClick={() => {
                setTimelineZoom(1);
                setTimelineView(0);
              }}
            >
              Fit
            </button>
            <span className="cl-daw-sec-hint" style={{ marginLeft: 4 }}>
              Ctrl+wheel zoom · Shift+wheel pan
            </span>
          </div>
        </div>

        <div className="cl-arrangement-tools">
          <button
            className="cl-btn cl-btn-xs"
            onClick={onAddTrackFolder}
            title="Create an arrangement folder and move the selected track into it"
          >
            + Folder
          </button>
          <button
            className={`cl-btn cl-btn-xs ${rippleEnabled ? "active" : ""}`}
            aria-pressed={rippleEnabled}
            onClick={onToggleRipple}
            title="Ripple editing: deleting a clip closes the gap and shifts later material"
          >
            Ripple {rippleEnabled ? "ON" : "OFF"}
          </button>
          <button
            className="cl-btn cl-btn-xs"
            disabled={!loopRegion.enabled}
            onClick={() => onRippleDeleteRange(loopRegion.startBeat, loopRegion.endBeat)}
            title="Ripple-delete the loop range on every track"
          >
            Ripple delete loop
          </button>
          <button
            className="cl-btn cl-btn-xs"
            onClick={() => onRippleInsertBars(1)}
            title="Insert one bar at the playhead on every track"
          >
            Insert bar
          </button>
          <span className="cl-daw-sec-hint">
            {folders.length} folder{folders.length === 1 ? "" : "s"} · {tracks.length} tracks
          </span>
        </div>

        {!arrangementCollapsed && (
          <>
        {!arrangementSetupCollapsed && (
          <ArrangementSettings
            bars={bars}
            timeSignature={timeSignature}
            countInBars={countInBars}
            onChangeBars={onBarsChange}
            onChangeTimeSignature={onChangeTimeSignature}
            onChangeCountIn={onChangeCountIn}
            onApplyTemplate={onApplyTemplate}
          />
        )}

        <SectionStrip
          markers={markers}
          bars={bars}
          beatsPerBar={perBar}
          currentBeat={currentBeat}
          onChange={onUpdateMarkers}
          onBeginEdit={onBeginArrangementEdit}
          onSeekBeat={onSeekBeat}
          onAddMarker={onAddMarker}
        />

        <TempoLane
          tempoMap={resolvedTempoMap}
          bpm={bpm}
          bars={bars}
          beatsPerBar={perBar}
          currentBeat={currentBeat}
          collapsed={tempoCollapsed}
          onToggleCollapsed={() => setCollapsed("sequencer.tempo", !tempoCollapsed)}
          onChange={handleTempoMapChange}
          onBeginEdit={onBeginArrangementEdit}
          onSeekBeat={onSeekBeat}
        />

        {/* Interactive Timeline Ruler with Draggable Playhead & Loop Region Handles */}
        <div className="cl-ruler-row">
          <div className="cl-ruler-spacer">
            <span className="cl-mini-label">TIMELINE</span>
            <TempoTransportReadout
              tempoMap={resolvedTempoMap}
              bpm={bpm}
              beat={currentBeat}
              className="cl-ruler-bpm"
            />
          </div>
          <div
            ref={rulerRef}
            className="cl-timeline-ruler"
            onMouseDown={(e) => {
              if ((e.target as HTMLElement).closest(".cl-loop-brace")) return;
              dragModeRef.current = "playhead";
              onSeekBeat(Math.min(totalBeats - 0.25, beatFromClientX(e.clientX, 0.25)));
              attachRulerWindowDrag();
            }}
            onDoubleClick={() => onLoopRegionChange({ ...loopRegion, enabled: !loopRegion.enabled })}
          >
            <div className="cl-timeline-inner" style={timelineInnerStyle}>
            {/* Bar Numbers */}
            {Array.from({ length: bars }, (_, b) => (
              <div
                key={b}
                className="cl-ruler-bar"
                style={{ left: `${(b / bars) * 100}%`, width: `${(1 / bars) * 100}%` }}
              >
                {b % barLabelEvery === 0 ? (
                  <span className="cl-ruler-barnum">{b + 1}</span>
                ) : null}
              </div>
            ))}

            {/* Dedicated scrub strip: always grabs the playhead, even when it
                crosses the active loop brace. The lower ruler area remains the
                loop-move/resize surface. */}
            <div
              className="cl-ruler-scrub"
              title="Drag to scrub the playhead — works above the loop brace"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                dragModeRef.current = "playhead";
                onSeekBeat(Math.min(totalBeats - 0.25, beatFromClientX(e.clientX, 0.25)));
                attachRulerWindowDrag();
              }}
            />

            {/* Draggable Loop Brace with Left & Right Handles */}
            <div
              className={`cl-loop-brace ${loopRegion.enabled ? "enabled" : "disabled"}`}
              style={{ left: `${loopLeftPct}%`, width: `${Math.min(100 - loopLeftPct, loopWidthPct)}%` }}
              title="Drag to move loop region · Drag left/right handles to resize · Double-click ruler to toggle"
              onMouseDown={(e) => {
                e.stopPropagation();
                if ((e.target as HTMLElement).dataset.handle) return;
                dragModeRef.current = "loopMove";
                const clickBeat = beatFromClientX(e.clientX, 1);
                loopMoveOffsetRef.current = {
                  offsetBeats: clickBeat - loopRegion.startBeat,
                  spanBeats: Math.max(1, loopRegion.endBeat - loopRegion.startBeat),
                };
                attachRulerWindowDrag();
              }}
            >
              <div
                className="cl-loop-handle left"
                data-handle="left"
                title="Drag loop start"
                onMouseDown={(e) => {
                  e.stopPropagation();
                  dragModeRef.current = "loopStart";
                  attachRulerWindowDrag();
                }}
              />
              <div
                className="cl-loop-handle right"
                data-handle="right"
                title="Drag loop end"
                onMouseDown={(e) => {
                  e.stopPropagation();
                  dragModeRef.current = "loopEnd";
                  attachRulerWindowDrag();
                }}
              />
            </div>

            {/* Draggable Playhead Cap */}
            <PlayheadCursor
              className="cl-ruler-playhead"
              totalBeats={totalBeats}
              beat={currentBeat}
              title="Drag playhead to scrub"
            />
            </div>
          </div>
        </div>

        <div className="cl-track-stack" role="list" aria-label="Arrangement tracks">
          {trackRows.map((row) => {
            if (row.kind === "folder") {
              const folder = row.folder;
              return (
                <div
                  key={`folder-${folder.id}`}
                  className={`cl-folder-row ${folder.collapsed ? "collapsed" : ""}`}
                  role="listitem"
                  style={{ marginLeft: row.depth * 10 }}
                  data-folder-id={folder.id}
                >
                  <div className="cl-folder-hdr">
                    <button
                      className="cl-icon-mini cl-folder-collapse"
                      title={folder.collapsed ? "Expand folder" : "Collapse folder"}
                      aria-expanded={!folder.collapsed}
                      onClick={() => onUpdateTrackFolder(folder.id, { collapsed: !folder.collapsed })}
                    >
                      {folder.collapsed ? "▸" : "▾"}
                    </button>
                    <span className="cl-track-color" style={{ background: folder.color }} aria-hidden="true" />
                    <div className="cl-track-info">
                      <input
                        className="cl-track-name-input"
                        value={folder.name}
                        aria-label="Rename folder"
                        onChange={(e) => onUpdateTrackFolder(folder.id, { name: e.target.value })}
                      />
                      <span className="cl-track-type-lbl">
                        {folderTrackCount(tracks, folders, folder.id)} tracks
                      </span>
                    </div>
                    <div className="cl-mixer-btns">
                      <button
                        className={`cl-mute-btn ${folder.muted ? "active" : ""}`}
                        aria-pressed={folder.muted}
                        title="Mute all tracks in this folder"
                        onClick={() => onUpdateTrackFolder(folder.id, { muted: !folder.muted })}
                      >
                        M
                      </button>
                      <button
                        className={`cl-solo-btn ${folder.solo ? "active" : ""}`}
                        aria-pressed={folder.solo}
                        title="Solo all tracks in this folder"
                        onClick={() => onUpdateTrackFolder(folder.id, { solo: !folder.solo })}
                      >
                        S
                      </button>
                      <button
                        className="cl-icon-mini danger"
                        title="Remove folder (tracks are kept)"
                        onClick={() => onRemoveTrackFolder(folder.id)}
                      >
                        <IconTrash size={11} />
                      </button>
                    </div>
                  </div>
                  <div className="cl-folder-lane">
                    <span>{folder.collapsed ? `${folderTrackCount(tracks, folders, folder.id)} tracks hidden` : "Folder"}</span>
                  </div>
                </div>
              );
            }
            const trk = row.track;
            const rowDepth = row.depth;
            const isSel = trk.id === selectedTrack?.id;
            const mutedBarsSet = new Set(trk.mutedBars || []);
            const takeOpen =
              !takeLanesHidden.has(trk.id) &&
              ((trk.takeLanes?.length || 0) > 0 || takeLanesForced.has(trk.id));
            return (
              <React.Fragment key={trk.id}>
              <div
                key={trk.id}
                role="listitem"
                aria-current={isSel ? "true" : undefined}
                aria-label={`${trk.name}, ${trk.type} track${trk.muted ? ", muted" : ""}${trk.solo ? ", soloed" : ""}`}
                tabIndex={isSel ? 0 : -1}
                style={{ marginLeft: rowDepth * 10 }}
                className={`cl-track-row ${isSel ? "selected" : ""} ${trk.muted ? "muted" : ""} ${
                  trk.type === "sampler" && dropTrackId === trk.id ? "drop-target" : ""
                }`}
                onClick={() => onSelectTrack(trk.id)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectTrack(trk.id);
                    announce(`${trk.name} selected`);
                    return;
                  }
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    onSelectTrack(trk.id);
                    announce(`${trk.name} selected`);
                    const rows = Array.from(
                      e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="listitem"]') || []
                    );
                    const index = rows.indexOf(e.currentTarget);
                    rows[index + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
                  }
                }}
                onDragOver={(e) => {
                  if (trk.type !== "sampler" || !hasSampleDrag(e.dataTransfer)) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "copy";
                  setDropTrackId(trk.id);
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                  setDropTrackId((cur) => (cur === trk.id ? null : cur));
                }}
                onDrop={(e) => {
                  if (trk.type !== "sampler") return;
                  e.preventDefault();
                  setDropTrackId(null);
                  const payload = readSampleDrop(e.dataTransfer);
                  if (!payload) return;
                  // Clips dropped in the top band are handled by SampleClipLane
                  // (which stops propagation). A drop elsewhere in the lane adds
                  // a clip at that beat; a header drop assigns the default sample.
                  const laneEl = (e.target as HTMLElement).closest(".cl-track-lane");
                  if (laneEl) {
                    const rect = laneEl.getBoundingClientRect();
                    const rel = Math.max(0, Math.min(0.999, (e.clientX - rect.left) / rect.width));
                    const beat = Math.round((rel * totalBeats) / 0.25) * 0.25;
                    onDropSampleOnTrack(trk.id, payload, beat);
                  } else {
                    onDropSampleOnTrack(trk.id, payload);
                  }
                }}
              >
                {/* Mixer Strip Header */}
                <div className="cl-track-hdr">
                  <span className="cl-track-color" style={{ background: trk.color }} aria-hidden="true" />
                  <div className="cl-track-info">
                    <input
                      className="cl-track-name-input"
                      value={trk.name}
                      aria-label={`Rename ${trk.type} track`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => onUpdateTrack(trk.id, { name: e.target.value })}
                    />
                    {trk.type === "sampler" ? (
                      <select
                        className="cl-select cl-select-xs cl-track-sample-select"
                        value={trk.noSample ? "" : trk.assetId || LEGACY_ASSET_ID}
                        title="Default sample asset for this sampler track (its chop events play from it)"
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          if (e.target.value) onAssignTrackAsset(trk.id, e.target.value);
                        }}
                      >
                        <option value="" disabled>
                          No sample
                        </option>
                        <option value={LEGACY_ASSET_ID}>Main Sample</option>
                        {assets
                          .filter((a) => a.assetId !== LEGACY_ASSET_ID)
                          .map((a) => (
                            <option key={a.assetId} value={a.assetId}>
                              {a.name}
                              {a.loaded ? "" : " (not loaded)"}
                            </option>
                          ))}
                        {trk.assetId &&
                          trk.assetId !== LEGACY_ASSET_ID &&
                          !assets.some((a) => a.assetId === trk.assetId) && (
                            <option value={trk.assetId}>{trk.assetId} (missing)</option>
                          )}
                      </select>
                    ) : (
                      <span className="cl-track-type-lbl">
                        {trk.type === "synth"
                          ? trk.instrument
                            ? trk.instrument.instrumentId.split(".").slice(-1)[0]
                            : trk.synthVoice
                          : trk.type}
                      </span>
                    )}
                  </div>

                  <div className="cl-mixer-btns" onClick={(e) => e.stopPropagation()}>
                    <button
                      className={`cl-mute-btn ${trk.muted ? "active" : ""}`}
                      onClick={() => onUpdateTrack(trk.id, { muted: !trk.muted })}
                      aria-pressed={trk.muted}
                      aria-label={`Mute ${trk.name}`}
                      title="Mute track"
                    >
                      M
                    </button>
                    <button
                      className={`cl-solo-btn ${trk.solo ? "active" : ""}`}
                      onClick={() => onUpdateTrack(trk.id, { solo: !trk.solo })}
                      aria-pressed={trk.solo}
                      aria-label={`Solo ${trk.name}`}
                      title="Solo track"
                    >
                      S
                    </button>
                    <select
                      className="cl-select cl-select-xs"
                      style={{ width: 52, padding: "1px 3px" }}
                      value={trk.fxBusId || (trk.sendToFx ? fxBuses[0]?.id || "fx-1" : "dry")}
                      aria-label={`FX routing for ${trk.name}`}
                      title="Route track to Dry Master or any FX Bus"
                      onChange={(e) => {
                        const v = e.target.value;
                        onUpdateTrack(trk.id, { fxBusId: v, sendToFx: v !== "dry" });
                      }}
                    >
                      <option value="dry">Dry</option>
                      {fxBuses.map((b, i) => (
                        <option key={b.id} value={b.id}>
                          FX {i + 1}
                        </option>
                      ))}
                    </select>
                    <select
                      className="cl-select cl-select-xs cl-track-folder-select"
                      style={{ width: 56, padding: "1px 3px" }}
                      value={trk.folderId || ""}
                      aria-label={`Folder for ${trk.name}`}
                      title="Move this track into an arrangement folder"
                      onChange={(e) => onAssignTrackFolder(trk.id, e.target.value || null)}
                    >
                      <option value="">Root</option>
                      {folders.map((folder) => (
                        <option key={folder.id} value={folder.id}>
                          {folder.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="cl-mixer-sliders" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="range"
                      className="cl-vol-slider"
                      min={0}
                      max={1.4}
                      step={0.05}
                      value={trk.volume}
                      aria-label={`${trk.name} volume`}
                      title={`Volume: ${Math.round(trk.volume * 100)}%`}
                      onChange={(e) => onUpdateTrack(trk.id, { volume: Number(e.target.value) })}
                    />
                    <EditableNumber
                      value={trk.volume}
                      min={0}
                      max={1.4}
                      step={0.05}
                      scale={100}
                      suffix="%"
                      ariaLabel={`${trk.name} volume percentage`}
                      onChange={(v) => onUpdateTrack(trk.id, { volume: v })}
                    />
                    <input
                      type="range"
                      className="cl-pan-slider"
                      min={-1}
                      max={1}
                      step={0.1}
                      value={trk.pan}
                      aria-label={`${trk.name} pan`}
                      title={`Pan: ${trk.pan === 0 ? "C" : trk.pan < 0 ? `L${Math.round(Math.abs(trk.pan) * 100)}` : `R${Math.round(trk.pan * 100)}`}`}
                      onChange={(e) => onUpdateTrack(trk.id, { pan: Number(e.target.value) })}
                    />
                    <input
                      type="range"
                      className="cl-pan-slider"
                      min={0}
                      max={2}
                      step={0.1}
                      value={trk.stereoWidth ?? 1}
                      aria-label={`${trk.name} stereo width`}
                      title={`Stereo Width: ${Math.round((trk.stereoWidth ?? 1) * 100)}% (0% Mono · 100% Natural · 200% Ultra-Wide)`}
                      onChange={(e) => onUpdateTrack(trk.id, { stereoWidth: Number(e.target.value) })}
                    />
                  </div>

                  <div className="cl-track-row-actions" onClick={(e) => e.stopPropagation()}>
                    {trk.type === "sampler" && (
                      <button
                        className={`cl-icon-mini ${takeOpen ? "active" : ""}`}
                        title="Show or hide take lanes"
                        aria-pressed={takeOpen}
                        onClick={() => toggleTakeLanes(trk.id, !takeOpen)}
                      >
                        T
                      </button>
                    )}
                    {(onFreezeTrack || onUnfreezeTrack) && (() => {
                      const freeze = trackFreezeStates[trk.id];
                      const state = freeze?.state || "live";
                      const frozen = state === "frozen" || state === "stale";
                      return (
                        <button
                          className={`cl-icon-mini cl-track-freeze ${state}`}
                          title={
                            state === "rendering"
                              ? `Rendering freeze for ${trk.name}…`
                              : state === "frozen"
                                ? `${trk.name} is frozen (${freeze?.detail || "cached"}). Click to unfreeze.`
                                : state === "stale"
                                  ? `${trk.name}'s freeze is stale. Click to return to live.`
                                  : `Freeze ${trk.name} to a cached source render (fader/pan/FX stay live)`
                          }
                          aria-label={frozen ? `Unfreeze ${trk.name}` : `Freeze ${trk.name}`}
                          aria-pressed={frozen}
                          disabled={state === "rendering"}
                          data-freeze-state={state}
                          onClick={() => {
                            if (frozen) onUnfreezeTrack?.(trk.id);
                            else onFreezeTrack?.(trk.id);
                          }}
                        >
                          {state === "rendering" ? "…" : state === "stale" ? "!" : "❄"}
                        </button>
                      );
                    })()}
                    <button
                      className="cl-icon-mini"
                      title="Duplicate track"
                      aria-label={`Duplicate ${trk.name}`}
                      onClick={() => onDuplicateTrack(trk.id)}
                    >
                      +
                    </button>
                    {tracks.length > 1 && (
                      <button
                        className="cl-icon-mini danger"
                        title="Delete track"
                        aria-label={`Delete ${trk.name}`}
                        onClick={() => onRemoveTrack(trk.id)}
                      >
                        <IconTrash size={11} />
                      </button>
                    )}
                  </div>
                </div>

                {/* Arrangement Overview Lane + Clickable Per-Bar Playlist Clips */}
                <div className="cl-track-lane">
                  <div className="cl-lane-inner" style={timelineInnerStyle}>
                  {/* Shaded Loop Region Overlay */}
                  {loopRegion.enabled && (
                    <div
                      className="cl-lane-loop-shade"
                      style={{ left: `${loopLeftPct}%`, width: `${Math.min(100 - loopLeftPct, loopWidthPct)}%` }}
                    />
                  )}

                  {/* Multi-sample clips (independent asset per clip) */}
                  {trk.type === "sampler" && (
                    <SampleClipLane
                      track={trk}
                      clips={trk.clips || []}
                      assets={assets}
                      totalBeats={totalBeats}
                      bpm={bpm}
                      playbackSpeed={playbackSpeed}
                      selectedClipId={selectedSampleClipId}
                      onSelectClip={setSelectedSampleClipId}
                      onUpdateClip={onUpdateSampleClip}
                      onRemoveClip={onRemoveSampleClip}
                      onDropSample={onDropSampleOnTrack}
                      crossfades={trk.crossfades || []}
                      onSetCrossfade={onSetCrossfade}
                      onRemoveCrossfade={onRemoveCrossfade}
                    />
                  )}

                  {/* Per-Bar Active/Muted Playlist Clip Cells */}
                  {Array.from({ length: bars }, (_, b) => {
                    const isBarMuted = mutedBarsSet.has(b);
                    return (
                      <div
                        key={b}
                        className={`cl-lane-bar-clip ${isBarMuted ? "bar-muted" : "bar-active"}`}
                        style={{ left: `${(b / bars) * 100}%`, width: `${(1 / bars) * 100}%` }}
                        role="button"
                        tabIndex={isSel ? 0 : -1}
                        aria-label={`Bar ${b + 1}: ${isBarMuted ? "enable" : "mute"} ${trk.name} on this bar`}
                        title={`Bar ${b + 1}: Click to ${isBarMuted ? "enable" : "mute"} ${trk.name} on this bar`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectTrack(trk.id);
                          toggleTrackBarMute(trk, b);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            e.stopPropagation();
                            onSelectTrack(trk.id);
                            toggleTrackBarMute(trk, b);
                          }
                        }}
                      />
                    );
                  })}

                  {trk.type === "sampler" &&
                    (trk.events || []).map((ev) => {
                      const laneSlices = Array.isArray(trk.slices) ? trk.slices : slices;
                      const laneSlice = laneSlices[ev.sliceIndex];
                      return (
                        <div
                          key={ev.id}
                          className="cl-lane-block"
                          data-event-id={ev.id}
                          role="button"
                          tabIndex={-1}
                          aria-label={`${laneSlice?.name || `Chop ${ev.sliceIndex + 1}`} at beat ${ev.beatStart}`}
                          title={`${laneSlice?.name || `Chop ${ev.sliceIndex + 1}`} — drag to move · drag right edge to resize · double-click to delete`}
                          style={{
                            left: `${(ev.beatStart / totalBeats) * 100}%`,
                            width: `${Math.max(1.2, (ev.durationBeats / totalBeats) * 100)}%`,
                            background: laneSlice?.color || trk.color,
                            opacity: mutedBarsSet.has(Math.floor(ev.beatStart / perBar)) ? 0.18 : 0.85,
                            top: (trk.clips?.length || 0) > 0 ? 27 : undefined,
                            bottom: (trk.clips?.length || 0) > 0 ? 4 : undefined,
                          }}
                          onMouseDown={(e) => startLaneClipDrag(e, trk, ev, "move")}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            onRemoveSamplerEvent(trk.id, ev.id);
                          }}
                        >
                          <span className="cl-lane-block-label">
                            {laneSlice?.keyBinding?.toUpperCase() || ev.sliceIndex + 1}
                          </span>
                          <span
                            className="cl-lane-block-resize"
                            title="Drag to resize chop length"
                            onMouseDown={(e) => startLaneClipDrag(e, trk, ev, "resize")}
                            onClick={(e) => e.stopPropagation()}
                          />
                        </div>
                      );
                    })}

                  {trk.type === "drums" &&
                    trk.drumGrid &&
                    Array.from({ length: bars }, (_, b) => {
                      if (mutedBarsSet.has(b)) return null;
                      return Array.from({ length: 16 }, (_, s) => {
                        const anyHit = DRUM_LANES.some((l) => {
                          const arr = trk.drumGrid?.[l.id];
                          if (!arr || arr.length === 0 || (trk.mutedDrums || []).includes(l.id)) return false;
                          return arr[(b * barSteps + s) % arr.length];
                        });
                        if (!anyHit) return null;
                        const beat = b * perBar + s * 0.25;
                        return (
                          <div
                            key={`${b}-${s}`}
                            className="cl-lane-tick"
                            style={{
                              left: `${(beat / totalBeats) * 100}%`,
                              background: trk.color,
                            }}
                          />
                        );
                      });
                    })}

                  {trk.type === "synth" &&
                    (trk.synthSteps || []).length > 0 &&
                    (() => {
                      let maxSt = 15;
                      for (const st of trk.synthSteps || []) if (st.step > maxSt) maxSt = st.step;
                      const patBars = Math.max(1, Math.ceil((maxSt + 1) / barSteps));
                      const els: React.ReactNode[] = [];
                      for (let b = 0; b < bars; b++) {
                        if (mutedBarsSet.has(b)) continue;
                        const patBar = b % patBars;
                        for (const st of trk.synthSteps || []) {
                          if (Math.floor(st.step / barSteps) % patBars !== patBar) continue;
                          const beat = b * perBar + (st.step % barSteps) * 0.25;
                          const yPct = Math.max(8, Math.min(84, ((76 - st.midi) / 48) * 78));
                          els.push(
                            <div
                              key={`${b}-${st.step}-${st.midi}`}
                              className="cl-lane-note"
                              style={{
                                left: `${(beat / totalBeats) * 100}%`,
                                top: `${yPct}%`,
                                background: trk.color,
                              }}
                            />
                          );
                        }
                      }
                      return els;
                    })()}

                  {/* Playhead Line (Always visible so scrubbing is clear) */}
                  <PlayheadCursor className="cl-tl-playhead" totalBeats={totalBeats} beat={currentBeat} />
                  <div
                    className="cl-lane-playhead-hit"
                    style={{ left: `${Math.max(0, Math.min(100, (readPlayheadBeat(currentBeat) / totalBeats) * 100))}%` }}
                    title="Drag the playhead"
                    onMouseDown={beginChartPlayheadDrag}
                  />
                  </div>
                </div>
              </div>
              {trk.type === "sampler" && takeOpen && (
                <TakeLaneEditor
                  track={trk}
                  lanes={trk.takeLanes || []}
                  totalBeats={totalBeats}
                  bpm={bpm}
                  recording={recordingTakeTrackId === trk.id}
                  recordingStatus={recordingTakeStatus}
                  onRecord={onStartTakeRecording}
                  onStopRecord={onStopTakeRecording}
                  onImport={onImportTakeFile}
                  onSetActiveTake={onSetActiveTake}
                  onCompRange={onCompRange}
                  onClearComp={onClearComp}
                  onUpdateTake={onUpdateTake}
                  onRemoveTake={onRemoveTake}
                  onUpdateLane={onUpdateTakeLane}
                  onRemoveLane={onRemoveTakeLane}
                />
              )}
              </React.Fragment>
            );
          })}
        </div>
          </>
        )}
      </div>

      <ChordTrackPanel
        chordTrack={chordTrack}
        bars={bars}
        beatsPerBar={perBar}
        currentBeat={currentBeat ?? 0}
        hasSynthTrack={tracks.some((t) => t.type === "synth")}
        onUpdate={onUpdateChordTrack}
        onGenerate={onGenerateChords}
        onDetect={onDetectChords}
        onSaveSet={onSaveChordSet}
        onAuditionNote={onAuditionChordNote}
        onStampPad={onStampChordPad}
        onSeekBeat={onSeekBeat}
      />

      {/* Automation record modes, clips, macros, links and matrix */}
      <AutomationModulationPanel
        tracks={tracks}
        selectedTrackId={selectedTrackId}
        automationMode={automationMode}
        automationLanes={automation}
        automationClips={automationClips}
        macros={macros}
        modRoutes={modRoutes}
        parameterLinks={parameterLinks}
        currentBeat={currentBeat ?? 0}
        totalBeats={totalBeats}
        onChangeMode={onChangeAutomationMode}
        onChangeClips={onChangeAutomationClips}
        onChangeMacros={onChangeMacros}
        onChangeRoutes={onChangeModRoutes}
        onChangeLinks={onChangeParameterLinks}
        onBeginEdit={onBeginArrangementEdit}
      />

      {/* Drawn Automation Lanes (per track/parameter breakpoint envelopes) */}
      <AutomationLanes
        tracks={tracks}
        lanes={automation}
        bars={bars}
        beatsPerBar={perBar}
        currentBeat={currentBeat}
        onChange={onUpdateAutomation}
        onBeginEdit={onBeginArrangementEdit}
        onSeekBeat={onSeekBeat}
      />

      {/* Multi-FX Buses & LMMS-Style Modulation Controllers Rack */}
      <div className="cl-synth-grid-2">
        <div className="cl-daw-section">
          <div className="cl-daw-sec-hdr">
            <SectionCollapseButton
              collapsed={fxBusesCollapsed}
              onClick={() => setCollapsed("sequencer.fxBuses", !fxBusesCollapsed)}
              label="FX return buses"
            />
            <span className="cl-daw-sec-title">FX Return Buses ({fxBuses.length})</span>
            <button className="cl-btn cl-btn-xs" onClick={onAddFxBus}>
              + FX Bus
            </button>
          </div>
          {!fxBusesCollapsed && (
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            {fxBuses.map((bus, idx) => (
              <div
                key={bus.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "4px 8px",
                  borderRadius: 6,
                  background: bus.id === activeFxBusId ? "rgba(56,189,248,0.12)" : "rgba(255,255,255,0.03)",
                  border: "1px solid var(--cl-border)",
                }}
              >
                <span className="cl-mini-label" style={{ minWidth: 32 }}>FX {idx + 1}</span>
                <input
                  className="cl-track-name-input"
                  style={{ flex: 1 }}
                  value={bus.name}
                  aria-label={`FX bus ${idx + 1} name`}
                  onChange={(e) => onUpdateFxBus(bus.id, { name: e.target.value })}
                />
                <input
                  type="range"
                  className="cl-vol-slider"
                  min={0}
                  max={1.4}
                  step={0.05}
                  value={bus.volume}
                  aria-label={`${bus.name} volume`}
                  title={`Bus Volume: ${Math.round(bus.volume * 100)}%`}
                  onChange={(e) => onUpdateFxBus(bus.id, { volume: Number(e.target.value) })}
                />
                <EditableNumber
                  value={bus.volume}
                  min={0}
                  max={1.4}
                  step={0.05}
                  scale={100}
                  suffix="%"
                  ariaLabel={`${bus.name} volume percentage`}
                  onChange={(v) => onUpdateFxBus(bus.id, { volume: v })}
                />
                <button
                  className={`cl-mute-btn ${bus.muted ? "active" : ""}`}
                  aria-pressed={bus.muted}
                  aria-label={`Mute ${bus.name}`}
                  onClick={() => onUpdateFxBus(bus.id, { muted: !bus.muted })}
                >
                  M
                </button>
                <button
                  className="cl-btn cl-btn-xs"
                  onClick={() => onSelectFxBus(bus.id, true)}
                  title="Edit this FX Bus's Fusion Node Graph"
                >
                  Edit Nodes
                </button>
                {fxBuses.length > 1 && (
                  <button
                    className="cl-icon-mini danger"
                    aria-label={`Delete ${bus.name}`}
                    title="Delete FX bus"
                    onClick={() => onRemoveFxBus(bus.id)}
                  >
                    <IconTrash size={10} />
                  </button>
                )}
              </div>
            ))}
          </div>
          )}
        </div>

        <div className="cl-daw-section">
          <div className="cl-daw-sec-hdr">
            <SectionCollapseButton
              collapsed={modControllersCollapsed}
              onClick={() => setCollapsed("sequencer.modControllers", !modControllersCollapsed)}
              label="mod controllers"
            />
            <span className="cl-daw-sec-title">Mod Controllers ({controllers.length})</span>
            <button className="cl-btn cl-btn-xs" onClick={onAddController}>
              + LFO / Pump
            </button>
          </div>
          {!modControllersCollapsed && (
          <>
          {controllers.length === 0 ? (
            <div className="cl-daw-sec-hint" style={{ padding: "6px 0" }}>
              Add LMMS-style LFO or Sidechain Pump controllers to automate any track&apos;s Volume, Pan, or Filter live.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              {controllers.map((ctrl) => (
                <div key={ctrl.id} className="cl-mod-item">
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 5,
                    flexWrap: "wrap",
                    padding: "4px 8px",
                    borderRadius: 6,
                    background: "rgba(255,255,255,0.03)",
                    border: "1px solid var(--cl-border)",
                  }}
                >
                  <button
                    className={`cl-btn cl-btn-xs ${ctrl.enabled ? "cl-btn-active" : ""}`}
                    onClick={() => onUpdateController(ctrl.id, { enabled: !ctrl.enabled })}
                  >
                    {ctrl.enabled ? "On" : "Off"}
                  </button>
                  <select
                    className="cl-select cl-select-xs"
                    value={ctrl.wave}
                    onChange={(e) => {
                      const wave = e.target.value as ModControllerWave;
                      const patch: Partial<ModController> = { wave };
                      if (wave === "custom" && (!ctrl.curve || ctrl.curve.length < 2)) {
                        patch.curve = makeDefaultModCurve(ctrl);
                      }
                      onUpdateController(ctrl.id, patch);
                    }}
                  >
                    <option value="pump">Sidechain Pump</option>
                    <option value="sine">Sine LFO</option>
                    <option value="triangle">Triangle LFO</option>
                    <option value="saw">Saw Ramp</option>
                    <option value="square">Gate Square</option>
                    <option value="custom">Custom Graph</option>
                  </select>
                  <select
                    className="cl-select cl-select-xs"
                    value={ctrl.rateBeats}
                    onChange={(e) => onUpdateController(ctrl.id, { rateBeats: Number(e.target.value) })}
                  >
                    <option value={0.5}>1/8</option>
                    <option value={1}>1/4</option>
                    <option value={2}>1/2</option>
                    <option value={4}>1 Bar</option>
                    <option value={8}>2 Bars</option>
                    <option value={16}>4 Bars</option>
                  </select>
                  <select
                    className="cl-select cl-select-xs"
                    value={ctrl.targetTrackId}
                    onChange={(e) => onUpdateController(ctrl.id, { targetTrackId: e.target.value })}
                  >
                    {tracks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <select
                    className="cl-select cl-select-xs"
                    value={ctrl.targetParam}
                    onChange={(e) => onUpdateController(ctrl.id, { targetParam: e.target.value as ModControllerParam })}
                  >
                    <option value="volume">Vol</option>
                    <option value="pan">Pan</option>
                    <option value="filterCutoff">Filter (synth)</option>
                  </select>
                  <input
                    type="range"
                    className="cl-pan-slider"
                    min={0}
                    max={1}
                    step={0.05}
                    value={ctrl.depth}
                    title={`Depth: ${Math.round(ctrl.depth * 100)}%`}
                    onChange={(e) => onUpdateController(ctrl.id, { depth: Number(e.target.value) })}
                  />
                  <EditableNumber
                    value={ctrl.depth}
                    min={0}
                    max={1}
                    step={0.05}
                    scale={100}
                    suffix="%"
                    ariaLabel="Modulation depth percentage"
                    onChange={(v) => onUpdateController(ctrl.id, { depth: v })}
                  />
                  <button
                    className="cl-btn cl-btn-xs"
                    onClick={() => {
                      if (!ctrl.curve || ctrl.curve.length < 2) {
                        onUpdateController(ctrl.id, { wave: "custom", curve: makeDefaultModCurve(ctrl) });
                      }
                      setCurveEditorId((id) => (id === ctrl.id ? null : ctrl.id));
                    }}
                    title="Draw a custom modulation curve"
                  >
                    Curve
                  </button>
                  <button
                    className="cl-icon-mini danger"
                    aria-label={`Delete ${ctrl.name}`}
                    title="Delete controller"
                    onClick={() => onRemoveController(ctrl.id)}
                  >
                    <IconTrash size={10} />
                  </button>
                </div>
                {curveEditorId === ctrl.id && (
                  <ModCurveEditor
                    ctrl={ctrl}
                    onUpdate={(patch) => onUpdateController(ctrl.id, patch)}
                  />
                )}
                </div>
              ))}
            </div>
          )}
          </>
          )}
        </div>
      </div>

      {/* Selected Track Detail Editor: SAMPLER */}
      {selectedTrack && selectedTrack.type === "sampler" && (
        <div className="cl-daw-section">
          <div className="cl-daw-sec-hdr">
            <span className="cl-daw-sec-title">
              {selectedTrack.name} — Chop Timeline ({(selectedTrack.events || []).length} clips
              {selectedClipIds.size > 0 ? ` · ${selectedClipIds.size} selected` : ""})
            </span>
            <div className="cl-strip-group">
              <span className="cl-daw-sec-hint">
                Click empty to add · Drag clip to move · Drag right edge to resize · Shift+Click multi-select
              </span>
              <button
                className={`cl-btn cl-btn-sm ${autotuneOpen ? "active" : ""} ${
                  autotuneFollow ? "follow-on" : ""
                }`}
                onClick={() => setAutotuneOpen((v) => !v)}
                aria-expanded={autotuneOpen}
                title="Scale-snap this chop sequence, or feed it to the live Auto-Tune node as a target melody"
              >
                Auto-Tune MIDI
              </button>
              <button
                className="cl-btn cl-btn-sm"
                onClick={copySelectedClips}
                disabled={selectedClipIds.size === 0}
                title="Copy selected clips (Ctrl+C)"
              >
                Copy
              </button>
              <button
                className="cl-btn cl-btn-sm"
                onClick={pasteClipsAtPlayhead}
                disabled={clipboardClips.length === 0}
                title="Paste copied clips at Playhead (Ctrl+V)"
              >
                Paste
              </button>
              <button
                className="cl-btn cl-btn-sm"
                onClick={duplicateSelectedClips}
                disabled={selectedClipIds.size === 0}
                title="Duplicate selected clips (Ctrl+D)"
              >
                Dup
              </button>
              <button
                className="cl-btn cl-btn-sm"
                onClick={duplicateSelectedClipsToNextBar}
                disabled={selectedClipIds.size === 0}
                title="Duplicate selected clips one bar later (Ctrl+B)"
              >
                Dup → Bar
              </button>
              <button
                className="cl-btn cl-btn-sm"
                onClick={deleteSelectedClips}
                disabled={selectedClipIds.size === 0}
                title="Delete selected clips (Delete)"
              >
                Del
              </button>
              <button
                className="cl-btn cl-btn-sm"
                onClick={() => onUndoSamplerEvent(selectedTrack.id)}
                disabled={(selectedTrack.events || []).length === 0}
              >
                Undo Note
              </button>
              <button
                className="cl-btn cl-btn-sm"
                onClick={() => {
                  setSelectedClipIds(new Set());
                  onClearSamplerEvents(selectedTrack.id);
                }}
                disabled={(selectedTrack.events || []).length === 0}
              >
                Clear
              </button>
            </div>
          </div>

          {autotuneOpen && (
            <AutotuneMidiPanel
              keyRoot={autotuneSettings.key}
              scale={autotuneSettings.scale}
              settings={autotuneSettings}
              onSettingsChange={updateAutotuneSettings}
              selectedPitchClasses={samplerAutotunePitchClasses}
              selectedCount={selectedClipIds.size}
              totalCount={samplerAutotuneEvents.length}
              onApplySelection={() => applySamplerAutotune("selection")}
              onApplyTrack={() => applySamplerAutotune("track")}
              preview={samplerAutotunePreview}
              followEnabled={autotuneFollow}
              onFollowChange={setAutotuneFollow}
              followSource={autotuneFollowSource}
              onFollowSourceChange={setAutotuneFollowSource}
              followNotes={samplerAutotuneFollowNotes}
              currentBeat={readPlayheadBeat(currentBeat)}
              message={autotuneMessage}
              compact
            />
          )}

          {selectedClipIds.size > 0 && selectedClip && (
            <div className="cl-clip-inspector">
              <span className="cl-mini-label">
                {selectedClipIds.size > 1 ? `${selectedClipIds.size} clips` : "CLIP"}
              </span>
              <span className="cl-strip-label">Gain</span>
              <input
                type="range"
                className="cl-mini-slider"
                min={0}
                max={2}
                step={0.05}
                value={selectedClip.gain ?? 1}
                onPointerDown={() => onBeginArrangementEdit()}
                onChange={(e) => patchSelectedClips({ gain: Number(e.target.value) }, false)}
                title={`Clip gain: ${Math.round((selectedClip.gain ?? 1) * 100)}%`}
              />
              <EditableNumber
                className="cl-pr-badge"
                value={selectedClip.gain ?? 1}
                min={0}
                max={2}
                step={0.05}
                scale={100}
                suffix="%"
                ariaLabel="Clip gain percentage"
                onBeginEdit={onBeginArrangementEdit}
                onChange={(v) => patchSelectedClips({ gain: v }, false)}
              />
              <span className="cl-strip-label">Fade In</span>
              <input
                type="number"
                className="cl-num-input"
                min={0}
                max={16}
                step={0.25}
                value={selectedClip.fadeInBeats ?? 0}
                onChange={(e) =>
                  patchSelectedClips({ fadeInBeats: Math.max(0, Number(e.target.value) || 0) })
                }
                title="Fade-in length in beats"
              />
              <span className="cl-strip-label">Fade Out</span>
              <input
                type="number"
                className="cl-num-input"
                min={0}
                max={16}
                step={0.25}
                value={selectedClip.fadeOutBeats ?? 0}
                onChange={(e) =>
                  patchSelectedClips({ fadeOutBeats: Math.max(0, Number(e.target.value) || 0) })
                }
                title="Fade-out length in beats"
              />
              <button
                className="cl-btn cl-btn-xs"
                onClick={() => patchSelectedClips({ gain: 1, fadeInBeats: 0, fadeOutBeats: 0 })}
                title="Reset clip gain and fades"
              >
                Reset
              </button>
              <span className="cl-daw-sec-hint">
                Fades apply live and in the WAV bounce · gain is mirrored in MIDI velocity
              </span>
            </div>
          )}

          <div
            ref={timelineRef}
            className="cl-chop-timeline"
            onClick={(e) => {
              if ((e.target as HTMLElement).closest(".cl-chop-clip")) return;
              if (selectedClipIds.size > 0) {
                setSelectedClipIds(new Set());
                return;
              }
              const rect = e.currentTarget.getBoundingClientRect();
              const rel = Math.max(0, Math.min(0.999, (e.clientX - rect.left) / rect.width));
              const rawBeat = (viewStart + rel / timelineZoom) * totalBeats;
              const snapped = Math.floor(rawBeat / snapStepBeats) * snapStepBeats;
              const fallbackIdx = selectedTrackSlices.length > 0 ? Math.min(selectedSliceIndex, selectedTrackSlices.length - 1) : 0;
              onAddSamplerEvent(selectedTrack.id, snapped, Math.max(0, fallbackIdx));
            }}
          >
            <div className="cl-timeline-inner" style={timelineInnerStyle}>
            {Array.from({ length: bars + 1 }, (_, b) => {
              const beat = b * perBar;
              return (
                <div
                  key={`barline-${b}`}
                  className="cl-tl-gridline bar"
                  style={{ left: `${(beat / totalBeats) * 100}%` }}
                >
                  {b < bars && <span className="cl-tl-barnum">{b + 1}</span>}
                </div>
              );
            })}
            {Array.from({ length: Math.max(1, Math.round(totalBeats)) }, (_, beat) => {
              if (Math.abs(beat % perBar) < 1e-6) return null;
              return (
                <div
                  key={`beatline-${beat}`}
                  className="cl-tl-gridline beat"
                  style={{ left: `${(beat / totalBeats) * 100}%` }}
                />
              );
            })}

            {(selectedTrack.events || []).map((ev) => {
              const slice = selectedTrackSlices[ev.sliceIndex];
              const leftPct = (ev.beatStart / totalBeats) * 100;
              const widthPct = Math.max(1.8, (ev.durationBeats / totalBeats) * 100);
              const row = ev.sliceIndex % 4;
              const isSelected = selectedClipIds.has(ev.id);
              return (
                <div
                  key={ev.id}
                  className={`cl-chop-clip ${isSelected ? "selected" : ""}`}
                  style={{
                    left: `${leftPct}%`,
                    width: `${Math.min(100 - leftPct, widthPct)}%`,
                    top: `${18 + row * 22}px`,
                    borderLeftColor: slice?.color || selectedTrack.color,
                  }}
                  title="Drag to move · Drag right edge to resize · Shift+Click to multi-select · Double-click to delete"
                  onMouseDown={(e) => startClipDrag(e, ev, "move")}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (clipDragHappenedRef.current) return;
                    if (e.shiftKey) {
                      setSelectedClipIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(ev.id)) next.delete(ev.id);
                        else next.add(ev.id);
                        return next;
                      });
                    } else {
                      setSelectedClipIds(new Set([ev.id]));
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onRemoveSamplerEvent(selectedTrack.id, ev.id);
                  }}
                >
                  <span className="cl-clip-key">{slice?.keyBinding?.toUpperCase() || ev.sliceIndex + 1}</span>
                  <span className="cl-clip-label">
                    {slice?.name || `Chop ${ev.sliceIndex + 1}`}
                    {ev.chromaticOffset !== 0 ? ` (${ev.chromaticOffset > 0 ? `+${ev.chromaticOffset}` : ev.chromaticOffset})` : ""}
                  </span>
                  {(ev.fadeInBeats ?? 0) > 0 && (
                    <div
                      className="cl-clip-fade in"
                      style={{
                        width: `${Math.min(
                          46,
                          ((ev.fadeInBeats ?? 0) / Math.max(0.25, ev.durationBeats)) * 100
                        )}%`,
                      }}
                    />
                  )}
                  {(ev.fadeOutBeats ?? 0) > 0 && (
                    <div
                      className="cl-clip-fade out"
                      style={{
                        width: `${Math.min(
                          46,
                          ((ev.fadeOutBeats ?? 0) / Math.max(0.25, ev.durationBeats)) * 100
                        )}%`,
                      }}
                    />
                  )}
                  {ev.gain !== undefined && Math.abs(ev.gain - 1) > 0.001 && (
                    <span className="cl-clip-gain">{Math.round(ev.gain * 100)}%</span>
                  )}
                  <div
                    className="cl-clip-resize"
                    title="Drag to stretch or trim clip length"
                    onMouseDown={(e) => startClipDrag(e, ev, "resize")}
                    onClick={(e) => e.stopPropagation()}
                  />
                </div>
              );
            })}

            <PlayheadCursor className="cl-tl-playhead" totalBeats={totalBeats} beat={currentBeat} />
            <div
              className="cl-lane-playhead-hit"
              style={{ left: `${Math.max(0, Math.min(100, (readPlayheadBeat(currentBeat) / totalBeats) * 100))}%` }}
              title="Drag the playhead"
              onMouseDown={beginChartPlayheadDrag}
            />
            </div>
          </div>

          {selectedSampleClip && (
            <SampleClipInspector
              track={selectedTrack}
              clip={selectedSampleClip}
              assets={assets}
              bpm={bpm}
              playbackSpeed={playbackSpeed}
              totalBeats={totalBeats}
              onChange={(patch) =>
                onUpdateSampleClip(selectedTrack.id, selectedSampleClip.id, patch)
              }
              onDelete={() => {
                onRemoveSampleClip(selectedTrack.id, selectedSampleClip.id);
                setSelectedSampleClipId(null);
              }}
              onAssignTrackAsset={(assetId) => onAssignTrackAsset(selectedTrack.id, assetId)}
            />
          )}
          {!selectedSampleClip && (selectedTrack.clips?.length || 0) > 0 && (
            <div className="cl-daw-sec-hint" style={{ marginTop: 6 }}>
              {selectedTrack.clips?.length} sample clip
              {(selectedTrack.clips?.length || 0) === 1 ? "" : "s"} on this track · click a clip to
              edit gain, fades, trim, transpose, loop/reverse.
            </div>
          )}
        </div>
      )}

      {/* Selected Track Detail Editor: DRUMS */}
      {selectedTrack && selectedTrack.type === "drums" && (
        <div className="cl-daw-section">
          <div className="cl-daw-sec-hdr">
            <span className="cl-daw-sec-title">{selectedTrack.name} — 6-Lane Studio Drum Sequencer</span>
            <div className="cl-strip-group">
              <span className="cl-strip-label">Kit</span>
              <select
                className="cl-select"
                value={drumKit}
                aria-label="Drum kit"
                onChange={(e) => onLoadDrumKit(e.target.value)}
                title="Switch studio WAV drum kit or imported user kit"
              >
                <option value="trap-808">TR-808 Trap (WAV)</option>
                <option value="graduation-stadium">Graduation Stadium (WAV)</option>
                <option value="boombap-mpc">Boom-Bap MPC (WAV)</option>
                <option value="synth">Built-in Synth Drums</option>
                {customKits.map((k) => (
                  <option key={k} value={k}>
                    {k} (Imported)
                  </option>
                ))}
              </select>
              <label
                className="cl-btn cl-btn-sm cl-btn-primary"
                style={{ cursor: "pointer" }}
                title="Import multiple WAV/MP3/OGG drum samples at once — auto-maps Kick, 808, Snare, Hats, Perc"
              >
                Import Kit Samples
                <input
                  type="file"
                  accept="audio/*"
                  multiple
                  style={{ display: "none" }}
                  onChange={(e) => {
                    if (e.target.files && e.target.files.length > 0) {
                      onImportDrumKitFiles(e.target.files);
                    }
                    e.target.value = "";
                  }}
                />
              </label>
              <button className="cl-btn cl-btn-sm" onClick={() => onLoadDrumPreset(selectedTrack.id, "graduation")}>Graduation</button>
              <button className="cl-btn cl-btn-sm" onClick={() => onLoadDrumPreset(selectedTrack.id, "dontoliver")}>Don Toliver</button>
              <button className="cl-btn cl-btn-sm" onClick={() => onLoadDrumPreset(selectedTrack.id, "boombap")}>Boom-Bap</button>
              <button className="cl-btn cl-btn-sm" onClick={() => onLoadDrumPreset(selectedTrack.id, "empty")}>Clear</button>
              <span className="cl-strip-label" style={{ marginLeft: 4 }}>Bar</span>
              <button
                className="cl-btn cl-btn-xs"
                onClick={() => setDrumEditBar((b) => Math.max(0, b - 1))}
                disabled={safeDrumBar <= 0}
                title="Edit previous pattern bar"
              >
                ‹
              </button>
              <span className="cl-pr-badge">
                {safeDrumBar + 1}/{drumPatternBars}
              </span>
              <button
                className="cl-btn cl-btn-xs"
                onClick={() =>
                  setDrumEditBar((b) => Math.min(drumPatternBars - 1, b + 1))
                }
                disabled={safeDrumBar >= drumPatternBars - 1}
                title="Edit next pattern bar"
              >
                ›
              </button>
            </div>
          </div>

          <div className="cl-drum-matrix" ref={drumMatrixRef}>
            {DRUM_LANES.map((lane) => {
              const muted = (selectedTrack.mutedDrums || []).includes(lane.id);
              const steps = selectedTrack.drumGrid?.[lane.id] || [];
              const loadedFile = drumSampleNames[lane.id];
              return (
                <div key={lane.id} className={`cl-drum-row ${muted ? "muted" : ""}`}>
                  <div className="cl-drum-label">
                    <label
                      style={{ cursor: "pointer", display: "flex", alignItems: "center", gap: 4, overflow: "hidden" }}
                      title={
                        loadedFile
                          ? `Loaded: ${loadedFile} — Click to replace with any custom WAV/MP3`
                          : `Click to load any custom WAV/MP3 one-shot for ${lane.label}`
                      }
                    >
                      <span>{lane.label}</span>
                      <input
                        type="file"
                        accept="audio/*"
                        style={{ display: "none" }}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) onLoadCustomDrumSample(lane.id, f);
                          e.target.value = "";
                        }}
                      />
                    </label>
                    <button
                      className={`cl-mute-btn ${muted ? "active" : ""}`}
                      onClick={() => onToggleDrumMute(selectedTrack.id, lane.id)}
                      aria-pressed={muted}
                      aria-label={`Mute ${lane.label} lane`}
                    >
                      M
                    </button>
                  </div>
                  <div className="cl-step-cells">
                    {Array.from({ length: barSteps }, (_, stepIdx) => {
                      const actualStep = drumStepOffset + stepIdx;
                      const on = Boolean(steps[actualStep]);
                      const beatUnit = Math.max(
                        1,
                        Math.round(16 / Math.max(1, timeSignature.denominator || 4))
                      );
                      const isBeatHead = stepIdx % beatUnit === 0;
                      return (
                        <button
                          key={stepIdx}
                          data-step={stepIdx}
                          className={`cl-step-cell ${on ? "on" : ""} ${isBeatHead ? "head" : ""}`}
                          aria-label={`${lane.label} step ${stepIdx + 1}${on ? ", active" : ""}`}
                          aria-pressed={on}
                          onClick={() =>
                            onToggleDrumStep(selectedTrack.id, lane.id, actualStep)
                          }
                        />
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="cl-drum-dyn" role="region" aria-label="Drum step dynamics">
            <div className="cl-drum-dyn-head">
              <span className="cl-drum-dyn-title">Step Dynamics</span>
              <select
                className="cl-select cl-select-xs"
                value={dynLane}
                aria-label="Dynamics lane"
                onChange={(e) => setDynLane(e.target.value as DrumLaneId)}
              >
                {DRUM_LANES.map((lane) => (
                  <option key={lane.id} value={lane.id}>
                    {lane.label}
                  </option>
                ))}
              </select>
              <select
                className="cl-select cl-select-xs"
                value={dynField}
                aria-label="Dynamics field"
                onChange={(e) =>
                  setDynField(e.target.value as "velocity" | "probability" | "offsetSteps")
                }
              >
                <option value="velocity">Velocity</option>
                <option value="probability">Probability</option>
                <option value="offsetSteps">Micro-timing</option>
              </select>
              <span className="cl-drum-dyn-hint">
                {dynField === "offsetSteps"
                  ? "drag above centre to push late, below to pull early"
                  : "drag a step to paint the lane"}
              </span>
              <select
                className="cl-select cl-select-xs"
                value={drumGrooveId}
                aria-label="Drum groove"
                onChange={(e) => setDrumGrooveId(e.target.value)}
              >
                {GROOVE_PRESETS.map((groove) => (
                  <option key={groove.id} value={groove.id}>
                    {groove.name}
                  </option>
                ))}
              </select>
              <label className="cl-drum-dyn-hint">
                {Math.round(drumGrooveStrength * 100)}%
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={drumGrooveStrength}
                  aria-label="Drum groove strength"
                  onChange={(e) => setDrumGrooveStrength(Number(e.target.value))}
                />
              </label>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() => onApplyGrooveToTrack(selectedTrack.id, drumGrooveId, drumGrooveStrength)}
                title="Apply the groove's timing/velocity to this drum grid"
              >
                Apply Groove
              </button>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() => onExtractGrooveFromTrack(selectedTrack.id)}
                title="Extract this grid's timing/velocity as a reusable groove"
              >
                Extract
              </button>
            </div>
            <div
              className="cl-drum-dyn-lane"
              ref={dynPaintRef}
              onPointerDown={beginDynamicsPaint}
              title="Drag to edit the selected field for each step in this bar"
            >
              {Array.from({ length: barSteps }, (_, slot) => {
                const actualStep = drumStepOffset + slot;
                const laneSteps = selectedTrack.drumGrid?.[dynLane] || [];
                const on = Boolean(laneSteps[actualStep % Math.max(1, laneSteps.length)]);
                const dyn = selectedTrack.drumDynamics?.[dynLane];
                const dynVelocity = dyn?.velocity;
                const dynProbability = dyn?.probability;
                const dynOffsets = dyn?.offsetSteps;
                const value =
                  dynField === "velocity"
                    ? dynVelocity && dynVelocity.length > 0
                      ? dynVelocity[actualStep % dynVelocity.length]
                      : 0.9
                    : dynField === "probability"
                      ? dynProbability && dynProbability.length > 0
                        ? dynProbability[actualStep % dynProbability.length]
                        : 1
                      : dynOffsets && dynOffsets.length > 0
                        ? dynOffsets[actualStep % dynOffsets.length]
                        : 0;
                const height =
                  dynField === "offsetSteps"
                    ? Math.abs(value) * 50
                    : Math.max(2, value * 100);
                return (
                  <div
                    key={slot}
                    className={`cl-drum-dyn-slot ${on ? "on" : ""} ${actualStep % 4 === 0 ? "head" : ""}`}
                    data-step={slot}
                  >
                    {dynField === "offsetSteps" && <span className="cl-drum-dyn-centre" />}
                    <span
                      className={`cl-drum-dyn-bar ${value < 0 ? "negative" : ""}`}
                      style={
                        dynField === "offsetSteps"
                          ? {
                              height: `${height}%`,
                              bottom: value >= 0 ? "50%" : undefined,
                              top: value < 0 ? "50%" : undefined,
                            }
                          : { height: `${height}%` }
                      }
                    />
                    <span className="cl-drum-dyn-value">
                      {dynField === "offsetSteps"
                        ? value.toFixed(2)
                        : Math.round(Number(value) * 100)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Selected Track Detail Editor: NOVASYNTH STUDIO */}
      {selectedTrack && selectedTrack.type === "synth" && (
        <div className="cl-daw-section">
          <LiveInstrumentTrackPanel
            track={selectedTrack}
            bars={bars}
            stepsPerBar={barSteps}
            perBar={perBar}
            currentBeat={currentBeat}
            currentStep16={currentStep16}
            isPlaying={isPlaying}
            onUpdateTrack={stableSynthUpdate}
            onBeginEdit={onBeginArrangementEdit}
            ghostSteps={ghostSteps}
            onSeekBeat={onSeekBeat}
            chordTrack={chordTrack}
            grooves={grooveTemplates}
            onSaveGroove={onSaveGroove}
          />
        </div>
      )}
    </div>
  );
};
