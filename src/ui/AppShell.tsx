import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { analyzeAudioBuffer, analyzeSlicesAcoustic } from "../audio/AudioAnalyzer";
import { AGENT_CAPABILITIES, capabilitySnapshot } from "../agent/capabilities";
import { validateProjectState } from "../agent/validation";
import { audioEngine } from "../audio/AudioEngine";
import { MAX_BARS } from "../audio/timing";
import {
  bounceArrangementToWav,
  createDefaultDawTracks,
  createLiveTrackBus,
  createNewDawTrack,
  DawTransport,
  disposeLiveTrackBus,
  LiveTrackBus,
  quantizeBeat,
  type LiveMidiNoteHandle,
} from "../audio/DawTransport";
import {
  clearDrumSampleBank,
  DRUM_LANES,
  getDrumPresetGrid,
  importCustomDrumKitFiles,
  loadCustomDrumSample,
  loadDrumKitFromHub,
  setDrumLaneSample,
  triggerDrumVoice,
} from "../audio/DrumSynth";
import { createDefaultParams, FX_PRESETS, NODE_DEFINITIONS } from "../audio/NodeDefinitions";
import { getDefaultSynthPatch } from "../audio/ProSynthEngine";
import { applySlicePatch } from "../audio/sliceEdits";
import { applyCorrectedAssetToTrack, autotuneAssetLabel } from "../autotune/apply";
import type { PsolaRegion } from "../autotune/psola";
import { renderStudioAutotunedBuffer, StudioAutotuneBufferResult } from "../autotune/studio";
import {
  AUTOTUNE_DEFAULT_PARAMS,
  AutotuneParams,
  sanitizeAutotuneParams,
} from "../autotune/types";
import { AutotuneStudioPanel } from "./AutotuneStudioPanel";
import {
  adaptRenderAheadWindow,
  coalesceMissingRenderRanges,
  planRenderSections,
  renderCache,
  selectAdaptiveRenderSection,
  type RenderCacheEntry,
  type RenderRange,
} from "../audio/RenderCache";
import {
  clearPersistedRenderCache,
  deletePersistedRenderCacheEntry,
  fetchPersistedRenderCacheEntry,
  listPersistedRenderCacheEntries,
  persistRenderCacheEntry,
  type PersistedRenderCacheMeta,
} from "../audio/renderCachePersistence";
import {
  performanceRenderFingerprint,
  performanceSectionFingerprint,
  staleTrackFreezeIds,
  trackFreezeFingerprint,
  type RenderFingerprintState,
} from "../audio/renderFingerprints";
import {
  CHROMATIC_KEY_MAP,
  createSlice,
  generateDemoSampleBuffer,
  getKeysForLayout,
  reassignKeyBindings,
  SLICE_COLORS,
  sliceByBpm,
  sliceByTransients,
  sliceEqual,
} from "../audio/SlicerEngine";
import {
  captureMixSnapshot,
  createDefaultMixState,
  defaultChannelStrip,
  describeMix,
  ensureMixState,
  LoudnessReport,
  mergeMixSnapshots,
  normalizeChannelStrip,
  normalizeMasterStrip,
  normalizeMixReturn,
  mixerEngine,
  renderArrangementAudio,
  renderBusStem,
  renderGroupStem,
  renderMasterMix,
  renderTrackFreezeAudio,
  renderTrackStem,
  resolveEffectiveFxBusId,
} from "../audio/MixerEngine";
import {
  computeRoutingPlan,
  createMixGroup,
  createMixVca,
  newLaneRoutingConnectionId,
  newRoutingConnectionId,
  normalizeMixRouting,
  routingTopologySignature,
} from "../audio/routing";
import { analyzeStereoBuffer } from "../audio/dynamics/metering";
import { isDynamicsNodeType } from "../audio/NodeGraphEngine";
import { blobToBytes, createZip } from "../audio/ZipWriter";
import {
  isParallelRenderSupported,
  isRenderCancelledError,
  RenderCancelledError,
  renderSectionsStreaming,
  resolveRenderConcurrency,
} from "../audio/ParallelRender";
import { encodeWav, renderSliceToWav, triggerDownload } from "../audio/WavExporter";
import { analysisToMidi } from "../analysis/toMidi";
import { analyzeSample } from "../analysis/analyze";
import { describeAnalysis, type SampleAnalysis } from "../analysis/types";
import { exportAudio, type ExportAudioOptions, type ExportReport } from "../audio/export/exportAudio";
import { MP3_BLOCKER, probeCapabilities, type CapabilityReport } from "../audio/export/codecs";
import { AgentBridgeClient } from "../bridge/agentBridge";
import { libraryClient } from "../library/libraryClient";
import { SampleBrowser } from "../library/SampleBrowser";
import type { SampleAsset } from "../library/types";
import type { LoopEntry } from "../library/loopLibrary";
import { getLoopBlob, listLoops, allLoopTags } from "../library/loopLibrary";
import type { ProjectAsset, ProjectAssetKind } from "../samples/assetContract";
import { makeAssetId, projectAssets, referencedAssetIds } from "../samples/assetRegistry";
import {
  beatsForAsset,
  resolveClipPlay,
  snapBeat,
} from "../samples/clipScheduler";
import {
  LEGACY_ASSET_ID,
  makeSampleClip,
  SampleClip,
  secondsPerBeat,
} from "../samples/clipModel";
import type { SampleDropPayload } from "../samples/clipDrag";
import { migrateProjectSession } from "../samples/migration";
import {
  captureSceneAtBeat,
  clampLauncherQuantum,
  createPattern,
  createScene,
  duplicatePattern,
  findPattern,
  makePatternClip,
  normalizePatternClips,
  patternLengthBeats,
  removePattern,
  renamePattern,
  sanitizeAutomationLanes,
  sanitizeScenes,
  sanitizeTrackPatternClips,
  sanitizeTrackPatterns,
  updatePatternClip,
} from "../patterns/model";
import { migratePatternSession } from "../patterns/migration";
import {
  EMPTY_LAUNCHER_STATE,
  LauncherRuntimeSnapshot,
  SceneLauncherRuntime,
} from "../patterns/launcher";
import { PatternsWorkspace } from "./patterns/PatternsWorkspace";
import { audioBufferToWavBase64, decodeWavBase64 } from "../samples/audioTransfer";
import { createToneBuffer } from "../samples/testTone";
import { runMultiSampleLiveTest, runMultiSampleSelfTest } from "../samples/selfTest";
import {
  BRIDGE_URL,
  checkCaptureBridge,
  controlSpotifyPlayback,
  getCurrentSpotifyTrack,
  getSpotifyProgressSec,
  getSpotifyTrackSections,
  isSpicetifyAvailable,
  isolateStemsViaBridge,
  playSpotifyUri,
  saveWavViaBridge,
  searchSpotifyTracks,
  seekSpotify,
  startBridgeCapture,
  stopBridgeCapture,
} from "../bridge/spotifyBridge";
import {
  AUTOSAVE_SESSION_ID,
  deleteSessionRecord,
  FullDawSession,
  groupSavedSessions,
  listSavedSessions,
  loadProject,
  migrateSessionVersionMetadata,
  loadSessionMirror,
  loadSessionRecord,
  planSessionVersion,
  SavedSessionMeta,
  SESSION_SCHEMA_VERSION,
  sessionVersionGroup,
  saveProject,
  saveSessionRecord,
  saveSessionMirror,
} from "../store/persistence";
import {
  AutomationClip,
  AutomationMode,
  ChannelStrip,
  ChordEvent,
  ChordTrackState,
  DawTrack,
  DawTrackType,
  DrumLaneId,
  DrumPattern,
  DrumStepDynamics,
  FxBus,
  FxGraphState,
  FxNodeData,
  GrooveTemplate,
  KeyboardLayout,
  LoopRegion,
  MacroKnob,
  Marker,
  ModRoute,
  ParameterLink,

  MasterStrip,
  MixExportOptions,
  MixReturn,
  MixRouting,
  MixState,
  MixVca,
  ModController,
  ModControllerParam,
  ModControllerWave,
  NodeType,
  PlayMode,
  ProjectMarker,
  QuantizeGrid,
  SamplerMapping,
  SequencerEvent,
  Slice,
  SynthPatch,
  SynthVoiceType,
  TempoMap,
  TimeSignature,
  TrackMetadata,
  TrackFolder,
  TakeLane,
  Take,
  Crossfade,
  AutomationLane,
  RenderQuality,
  LauncherScene,
  LauncherState,
  LauncherActiveSlot,
  PatternClip,
  TrackPattern,
  FollowActionConfig,
} from "../types";
import { announce, looksLikeError } from "./a11y";
import { buildCommands, CommandDef } from "./commands";
import { isPlayableKeyboardKey, isPlayableSurfaceTarget } from "./playableKeyboard";
import { CommandPalette } from "./CommandPalette";
import { DawSequencer } from "./DawSequencer";
import { playheadStore, readPlayheadBeat } from "./playheadStore";
import {
  beatsPerBar,
  normalizeTimeSignature,
  stepInBar,
  stepsPerBar,
  totalBeats as meterTotalBeats,
} from "../arrangement/meter";
import {
  isConstantTempoMap,
  normalizeTempoMap,
  secondsAtBeat,
  tempoAtBeat,
  tempoMapDurationSeconds,
  tempoMapRange,
  tempoMapSignature,
} from "../arrangement/tempoMap";
import {
  defaultParamValue,
  isAutomationParam,
  makeAutomationClip,
  makeAutomationPoint,
  makeMacroKnob,
  makeModRoute,
  makeParameterLink,
  setAutomationLane,
} from "../automation/automation";
import { AutomationRecorder } from "../automation/recording";
import {
  isAutomationMode,
  sanitizeAutomationClips,
  sanitizeAutomationMode,
  sanitizeMacros,
  sanitizeModRoutes,
  sanitizeParameterLinks,
} from "../automation/schema";
import {
  chordEventSymbol,
  chordEventsToSteps,
  chordTrackDefaults,
  dedupeSteps,
  detectChordsFromSteps,
  generateProgression,
  padChords,
  PROGRESSION_PRESETS,
  sanitizeChordTrack,
} from "../composition/chords";
import type { ChordRhythm } from "../composition/chords";
import {
  applyGroove,
  applyGrooveToDrums,
  applyNoteSwing,
  extractGroove,
  findGroovePreset,
  GROOVE_PRESETS,
  humanizeSteps,
  quantizeSteps,
  setNoteFlam,
  setNoteProbability,
  setNoteRatchet,
} from "../composition/groove";
import {
  arpeggiate,
  fitStepsToScale,
  repeatSteps,
  setStepVelocity,
  strumSteps,
} from "../composition/transform";
import { parseChordSymbol } from "../composition/theory";
import { triggerProSynthVoice } from "../audio/ProSynthEngine";
import { parseSmf, writeSmf } from "../midi/smf";
import { buildArrangementSmf, planMidiImport } from "../midi/arrangementMidi";
import { base64ToBytes, bytesToBase64, saveMidiViaBridge } from "../midi/midiBridge";
import MidiPanel from "./MidiPanel";
import {
  MidiRouter,
  midiMappingStore,
  startWebMidiInput,
  type MidiClockState,
  type MidiExpression,
  type MidiInputDevice,
  type MidiInputHandle,
  type MidiPlayedNote,
  type MidiPlayedNoteOff,
  type MidiRouterSink,
} from "../midi";
import { snapAutotuneMidiNote } from "../autotune/midi";
import { defaultTrackInstrument } from "../instruments/resolve";
import { instrumentForMidiProgram } from "../instruments/midi";
import { prepareInstrumentTracks } from "../instruments/engine";
import { saveFileViaBridge } from "../midi/midiBridge";
import {
  CONTROLLER_PRESETS,
  ControllerSettings,
  DEFAULT_CONTROLLER_SETTINGS,
  ParsedMidiEvent,
  bindingsForPreset,
  getControllerPreset,
  learnBinding,
  loadControllerSettings,
  matchControllerPreset,
  parseMidiMessage as parseControllerMidiMessage,
  isWebMidiSupported,
  resolveMidiEvent,
  saveControllerSettings,
} from "../midi/controllerPresets";
import {
  Score,
  buildScoreFromArrangement,
  keySignatureFromString,
  scoreToSmf,
} from "../notation/scoreModel";
import { applyScoreToTracks, summarizeScore } from "../notation/scoreEdit";
import { musicXmlStats, scoreToMusicXml } from "../notation/musicxml";
import { scoreToSvg } from "../notation/scoreSvg";
import { printScoreSvg } from "../notation/printScore";
import {
  VideoClip,
  VideoSessionState,
  createVideoClip,
  deleteVideoBlob,
  sanitizeVideoSession,
  saveVideoBlob,
  videoDurationLabel,
} from "../video/videoModel";
import {
  buildVideoSyncPlan,
  buildVideoExportPackage,
} from "../video/videoExport";
import { detectVideoPlayback, probeVideoFile, snapFrameRate } from "../video/videoSync";
import {
  CHANNEL_LAYOUTS,
  AMBISONIC_NOTE,
  encodeMultichannelWav,
  getChannelLayout,
  upmixStereoToLayout,
} from "../audio/multichannelWav";
import { featureUnavailable } from "../agent/errors";
import { ARRANGEMENT_TEMPLATES, findTemplate } from "../arrangement/templates";
import {
  applyCompRange,
  clearComp,
  makeCrossfadeId,
  makeFolderId,
  makeTakeId,
  makeTakeLaneId,
  removeTakeFromLane,
  sanitizeTrackFolders,
  setActiveTake,
  upsertTake,
} from "../arrangement/takes";
import {
  rippleDeleteAcrossTracks,
  rippleDeleteTrackRange,
  rippleInsertAcrossTracks,
} from "../arrangement/ripple";
import { TakeRecorder, takeRecordingSupported } from "../samples/takeRecorder";
import {
  clampBars,
  clampPlaybackSpeed,
  clampProjectBpm,
  sanitizeLoadedArrangement,
  sanitizeSynthStep,
} from "../arrangement/sanitize";
import { EmptyState, LoadingOverlay } from "./EmptyState";
import { HelpPanel } from "./HelpPanel";
import { ScoreEditor } from "./ScoreEditor";
import { VideoPanel } from "./VideoPanel";
import { MultichannelPanel, MultichannelExportInfo } from "./MultichannelPanel";
import { LoopLibraryPanel } from "./LoopLibraryPanel";
import { ControllerPanel } from "./ControllerPanel";
import { ProWorkspace, ProTab } from "./ProWorkspace";
import {
  IconChevron,
  IconCommand,
  IconDownload,
  IconGrid,
  IconLibrary,
  IconHelp,
  IconLock,
  IconMixer,
  IconNodes,
  IconPlay,
  IconRadio,
  IconRecord,
  IconRefresh,
  IconSequencer,
  IconSplit,
  IconStop,
  IconUndo,
  IconRedo,
  IconUnlock,
  IconUpload,
  IconWave,
  IconScore,
  IconVideo,
} from "./Icons";
import { EditableNumber } from "./EditableNumber";
import { Mixer, MixerExportOptions } from "./Mixer";
import { AnalysisPanel } from "./AnalysisPanel";
import { ExportDialog } from "./ExportDialog";
import { resetPanelLayout, ResizeHandle } from "./layout";
import { NodeEditor } from "./NodeEditor";
import { effectiveNodeParamsAtBeat } from "../audio/creative/fxAutomation";
import { OnboardingTour } from "./OnboardingTour";
import { isOverlayOpen } from "./overlayLock";
import { PadKeyboard } from "./PadKeyboard";
import { ShortcutSheet } from "./ShortcutSheet";
import { SliceInspector } from "./SliceInspector";
import { SamplerMappingEditor } from "./SamplerMappingEditor";
import { SamplerToolsPanel } from "./SamplerToolsPanel";
import { TEMPLATES, getTemplate, TemplateId } from "./templates";
import { ReadyMap } from "./ReadyMap";
import {
  releasePadPerformance,
  resetPadRoundRobin,
  triggerPadPerformance,
  type PadPerformanceResult,
} from "../sampler/padPerformance";
import {
  DEFAULT_GRANULAR_SETTINGS,
  createEmptyMapping,
  createMappingFromSlices,
  createSamplerZone,
  sanitizeSamplerMapping,
} from "../sampler/mappingModel";
import { exportMappingJson, exportMappingSfz, importMapping } from "../sampler/mappingIO";
import { resolveZonePlay } from "../sampler/zonePlayback";
import { createAudioBufferFromChannels } from "../sampler/sampleEdits";
import { RenderStatusBar } from "./RenderStatusBar";
import { SessionMenu } from "./SessionMenu";
import type { RenderChunkUi, RenderStatusUi, TrackFreezeUi } from "./renderUiTypes";
import { selectContextualTip, TipBar } from "./Tips";
import { ToastAction, ToastCenter, useToasts } from "./ToastCenter";
import { Tip } from "./Tooltip";
import {
  ACCENTS,
  dismissTip,
  getPreferences,
  pushRecentCommand,
  setCollapsed,
  updatePreferences,
  useUiPreferences,
} from "./uiPreferences";
import { WaveformCanvas } from "./WaveformCanvas";

type WorkspaceTab =
  | "sampler"
  | "library"
  | "analyze"
  | "sequencer"
  | "patterns"
  | "score"
  | "pro"
  | "fusion"
  | "split"
  | "mixer";

/** Fresh default FX return buses (also used when applying a template). */
function createDefaultFxBuses(): FxBus[] {
  return [
    {
      id: "fx-1",
      name: "Main FX Bus",
      color: "#38bdf8",
      volume: 1.0,
      muted: false,
      graph: JSON.parse(JSON.stringify(FX_PRESETS[0].graph)),
    },
    {
      id: "fx-2",
      name: "Drum / Synth Glue",
      color: "#a78bfa",
      volume: 0.9,
      muted: false,
      graph: JSON.parse(
        JSON.stringify((FX_PRESETS.find((p) => p.id === "sp404_crate") || FX_PRESETS[0]).graph)
      ),
    },
  ];
}

interface ActiveSessionInfo {
  id: string;
  name: string;
  version: number;
  savedAt: number;
}

const ACTIVE_SESSION_KEY = "dawgify_active_session_v1";

function readStoredActiveSession(): { session: ActiveSessionInfo | null; dirty: boolean } {
  try {
    if (typeof localStorage === "undefined") return { session: null, dirty: false };
    const raw = localStorage.getItem(ACTIVE_SESSION_KEY);
    if (!raw) return { session: null, dirty: false };
    const parsed = JSON.parse(raw);
    const id = typeof parsed?.id === "string" ? parsed.id : "";
    const name = typeof parsed?.name === "string" ? parsed.name : "";
    if (!id || !name) return { session: null, dirty: false };
    return {
      session: {
        id,
        name,
        version:
          typeof parsed.version === "number" && Number.isFinite(parsed.version)
            ? Math.max(1, Math.round(parsed.version))
            : 1,
        savedAt:
          typeof parsed.savedAt === "number" && Number.isFinite(parsed.savedAt)
            ? parsed.savedAt
            : 0,
      },
      dirty: Boolean(parsed.dirty),
    };
  } catch {
    return { session: null, dirty: false };
  }
}

function persistActiveSession(session: ActiveSessionInfo | null, dirty: boolean): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (!session) {
      localStorage.removeItem(ACTIVE_SESSION_KEY);
      return;
    }
    localStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify({ ...session, dirty }));
  } catch {}
}

export const AppShell: React.FC = () => {
  const [track, setTrack] = useState<TrackMetadata>({
    uri: "dawgify:demo",
    name: "Demo — Lush Fm9 Vocal Soul Loop",
    artist: "DAWgify Studio",
    bpm: 94,
    key: "F Minor",
    durationSec: 0,
    beats: [],
    bars: [],
  });
  const [buffer, setBuffer] = useState<AudioBuffer | null>(null);
  const [loadedAssetId, setLoadedAssetId] = useState<string | null>(null);
  const [sampleAnalysis, setSampleAnalysis] = useState<SampleAnalysis | null>(null);
  const [analysisBusy, setAnalysisBusy] = useState(false);
  const [analysisProgress, setAnalysisProgress] = useState<{ done: number; total: number } | null>(null);
  const [libraryVersion, setLibraryVersion] = useState(0);
  const [exportOpen, setExportOpen] = useState(false);
  const [capabilityReport, setCapabilityReport] = useState<CapabilityReport | null>(null);
  const [slices, setSlices] = useState<Slice[]>([]);
  const [selectedSliceId, setSelectedSliceId] = useState<string | null>(null);
  const [activeSliceIds, setActiveSliceIds] = useState<Set<string>>(new Set());
  const [activeChromatic, setActiveChromatic] = useState<Set<number>>(new Set());
  const [autotuneParams, setAutotuneParams] = useState<AutotuneParams>(() => ({
    ...AUTOTUNE_DEFAULT_PARAMS,
  }));

  const [fxGraph, setFxGraph] = useState<FxGraphState>(() =>
    JSON.parse(JSON.stringify(FX_PRESETS[0].graph))
  );
  const [mappingOpen, setMappingOpen] = useState(true);
  const padVoicesRef = useRef<Map<number, PadPerformanceResult>>(new Map());
  const zoneVoicesRef = useRef<Map<string, string | null>>(new Map());
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(() => {
    const q = new URLSearchParams(window.location.search).get("tab");
    if (
      q === "sequencer" ||
      q === "fusion" ||
      q === "sampler" ||
      q === "split" ||
      q === "library" ||
      q === "mixer" ||
      q === "score" ||
      q === "pro" ||
      q === "analyze"
    ) {
      return q;
    }
    return "sampler";
  });
  const [playMode, setPlayMode] = useState<PlayMode>("slice");
  const [layout, setLayout] = useState<KeyboardLayout>("qwerty32");
  const [octaveShift, setOctaveShift] = useState(0);
  const [sensitivity, setSensitivity] = useState(0.55);
  const [drumPattern, setDrumPattern] = useState<DrumPattern>("off");
  const [drumVol, setDrumVol] = useState(0.55);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isRecordingJam, setIsRecordingJam] = useState(false);
  const [isCapturingSpotify, setIsCapturingSpotify] = useState(false);
  const [bridgeOnline, setBridgeOnline] = useState(false);
  const [agentConnected, setAgentConnected] = useState(false);
  const [lockSpotifyKeys, setLockSpotifyKeys] = useState(true);
  const [cuePoints, setCuePoints] = useState<number[]>([]);
  const [statusMsg, setStatusMsg] = useState<string>("Ready — press keyboard keys to play slices");

  // Discoverability, accessibility and shell chrome (UX workstream)
  const prefs = useUiPreferences();
  const { toasts, push: pushToast, dismiss: dismissToast } = useToasts();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const controlsCollapsed = prefs.collapsed["controls"] ?? false;
  const samplePanelCollapsed = prefs.collapsed["sample.panel"] ?? false;
  const cachePanelOpen = prefs.collapsed["sequencer.cachePanel"] === false;
  const [autoSampleHidden, setAutoSampleHidden] = useState(
    () =>
      activeTab === "sequencer" ||
      activeTab === "mixer" ||
      activeTab === "fusion" ||
      activeTab === "score" ||
      activeTab === "pro" ||
      activeTab === "analyze" ||
      activeTab === "library" ||
      activeTab === "patterns"
  );
  const prevWorkspaceTabRef = useRef<WorkspaceTab>(activeTab);
  const samplePanelHidden = samplePanelCollapsed || autoSampleHidden;

  // Real-time Live FX on unrecorded Spotify playback
  const [isLiveFx, setIsLiveFx] = useState(false);
  const [liveFxGain, setLiveFxGain] = useState(0.85);
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0);

  // Unlimited Multi-Track DAW Sequencer state
  const [dawBars, setDawBars] = useState(4);
  // Project tempo is independent of the sampled Spotify track's source BPM.
  // Spotify metadata sync must never overwrite the DAW tempo.
  const [projectBpm, setProjectBpm] = useState<number>(94);
  /**
   * Variable-BPM map. `null` means a fixed tempo at `projectBpm` (the historic
   * behaviour). Only maps that actually vary are stored so constant projects
   * keep their exact legacy timing, fingerprints and sessions.
   */
  const [tempoMap, setTempoMapStateRaw] = useState<TempoMap | null>(null);
  const [quantize, setQuantize] = useState<QuantizeGrid>("1/16");
  const [isDawPlaying, setIsDawPlaying] = useState(false);
  const [isRecordingPattern, setIsRecordingPattern] = useState(false);
  const [dawTracks, setDawTracks] = useState<DawTrack[]>(() => createDefaultDawTracks());
  const [trackFolders, setTrackFolders] = useState<TrackFolder[]>([]);
  const [rippleEnabled, setRippleEnabled] = useState(false);
  const [recordingTakeTrackId, setRecordingTakeTrackId] = useState<string | null>(null);
  const [recordingTakeStatus, setRecordingTakeStatus] = useState<string>("");
  const [selectedTrackId, setSelectedTrackId] = useState<string>(
    () => new URLSearchParams(window.location.search).get("track") || "trk-sampler-1"
  );
  const [activeSamplerTrackId, setActiveSamplerTrackId] = useState<string | null>(null);
  const [midiPanelOpen, setMidiPanelOpen] = useState(false);
  const [midiEnabled, setMidiEnabled] = useState(false);
  const [midiDevices, setMidiDevices] = useState<MidiInputDevice[]>([]);
  const [midiStatus, setMidiStatus] = useState("MIDI input is off");
  const [midiClockState, setMidiClockState] = useState<MidiClockState | null>(null);
  const [drumKit, setDrumKit] = useState<string>("trap-808");
  const [drumKitLanes, setDrumKitLanes] = useState<Partial<Record<DrumLaneId, string>>>({});
  const [isIsolating, setIsIsolating] = useState(false);
  const [loopRegion, setLoopRegion] = useState<LoopRegion>({ enabled: false, startBeat: 0, endBeat: 16 });
  const [swing, setSwing] = useState<number>(0);
  const [metronome, setMetronome] = useState<boolean>(false);
  const [fxBuses, setFxBuses] = useState<FxBus[]>(() => createDefaultFxBuses());
  const [activeFxBusId, setActiveFxBusId] = useState<string>("fx-1");
  const [controllers, setControllers] = useState<ModController[]>([]);
  // Mix console: channel strips, master strip, send returns and A/B snapshots.
  const [mix, setMix] = useState<MixState>(() => createDefaultMixState([]));
  const [lastMixReport, setLastMixReport] = useState<LoudnessReport | null>(null);
  const [savedSessions, setSavedSessions] = useState<SavedSessionMeta[]>([]);
  const [activeSession, setActiveSession] = useState<ActiveSessionInfo | null>(
    () => readStoredActiveSession().session
  );
  const [sessionDirty, setSessionDirty] = useState<boolean>(() => readStoredActiveSession().dirty);
  // Render cache / performance playback / track freeze state.
  const [renderPlaybackMode, setRenderPlaybackMode] = useState<"live" | "performance">("live");
  const [renderQuality, setRenderQuality] = useState<RenderQuality>("studio");
  const [renderChunkBars, setRenderChunkBars] = useState(8);
  const [renderAutoEnabled, setRenderAutoEnabled] = useState<boolean>(() => {
    try {
      return typeof window === "undefined" || !window.localStorage
        ? true
        : window.localStorage.getItem("dawgify.render.auto.v1") !== "0";
    } catch {
      return true;
    }
  });
  const [autoPerformancePending, setAutoPerformancePending] = useState(false);
  const [renderBusy, setRenderBusy] = useState(false);
  const [renderProgress, setRenderProgress] = useState(0);
  const [renderError, setRenderError] = useState<string | undefined>(undefined);
  const [renderLastRenderedAt, setRenderLastRenderedAt] = useState<number | undefined>(undefined);
  const [renderingRange, setRenderingRange] = useState<RenderRange | null>(null);
  const [freezingTrackIds, setFreezingTrackIds] = useState<Set<string>>(() => new Set());
  const [renderCacheRevision, setRenderCacheRevision] = useState(0);
  const [renderCacheHydrated, setRenderCacheHydrated] = useState(false);
  const hydratedDiskCacheIdsRef = useRef<Set<string>>(new Set());
  const removeRenderCacheEntries = useCallback(
    (predicate: (entry: RenderCacheEntry) => boolean) => {
      const victims = renderCache.list().filter(predicate);
      if (victims.length === 0) return 0;
      const removed = renderCache.invalidate(predicate);
      for (const victim of victims) {
        hydratedDiskCacheIdsRef.current.delete(victim.id);
        void deletePersistedRenderCacheEntry(victim.id);
      }
      return removed;
    },
    []
  );
  const putRenderCacheEntry = useCallback(
    (input: Parameters<typeof renderCache.put>[0]) => {
      const entry = renderCache.put(input);
      void persistRenderCacheEntry(entry);
      return entry;
    },
    []
  );
  const renderJobRef = useRef(0);
  const renderAbortRef = useRef<AbortController | null>(null);
  const renderBusyRef = useRef(false);
  const lastRenderSettingsRef = useRef<string>("");
  const renderSettingsAppliedRef = useRef<string>("");
  const renderSettingsKeyRef = useRef<string>("");
  const renderAutoSuppressedKeyRef = useRef<string>("");
  const livePlaybackPinnedRef = useRef<string>("");
  const renderAheadWindowRef = useRef<number>(1);
  const lastRenderSettingsChangeAtRef = useRef<number>(0);
  const autoRenderKickRef = useRef<(forceFromPlayback?: boolean) => void>(() => {});
  const renderAheadStepRef = useRef<(force?: boolean) => Promise<void>>(async () => {});
  const isDawPlayingRef = useRef<boolean>(isDawPlaying);
  isDawPlayingRef.current = isDawPlaying;
  const renderQualityRef = useRef<RenderQuality>(renderQuality);
  renderQualityRef.current = renderQuality;
  const renderChunkBarsRef = useRef(renderChunkBars);
  renderChunkBarsRef.current = renderChunkBars;
  const renderAutoEnabledRef = useRef(renderAutoEnabled);
  renderAutoEnabledRef.current = renderAutoEnabled;
  /**
   * Serializable asset metadata for the multi-sample engine. Decoded PCM lives
   * in `projectAssets`; this state exists so React re-renders when assets are
   * imported/created/removed.
   */
  const [projectAssetList, setProjectAssetList] = useState<ProjectAsset[]>(() =>
    projectAssets.list()
  );
  const lastClipUndoRef = useRef(0);
  const lastCrossfadeUndoRef = useRef(0);

  // ---------------------------------------------------------------------------
  // Per-sampler-track chop banks (multiple independent chopped samples)
  // ---------------------------------------------------------------------------
  const selectedSamplerTrack =
    dawTracks.find((t) => t.id === selectedTrackId && t.type === "sampler") || null;
  const activeSamplerTrack =
    selectedSamplerTrack ||
    dawTracks.find((t) => t.id === activeSamplerTrackId && t.type === "sampler") ||
    dawTracks.find((t) => t.type === "sampler") ||
    null;
  const activeSamplerId = activeSamplerTrack?.id || null;
  const activeSamplerTrackRef = useRef<DawTrack | null>(null);
  activeSamplerTrackRef.current = activeSamplerTrack;
  const slicesRef = useRef<Slice[]>([]);
  slicesRef.current = slices;
  const activeBuffer = activeSamplerTrack?.noSample
    ? null
    : activeSamplerTrack?.assetId && activeSamplerTrack.assetId !== LEGACY_ASSET_ID
      ? projectAssets.getBuffer(activeSamplerTrack.assetId)
      : buffer;
  const activeBufferRef = useRef<AudioBuffer | null>(null);
  activeBufferRef.current = activeBuffer;
  const trackNameRef = useRef(track.name);
  trackNameRef.current = track.name;

  const commitSlices = useCallback(
    (updater: Slice[] | ((prev: Slice[]) => Slice[]), trackId?: string | null): Slice[] => {
      const prev = slicesRef.current;
      const next = typeof updater === "function" ? updater(prev) : updater;
      slicesRef.current = next;
      setSlices(next);
      const tid = trackId || activeSamplerTrackRef.current?.id;
      if (tid) {
        setDawTracks((prevTracks) =>
          prevTracks.map((t) => (t.id === tid ? { ...t, slices: next } : t))
        );
      }
      return next;
    },
    []
  );

  const activeSamplerIdRef = useRef<string | null>(activeSamplerId);
  activeSamplerIdRef.current = activeSamplerId;

  const assignSampleToTrack = useCallback(
    (trackId: string | null | undefined, assetId: string, nextSlices: Slice[]) => {
      if (!trackId) return;
      setDawTracks((prev) =>
        prev.map((t) =>
          t.id === trackId ? { ...t, assetId, noSample: false, slices: nextSlices } : t
        )
      );
    },
    []
  );

  const samplerTargetId = () =>
    activeSamplerTrackRef.current?.id ||
    dawRef.current?.tracks?.find((t) => t.type === "sampler")?.id ||
    null;

  const patchSlice = useCallback(
    (id: string, patch: Partial<Slice>) => {
      const current = slicesRef.current;
      if (!current.some((s) => s.id === id)) return;
      const max = activeBufferRef.current?.duration ?? Number.POSITIVE_INFINITY;
      const next = applySlicePatch(current, id, patch, max);
      commitSlices(next, activeSamplerTrackRef.current?.id);
    },
    [commitSlices]
  );

  // Remember the last sampler track the user was editing when they select a
  // synth/drum track, so the Sampler tab keeps a stable editing target.
  useEffect(() => {
    if (selectedSamplerTrack && selectedSamplerTrack.id !== activeSamplerTrackId) {
      setActiveSamplerTrackId(selectedSamplerTrack.id);
    }
  }, [selectedSamplerTrack, activeSamplerTrackId]);

  // Load the active sampler track's own chop bank into the Sampler editor.
  // A present (even empty) `track.slices` array is authoritative; only legacy
  // tracks from older projects fall back to the project-wide slice list.
  useEffect(() => {
    if (!activeSamplerId) return;
    const trk = activeSamplerTrackRef.current;
    if (!trk) return;
    if (Array.isArray(trk.slices)) {
      if (slicesRef.current !== trk.slices) {
        slicesRef.current = trk.slices;
        setSlices(trk.slices);
        setSelectedSliceId((prev) =>
          trk.slices!.some((sl) => sl.id === prev) ? prev : trk.slices![0]?.id || null
        );
      }
      return;
    }
    const isLegacy = !trk.assetId || trk.assetId === LEGACY_ASSET_ID;
    if (isLegacy) {
      // First time a legacy track is edited: adopt the current project slices.
      const legacySlices = slicesRef.current;
      if (legacySlices.length > 0) {
        setDawTracks((prev) =>
          prev.map((t) => (t.id === trk.id ? { ...t, slices: legacySlices } : t))
        );
      }
    }
  }, [activeSamplerId, activeSamplerTrack?.slices]);

  // Legacy sampler tracks without their own chop bank get a private copy of
  // the current slices, so editing one track can never mutate another track.
  useEffect(() => {
    if (slicesRef.current.length === 0) return;
    const needsCopy = dawTracks.some((t) => t.type === "sampler" && !Array.isArray(t.slices));
    if (!needsCopy) return;
    const copy = JSON.parse(JSON.stringify(slicesRef.current)) as Slice[];
    setDawTracks((prev) =>
      prev.map((t) =>
        t.type === "sampler" && !Array.isArray(t.slices) ? { ...t, slices: copy } : t
      )
    );
  }, [dawTracks]);

  // Arrangement structure & drawn automation (workstream C)
  const [automation, setAutomation] = useState<AutomationLane[]>([]);
  const [automationMode, setAutomationMode] = useState<AutomationMode>("read");
  const [automationClips, setAutomationClips] = useState<AutomationClip[]>([]);
  const [macros, setMacros] = useState<MacroKnob[]>([]);
  const [modRoutes, setModRoutes] = useState<ModRoute[]>([]);
  const [parameterLinks, setParameterLinks] = useState<ParameterLink[]>([]);
  const [markers, setMarkers] = useState<Marker[]>([]);
  const [timeSignature, setTimeSignature] = useState<TimeSignature>({ numerator: 4, denominator: 4 });
  const [countInBars, setCountInBars] = useState<number>(0);
  // Composition tools: chord track + reusable groove templates.
  const [chordTrack, setChordTrack] = useState<ChordTrackState>(() => chordTrackDefaults());
  const [grooveTemplates, setGrooveTemplates] = useState<GrooveTemplate[]>([]);

  const tempoTotalBeats = useMemo(
    () => meterTotalBeats(dawBars, timeSignature),
    [dawBars, timeSignature]
  );
  /** Effective map handed to the transport/renders; never empty. */
  const effectiveTempoMap = useMemo<TempoMap>(() => {
    if (!tempoMap || tempoMap.length === 0 || isConstantTempoMap(tempoMap, projectBpm)) {
      return normalizeTempoMap([], projectBpm, tempoTotalBeats);
    }
    return normalizeTempoMap(tempoMap, projectBpm, tempoTotalBeats);
  }, [tempoMap, projectBpm, tempoTotalBeats]);
  /** True song duration under the tempo map, shared by pro delivery panels. */
  const proSongDurationSec = useMemo(
    () => secondsAtBeat(effectiveTempoMap, tempoTotalBeats, tempoTotalBeats, projectBpm),
    [effectiveTempoMap, tempoTotalBeats, projectBpm]
  );
  /** Store only genuinely variable maps; a fixed map is represented by `null`. */
  const applyTempoMap = useCallback(
    (
      next: TempoMap | null,
      opts?: { bpm?: number; totalBeats?: number }
    ) => {
      if (!next || next.length === 0) {
        setTempoMapStateRaw(null);
        return;
      }
      const base = opts?.bpm ?? projectBpm;
      const total = opts?.totalBeats ?? meterTotalBeats(dawBars, timeSignature);
      const normalized = normalizeTempoMap(next, base, total);
      setTempoMapStateRaw(isConstantTempoMap(normalized, base) ? null : normalized);
    },
    [projectBpm, dawBars, timeSignature]
  );

  // Scene launcher / pattern workspace (workstream W6)
  const [launcherScenes, setLauncherScenes] = useState<LauncherScene[]>([]);
  const [launcherQuantize, setLauncherQuantize] = useState<number>(4);
  const [launcherPerformanceMode, setLauncherPerformanceMode] = useState<boolean>(false);
  const [launcherSnapshot, setLauncherSnapshot] = useState<LauncherRuntimeSnapshot>({
    active: [],
    pending: [],
    performanceMode: false,
    quantizeBeats: 4,
  });
  const [selectedPatternByTrack, setSelectedPatternByTrack] = useState<Record<string, string>>(
    {}
  );
  // --- Pro extras: notation, video sync, multichannel, loops, controllers ---
  const [scoreDraft, setScoreDraft] = useState<Score | null>(null);
  const [scoreDirty, setScoreDirty] = useState(false);
  const [scoreStatus, setScoreStatus] = useState<string>("");
  const [video, setVideo] = useState<VideoSessionState>({ clip: null });
  const [videoStatus, setVideoStatus] = useState<string>("");
  const [proTab, setProTab] = useState<ProTab>("video");
  const [multichannelLast, setMultichannelLast] = useState<MultichannelExportInfo | null>(null);
  const [multichannelStatus, setMultichannelStatus] = useState<string>("");
  const [controllerSettings, setControllerSettings] = useState<ControllerSettings>(() =>
    loadControllerSettings()
  );
  const [midiConnected, setMidiConnected] = useState(false);
  const [midiError, setMidiError] = useState<string | null>(null);
  const [midiLearningBindingId, setMidiLearningBindingId] = useState<string | null>(null);
  const [midiLastMessage, setMidiLastMessage] = useState<{
    type: "cc" | "note";
    number: number;
    channel: number;
    value: number;
    deviceName: string;
  } | null>(null);

  // --- Render cache / performance playback descriptors -------------------
  const renderFingerprintState = useMemo<RenderFingerprintState>(
    () => ({
      bpm: projectBpm,
      tempoMap: effectiveTempoMap,
      bars: dawBars,
      timeSignature,
      swing,
      playbackSpeed,
      slices,
      tracks: dawTracks,
      fxBuses,
      fxGraph,
      mix,
      controllers,
      automation,
      automationClips,
      macros,
      modRoutes,
      parameterLinks,
      drumKit,
      drumKitLanes,
      folders: trackFolders,
    }),
    [
      projectBpm,
      effectiveTempoMap,
      dawBars,
      timeSignature,
      swing,
      playbackSpeed,
      slices,
      dawTracks,
      fxBuses,
      fxGraph,
      mix,
      controllers,
      automation,
      automationClips,
      macros,
      modRoutes,
      parameterLinks,
      drumKit,
      drumKitLanes,
      trackFolders,
    ]
  );
  const performanceFingerprint = useMemo(
    () => performanceRenderFingerprint(renderFingerprintState),
    [renderFingerprintState]
  );
  const renderFingerprintStateRef = useRef(renderFingerprintState);
  renderFingerprintStateRef.current = renderFingerprintState;
  const renderSampleRate = renderQuality === "draft" ? 32000 : 48000;
  const renderTotalBeats = meterTotalBeats(dawBars, timeSignature);
  const renderChunkPlan = useMemo(
    () => planRenderSections(renderTotalBeats, beatsPerBar(timeSignature), renderChunkBars),
    [renderTotalBeats, timeSignature, renderChunkBars]
  );
  const currentPerformanceEntries = useMemo(
    () =>
      renderCache
        .find(
          (entry) =>
            entry.kind === "performance" &&
            entry.sampleRate === renderSampleRate &&
            entry.fingerprint ===
              performanceSectionFingerprint(renderFingerprintState, {
                startBeat: entry.startBeat,
                endBeat: entry.endBeat,
              })
        )
        .sort((a, b) => a.startBeat - b.startBeat || a.endBeat - b.endBeat),
    [renderFingerprintState, renderSampleRate, renderCacheRevision]
  );
  const fullPerformanceEntry = currentPerformanceEntries.find(
    (entry) => entry.startBeat <= 0.001 && entry.endBeat >= renderTotalBeats - 0.001
  );
  const cachedPerformanceEntryFor = (startBeat: number, endBeat: number) =>
    fullPerformanceEntry ||
    currentPerformanceEntries.find(
      (entry) => entry.startBeat <= startBeat + 0.001 && entry.endBeat >= endBeat - 0.001
    );
  const renderChunks = useMemo<RenderChunkUi[]>(
    () =>
      renderChunkPlan.map((chunk) => {
        const id = `${chunk.startBeat}-${chunk.endBeat}`;
        if (cachedPerformanceEntryFor(chunk.startBeat, chunk.endBeat)) {
          return { ...chunk, id, state: "ready" as const };
        }
        if (
          renderingRange &&
          renderingRange.startBeat <= chunk.startBeat + 0.001 &&
          renderingRange.endBeat >= chunk.endBeat - 0.001
        ) {
          return { ...chunk, id, state: "rendering" as const };
        }
        const stale = renderCache.find(
          (entry) =>
            entry.kind === "performance" &&
            Math.abs(entry.startBeat - chunk.startBeat) < 0.001 &&
            Math.abs(entry.endBeat - chunk.endBeat) < 0.001 &&
            (entry.fingerprint !==
              performanceSectionFingerprint(renderFingerprintState, {
                startBeat: chunk.startBeat,
                endBeat: chunk.endBeat,
              }) ||
              entry.sampleRate !== renderSampleRate)
        );
        return { ...chunk, id, state: stale.length > 0 ? ("stale" as const) : ("empty" as const) };
      }),
    [
      renderChunkPlan,
      performanceFingerprint,
      renderFingerprintState,
      renderSampleRate,
      renderCacheRevision,
      renderingRange,
      fullPerformanceEntry,
      currentPerformanceEntries,
    ]
  );
  const buildPerformanceDescriptor = useCallback(() => {
    const entries = currentPerformanceEntries;
    if (entries.length === 0) return null;
    const full = entries.find(
      (entry) => entry.startBeat <= 0.001 && entry.endBeat >= renderTotalBeats - 0.001
    );
    const segments = (
      full
        ? [full]
        : entries.filter((entry) => entry.startBeat >= 0 && entry.endBeat <= renderTotalBeats + 0.001)
    ).sort((a, b) => a.startBeat - b.startBeat || a.endBeat - b.endBeat);
    if (segments.length === 0) return null;
    return {
      fingerprint: performanceFingerprint,
      bpm: projectBpm,
      tempoSignature: tempoMapSignature(effectiveTempoMap, projectBpm),
      sampleRate: renderSampleRate,
      segments: segments.map((entry) => ({
        id: entry.id,
        buffer: entry.buffer,
        startBeat: entry.startBeat,
        endBeat: entry.endBeat,
      })),
    };
  }, [currentPerformanceEntries, renderTotalBeats, performanceFingerprint, projectBpm, effectiveTempoMap, renderSampleRate]);
  const renderStatus = useMemo<RenderStatusUi>(
    () => ({
      performanceMode: renderPlaybackMode === "performance",
      autoRender: renderAutoEnabled,
      rendering: renderBusy,
      progress: renderProgress,
      totalBeats: renderTotalBeats,
      beatsPerBar: beatsPerBar(timeSignature),
      chunkBars: renderChunkBars,
      quality: renderQuality,
      chunks: renderChunks,
      cacheBytes: renderCache.memoryBytes,
      lastRenderedAt: renderLastRenderedAt,
      error: renderError,
    }),
    [
      renderPlaybackMode,
      renderAutoEnabled,
      renderBusy,
      renderProgress,
      renderTotalBeats,
      timeSignature,
      renderChunkBars,
      renderQuality,
      renderChunks,
      renderCacheRevision,
      renderLastRenderedAt,
      renderError,
    ]
  );
  const trackFreezeStates = useMemo<Record<string, TrackFreezeUi>>(() => {
    const result: Record<string, TrackFreezeUi> = {};
    for (const track of dawTracks) {
      if (freezingTrackIds.has(track.id)) {
        result[track.id] = { trackId: track.id, state: "rendering" };
        continue;
      }
      if (!track.freeze) {
        result[track.id] = { trackId: track.id, state: "live" };
        continue;
      }
      const entry = renderCache.get(track.freeze.cacheId);
      const valid =
        Boolean(entry) &&
        entry!.kind === "track" &&
        entry!.trackId === track.id &&
        entry!.fingerprint === track.freeze.fingerprint;
      result[track.id] = {
        trackId: track.id,
        state: valid ? "frozen" : "stale",
        renderedAt: track.freeze.createdAt,
        detail: valid ? `${entry!.sampleRate} Hz · ${track.freeze.quality}` : "source changed",
      };
    }
    return result;
  }, [dawTracks, freezingTrackIds, renderCacheRevision]);
  const renderStatusRef = useRef(renderStatus);
  renderStatusRef.current = renderStatus;
  const trackFreezeStatesRef = useRef(trackFreezeStates);
  trackFreezeStatesRef.current = trackFreezeStates;
  const renderPlaybackModeRef = useRef(renderPlaybackMode);
  renderPlaybackModeRef.current = renderPlaybackMode;
  const hybridDescriptorSignatureRef = useRef("");
  const buildPerformanceDescriptorRef = useRef(buildPerformanceDescriptor);
  buildPerformanceDescriptorRef.current = buildPerformanceDescriptor;

  // 60-step DAW Undo / Redo History Stack
  type HistorySnapshot = {
    dawTracks: DawTrack[];
    dawBars: number;
    loopRegion: LoopRegion;
    swing: number;
    bpm: number;
    tempoMap: TempoMap;
    playbackSpeed: number;
    slices: Slice[];
    fxBuses: FxBus[];
    activeFxBusId: string;
    controllers: ModController[];
    drumKit: string;
    drumKitLanes: Partial<Record<DrumLaneId, string>>;
    selectedTrackId: string;
    automation: AutomationLane[];
    automationMode: AutomationMode;
    automationClips: AutomationClip[];
    macros: MacroKnob[];
    modRoutes: ModRoute[];
    parameterLinks: ParameterLink[];
    chordTrack: ChordTrackState;
    grooveTemplates: GrooveTemplate[];
    markers: Marker[];
    timeSignature: TimeSignature;
    countInBars: number;

    mix: MixState;
    launcherScenes: LauncherScene[];
    launcherQuantize: number;
    launcherPerformanceMode: boolean;
    folders: TrackFolder[];
  };
  const [undoStack, setUndoStack] = useState<HistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);
  const [persistenceReady, setPersistenceReady] = useState(false);
  const hasSavedSinceBootRef = useRef(false);
  const audioRestorePendingRef = useRef(true);
  const mirrorQuotaWarnedRef = useRef(false);
  // Suppress dirty flags while a session is being restored, so programmatic
  // state application does not look like a user edit.
  const suppressSessionDirtyRef = useRef(true);
  const activeSessionRef = useRef<ActiveSessionInfo | null>(activeSession);
  activeSessionRef.current = activeSession;
  const tapTimesRef = useRef<number[]>([]);
  const lastAutoUndoRef = useRef(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const kitInputRef = useRef<HTMLInputElement | null>(null);
  const projectInputRef = useRef<HTMLInputElement | null>(null);
  const heldKeysRef = useRef<Map<string, { voiceKey: string; triggerMode: Slice["triggerMode"] }>>(
    new Map()
  );
  const takeRecorderRef = useRef<TakeRecorder | null>(null);
  const takeRecordMetaRef = useRef<{
    trackId: string;
    laneId: string;
    startBeat: number;
    wasRunning: boolean;
  } | null>(null);
  const agentClientRef = useRef<AgentBridgeClient | null>(null);
  const seqTimersRef = useRef<number[]>([]);
  const dawTransportRef = useRef<DawTransport | null>(null);
  const midiRouterRef = useRef<MidiRouter | null>(null);
  const midiInputRef = useRef<MidiInputHandle | null>(null);
  const midiVoicesRef = useRef(
    new Map<string, { handle: LiveMidiNoteHandle | null; channel: number; samplerVoiceKey?: string }>()
  );
  const midiTransportActionsRef = useRef<{
    play: () => void;
    stop: () => void;
    record: () => void;
    tapTempo: () => void;
    loop: () => void;
  }>({
    play: () => undefined,
    stop: () => undefined,
    record: () => undefined,
    tapTempo: () => undefined,
    loop: () => undefined,
  });
  const midiClockUiRef = useRef({ at: 0, bpm: 0 });
  const midiControlQueueRef = useRef<Array<{ trackId: string; update: (track: DawTrack) => DawTrack }>>([]);
  const midiControlFrameRef = useRef<number | null>(null);
  const lastDawUiRef = useRef(0);
  const defaultFxBusIdRef = useRef("fx-1");
  const lastFxMirrorRef = useRef<{ busId: string; graph: FxGraphState } | null>(null);
  const activeSlicesTimerRef = useRef<number | null>(null);
  const pendingActiveSlicesRef = useRef<Set<string>>(new Set());
  const audioWavCacheRef = useRef<{ buffer: AudioBuffer | null; wav: ArrayBuffer | null }>({
    buffer: null,
    wav: null,
  });
  /** Per-asset WAV encoding cache so autosave doesn't re-encode every sample. */
  const assetAudioCacheRef = useRef(new Map<string, { buffer: AudioBuffer; wav: ArrayBuffer }>());

  const flashStatus = useCallback(
    (msg: string, recovery?: ToastAction) => {
      setStatusMsg(msg);
      const isError = looksLikeError(msg);
      announce(msg, isError);
      if (isError) pushToast({ kind: "error", message: msg, action: recovery });
    },
    [pushToast]
  );

  /**
   * Restores a drum kit by name. Library kits are re-registered from the asset
   * pack first (their buffers are not stored in sessions); everything else
   * falls back to the existing Hub kit loader.
   */
  const restoreDrumKit = useCallback(async (kitName: string): Promise<number> => {
    if (kitName.startsWith("DAWgify ")) {
      try {
        const restored = await libraryClient.loadDrumKitByName(kitName);
        if (restored) return restored.loaded;
      } catch {
        // Fall through to the hub path below.
      }
    }
    const ctx = audioEngine.ensureContext();
    return loadDrumKitFromHub(ctx, BRIDGE_URL, kitName);
  }, []);

  /**
   * Restores a custom per-lane drum setup from library asset ids. The individual
   * lane assets are not a Hub kit folder, so `restoreDrumKit("custom")` cannot
   * resolve them; loading each referenced asset explicitly keeps custom kits
   * (including mixed library lanes) across session reloads.
   */
  const restoreDrumKitState = useCallback(
    async (
      kitName: string,
      lanes?: Partial<Record<DrumLaneId, string>>
    ): Promise<number> => {
      if (kitName !== "custom" || !lanes || Object.keys(lanes).length === 0) {
        return restoreDrumKit(kitName);
      }
      await libraryClient.init();
      const ctx = audioEngine.ensureContext();
      clearDrumSampleBank();
      let loaded = 0;
      for (const lane of DRUM_LANES) {
        const assetId = lanes[lane.id];
        if (!assetId) continue;
        const asset = libraryClient.getAsset(assetId);
        if (!asset) continue;
        try {
          const buffer = await libraryClient.getAudioBuffer(assetId);
          setDrumLaneSample(lane.id, buffer, `${asset.name}.wav`);
          loaded++;
        } catch {
          // A missing/deleted library asset must not silently substitute a
          // different drum; leave that lane empty and keep the rest intact.
        }
      }
      return loaded;
    },
    [restoreDrumKit]
  );

  // Preload the library catalog (metadata only) so the Library tab, drag/drop
  // and MCP tools are ready even before the tab is first opened.
  useEffect(() => {
    libraryClient.init().catch((err) => {
      flashStatus(`Library preload failed: ${String((err as Error)?.message || err)}`);
    });
  }, [flashStatus]);

  // Decode the samples behind every assigned instrument as soon as the session
  // is restored (or an instrument/preset is assigned), so the first note is not
  // late. Keyed by instrument identity so MIDI CC / fader edits do not retrigger
  // loading on every drag frame.
  const instrumentPreloadKey = dawTracks
    .filter((candidate) => candidate.instrument && candidate.instrument.enabled !== false)
    .map((candidate) => {
      const inst = candidate.instrument!;
      const grainSource =
        typeof inst.params?.grainSource === "string" ? inst.params.grainSource : "";
      return `${inst.instrumentId}:${inst.presetId}:${grainSource}`;
    })
    .join("|");
  useEffect(() => {
    const instrumentTracks = dawTracks.filter(
      (candidate) => candidate.instrument && candidate.instrument.enabled !== false
    );
    if (instrumentTracks.length === 0) return;
    let cancelled = false;
    const ctx = audioEngine.ensureContext();
    prepareInstrumentTracks(ctx, instrumentTracks)
      .then((results) => {
        if (cancelled) return;
        const failure = results.find((result) => result.error);
        if (failure) flashStatus(`Instrument content failed: ${failure.error}`);
      })
      .catch((error) => {
        if (!cancelled) flashStatus(`Instrument content failed: ${String(error)}`);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instrumentPreloadKey, flashStatus]);

  const refreshAssetList = useCallback(() => {
    setProjectAssetList(projectAssets.list());
  }, []);

  /** Registers a decoded user/capture/generated buffer as a project asset. */
  const registerLoadedAsset = useCallback(
    (
      audioBuffer: AudioBuffer,
      name: string,
      kind: ProjectAssetKind = "import",
      extra?: Partial<ProjectAsset>
    ): string => {
      const assetId = makeAssetId(
        kind === "capture" ? "cap" : kind === "generated" ? "gen" : kind === "library" ? "lib" : "sample"
      );
      projectAssets.registerBuffer(
        {
          assetId,
          name,
          kind,
          license: "user-import",
          ...extra,
        },
        audioBuffer
      );
      refreshAssetList();
      return assetId;
    },
    [refreshAssetList]
  );

  /**
   * Updates the legacy-main asset to match the current global buffer. Called on
   * every operation that replaces the live sample (sessions, project import,
   * stem isolation, mirror restore) so offline renders can never keep a stale
   * pre-isolation / pre-restore buffer in the registry.
   */
  const registerLegacyMainBuffer = useCallback(
    (audioBuffer: AudioBuffer, name?: string) => {
      const existing = projectAssets.get(LEGACY_ASSET_ID);
      projectAssets.registerBuffer(
        {
          assetId: LEGACY_ASSET_ID,
          name: name?.trim() || existing?.name || "Main Sample (legacy)",
          kind: "legacy",
          license: "user-import",
        },
        audioBuffer
      );
      refreshAssetList();
    },
    [refreshAssetList]
  );

  // Serializes heavy offline renders (bounces, stems, mix reports) so two
  // concurrent commands cannot allocate overlapping OfflineAudioContexts and
  // pressure the Spotify renderer's heap.
  const heavyRenderQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const queueHeavyRender = useCallback(function queueHeavyRender<T>(
    task: () => Promise<T>
  ): Promise<T> {
    const run = heavyRenderQueueRef.current.catch(() => undefined).then(task);
    heavyRenderQueueRef.current = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }, []);

  // Keep every asset the arrangement references pinned in the decoded-buffer
  // cache; LRU eviction then only targets genuinely unused samples.
  useEffect(() => {
    projectAssets.setPinnedAssets(referencedAssetIds(dawTracks));
  }, [dawTracks]);

  /**
   * The single global sample is still supported as the `legacy-main` asset.
   * Registering it here (for every load path: demo, file, capture, session,
   * MCP) is what makes old projects and all existing code paths keep working.
   */
  useEffect(() => {
    if (!buffer) return;
    // Legacy tracks from older projects fall back to `legacy-main`. Register
    // the global buffer once if it is missing, and keep the display name in
    // sync with the current track instead of preserving a stale title.
    const legacyInUse = dawTracks.some(
      (t) =>
        t.type === "sampler" &&
        !t.noSample &&
        (!t.assetId || t.assetId === LEGACY_ASSET_ID)
    );
    if (!legacyInUse) return;
    const desiredName = `${track.name || "Project"} (Main Sample)`;
    const existing = projectAssets.get(LEGACY_ASSET_ID);
    if (!projectAssets.hasAudio(LEGACY_ASSET_ID)) {
      registerLegacyMainBuffer(buffer, desiredName);
    } else if (existing?.kind === "legacy" && existing.name !== desiredName) {
      projectAssets.updateMetadata(LEGACY_ASSET_ID, { name: desiredName });
      refreshAssetList();
    }
  }, [buffer, track.name, refreshAssetList, dawTracks, registerLegacyMainBuffer]);

  // Compile initial FX graph & wire active voice listener
  useEffect(() => {
    // Throttle active-slice highlight updates: triggering a chop should not re-render
    // the whole DAW on every voice start/stop.
    audioEngine.onActiveSlicesChange = (set) => {
      pendingActiveSlicesRef.current = set;
      if (activeSlicesTimerRef.current !== null) return;
      activeSlicesTimerRef.current = window.setTimeout(() => {
        activeSlicesTimerRef.current = null;
        setActiveSliceIds(new Set(pendingActiveSlicesRef.current));
      }, 60);
    };
    audioEngine.compileGraph(fxGraph, projectBpm);

    // Check local capture bridge health & preload real WAV drum kit
    checkCaptureBridge().then((info) => {
      setBridgeOnline(info.online);
      if (info.online) {
        const ctx = audioEngine.ensureContext();
        loadDrumKitFromHub(ctx, BRIDGE_URL, "trap-808").catch(() => {});
      }
    });

    // If inside Spotify, auto-sync current track metadata
    if (isSpicetifyAvailable()) {
      getCurrentSpotifyTrack().then((meta) => {
        if (meta) {
          setTrack(meta);
          const saved = loadProject(meta.uri);
          if (saved) {
            setFxGraph(saved.fxGraph);
            audioEngine.compileGraph(saved.fxGraph, saved.bpm);
            // Legacy per-track projects only persist one FX chain. Apply it to
            // the default return bus (the bus DAW tracks route to by default)
            // and select it, instead of writing into whichever bus was active.
            setActiveFxBusId(defaultFxBusIdRef.current);
          }
        }
      });
    }

    return () => {
      audioEngine.onActiveSlicesChange = undefined;
      if (activeSlicesTimerRef.current !== null) {
        window.clearTimeout(activeSlicesTimerRef.current);
        activeSlicesTimerRef.current = null;
      }
      pendingActiveSlicesRef.current = new Set();
      audioEngine.setDrumPattern("off");
      audioEngine.stopAllVoices();
      audioEngine.stopPreview();
    };
  }, []);

  // First-run onboarding: only ever auto-opens once, and never over a modal or
  // while the user is typing. If the moment is wrong, wait a little longer once.
  useEffect(() => {
    if (getPreferences().onboardingDone) return;
    const canOpen = () => {
      if (isOverlayOpen()) return false;
      const active = document.activeElement as HTMLElement | null;
      if (!active) return true;
      return !(
        active.tagName === "INPUT" ||
        active.tagName === "TEXTAREA" ||
        active.tagName === "SELECT" ||
        active.isContentEditable
      );
    };
    const timers = [
      window.setTimeout(() => {
        if (canOpen()) setTourOpen(true);
      }, 1400),
      window.setTimeout(() => {
        if (!getPreferences().onboardingDone && canOpen()) setTourOpen(true);
      }, 9000),
    ];
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, []);

  // The tour is the topmost surface: dismiss lighter overlays underneath it.
  useEffect(() => {
    if (!tourOpen) return;
    setPaletteOpen(false);
    setShortcutsOpen(false);
    setHelpOpen(false);
  }, [tourOpen]);

  // Opening the drawer moves focus into it; closing returns it to the trigger.
  useEffect(() => {
    if (!helpOpen) return;
    const timer = window.setTimeout(() => {
      document.getElementById("cl-help-panel")?.focus();
    }, 40);
    return () => window.clearTimeout(timer);
  }, [helpOpen]);

  const closeHelpPanel = useCallback(() => {
    setHelpOpen(false);
    window.setTimeout(() => {
      document.querySelector<HTMLElement>('[data-tour="help"]')?.focus();
    }, 0);
  }, []);

  const isMac = useMemo(
    () => /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent),
    []
  );

  // Sync project BPM changes into NodeGraphEngine & DrumMachine
  useEffect(() => {
    audioEngine.setBpm(projectBpm, fxGraph);
  }, [projectBpm]);

  // Auto-save project per track URI
  useEffect(() => {
    if (!track.uri || slices.length === 0) return;
    const timer = window.setTimeout(() => {
      saveProject({
        trackUri: track.uri,
        trackName: track.name,
        artist: track.artist,
        bpm: track.bpm,
        key: track.key,
        slices,
        fxGraph,
        savedAt: Date.now(),
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [track, slices, fxGraph]);

  // Load the procedural demo sample (UI + MCP share this path so they cannot drift).
  const loadDemoSample = useCallback(
    (
      bpm = 94,
      status = "Loaded Fm9 Soul Demo (16 beat chops) — tap 1–8 / Q–I on your keyboard!",
      layoutOverride?: KeyboardLayout,
      fxGraphOverride?: FxGraphState
    ) => {
      // The MCP bridge is connected once, so it must pass the live layout/graph
      // explicitly; otherwise a handler captured at mount would slice with a
      // stale keyboard layout and compile a stale FX chain.
      const activeLayout = layoutOverride || layout;
      const activeGraph = fxGraphOverride || fxGraph;
      const ctx = audioEngine.ensureContext();
      const demoBuf = generateDemoSampleBuffer(ctx, bpm);
      audioEngine.setBuffer(demoBuf);
      audioEngine.compileGraph(activeGraph, bpm);
      setBuffer(demoBuf);
      setTrack({
        uri: "dawgify:demo",
        name: "Demo — Lush Fm9 Vocal Soul Loop",
        artist: "DAWgify Studio",
        bpm,
        key: "F Minor",
        durationSec: demoBuf.duration,
        beats: [],
        bars: [],
      });
      const newSlices = sliceByBpm(demoBuf.duration, bpm, 1, activeLayout);
      const targetId = samplerTargetId();
      const assetId = registerLoadedAsset(demoBuf, "Fm9 Vocal Soul Demo", "generated", {
        type: "loop",
      });
      commitSlices(newSlices, targetId);
      assignSampleToTrack(targetId, assetId, newSlices);
      if (targetId) setActiveSamplerTrackId(targetId);
      setSelectedSliceId(newSlices[0]?.id || null);
      flashStatus(status);
      return { durationSec: demoBuf.duration, sliceCount: newSlices.length, bpm, assetId, trackId: targetId };
    },
    [fxGraph, layout, flashStatus, registerLoadedAsset]
  );

  const handleLoadDemo = useCallback(() => {
    loadDemoSample();
  }, [loadDemoSample]);

  // Load Audio File (File picker or drag-and-drop)
  const handleLoadFile = useCallback(
    async (file: File) => {
      setBusyLabel(`Decoding ${file.name}`);
      try {
        flashStatus(`Decoding ${file.name}...`);
        const decoded = await audioEngine.decodeAudioFile(file);
        audioEngine.compileGraph(fxGraph, projectBpm);
        setBuffer(decoded);
        const cleanName = file.name.replace(/\.[^/.]+$/, "");
        setTrack((prev) => ({
          ...prev,
          uri: `file:${file.name}`,
          name: cleanName,
          artist: "Local Audio File",
          durationSec: decoded.duration,
        }));
        const auto = sliceByTransients(decoded, sensitivity, layout);
        const targetId = samplerTargetId();
        const assetId = registerLoadedAsset(decoded, cleanName, "import");
        commitSlices(auto, targetId);
        assignSampleToTrack(targetId, assetId, auto);
        if (targetId) setActiveSamplerTrackId(targetId);
        setSelectedSliceId(auto[0]?.id || null);
        flashStatus(`Loaded "${cleanName}" (${decoded.duration.toFixed(1)}s) — ${auto.length} slices ready!`);
      } catch (err) {
        flashStatus(`Failed to decode audio file: ${String(err)}`, {
          label: "Try another file",
          run: () => fileInputRef.current?.click(),
        });
      } finally {
        setBusyLabel(null);
      }
    },
    [fxGraph, track.bpm, sensitivity, layout, flashStatus, registerLoadedAsset]
  );

  // Sync current Spotify Track metadata
  const handleSyncSpotifyTrack = useCallback(async () => {
    if (!isSpicetifyAvailable()) {
      flashStatus("Not running inside Spotify Desktop — use Drag & Drop or Demo Sample.", {
        label: "Load demo",
        run: () => handleLoadDemo(),
      });
      return;
    }
    const meta = await getCurrentSpotifyTrack();
    if (!meta) {
      flashStatus("Play a track in Spotify first to sync BPM & Key.");
      return;
    }
    setTrack(meta);
    flashStatus(`Synced "${meta.name}" — ${meta.bpm} BPM • ${meta.key}`);
  }, [flashStatus]);

  // Live Spotify Audio Capture via local Linux Bridge
  const handleToggleSpotifyCapture = useCallback(async () => {
    if (!isCapturingSpotify) {
      const health = await checkCaptureBridge();
      setBridgeOnline(health.online);
      if (!health.online) {
        flashStatus("Bridge offline — run `npm run bridge` in terminal to capture live Spotify audio.", {
          label: "Retry",
          run: () => handleToggleSpotifyCapture(),
        });
        return;
      }
      await handleSyncSpotifyTrack();
      const ok = await startBridgeCapture();
      if (ok) {
        setIsCapturingSpotify(true);
        if (isSpicetifyAvailable() && !window.Spicetify?.Player.isPlaying()) {
          window.Spicetify?.Player.play();
        }
        flashStatus("● Capturing Spotify audio... Play the section you want, then click Stop Capture.");
      }
    } else {
      setIsCapturingSpotify(false);
      flashStatus("Processing captured Spotify audio...");
      const wavBuf = await stopBridgeCapture();
      if (!wavBuf || wavBuf.byteLength < 100) {
        flashStatus("Captured buffer was empty — make sure Spotify is playing audio.", {
          label: "Retry",
          run: () => handleToggleSpotifyCapture(),
        });
        return;
      }
      setBusyLabel("Processing capture");
      try {
        const decoded = await audioEngine.decodeAudioFile(wavBuf);
        audioEngine.compileGraph(fxGraph, projectBpm);
        setBuffer(decoded);
        const auto = sliceByBpm(decoded.duration, track.bpm, 1, layout);
        const targetId = samplerTargetId();
        const assetId = registerLoadedAsset(decoded, `${track.name || "Spotify"} (Capture)`, "capture");
        commitSlices(auto, targetId);
        assignSampleToTrack(targetId, assetId, auto);
        if (targetId) setActiveSamplerTrackId(targetId);
        setSelectedSliceId(auto[0]?.id || null);
        flashStatus(`Captured ${decoded.duration.toFixed(1)}s from Spotify! ${auto.length} slices ready.`);
      } catch (err) {
        flashStatus(`Capture decode error: ${String(err)}`, {
          label: "Retry",
          run: () => handleToggleSpotifyCapture(),
        });
      } finally {
        setBusyLabel(null);
      }
    }
  }, [isCapturingSpotify, fxGraph, track.bpm, layout, handleSyncSpotifyTrack, flashStatus, registerLoadedAsset]);

  // Isolate a stem from the active sampler track's own buffer and register the
  // result as a new project asset on that same track.
  const handleIsolateStem = useCallback(
    async (mode: "vocals" | "instrumental" = "vocals") => {
      const sourceBuf = activeBufferRef.current;
      if (!sourceBuf) {
        flashStatus("Load or capture audio before isolating stems");
        return null;
      }
      setIsIsolating(true);
      setBusyLabel(mode === "vocals" ? "Isolating vocals (BS-RoFormer)" : "Isolating instrumental (BS-RoFormer)");
      flashStatus(
        mode === "vocals"
          ? "Isolating vocals with BS-RoFormer GPU..."
          : "Isolating instrumental with BS-RoFormer GPU..."
      );
      try {
        const wavBlob = encodeWav(sourceBuf);
        const stemArr = await isolateStemsViaBridge(wavBlob, mode);
        const decoded = await audioEngine.decodeAudioFile(stemArr);
        audioEngine.compileGraph(fxGraph, projectBpm);
        const targetId = samplerTargetId();
        const label = `${track.name || "Sample"} (${mode === "vocals" ? "Vocals" : "Instrumental"})`;
        const assetId = registerLoadedAsset(decoded, label, "capture", {
          type: mode === "vocals" ? "vocal" : "loop",
        });
        // Keep the legacy-main registry entry in lockstep with the live
        // buffer too: offline renders read assets by id, so a stale cached
        // legacy-main would otherwise bounce the un-isolated original mix.
        registerLegacyMainBuffer(decoded, label);
        setBuffer(decoded);
        assignSampleToTrack(targetId, assetId, slicesRef.current);
        if (targetId) setActiveSamplerTrackId(targetId);
        flashStatus(
          mode === "vocals"
            ? "Isolated pure vocals — ready to chop over your drums"
            : "Isolated instrumental — ready to chop over your drums"
        );
        return { mode, assetId, trackId: targetId, durationSec: decoded.duration };
      } catch (err) {
        flashStatus(`Stem isolation failed: ${String(err)}`, {
          label: "Open help",
          run: () => setHelpOpen(true),
        });
        return null;
      } finally {
        setIsIsolating(false);
        setBusyLabel(null);
      }
    },
    [fxGraph, projectBpm, track.name, flashStatus, registerLoadedAsset, assignSampleToTrack, registerLegacyMainBuffer]
  );
  const handleIsolateStemRef = useRef(handleIsolateStem);
  handleIsolateStemRef.current = handleIsolateStem;

  /**
   * Applies a starter template to a clean, valid project state: resets tempo,
   * speed, slice modulation/banks, FX graph/buses, controllers, automation,
   * markers, loop and mix console so stale state from the previous session can
   * never leak into the new arrangement.
   */
  const applyTemplateCore = useCallback(
    (template: {
      id: string;
      name: string;
      bpm: number;
      bars: number;
      swing?: number;
      timeSignature?: TimeSignature;
      markers?: Marker[];
      drumKit?: string;
      build: () => DawTrack[];
    }) => {
      const tracks = template.build();
      const bpm = clampProjectBpm(template.bpm, 94);
      const bars = clampBars(template.bars, 4);
      const timeSignature = normalizeTimeSignature(
        template.timeSignature || { numerator: 4, denominator: 4 }
      );
      const totalBeats = bars * beatsPerBar(timeSignature);
      const swing = Math.max(0, Math.min(0.65, Number(template.swing) || 0));
      const markers = (Array.isArray(template.markers) ? template.markers : [])
        .filter((m) => m && Number.isFinite(m.beat) && m.beat >= 0 && m.beat <= totalBeats)
        .map((m) => ({ ...m }));

      // Stop transport / live voices before swapping the arrangement.
      const transport = dawTransportRef.current;
      if (transport?.isRunning()) transport.stop();
      transport?.seekToBeat(0);
      audioEngine.stopAllVoices();
      audioEngine.stopPreview();
      setIsDawPlaying(false);
      setIsRecordingPattern(false);
      setIsPreviewing(false);
      playheadStore.set(0, 0);

      // Reset stale per-slice modulation and drop the previous sampler bank.
      slicesRef.current = [];
      setSlices([]);
      setSelectedSliceId(null);
      setPlaybackSpeed(1);
      audioEngine.setPlaybackSpeed(1);

      // Fresh tracks, mixer strips, automation, controllers and markers.
      setDawTracks(tracks);
      setMix(createDefaultMixState(tracks));
      setSelectedTrackId(tracks[0]?.id || "");
      setActiveSamplerTrackId(tracks.find((t) => t.type === "sampler")?.id || null);
      setDawBars(bars);
      setProjectBpm(bpm);
      setTempoMapStateRaw(null);
      setSwing(swing);
      setTimeSignature(timeSignature);
      setMarkers(markers);
      setAutomation([]);
      setAutomationMode("read");
      setAutomationClips([]);
      setMacros([]);
      setModRoutes([]);
      setParameterLinks([]);
      setChordTrack(chordTrackDefaults());
      setGrooveTemplates([]);
      setControllers([]);
      setCountInBars(0);
      setLoopRegion({ enabled: false, startBeat: 0, endBeat: Math.min(totalBeats, 16) });
      setLastMixReport(null);
      setLauncherScenes([]);
      setLauncherPerformanceMode(false);
      setSelectedPatternByTrack({});
      setLauncherSnapshot({ active: [], pending: [], performanceMode: false, quantizeBeats: 4 });
      transport?.resetLauncher();
      transport?.setPerformanceMode(false);

      // Reset FX buses and the active Fusion graph to pristine defaults.
      const defaultBuses = createDefaultFxBuses();
      const defaultGraph = JSON.parse(JSON.stringify(FX_PRESETS[0].graph)) as FxGraphState;
      setFxBuses(defaultBuses);
      setActiveFxBusId(defaultBuses[0].id);
      setFxGraph(defaultGraph);
      audioEngine.setBpm(bpm, defaultGraph);
      audioEngine.compileGraph(defaultGraph, bpm);
      audioEngine.syncFxBuses(defaultBuses, bpm);

      const kit = template.drumKit || "trap-808";
      setDrumKit(kit);
      setDrumKitLanes({});
      const ctx = audioEngine.ensureContext();
      loadDrumKitFromHub(ctx, BRIDGE_URL, kit).catch(() => {});

      return {
        id: template.id,
        name: template.name,
        bars,
        bpm,
        swing,
        timeSignature,
        markers: markers.length,
        trackCount: tracks.length,
      };
    },
    []
  );
  const applyTemplateCoreRef = useRef(applyTemplateCore);
  applyTemplateCoreRef.current = applyTemplateCore;

  // Keep freshest unlimited multi-track DAW arrangement state accessible to DawTransport
  const dawRef = useRef({
    bpm: projectBpm,
    tempoMap: effectiveTempoMap,
    bars: dawBars,
    quantize,
    isRecordingPattern,
    slices,
    tracks: dawTracks,
    selectedTrackId,
    playbackSpeed,
    loopRegion,
    swing,
    metronome,
    fxBuses,
    controllers,
    activeFxBusId,
    drumKit,
    drumKitLanes,
    timeSignature,
    automation,
    automationMode,
    automationClips,
    macros,
    modRoutes,
    parameterLinks,
    chordTrack,
    grooveTemplates,
    markers,
    countInBars,
    launcherScenes,
    launcherQuantize,
    launcherPerformanceMode,
    launcher: {
      scenes: launcherScenes,
      quantizeBeats: launcherQuantize,
      performanceMode: launcherPerformanceMode,
    } as LauncherState,
    launcherPerformance: undefined as ReturnType<DawTransport["getLauncherPerformance"]> | undefined,
    folders: trackFolders,

    mix,
  });
  dawRef.current = {
    bpm: projectBpm,
    tempoMap: effectiveTempoMap,
    bars: dawBars,
    quantize,
    isRecordingPattern,
    slices,
    tracks: dawTracks,
    selectedTrackId,
    playbackSpeed,
    loopRegion,
    swing,
    metronome,
    fxBuses,
    controllers,
    activeFxBusId,
    drumKit,
    drumKitLanes,
    timeSignature,
    automation,
    automationMode,
    automationClips,
    macros,
    modRoutes,
    parameterLinks,
    chordTrack,
    grooveTemplates,
    markers,
    countInBars,
    launcherScenes,
    launcherQuantize,
    launcherPerformanceMode,
    launcher: {
      scenes: launcherScenes,
      quantizeBeats: launcherQuantize,
      performanceMode: launcherPerformanceMode,
    } satisfies LauncherState,
    launcherPerformance: dawTransportRef.current?.getLauncherPerformance(),
    folders: trackFolders,

    mix,
  };

  // First return bus = the bus tracks route to when no explicit bus is set.
  // Kept in a ref so async callbacks (e.g. the Spotify per-track project load)
  // target the current default bus instead of a stale id.
  if (fxBuses[0]) defaultFxBusIdRef.current = fxBuses[0].id;

  // Sync edits in Fusion Node Editor back into the active FX Return Bus.
  // Never mirror across a bus switch: switching buses updates `activeFxBusId`
  // and `fxGraph` in one batch, and writing the previous graph into the newly
  // selected bus is what stranded chains on the wrong bus.
  useEffect(() => {
    const prev = lastFxMirrorRef.current;
    lastFxMirrorRef.current = { busId: activeFxBusId, graph: fxGraph };
    if (!prev || prev.busId !== activeFxBusId) return;
    setFxBuses((prevBuses) =>
      prevBuses.map((b) =>
        b.id === activeFxBusId && b.graph !== fxGraph ? { ...b, graph: fxGraph } : b
      )
    );
  }, [fxGraph, activeFxBusId]);

  // Live performance bus for keyboard/pad chops: the same channel strip,
  // fader, pan and width as sequenced playback, routed to the sampler track's
  // FX bus or the master. Rebuilt only when routing/width changes.
  const liveSampler = dawTracks.find((t) => t.type === "sampler");
  const samplerRoutingKey = liveSampler
    ? `${liveSampler.id}:${liveSampler.fxBusId || ""}:${liveSampler.sendToFx ? 1 : 0}:${liveSampler.stereoWidth ?? 1}`
    : "";
  const busIdKey = fxBuses.map((b) => b.id).join(",");
  const groupTopologyKey = mix.routing ? routingTopologySignature(mix.routing) : "";
  const manualBusRef = useRef<LiveTrackBus | null>(null);

  // Keep the live multi-bus graph in sync with the bus rack. Offline bounce
  // already routed per fxBusId; this makes live playback match it.
  useEffect(() => {
    audioEngine.syncFxBuses(fxBuses, projectBpm);
  }, [fxBuses, projectBpm]);

  // Native-only failures must be visible: a creative node that cannot run
  // never falls back to a dry passthrough.
  useEffect(() => {
    audioEngine.onCreativeFxError = (error) => {
      flashStatus(`Creative FX unavailable: ${error.message}`);
    };
    return () => {
      audioEngine.onCreativeFxError = undefined;
    };
  }, [flashStatus]);

  useEffect(() => {
    const sampler = dawRef.current.tracks.find((t) => t.type === "sampler");
    if (manualBusRef.current) {
      disposeLiveTrackBus(manualBusRef.current);
      manualBusRef.current = null;
    }
    if (!sampler) {
      audioEngine.setDefaultDest(audioEngine.getMasterOutput());
      return;
    }
    const defaultBusId =
      sampler.fxBusId && sampler.fxBusId !== "dry"
        ? sampler.fxBusId
        : sampler.sendToFx
          ? fxBuses[0]?.id || "fx-1"
          : "dry";
    const target =
      defaultBusId === "dry"
        ? audioEngine.getMasterOutput()
        : audioEngine.getBusInput(defaultBusId) ??
          (sampler.sendToFx ? audioEngine.getFxInput() : audioEngine.getMasterOutput());
    if (!target) return;
    const ctx = audioEngine.ensureContext();
    const masterDest = audioEngine.getMasterOutput();
    if (!masterDest) return;
    const fxTarget = target !== masterDest ? target : null;
    const current = latestRef.current;
    const plan = computeRoutingPlan(current.dawTracks, current.mix);
    const rebuiltGroups = mixerEngine.syncLiveGroups(
      ctx,
      masterDest,
      plan.routing,
      current.mix.strips,
      plan
    );
    void rebuiltGroups;
    const strip = current.mix.strips[sampler.id] || defaultChannelStrip(sampler.id);
    const bus = createLiveTrackBus(
      ctx,
      masterDest,
      fxTarget,
      sampler.volume * (plan.vcaGain.get(sampler.id) ?? 1),
      sampler.pan,
      sampler.stereoWidth ?? 1,
      fxTarget ? 1 : 0,
      strip,
      sampler.id,
      `manual:${sampler.id}`,
      plan.connectionsBySource.get(sampler.id) ?? [],
      plan.delaysByConnectionId,
      (targetId) =>
        targetId === "master"
          ? masterDest
          : mixerEngine.getLiveGroupInput(targetId) ?? masterDest
    );
    manualBusRef.current = bus;
    audioEngine.setDefaultDest(bus.input);
    return () => {
      disposeLiveTrackBus(bus);
      if (manualBusRef.current === bus) manualBusRef.current = null;
      audioEngine.setDefaultDest(audioEngine.getMasterOutput());
    };
    // Routing/width changes rebuild; fader/strip edits are applied below without
    // tearing down the chain. FX graph param edits reuse the same bus input, so
    // only the bus count participates here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busIdKey, projectBpm, samplerRoutingKey, groupTopologyKey]);

  // Keep the performance bus level/pan and channel strip in sync with the mix.
  useEffect(() => {
    const bus = manualBusRef.current;
    const sampler = dawTracks.find((t) => t.type === "sampler");
    if (!bus || !sampler) return;
    const ctx = audioEngine.getContext();
    if (!ctx) return;
    const at = ctx.currentTime;
    const strip = mix.strips[sampler.id] || defaultChannelStrip(sampler.id);
    const plan = computeRoutingPlan(dawTracks, mix);
    const volume = Math.max(
      0,
      Math.min(1.5, sampler.volume * (plan.vcaGain.get(sampler.id) ?? 1))
    );
    bus.routingConnections = plan.connectionsBySource.get(sampler.id) ?? [];
    bus.routingDelays = plan.delaysByConnectionId;
    bus.node.gain.setTargetAtTime(volume, at, 0.02);
    bus.panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, sampler.pan)), at, 0.02);
    bus.stripRef = strip;
    mixerEngine.getLiveChannel(ctx, sampler.id, strip, volume, bus.channelKey);
  }, [mix, dawTracks]);

  // Guard against a stale active bus id (e.g. a restored session whose active
  // bus was later removed): edits would otherwise be mirrored into no bus at all.
  useEffect(() => {
    if (fxBuses.length === 0) return;
    if (fxBuses.some((b) => b.id === activeFxBusId)) return;
    const fallback = fxBuses[0];
    setActiveFxBusId(fallback.id);
    setFxGraph(fallback.graph);
    audioEngine.compileGraph(fallback.graph, projectBpm);
  }, [fxBuses, activeFxBusId, projectBpm]);

  // Keep one channel strip per DAW track as tracks are added/removed/restored.
  useEffect(() => {
    setMix((prev) => {
      const nextIds = dawTracks.map((t) => t.id).sort().join("|");
      const prevIds = Object.keys(prev.strips).sort().join("|");
      if (nextIds === prevIds) return prev;
      return ensureMixState(prev, dawTracks);
    });
  }, [dawTracks]);

  // Push master-strip edits into the live master chain (trim / limiter / mono / dim).
  useEffect(() => {
    audioEngine.setMasterStrip(mix.master);
  }, [mix.master]);

  // Live reverb + delay sends behind the channel send knobs.
  useEffect(() => {
    try {
      const ctx = audioEngine.ensureContext();
      const master = audioEngine.getMasterOutput();
      if (master) mixerEngine.syncReturns(ctx, master, mix.returns);
    } catch {
      // Audio context unavailable (e.g. restricted iframe); bounces still work.
    }
  }, [mix.returns]);

  const captureHistorySnapshot = useCallback((): HistorySnapshot => {
    const d = dawRef.current;
    return {
      dawTracks: JSON.parse(JSON.stringify(d.tracks)) as DawTrack[],
      dawBars: d.bars,
      loopRegion: { ...d.loopRegion },
      swing: d.swing,
      bpm: d.bpm,
      tempoMap: JSON.parse(JSON.stringify(d.tempoMap)) as TempoMap,
      playbackSpeed: d.playbackSpeed,
      slices: JSON.parse(JSON.stringify(d.slices)) as Slice[],
      fxBuses: JSON.parse(JSON.stringify(d.fxBuses)) as FxBus[],
      activeFxBusId: d.activeFxBusId,
      controllers: JSON.parse(JSON.stringify(d.controllers)) as ModController[],
      drumKit: d.drumKit,
      drumKitLanes: { ...d.drumKitLanes },
      selectedTrackId: d.selectedTrackId,
      automation: JSON.parse(JSON.stringify(d.automation)) as AutomationLane[],
      automationMode: d.automationMode,
      automationClips: JSON.parse(JSON.stringify(d.automationClips)) as AutomationClip[],
      macros: JSON.parse(JSON.stringify(d.macros)) as MacroKnob[],
      modRoutes: JSON.parse(JSON.stringify(d.modRoutes)) as ModRoute[],
      parameterLinks: JSON.parse(JSON.stringify(d.parameterLinks)) as ParameterLink[],
      chordTrack: JSON.parse(JSON.stringify(d.chordTrack)) as ChordTrackState,
      grooveTemplates: JSON.parse(JSON.stringify(d.grooveTemplates)) as GrooveTemplate[],
      markers: JSON.parse(JSON.stringify(d.markers)) as Marker[],
      timeSignature: { ...d.timeSignature },
      countInBars: d.countInBars,

      mix: JSON.parse(JSON.stringify(d.mix)) as MixState,
      launcherScenes: JSON.parse(JSON.stringify(d.launcherScenes || [])) as LauncherScene[],
      launcherQuantize: d.launcherQuantize,
      launcherPerformanceMode: d.launcherPerformanceMode,
      folders: JSON.parse(JSON.stringify(d.folders || [])) as TrackFolder[],
    };
  }, []);

  const applyHistorySnapshot = useCallback((snap: HistorySnapshot) => {
    setDawTracks(snap.dawTracks);
    setDawBars(snap.dawBars);
    setLoopRegion(snap.loopRegion);
    setSwing(snap.swing);
    setProjectBpm(clampProjectBpm(snap.bpm));
    applyTempoMap(snap.tempoMap, {
      bpm: clampProjectBpm(snap.bpm),
      totalBeats: meterTotalBeats(snap.dawBars, snap.timeSignature || { numerator: 4, denominator: 4 }),
    });
    setSlices(snap.slices);
    setFxBuses(snap.fxBuses);
    setActiveFxBusId(snap.activeFxBusId);
    setControllers(snap.controllers);
    setDrumKitLanes(snap.drumKitLanes || {});
    setAutomation(snap.automation || []);
    setAutomationMode(sanitizeAutomationMode(snap.automationMode));
    setAutomationClips(snap.automationClips || []);
    setMacros(snap.macros || []);
    setModRoutes(snap.modRoutes || []);
    setParameterLinks(snap.parameterLinks || []);
    setChordTrack(sanitizeChordTrack(snap.chordTrack));
    setGrooveTemplates(snap.grooveTemplates || []);
    setMarkers(snap.markers || []);
    setTimeSignature(snap.timeSignature || { numerator: 4, denominator: 4 });
    setCountInBars(snap.countInBars ?? 0);
    setLauncherScenes(snap.launcherScenes || []);
    setLauncherQuantize(clampLauncherQuantum(snap.launcherQuantize, 4));
    setLauncherPerformanceMode(Boolean(snap.launcherPerformanceMode));
    if (dawTransportRef.current) {
      dawTransportRef.current.setPerformanceMode(Boolean(snap.launcherPerformanceMode));
    }

    if (snap.mix) setMix(ensureMixState(snap.mix, snap.dawTracks));
    setTrackFolders(snap.folders || []);
    setPlaybackSpeed(clampPlaybackSpeed(snap.playbackSpeed));
    audioEngine.setPlaybackSpeed(clampPlaybackSpeed(snap.playbackSpeed));
    if (
      snap.drumKit &&
      (snap.drumKit !== dawRef.current.drumKit ||
        JSON.stringify(snap.drumKitLanes || {}) !== JSON.stringify(dawRef.current.drumKitLanes || {}))
    ) {
      setDrumKit(snap.drumKit);
      restoreDrumKitState(snap.drumKit, snap.drumKitLanes).catch(() => {});
    }
    const activeGraph =
      snap.fxBuses.find((b) => b.id === snap.activeFxBusId)?.graph ?? snap.fxBuses[0]?.graph;
    if (activeGraph) {
      setFxGraph(activeGraph);
      audioEngine.compileGraph(activeGraph, snap.bpm);
    }
    // The snapshot may reference a track that no longer exists (undo of add).
    setSelectedTrackId((current) => {
      const prefer = snap.selectedTrackId || current;
      return snap.dawTracks.some((t) => t.id === prefer) ? prefer : snap.dawTracks[0]?.id || current;
    });
  }, [restoreDrumKit, applyTempoMap]);

  const pushUndoSnapshot = useCallback(() => {
    lastAutoUndoRef.current = Date.now();
    const snap = captureHistorySnapshot();
    setUndoStack((prev) => [...prev.slice(-59), snap]);
    setRedoStack([]);
  }, [captureHistorySnapshot]);

  /**
   * Coalesced undo for continuous gestures (clip/piano-roll drags, velocity
   * painting, automation points). Components already push one snapshot when a
   * gesture starts; this bounds the stack for the auto-pushes that continuous
   * onUpdateTrack calls trigger, instead of recording every mousemove.
   */
  const pushAutoUndo = useCallback(() => {
    const now = Date.now();
    if (now - lastAutoUndoRef.current < 700) return;
    pushUndoSnapshot();
  }, [pushUndoSnapshot]);

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const last = undoStack[undoStack.length - 1];
    // Capture the outgoing state before applying the snapshot.
    setRedoStack((r) => [...r.slice(-59), captureHistorySnapshot()]);
    setUndoStack((prev) => prev.slice(0, -1));
    applyHistorySnapshot(last);
    flashStatus("Undo");
  }, [undoStack, captureHistorySnapshot, applyHistorySnapshot, flashStatus]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack((u) => [...u.slice(-59), captureHistorySnapshot()]);
    setRedoStack((prev) => prev.slice(0, -1));
    applyHistorySnapshot(next);
    flashStatus("Redo");
  }, [redoStack, captureHistorySnapshot, applyHistorySnapshot, flashStatus]);

  // --- Pattern library / clips / scenes ---------------------------------
  const patternTotalBeats = useCallback(
    () => meterTotalBeats(dawRef.current.bars, dawRef.current.timeSignature),
    []
  );

  const handleSelectPattern = useCallback((trackId: string, patternId: string) => {
    setSelectedPatternByTrack((prev) => ({ ...prev, [trackId]: patternId }));
    setDawTracks((prev) =>
      prev.map((track) =>
        track.id === trackId ? { ...track, activePatternId: patternId } : track
      )
    );
  }, []);

  const handleCreatePattern = useCallback(
    (trackId: string, fromTrack: boolean) => {
      const track = dawRef.current.tracks.find((entry) => entry.id === trackId);
      if (!track) return;
      pushUndoSnapshot();
      const pattern = createPattern(track, {
        fromTrack,
        totalBeats: patternTotalBeats(),
        beatsPerBar: beatsPerBar(dawRef.current.timeSignature),
        stepsPerBar: beatsPerBar(dawRef.current.timeSignature) * 4,
      });
      setDawTracks((prev) =>
        prev.map((entry) =>
          entry.id === trackId
            ? {
                ...entry,
                patterns: [...(entry.patterns || []), pattern],
                activePatternId: pattern.id,
              }
            : entry
        )
      );
      setSelectedPatternByTrack((prev) => ({ ...prev, [trackId]: pattern.id }));
      flashStatus(`Created pattern "${pattern.name}" on ${track.name}`);
    },
    [flashStatus, patternTotalBeats, pushUndoSnapshot]
  );

  const handleDuplicatePattern = useCallback(
    (trackId: string, patternId: string) => {
      const track = dawRef.current.tracks.find((entry) => entry.id === trackId);
      const pattern = track ? findPattern(track, patternId) : null;
      if (!track || !pattern) return;
      pushUndoSnapshot();
      const copy = duplicatePattern(pattern, track.patterns || []);
      setDawTracks((prev) =>
        prev.map((entry) =>
          entry.id === trackId
            ? {
                ...entry,
                patterns: [...(entry.patterns || []), copy],
                activePatternId: copy.id,
              }
            : entry
        )
      );
      setSelectedPatternByTrack((prev) => ({ ...prev, [trackId]: copy.id }));
      flashStatus(`Duplicated "${pattern.name}" → "${copy.name}"`);
    },
    [flashStatus, pushUndoSnapshot]
  );

  const handleRenamePattern = useCallback(
    (trackId: string, patternId: string, name: string) => {
      pushUndoSnapshot();
      setDawTracks((prev) =>
        prev.map((track) =>
          track.id === trackId
            ? {
                ...track,
                patterns: (track.patterns || []).map((pattern) =>
                  pattern.id === patternId ? renamePattern(pattern, name) : pattern
                ),
              }
            : track
        )
      );
      flashStatus("Pattern renamed");
    },
    [flashStatus, pushUndoSnapshot]
  );

  const handleDeletePattern = useCallback(
    (trackId: string, patternId: string) => {
      const track = dawRef.current.tracks.find((entry) => entry.id === trackId);
      if (!track) return;
      pushUndoSnapshot();
      const result = removePattern(track.patterns || [], track.patternClips || [], patternId);
      setDawTracks((prev) =>
        prev.map((entry) =>
          entry.id === trackId
            ? {
                ...entry,
                patterns: result.patterns,
                patternClips: result.patternClips,
                activePatternId:
                  entry.activePatternId === patternId
                    ? result.patterns[0]?.id
                    : entry.activePatternId,
              }
            : entry
        )
      );
      setLauncherScenes((prev) =>
        prev.map((scene) => {
          const slots = { ...scene.slots };
          for (const [trackKey, slot] of Object.entries(slots)) {
            if (slot?.patternId === patternId) slots[trackKey] = { ...slot, patternId: null };
          }
          return { ...scene, slots };
        })
      );
      setSelectedPatternByTrack((prev) => {
        const next = { ...prev };
        if (next[trackId] === patternId) {
          if (result.patterns[0]) next[trackId] = result.patterns[0].id;
          else delete next[trackId];
        }
        return next;
      });
      flashStatus(
        `Deleted pattern (${result.removedClipIds.length} clip${
          result.removedClipIds.length === 1 ? "" : "s"
        } removed)`
      );
    },
    [flashStatus, pushUndoSnapshot]
  );

  const handleConvertTrackToPatterns = useCallback(
    (trackId: string, patternId: string) => {
      const track = dawRef.current.tracks.find((entry) => entry.id === trackId);
      if (!track) return;
      pushUndoSnapshot();
      const totalBeats = patternTotalBeats();
      const existing = findPattern(track, patternId);
      const fallback = existing
        ? null
        : createPattern(track, {
            fromTrack: true,
            totalBeats,
            beatsPerBar: beatsPerBar(dawRef.current.timeSignature),
            stepsPerBar: beatsPerBar(dawRef.current.timeSignature) * 4,
          });
      const targetId = existing?.id || fallback!.id;
      setDawTracks((prev) =>
        prev.map((entry) => {
          if (entry.id !== trackId) return entry;
          const patterns = fallback ? [...(entry.patterns || []), fallback] : entry.patterns || [];
          const pattern = patterns.find((candidate) => candidate.id === targetId);
          if (!pattern) return entry;
          const clip = makePatternClip(entry.id, pattern.id, 0, totalBeats, {
            loop: true,
            name: pattern.name,
            color: pattern.color,
          });
          return {
            ...entry,
            patterns,
            patternClips: [clip],
            activePatternId: pattern.id,
          };
        })
      );
      setSelectedPatternByTrack((prev) => ({ ...prev, [trackId]: targetId }));
      flashStatus(`Arrangement now plays patterns on ${track.name}`);
    },
    [flashStatus, patternTotalBeats, pushUndoSnapshot]
  );

  const handleAddPatternClip = useCallback(
    (trackId: string, patternId: string, startBeat: number) => {
      const track = dawRef.current.tracks.find((entry) => entry.id === trackId);
      const pattern = track ? findPattern(track, patternId) : null;
      if (!track || !pattern) return;
      const totalBeats = patternTotalBeats();
      const start = Math.max(0, Math.min(totalBeats - 0.25, Number(startBeat) || 0));
      const end = Math.min(totalBeats, start + patternLengthBeats(pattern));
      const clip = makePatternClip(trackId, patternId, start, Math.max(start + 0.25, end), {
        loop: true,
        name: pattern.name,
        color: pattern.color,
      });
      setDawTracks((prev) =>
        prev.map((entry) =>
          entry.id === trackId
            ? {
                ...entry,
                patternClips: normalizePatternClips(
                  [...(entry.patternClips || []), clip],
                  totalBeats
                ),
              }
            : entry
        )
      );
      flashStatus(`Placed "${pattern.name}" at beat ${clip.startBeat}`);
    },
    [flashStatus, patternTotalBeats]
  );

  const handleUpdatePatternClip = useCallback(
    (trackId: string, clipId: string, patch: Partial<PatternClip>) => {
      setDawTracks((prev) =>
        prev.map((track) =>
          track.id === trackId
            ? {
                ...track,
                patternClips: (track.patternClips || []).map((clip) =>
                  clip.id === clipId ? updatePatternClip(clip, patch) : clip
                ),
              }
            : track
        )
      );
    },
    []
  );

  const handleRemovePatternClip = useCallback(
    (trackId: string, clipId: string) => {
      pushUndoSnapshot();
      setDawTracks((prev) =>
        prev.map((track) =>
          track.id === trackId
            ? {
                ...track,
                patternClips: (track.patternClips || []).filter((clip) => clip.id !== clipId),
              }
            : track
        )
      );
    },
    [pushUndoSnapshot]
  );

  const handleSetClipAutomation = useCallback(
    (trackId: string, clipId: string, lanes: AutomationLane[] | null) => {
      setDawTracks((prev) =>
        prev.map((track) =>
          track.id === trackId
            ? {
                ...track,
                patternClips: (track.patternClips || []).map((clip) => {
                  if (clip.id !== clipId) return clip;
                  if (lanes === null) {
                    const { automation: _automation, ...rest } = clip;
                    return rest;
                  }
                  return {
                    ...clip,
                    automation: lanes.map((lane) => ({
                      ...lane,
                      points: lane.points.map((point) => ({ ...point })),
                    })),
                  };
                }),
              }
            : track
        )
      );
    },
    []
  );

  const handleUpdatePatternAutomation = useCallback(
    (trackId: string, patternId: string, lanes: AutomationLane[]) => {
      setDawTracks((prev) =>
        prev.map((track) =>
          track.id === trackId
            ? {
                ...track,
                patterns: (track.patterns || []).map((pattern) =>
                  pattern.id === patternId
                    ? { ...pattern, automation: lanes, updatedAt: Date.now() }
                    : pattern
                ),
              }
            : track
        )
      );
    },
    []
  );

  const handleAddScene = useCallback(() => {
    pushUndoSnapshot();
    setLauncherScenes((prev) => [
      ...prev,
      createScene(`Scene ${prev.length + 1}`, dawRef.current.tracks, prev.length),
    ]);
  }, [pushUndoSnapshot]);

  const handleRenameScene = useCallback(
    (sceneId: string, name: string) => {
      setLauncherScenes((prev) =>
        prev.map((scene) =>
          scene.id === sceneId
            ? { ...scene, name: (name || "").trim().slice(0, 80) || scene.name }
            : scene
        )
      );
    },
    []
  );

  const handleDeleteScene = useCallback(
    (sceneId: string) => {
      pushUndoSnapshot();
      if (launcherSnapshot.active.some((slot) => slot.sceneId === sceneId)) {
        dawTransportRef.current?.stopAllClips();
      }
      setLauncherScenes((prev) => prev.filter((scene) => scene.id !== sceneId));
    },
    [launcherSnapshot.active, pushUndoSnapshot]
  );

  const handleSetSceneSlotPattern = useCallback(
    (trackId: string, sceneId: string, patternId: string | null) => {
      setLauncherScenes((prev) =>
        prev.map((scene) =>
          scene.id === sceneId
            ? {
                ...scene,
                slots: {
                  ...scene.slots,
                  [trackId]: { ...(scene.slots[trackId] || {}), patternId },
                },
              }
            : scene
        )
      );
    },
    []
  );

  const handleSetSceneFollow = useCallback(
    (trackId: string, sceneId: string, follow: FollowActionConfig | undefined) => {
      setLauncherScenes((prev) =>
        prev.map((scene) => {
          if (scene.id !== sceneId) return scene;
          const current = scene.slots[trackId] || { patternId: null };
          const next = { ...current };
          if (follow) next.follow = follow;
          else delete next.follow;
          return { ...scene, slots: { ...scene.slots, [trackId]: next } };
        })
      );
    },
    []
  );

  const handleLaunchScene = useCallback(
    (sceneId: string) => {
      try {
        dawTransportRef.current?.launchScene(sceneId);
        setIsDawPlaying(true);
        flashStatus("Scene launched");
      } catch (err: any) {
        flashStatus(`Could not launch scene: ${err?.message || err}`);
      }
    },
    [flashStatus]
  );

  const handleLaunchSlot = useCallback(
    (trackId: string, sceneId: string) => {
      try {
        dawTransportRef.current?.launchSlot(trackId, sceneId);
        setIsDawPlaying(true);
      } catch (err: any) {
        flashStatus(`Could not launch clip: ${err?.message || err}`);
      }
    },
    [flashStatus]
  );

  const handleStopTrackClip = useCallback((trackId: string) => {
    dawTransportRef.current?.stopTrack(trackId);
  }, []);

  const handleStopAllClips = useCallback(() => {
    dawTransportRef.current?.stopAllClips();
    flashStatus("Stopped all clips");
  }, [flashStatus]);

  const handleSetLauncherQuantize = useCallback((beats: number) => {
    setLauncherQuantize(clampLauncherQuantum(beats, 4));
  }, []);

  const handleToggleLauncherPerformance = useCallback(() => {
    const next = !launcherPerformanceMode;
    setLauncherPerformanceMode(next);
    dawTransportRef.current?.setPerformanceMode(next);
    flashStatus(next ? "Performance mode: launcher only" : "Performance mode off — arrangement plays under clips");
  }, [flashStatus, launcherPerformanceMode]);

  const handleCaptureLauncherScene = useCallback(() => {
    pushUndoSnapshot();
    const active = launcherSnapshot.active.map((slot) => ({
      trackId: slot.trackId,
      patternId: slot.patternId,
    }));
    const scene = captureSceneAtBeat(
      dawRef.current.tracks,
      launcherScenes,
      readPlayheadBeat(),
      `Scene ${launcherScenes.length + 1}`,
      active
    );
    setLauncherScenes((prev) => [...prev, scene]);
    flashStatus("Captured scene from the playhead");
  }, [flashStatus, launcherScenes, launcherSnapshot.active, pushUndoSnapshot]);
  const automationLanesRef = useRef(automation);
  automationLanesRef.current = automation;
  const automationModeRef = useRef(automationMode);
  automationModeRef.current = automationMode;
  const automationRecorderRef = useRef<AutomationRecorder | null>(null);
  const automationTouchTimersRef = useRef(new Map<string, number>());
  const automationWasRunningRef = useRef(false);

  /**
   * Records a live control movement into the drawn envelope according to the
   * selected automation mode. Returns the beat that was written so the UI can
   * show a readout. Read mode is a strict no-op.
   */
  const recordLiveAutomation = useCallback(
    (
      trackId: string,
      param: AutomationLane["param"],
      value: number,
      phase: "begin" | "move" | "end" = "move"
    ): { recorded: boolean; beat: number } => {
      const mode = automationModeRef.current;
      const transport = dawTransportRef.current;
      if (mode === "read" || !transport?.isRunning() || transport.isCountingIn()) {
        return { recorded: false, beat: 0 };
      }
      const beat = transport.getCurrentBeat();
      let recorder = automationRecorderRef.current;
      if (!recorder || recorder.getMode() !== mode) {
        recorder = new AutomationRecorder(automationLanesRef.current, mode, {
          quantizeBeats: 0.25,
        });
        automationRecorderRef.current = recorder;
      }
      if (phase === "begin") recorder.beginTouch(trackId, param, beat, value);
      else if (phase === "end") recorder.endTouch(trackId, param, beat);
      else recorder.write(trackId, param, beat, value);
      setAutomation(recorder.getLanes());
      return { recorded: true, beat };
    },
    []
  );

  /** Starts a recording pass when the transport starts in a write mode. */
  const beginAutomationPass = useCallback(() => {
    const mode = automationModeRef.current;
    if (mode === "read") return;
    automationRecorderRef.current = new AutomationRecorder(automationLanesRef.current, mode, {
      quantizeBeats: 0.25,
    });
  }, []);

  /** Finalizes the pass and commits the recorded lanes (one undo step). */
  const finishAutomationPass = useCallback(() => {
    const recorder = automationRecorderRef.current;
    if (!recorder) return;
    const lanes = recorder.stop();
    automationRecorderRef.current = null;
    if (recorder.getMode() !== "read") {
      setAutomation(lanes);
    }
  }, []);

  /** Touch-mode release helper: end the gesture 220 ms after the last move. */
  const scheduleAutomationRelease = useCallback(
    (trackId: string, param: AutomationLane["param"]) => {
      if (automationModeRef.current !== "touch") return;
      const key = `${trackId}:${param}`;
      const timers = automationTouchTimersRef.current;
      const existing = timers.get(key);
      if (existing !== undefined) window.clearTimeout(existing);
      timers.set(
        key,
        window.setTimeout(() => {
          timers.delete(key);
          recordLiveAutomation(trackId, param, 0, "end");
        }, 220)
      );
    },
    [recordLiveAutomation]
  );

  useEffect(() => {
    // Latch mode needs the clock to keep writing after the control is released.
    if (automationMode !== "latch") return;
    const timer = window.setInterval(() => {
      const recorder = automationRecorderRef.current;
      const transport = dawTransportRef.current;
      if (!recorder || !transport?.isRunning()) return;
      recorder.tick(transport.getCurrentBeat());
      setAutomation(recorder.getLanes());
    }, 60);
    return () => window.clearInterval(timer);
  }, [automationMode]);

  // If the transport stops from anywhere (loop disabled end-of-song, external
  // stop, unmount), commit the recorded pass exactly once.
  useEffect(() => {
    const running = isDawPlaying;
    if (automationWasRunningRef.current && !running) finishAutomationPass();
    automationWasRunningRef.current = running;
  }, [isDawPlaying, finishAutomationPass]);
  useEffect(() => {
    const transport = new DawTransport(
      () => dawRef.current,
      (beat, step16) => {
        // Audio scheduling runs at 20 ms, but the UI only needs ~30 fps. Updating
        // React state at 50 Hz re-renders the entire 2,700-line studio shell and
        // was a major source of heat / CPU load during playback.
        const now = performance.now();
        if (now - lastDawUiRef.current < 33) return;
        lastDawUiRef.current = now;
        // Written to an external store instead of React state: only the small
        // playhead leaves subscribe, so playback no longer re-renders the shell.
        playheadStore.set(beat, step16);

        // Apply drawn FX-node automation on the same transport tick. Only
        // parameters with an enabled lane are written, and the graph engine
        // ignores unchanged values, so this is cheap during normal playback.
        const live = latestRef.current;
        const applyGraphAutomation = (
          graph: FxGraphState,
          busId: string | null
        ) => {
          if (!graph.paramAutomation || graph.paramAutomation.length === 0) return;
          for (const node of graph.nodes) {
            const params = effectiveNodeParamsAtBeat(node, graph, beat);
            if (params === node.params) continue;
            if (busId) audioEngine.updateBusNodeParams(busId, node.id, params);
            else audioEngine.updateNodeParams(node.id, params);
          }
        };
        applyGraphAutomation(live.fxGraph, null);
        for (const bus of live.fxBuses) applyGraphAutomation(bus.graph, bus.id);
      }
    );
    transport.setLauncherChangeHandler((snapshot) => setLauncherSnapshot(snapshot));
    dawTransportRef.current = transport;
    return () => {
      transport.stop();
      audioEngine.stopLiveFx();
      dawTransportRef.current = null;
      playheadStore.reset();
    };
  }, []);

  const recordSliceHit = useCallback((sliceIndex: number, chromaticOffset = 0, velocity = 1) => {
    const d = dawRef.current;
    const transport = dawTransportRef.current;
    if (!d.isRecordingPattern || !transport?.isRunning() || transport.isCountingIn()) return;
    const rawBeat = transport.getCurrentBeat();
    const snapped = quantizeBeat(rawBeat, d.quantize, meterTotalBeats(d.bars, d.timeSignature));
    const ev: SequencerEvent = {
      id: `ev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      sliceIndex,
      beatStart: snapped,
      durationBeats: 0.5,
      chromaticOffset,
      velocity,
    };
    const activeSamplerIdNow = activeSamplerTrackRef.current?.id || null;
    setDawTracks((prev) => {
      const target =
        (activeSamplerIdNow ? prev.find((t) => t.id === activeSamplerIdNow && t.type === "sampler") : null) ||
        prev.find((t) => t.id === d.selectedTrackId && t.type === "sampler") ||
        prev.find((t) => t.type === "sampler");
      if (!target) return prev;
      return prev.map((t) =>
        t.id === target.id ? { ...t, events: [...(t.events || []), ev] } : t
      );
    });
  }, []);

  const handleToggleDawPlay = useCallback(() => {
    const t = dawTransportRef.current;
    if (!t) return;
    if (t.isRunning()) {
      t.pause();
      finishAutomationPass();
      // The 30 fps UI throttle can swallow the transport's final emit, which
      // left the playhead visually ahead of the actual paused position.
      lastDawUiRef.current = 0;
      playheadStore.set(t.getCurrentBeat(), stepInBar(t.getCurrentBeat(), dawRef.current.timeSignature));
      setIsDawPlaying(false);
      setIsRecordingPattern(false);
      audioEngine.stopAllVoices();
      flashStatus("Paused");
    } else {
      if (automationModeRef.current !== "read") {
        pushUndoSnapshot();
        beginAutomationPass();
      }
      t.start();
      setIsDawPlaying(true);
      const countIn = dawRef.current.countInBars;
      const atStart = t.getCurrentBeat() <= (dawRef.current.loopRegion?.enabled ? dawRef.current.loopRegion.startBeat : 0) + 0.001;
      flashStatus(
        countIn > 0 && atStart
          ? `Count-in: ${countIn} bar${countIn > 1 ? "s" : ""} — playing arrangement`
          : "Playing arrangement"
      );
      // Playback also fills the render cache: if sections are missing, start
      // caching immediately in the background instead of waiting for a click.
      autoRenderKickRef.current(true);
    }
  }, [flashStatus, finishAutomationPass, beginAutomationPass, pushUndoSnapshot]);

  const handleStopRewind = useCallback(() => {
    const t = dawTransportRef.current;
    if (!t) return;
    t.stop();
    finishAutomationPass();
    // Transport rewinds to the loop start and emits once, but the throttled
    // callback may drop that emit — force the UI playhead back explicitly.
    lastDawUiRef.current = 0;
    playheadStore.set(t.getCurrentBeat(), stepInBar(t.getCurrentBeat(), dawRef.current.timeSignature));
    setIsDawPlaying(false);
    setIsRecordingPattern(false);
    audioEngine.stopAllVoices();
    flashStatus("Stopped & rewound");
  }, [flashStatus, finishAutomationPass]);

  const handleSeekBeat = useCallback((beat: number) => {
    dawTransportRef.current?.seekToBeat(beat);
    playheadStore.set(beat, stepInBar(beat, dawRef.current.timeSignature));
  }, []);

  // Stable so memoized mixer channel strips don't re-render on shell updates.
  const handleMixerUpdateTrack = useCallback((id: string, patch: Partial<DawTrack>) => {
    if (typeof patch.volume === "number") {
      recordLiveAutomation(id, "volume", patch.volume, "move");
      scheduleAutomationRelease(id, "volume");
    }
    if (typeof patch.pan === "number") {
      recordLiveAutomation(id, "pan", patch.pan, "move");
      scheduleAutomationRelease(id, "pan");
    }
    if (typeof patch.fxSendLevel === "number") {
      recordLiveAutomation(id, "send", patch.fxSendLevel, "move");
      scheduleAutomationRelease(id, "send");
    }
    setDawTracks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
    setMix((prev) => (prev.activeSnapshotId ? { ...prev, activeSnapshotId: null } : prev));
  }, [recordLiveAutomation, scheduleAutomationRelease]);

  const handleTapTempo = useCallback(() => {
    const now = performance.now();
    const arr = tapTimesRef.current.filter((t) => now - t < 2500);
    arr.push(now);
    tapTimesRef.current = arr.slice(-6);
    if (arr.length >= 2) {
      let sum = 0;
      for (let i = 1; i < arr.length; i++) sum += arr[i] - arr[i - 1];
      const avgMs = sum / (arr.length - 1);
      const bpm = Math.max(50, Math.min(200, Math.round(60000 / avgMs)));
      setProjectBpm(bpm);
      setTempoMapStateRaw(null);
      audioEngine.setBpm(bpm, fxGraph);
      flashStatus(`Tap Tempo: ${bpm} BPM`);
    }
  }, [fxGraph, flashStatus]);

  const handleSaveProjectJson = useCallback(async () => {
    const d = dawRef.current;
    try {
      flashStatus("Encoding project (arrangement + sample audio)…");
      // JSON export carries every decoded asset as a base64 WAV so a project
      // with independently sampled tracks round-trips on another machine.
      const legacyInUse = d.tracks.some(
        (t) =>
          t.type === "sampler" &&
          !t.noSample &&
          (!t.assetId || t.assetId === LEGACY_ASSET_ID)
      );
      const assets = projectAssets.list().filter(
        (a) => a.assetId !== LEGACY_ASSET_ID || legacyInUse || projectAssets.hasAudio(a.assetId)
      );
      const assetAudio: Record<string, string> = {};
      for (const asset of assets) {
        if (asset.assetId === LEGACY_ASSET_ID && !legacyInUse) continue;
        const buf = projectAssets.getBuffer(asset.assetId);
        if (!buf) continue;
        try {
          assetAudio[asset.assetId] = await audioBufferToWavBase64(buf);
        } catch {}
      }
      const payload = {
        version: SESSION_SCHEMA_VERSION,
        savedAt: Date.now(),
        track,
        projectBpm: d.bpm,
        tempoMap: d.tempoMap,
        playbackSpeed: d.playbackSpeed,
        bars: d.bars,
        loopRegion: d.loopRegion,
        swing: d.swing,
        drumKit: d.drumKit,
        drumKitLanes: d.drumKitLanes,
        slices: d.slices,
        tracks: d.tracks,
        selectedTrackId: d.selectedTrackId,
        fxGraph,
        fxBuses: d.fxBuses,
        activeFxBusId: d.activeFxBusId,
        controllers: d.controllers,
        automation: d.automation,
        automationMode: d.automationMode,
        automationClips: d.automationClips,
        macros: d.macros,
        modRoutes: d.modRoutes,
        parameterLinks: d.parameterLinks,
        chordTrack: d.chordTrack,
        grooveTemplates: d.grooveTemplates,
        markers: d.markers,
        timeSignature: d.timeSignature,
        countInBars: d.countInBars,
        launcher: {
          scenes: launcherScenes,
          quantizeBeats: launcherQuantize,
          performanceMode: launcherPerformanceMode,
        },
        mix: d.mix,
        video: video.clip ? { clip: video.clip } : undefined,
        assets,
        assetAudio,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const safeName = track.name.replace(/[^a-z0-9]+/gi, "_");
      triggerDownload(blob, `${safeName}.dawgify.json`);
      flashStatus(`Saved project ${safeName}.dawgify.json (${assets.length} assets)`);
      pushToast({ kind: "success", message: `Project JSON exported: ${safeName}.dawgify.json` });
    } catch (err) {
      flashStatus(`Could not export project: ${String(err)}`);
    }
  }, [track, fxGraph, flashStatus, launcherScenes, launcherQuantize, launcherPerformanceMode, video.clip]);

  const handleLoadProjectJson = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const raw = JSON.parse(text);
        if (!raw || typeof raw !== "object") throw new Error("Project file is not an object");
        if (typeof raw.version === "number" && raw.version > SESSION_SCHEMA_VERSION) {
          flashStatus(`⚠ Project was saved by a newer DAWgify (v${raw.version}) — loading anyway`);
        }
        const assetAudioRaw: Record<string, string> =
          raw.assetAudio && typeof raw.assetAudio === "object" ? raw.assetAudio : {};
        const hasInlineAudio = Object.keys(assetAudioRaw).length > 0;
        const migration = migrateProjectSession(raw, {
          hasLegacyAudio: hasInlineAudio || Boolean(raw.audioWav),
        });
        const data = migration.session as Record<string, any>;

        pushUndoSnapshot();
        projectAssets.setMetadata(migration.assets);
        refreshAssetList();

        // Pin every asset the imported arrangement references before decoding.
        projectAssets.setPinnedAssets(referencedAssetIds(data.tracks || []));

        // Decode embedded sample audio before the arrangement starts playing.
        let decodedAssets = 0;
        if (hasInlineAudio) {
          const ctx = audioEngine.ensureContext();
          for (const [assetId, b64] of Object.entries(assetAudioRaw)) {
            if (typeof b64 !== "string" || b64.length < 64) continue;
            try {
              const decoded = await decodeWavBase64(ctx, b64);
              const meta = migration.assets.find((a) => a.assetId === assetId);
              if (assetId === LEGACY_ASSET_ID) {
                const legacyName = `${data.track?.name || meta?.name || "Project"} (Main Sample)`;
                registerLegacyMainBuffer(decoded, legacyName);
                audioEngine.setBuffer(decoded);
                setBuffer(decoded);
              } else {
                projectAssets.registerBuffer(
                  {
                    assetId,
                    name: meta?.name || assetId,
                    kind: meta?.kind || "import",
                    packId: meta?.packId,
                    type: meta?.type,
                    license: meta?.license || "user-import",
                    author: meta?.author,
                    sourceUrl: meta?.sourceUrl,
                    createdAt: meta?.createdAt,
                  },
                  decoded
                );
              }
              decodedAssets++;
            } catch {}
          }
          refreshAssetList();
        }

        const rawTracks: DawTrack[] =
          Array.isArray(data.tracks) && data.tracks.length > 0
            ? (data.tracks as DawTrack[])
            : dawRef.current.tracks;
        const loadedBuses: FxBus[] =
          Array.isArray(data.fxBuses) && data.fxBuses.length > 0
            ? (data.fxBuses as FxBus[])
            : dawRef.current.fxBuses;
        const loadBars = data.bars ?? dawRef.current.bars;
        const loadTimeSignature = data.timeSignature || dawRef.current.timeSignature;
        const patternMigration = migratePatternSession(
          { ...data, tracks: rawTracks, bars: loadBars, timeSignature: loadTimeSignature },
          {
            createDefaultScene: true,
            totalBeats: meterTotalBeats(loadBars, loadTimeSignature),
          }
        );
        const sanitized = sanitizeLoadedArrangement({
          bpm: data.projectBpm ?? projectBpm,
          tempoMap: data.tempoMap,
          playbackSpeed: data.playbackSpeed ?? 1,
          bars: loadBars,
          timeSignature: loadTimeSignature,
          tracks: patternMigration.tracks,
          fxBuses: loadedBuses,
          automation: Array.isArray(data.automation) ? data.automation : [],
          controllers: Array.isArray(data.controllers) ? data.controllers : [],
          markers: Array.isArray(data.markers) ? data.markers : [],
          loopRegion:
            data.loopRegion && typeof data.loopRegion === "object"
              ? (data.loopRegion as LoopRegion)
              : undefined,
          automationMode: data.automationMode,
          automationClips: data.automationClips,
          macros: data.macros,
          modRoutes: data.modRoutes,
          parameterLinks: data.parameterLinks,
          chordTrack: data.chordTrack,
          grooveTemplates: data.grooveTemplates,
        });
        const tracks = sanitized.tracks;
        if (data.track && typeof data.track === "object") {
          setTrack((prev) => ({ ...prev, ...data.track }));
        }
        setDawBars(sanitized.bars);
        setLoopRegion(sanitized.loopRegion);
        setSwing(
          typeof data.swing === "number" ? Math.max(0, Math.min(0.65, data.swing)) : 0
        );
        setTimeSignature(sanitized.timeSignature);
        setLauncherScenes(patternMigration.launcher.scenes);
        setLauncherQuantize(patternMigration.launcher.quantizeBeats);
        setLauncherPerformanceMode(patternMigration.launcher.performanceMode);
        setLauncherSnapshot({
          active: [],
          pending: [],
          performanceMode: patternMigration.launcher.performanceMode,
          quantizeBeats: patternMigration.launcher.quantizeBeats,
        });
        setSelectedPatternByTrack({});
        dawTransportRef.current?.resetLauncher();
        dawTransportRef.current?.setPerformanceMode(patternMigration.launcher.performanceMode);
        setProjectBpm(sanitized.bpm);
        applyTempoMap(sanitized.tempoMap, {
          bpm: sanitized.bpm,
          totalBeats: meterTotalBeats(sanitized.bars, sanitized.timeSignature),
        });
        setPlaybackSpeed(sanitized.playbackSpeed);
        audioEngine.setPlaybackSpeed(sanitized.playbackSpeed);
        if (Array.isArray(data.slices)) {
          setSlices(
            (data.slices as Slice[]).map((sl, i) => ({ ...sl, ordinal: sl.ordinal ?? i + 1, index: i }))
          );
        }
        setDawTracks(tracks);
        const restoredSel =
          typeof data.selectedTrackId === "string" ? data.selectedTrackId : null;
        setSelectedTrackId((current) => {
          const prefer = restoredSel || current;
          return tracks.some((t) => t.id === prefer) ? prefer : tracks[0]?.id || current;
        });
        setActiveSamplerTrackId((prev) => {
          const prefer = restoredSel || prev;
          return (
            tracks.find((t) => t.id === prefer && t.type === "sampler")?.id ||
            tracks.find((t) => t.id === prev && t.type === "sampler")?.id ||
            tracks.find((t) => t.type === "sampler")?.id ||
            null
          );
        });
        setControllers(sanitized.controllers);
        setAutomation(sanitized.automation);
        setAutomationMode(sanitized.automationMode);
        setAutomationClips(sanitized.automationClips);
        setMacros(sanitized.macros);
        setModRoutes(sanitized.modRoutes);
        setParameterLinks(sanitized.parameterLinks);
        setChordTrack(sanitized.chordTrack);
        setGrooveTemplates(sanitized.grooveTemplates);
        setMarkers(sanitized.markers);
        setCountInBars(
          typeof data.countInBars === "number"
            ? Math.max(0, Math.min(2, data.countInBars))
            : 0
        );
        setVideo(sanitizeVideoSession(data.video));
        if (Array.isArray(data.fxBuses) && data.fxBuses.length > 0) {
          setFxBuses(loadedBuses);
          const activeId =
            typeof data.activeFxBusId === "string" &&
            loadedBuses.some((b) => b.id === data.activeFxBusId)
              ? data.activeFxBusId
              : loadedBuses[0].id;
          setActiveFxBusId(activeId);
          const graphToLoad =
            loadedBuses.find((b) => b.id === activeId)?.graph || data.fxGraph;
          if (graphToLoad) {
            setFxGraph(graphToLoad);
            audioEngine.compileGraph(graphToLoad, sanitized.bpm);
          }
        } else if (data.fxGraph) {
          setFxGraph(data.fxGraph);
          audioEngine.compileGraph(data.fxGraph, sanitized.bpm);
        }
        audioEngine.setBpm(sanitized.bpm, data.fxBuses
          ? loadedBuses.find((b) => b.id === data.activeFxBusId)?.graph || data.fxGraph || fxGraph
          : data.fxGraph || fxGraph);

        if (data.mix && typeof data.mix === "object") {
          setMix(ensureMixState(data.mix as MixState, tracks));
        } else if (tracks.length > 0) {
          // Older project files predate the mix console: start from neutral strips.
          setMix(createDefaultMixState(tracks));
        }
        if (typeof data.drumKit === "string" && data.drumKit) {
          const lanes =
            data.drumKitLanes && typeof data.drumKitLanes === "object"
              ? (data.drumKitLanes as Partial<Record<DrumLaneId, string>>)
              : {};
          setDrumKit(data.drumKit);
          setDrumKitLanes(lanes);
          restoreDrumKitState(data.drumKit, lanes).catch(() => {});
        }
        const clipCount = (data.tracks || []).reduce(
          (n: number, t: DawTrack) => n + (t.clips?.length || 0),
          0
        );
        flashStatus(
          `Loaded project: ${file.name} (${clipCount} sample clips, ${decodedAssets} assets decoded)`
        );
      } catch (err: any) {
        flashStatus(`Failed to load project: ${err?.message || err}`, {
          label: "Choose file",
          run: () => projectInputRef.current?.click(),
        });
      }
    },
    [
      pushUndoSnapshot,
      track.bpm,
      projectBpm,
      fxGraph,
      flashStatus,
      refreshAssetList,
      registerLegacyMainBuffer,
      applyTempoMap,
    ]
  );

  // --- Full Session Auto-Save & Named Session Persistence (filesystem store via local hub) ---
  const buildFullSession = useCallback(
    async (id: string, name: string): Promise<FullDawSession> => {
      const d = dawRef.current;
      let audioWav: ArrayBuffer | null = null;
      const legacyInUse = d.tracks.some(
        (t) =>
        t.type === "sampler" &&
        !t.noSample &&
        (!t.assetId || t.assetId === LEGACY_ASSET_ID)
      );
      const legacyBuffer = projectAssets.getBuffer(LEGACY_ASSET_ID) || buffer;
      if (legacyBuffer && legacyBuffer.length > 0 && legacyInUse) {
        // Encoding the full sample on every 1.8 s autosave burned serious CPU.
        // Cache the WAV and only re-encode when the loaded buffer actually changes.
        if (audioWavCacheRef.current.buffer === legacyBuffer && audioWavCacheRef.current.wav) {
          audioWav = audioWavCacheRef.current.wav;
        } else {
          try {
            audioWav = await encodeWav(legacyBuffer).arrayBuffer();
            audioWavCacheRef.current = { buffer: legacyBuffer, wav: audioWav };
          } catch {}
        }
      }
      // Persist decoded audio for every non-legacy asset so multi-sample
      // projects restore their exact sound, not just their clip layout.
      const assetAudio: Record<string, ArrayBuffer> = {};
      for (const asset of projectAssets.list()) {
        if (asset.assetId === LEGACY_ASSET_ID) continue;
        const buf = projectAssets.getBuffer(asset.assetId);
        if (!buf) continue;
        const cached = assetAudioCacheRef.current.get(asset.assetId);
        if (cached && cached.buffer === buf) {
          assetAudio[asset.assetId] = cached.wav;
          continue;
        }
        try {
          const wav = await encodeWav(buf).arrayBuffer();
          assetAudioCacheRef.current.set(asset.assetId, { buffer: buf, wav });
          assetAudio[asset.assetId] = wav;
        } catch {}
      }
      return {
        schemaVersion: SESSION_SCHEMA_VERSION,
        id,
        name,
        savedAt: Date.now(),
        track,
        projectBpm,
        tempoMap: effectiveTempoMap,
        playbackSpeed: d.playbackSpeed,
        bars: d.bars,
        loopRegion: d.loopRegion,
        swing: d.swing,
        drumKit,
        drumKitLanes,
        slices: d.slices,
        tracks: d.tracks,
        selectedTrackId: d.selectedTrackId,
        fxGraph,
        fxBuses: d.fxBuses,
        activeFxBusId,
        controllers: d.controllers,
        assets: projectAssets.list(),
        assetAudio,
        automation: d.automation,
        automationMode: d.automationMode,
        automationClips: d.automationClips,
        macros: d.macros,
        modRoutes: d.modRoutes,
        parameterLinks: d.parameterLinks,
        chordTrack: d.chordTrack,
        grooveTemplates: d.grooveTemplates,
        markers: d.markers,
        timeSignature: d.timeSignature,
        countInBars: d.countInBars,
        launcher: {
          scenes: launcherScenes,
          quantizeBeats: launcherQuantize,
          performanceMode: launcherPerformanceMode,
        },

        mix: d.mix,
        folders: d.folders || [],
        video: video.clip ? { clip: video.clip } : undefined,
        audioWav,
      };
    },
    [
      buffer,
      track,
      projectBpm,
      effectiveTempoMap,
      drumKit,
      drumKitLanes,
      fxGraph,
      activeFxBusId,
      projectAssetList,
      launcherScenes,
      launcherQuantize,
      launcherPerformanceMode,
      video.clip,
    ]
  );

  const applyFullSession = useCallback(
    async (incoming: FullDawSession, label: string) => {
      // v3 projects (global buffer + chop events) migrate transparently: their
      // tracks keep every field, and the global buffer becomes `legacy-main`.
      const hasLegacyAudio = Boolean(incoming.audioWav && incoming.audioWav.byteLength > 44);
      const migration = migrateProjectSession(incoming, { hasLegacyAudio });
      const sess = migration.session as unknown as FullDawSession;
      const restoredTracksRaw: DawTrack[] =
        Array.isArray(sess.tracks) && sess.tracks.length > 0
          ? sess.tracks
          : dawRef.current.tracks;
      const restoredBusesRaw: FxBus[] =
        Array.isArray(sess.fxBuses) && sess.fxBuses.length > 0
          ? sess.fxBuses
          : dawRef.current.fxBuses;
      const rawBars = typeof sess.bars === "number" ? sess.bars : dawRef.current.bars;
      const rawTimeSignature = sess.timeSignature || dawRef.current.timeSignature;
      // Schema-4 and older sessions have one implicit pattern per track. This
      // snapshots it into the library (or sanitizes an existing one) without
      // dropping any legacy fields.
      const patternMigration = migratePatternSession(
        {
          ...(sess as unknown as Record<string, unknown>),
          bars: rawBars,
          timeSignature: rawTimeSignature,
          tracks: restoredTracksRaw,
        },
        {
          createDefaultScene: true,
          totalBeats: meterTotalBeats(rawBars, rawTimeSignature),
        }
      );
      const sanitized = sanitizeLoadedArrangement({
        bpm: typeof sess.projectBpm === "number" ? sess.projectBpm : sess.track?.bpm,
        tempoMap: sess.tempoMap,
        playbackSpeed: sess.playbackSpeed,
        bars: rawBars,
        timeSignature: rawTimeSignature,
        tracks: patternMigration.tracks,
        fxBuses: restoredBusesRaw,
        automation: Array.isArray(sess.automation) ? sess.automation : [],
        controllers: Array.isArray(sess.controllers) ? sess.controllers : [],
        markers: Array.isArray(sess.markers) ? sess.markers : [],
        loopRegion: sess.loopRegion,
        automationMode: sess.automationMode,
        automationClips: sess.automationClips,
        macros: sess.macros,
        modRoutes: sess.modRoutes,
        parameterLinks: sess.parameterLinks,
        chordTrack: sess.chordTrack,
        grooveTemplates: sess.grooveTemplates,
      });
      const restoredTracks = sanitized.tracks;
      const restoredBuses = restoredBusesRaw;
      if (migration.assets.length > 0) {
        projectAssets.setMetadata(migration.assets);
        refreshAssetList();
      }
      // Pin everything this arrangement references *before* decoding its
      // buffers: registering many assets under memory pressure must never evict
      // one that the restored clips need.
      projectAssets.setPinnedAssets(referencedAssetIds(restoredTracks));

      // Restore decoded audio for every independent asset before the
      // arrangement starts referencing it.
      if (sess.assetAudio && Object.keys(sess.assetAudio).length > 0) {
        const ctx = audioEngine.ensureContext();
        const metas = new Map((migration.assets || []).map((a) => [a.assetId, a]));
        for (const [assetId, bytes] of Object.entries(sess.assetAudio)) {
          if (assetId === LEGACY_ASSET_ID) continue;
          if (!bytes || (bytes as ArrayBuffer).byteLength <= 44) continue;
          if (projectAssets.hasAudio(assetId)) continue;
          try {
            const decoded = await ctx.decodeAudioData((bytes as ArrayBuffer).slice(0));
            const meta = metas.get(assetId);
            projectAssets.registerBuffer(
              {
                assetId,
                name: meta?.name || assetId,
                kind: meta?.kind || "import",
                packId: meta?.packId,
                type: meta?.type,
                license: meta?.license || "user-import",
                author: meta?.author,
                sourceUrl: meta?.sourceUrl,
                createdAt: meta?.createdAt,
              },
              decoded
            );
          } catch {}
        }
        refreshAssetList();
      }
      if (sess.track) setTrack(sess.track);
      setProjectBpm(sanitized.bpm);
      applyTempoMap(sanitized.tempoMap, {
        bpm: sanitized.bpm,
        totalBeats: meterTotalBeats(sanitized.bars, sanitized.timeSignature),
      });
      setDawBars(sanitized.bars);
      setLoopRegion(sanitized.loopRegion);
      setSwing(
        typeof sess.swing === "number" ? Math.max(0, Math.min(0.65, sess.swing)) : 0
      );
      setPlaybackSpeed(sanitized.playbackSpeed);
      audioEngine.setPlaybackSpeed(sanitized.playbackSpeed);
      if (Array.isArray(sess.slices)) {
        setSlices(
          sess.slices.map((s, i) => ({ ...s, ordinal: s.ordinal ?? i + 1, index: i }))
        );
      }
      setDawTracks(restoredTracks);
      const restoredFolders = sanitizeTrackFolders(sess.folders);
      setTrackFolders(restoredFolders);
      if (restoredFolders.length === 0 && restoredTracks.some((t) => t.folderId)) {
        // A session with dangling folder ids must not render invisible groups.
        setDawTracks((prev) => prev.map((t) => (t.folderId ? { ...t, folderId: null } : t)));
      }
      // Keep an explicit ?track= deep link or the current selection when that
      // track still exists; only fall back to the first track otherwise.
      setSelectedTrackId((current) => {
        const prefer = sess.selectedTrackId || current;
        return restoredTracks.some((t) => t.id === prefer)
          ? prefer
          : restoredTracks[0]?.id || current;
      });
      setActiveSamplerTrackId((prev) => {
        const prefer = sess.selectedTrackId || prev;
        return (
          restoredTracks.find((t) => t.id === prefer && t.type === "sampler")?.id ||
          restoredTracks.find((t) => t.id === prev && t.type === "sampler")?.id ||
          restoredTracks.find((t) => t.type === "sampler")?.id ||
          null
        );
      });
      if (Array.isArray(sess.fxBuses) && sess.fxBuses.length > 0) setFxBuses(restoredBuses);
      setControllers(sanitized.controllers);
      setAutomation(sanitized.automation);
      setAutomationMode(sanitized.automationMode);
      setAutomationClips(sanitized.automationClips);
      setMacros(sanitized.macros);
      setModRoutes(sanitized.modRoutes);
      setParameterLinks(sanitized.parameterLinks);
      setChordTrack(sanitized.chordTrack);
      setGrooveTemplates(sanitized.grooveTemplates);
      setMarkers(sanitized.markers);
      setTimeSignature(sanitized.timeSignature);
      setCountInBars(
        typeof sess.countInBars === "number" ? Math.max(0, Math.min(2, sess.countInBars)) : 0
      );
      setLauncherScenes(patternMigration.launcher.scenes);
      setLauncherQuantize(patternMigration.launcher.quantizeBeats);
      setLauncherPerformanceMode(patternMigration.launcher.performanceMode);
      setLauncherSnapshot({
        active: [],
        pending: [],
        performanceMode: patternMigration.launcher.performanceMode,
        quantizeBeats: patternMigration.launcher.quantizeBeats,
      });
      setSelectedPatternByTrack({});
      if (dawTransportRef.current) {
        dawTransportRef.current.resetLauncher();
        dawTransportRef.current.setPerformanceMode(patternMigration.launcher.performanceMode);
      }
      setVideo(sanitizeVideoSession(sess.video));

      if (sess.mix) {
        setMix(ensureMixState(sess.mix, restoredTracks));
      } else if (restoredTracks.length > 0) {
        setMix(createDefaultMixState(restoredTracks));
      }
      if (sess.fxGraph || (sess.fxBuses && sess.fxBuses.length > 0)) {
        // Make the Node FX editor open the bus that actually carries the sampler
        // track, not a stale `activeFxBusId` pointing at an unused bus.
        const buses = restoredBuses;
        const trackBusIds = new Set(
          restoredTracks
            .filter((t) => t.sendToFx && t.fxBusId && t.fxBusId !== "dry")
            .map((t) => t.fxBusId as string)
        );
        const sampler = restoredTracks.find((t) => t.type === "sampler");
        const samplerBus =
          sampler?.fxBusId && sampler.fxBusId !== "dry" ? sampler.fxBusId : undefined;
        let preferredBusId =
          sess.activeFxBusId &&
          buses.some((b) => b.id === sess.activeFxBusId) &&
          (trackBusIds.has(sess.activeFxBusId) || buses[0]?.id === sess.activeFxBusId)
            ? sess.activeFxBusId
            : samplerBus || buses[0]?.id;
        if (preferredBusId) setActiveFxBusId(preferredBusId);
        const activeBusGraph = buses.find((b) => b.id === preferredBusId)?.graph;
        const graphToLoad = activeBusGraph || sess.fxGraph;
        if (graphToLoad) {
          setFxGraph(graphToLoad);
          audioEngine.compileGraph(graphToLoad, sanitized.bpm);
        }
      }
      const mainGraph =
        sess.fxGraph ||
        restoredBuses.find((b) => b.id === (sess.activeFxBusId || ""))?.graph ||
        restoredBuses[0]?.graph;
      if (mainGraph) audioEngine.setBpm(sanitized.bpm, mainGraph);
      if (sess.drumKit) {
        const lanes = sess.drumKitLanes && typeof sess.drumKitLanes === "object" ? sess.drumKitLanes : {};
        setDrumKit(sess.drumKit);
        setDrumKitLanes(lanes);
        restoreDrumKitState(sess.drumKit, lanes).catch(() => {});
      }
      if (sess.audioWav && sess.audioWav.byteLength > 44) {
        try {
          const ctx = audioEngine.ensureContext();
          const decoded = await ctx.decodeAudioData(sess.audioWav.slice(0));
          registerLegacyMainBuffer(
            decoded,
            `${sess.track?.name || trackNameRef.current || "Project"} (Main Sample)`
          );
          audioEngine.setBuffer(decoded);
          setBuffer(decoded);
        } catch {}
      }
      flashStatus(label);
    },
    [flashStatus, refreshAssetList, registerLegacyMainBuffer, applyTempoMap]
  );

  // The boot restore must run exactly once. Its callbacks are recreated when
  // project state changes (applyFullSession depends on the tempo map), so using
  // them as effect dependencies re-entered the boot effect, re-fetched every
  // session/kit and eventually exhausted the renderer's network resources.
  // Keep the latest callbacks in refs and mount the effect with [].
  const bootApplyFullSessionRef = useRef(applyFullSession);
  bootApplyFullSessionRef.current = applyFullSession;
  const bootFlashStatusRef = useRef(flashStatus);
  bootFlashStatusRef.current = flashStatus;
  const bootRefreshAssetListRef = useRef(refreshAssetList);
  bootRefreshAssetListRef.current = refreshAssetList;
  const bootRegisterLegacyMainBufferRef = useRef(registerLegacyMainBuffer);
  bootRegisterLegacyMainBufferRef.current = registerLegacyMainBuffer;

  // Restore last Auto-Saved session (including audio recording!) + load saved session list on startup
  useEffect(() => {
    let cancelled = false;

    // 1. Instant synchronous restore of the arrangement from the localStorage mirror.
    //    This cannot hang on IndexedDB and guarantees tracks survive a restart.
    const mirror = loadSessionMirror();
    if (mirror && mirror.tracks.length > 0) {
      bootApplyFullSessionRef.current(mirror, `Restored last arrangement (${mirror.track?.name || "Untitled"})`).catch(() => {});
    }

    // 2. Full persistent-store restore (adds the captured/isolated audio recording).
    //    Only apply its state if it is NEWER than the mirror; otherwise a stale
    //    record would overwrite the latest mixer/FX edits.
    migrateSessionVersionMetadata()
      .then(async (changed) => {
        const list = await listSavedSessions();
        if (cancelled) return;
        setSavedSessions(list);
        setActiveSession((prev) => {
          if (!prev) return prev;
          const match = list.find((s) => s.id === prev.id);
          if (!match) return null;
          return {
            id: match.id,
            name: match.name,
            version: match.version,
            savedAt: match.savedAt,
          };
        });
        if (changed > 0) {
          bootFlashStatusRef.current(
            `Updated ${changed} saved session${changed === 1 ? "" : "s"} with version metadata`
          );
        }
      })
      .catch(() => {});
    const markReady = () => {
      if (cancelled) return;
      setPersistenceReady(true);
    };
    const readyTimer = window.setTimeout(markReady, 2500);
    // Safety valve: if the storage hub never settles, unblock autosave eventually.
    const audioPendingTimer = window.setTimeout(() => {
      audioRestorePendingRef.current = false;
    }, 15000);
    loadSessionRecord(AUTOSAVE_SESSION_ID)
      .then(async (saved) => {
        if (cancelled || !saved) return;
        if (!mirror || mirror.tracks.length === 0) {
          // No synchronous mirror: fall back to the full persistent-store session.
          if (saved.tracks && saved.tracks.length > 0) {
            await bootApplyFullSessionRef.current(
              saved,
              `Restored auto-saved session (${saved.track?.name || "Untitled"}${saved.audioWav ? " + audio" : ""})`
            );
          }
        } else if (
          (saved.audioWav && saved.audioWav.byteLength > 44) ||
          (saved.assetAudio && Object.keys(saved.assetAudio).length > 0)
        ) {
          // Mirror is authoritative for arrangement/mix; recover only the audio
          // blobs (never the older record's arrangement). Even a slightly older
          // IDB record is the only source of decoded sample audio after reload.
          if (hasSavedSinceBootRef.current) return;
          const userReplacedAudio = latestRef.current.buffer !== null;
          const ctx = audioEngine.ensureContext();
          const metas = new Map((saved.assets || []).map((a) => [a.assetId, a]));
          let restoredAssets = 0;

          // Independent sample assets referenced by clips.
          if (saved.assetAudio) {
            for (const [assetId, bytes] of Object.entries(saved.assetAudio)) {
              if (assetId === LEGACY_ASSET_ID) continue;
              if (!bytes || (bytes as ArrayBuffer).byteLength <= 44) continue;
              if (projectAssets.hasAudio(assetId)) continue;
              try {
                const decoded = await ctx.decodeAudioData((bytes as ArrayBuffer).slice(0));
                if (cancelled) return;
                const meta = metas.get(assetId);
                projectAssets.registerBuffer(
                  {
                    assetId,
                    name: meta?.name || assetId,
                    kind: meta?.kind || "import",
                    packId: meta?.packId,
                    type: meta?.type,
                    license: meta?.license || "user-import",
                    author: meta?.author,
                    sourceUrl: meta?.sourceUrl,
                    createdAt: meta?.createdAt,
                  },
                  decoded
                );
                restoredAssets++;
              } catch {}
            }
          }

          // Legacy single-buffer take (never clobber a sample the user loaded
          // during the boot window).
          let restoredMain = false;
          if (saved.audioWav && saved.audioWav.byteLength > 44 && !userReplacedAudio) {
            try {
              const decoded = await ctx.decodeAudioData(saved.audioWav.slice(0));
              if (cancelled) return;
              bootRegisterLegacyMainBufferRef.current(
                decoded,
                `${saved.track?.name || trackNameRef.current || "Project"} (Main Sample)`
              );
              audioEngine.setBuffer(decoded);
              setBuffer(decoded);
              restoredMain = true;
            } catch {}
          }

          if (restoredAssets > 0 || restoredMain) {
            bootRefreshAssetListRef.current();
            bootFlashStatusRef.current(
              `Restored latest arrangement + audio (${saved.track?.name || "Untitled"}${
                restoredAssets > 0 ? `, ${restoredAssets} sample assets` : ""
              })`
            );
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        window.clearTimeout(readyTimer);
        window.clearTimeout(audioPendingTimer);
        audioRestorePendingRef.current = false;
        // Re-run the autosave effect now that restore has settled: edits made
        // during the restore window were previously never flushed.
        markReady();
        suppressSessionDirtyRef.current = false;
      });

    return () => {
      cancelled = true;
      window.clearTimeout(readyTimer);
      window.clearTimeout(audioPendingTimer);
    };
    // Boot restore is intentionally mount-only; callbacks are read through refs.
  }, []);

  // Debounced Auto-Save whenever session state or audio recording changes
  useEffect(() => {
    if (!persistenceReady) return;
    const timer = window.setTimeout(async () => {
      const snap = await buildFullSession(AUTOSAVE_SESSION_ID, "Auto-Save");
      const mirrorOk = saveSessionMirror(snap);
      if (!mirrorOk && !mirrorQuotaWarnedRef.current) {
        mirrorQuotaWarnedRef.current = true;
        flashStatus("⚠ Local autosave mirror is full — auto-save is relying on persistent session storage.");
      }
      // While the boot audio restore is still in flight, writing a null-audio
      // record would permanently drop the only copy of the captured take. The
      // mirror above already covers arrangement edits, so skip the IDB put.
      const skipAudioWipe = !snap.audioWav && audioRestorePendingRef.current;
      const saved = skipAudioWipe ? false : await saveSessionRecord(snap);
      if (saved) hasSavedSinceBootRef.current = true;
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [persistenceReady, track, projectBpm, effectiveTempoMap, buffer, slices, dawTracks, dawBars, loopRegion, swing, playbackSpeed, drumKit, drumKitLanes, fxGraph, fxBuses, controllers, automation, automationMode, automationClips, macros, modRoutes, parameterLinks, chordTrack, grooveTemplates, markers, timeSignature, countInBars, mix, video.clip, buildFullSession, flashStatus]);

  // Keep the loaded-session identity in sync with persistent browser storage.
  useEffect(() => {
    persistActiveSession(activeSession, sessionDirty);
  }, [activeSession, sessionDirty]);

  // Mark the loaded session modified whenever any persisted project field
  // changes. `persistenceReady` is deliberately not a dependency: the initial
  // boot restore must not count as an edit.
  useEffect(() => {
    if (!persistenceReady || suppressSessionDirtyRef.current) return;
    setSessionDirty(true);
  }, [track, projectBpm, effectiveTempoMap, buffer, slices, dawTracks, dawBars, loopRegion, swing, playbackSpeed, drumKit, drumKitLanes, fxGraph, fxBuses, controllers, automation, automationMode, automationClips, macros, modRoutes, parameterLinks, chordTrack, grooveTemplates, markers, timeSignature, countInBars, mix, video.clip]);

  const handleSaveNamedSession = useCallback(async () => {
    const defaultName = `${track.name} (${projectBpm} BPM)`;
    let targetName = "";
    if (activeSessionRef.current) {
      const sameName = window.confirm(
        `Save a new version of "${activeSessionRef.current.name}"?\n\nOK — same name, new version\nCancel — choose a different name`
      );
      if (sameName) {
        targetName = activeSessionRef.current.name;
      } else {
        const entered = window.prompt(
          "Save under a different session name (includes audio recording, tracks, FX & synths):",
          defaultName
        );
        if (!entered || !entered.trim()) return;
        targetName = entered.trim();
      }
    } else {
      const entered = window.prompt(
        "Save session name (includes audio recording, tracks, FX & synths):",
        defaultName
      );
      if (!entered || !entered.trim()) return;
      targetName = entered.trim();
    }

    const existing = await listSavedSessions();
    const plan = planSessionVersion(existing, targetName);
    const snap = await buildFullSession(plan.id, plan.name);
    snap.version = plan.version;
    snap.versionGroup = plan.versionGroup;
    snap.previousVersionId = plan.previousVersionId;
    const saved = await saveSessionRecord(snap);
    setSavedSessions(await listSavedSessions());
    if (saved) {
      setActiveSession({
        id: plan.id,
        name: plan.name,
        version: plan.version,
        savedAt: plan.savedAt,
      });
      setSessionDirty(false);
      const versionLabel = plan.version > 1 ? ` v${plan.version}` : "";
      flashStatus(`Saved session "${plan.name}"${versionLabel}`);
      pushToast({
        kind: "success",
        message: `Session "${plan.name}"${versionLabel} saved`,
      });
    } else {
      flashStatus(
        `⚠ Could not save "${targetName}" — persistent session storage is unavailable or unwritable (check the DAWgify Hub / storage folder).`,
        { label: "Retry", run: () => void handleSaveNamedSession() }
      );
    }
  }, [track.name, projectBpm, buildFullSession, flashStatus, pushToast]);

  const handleLoadNamedSession = useCallback(
    async (id: string) => {
      if (!id) return;
      const sess = await loadSessionRecord(id);
      if (!sess) {
        flashStatus("⚠ Could not read that session from persistent storage", {
          label: "Retry",
          run: () => void handleLoadNamedSession(id),
        });
        return;
      }
      pushUndoSnapshot();
      const hasAudio = Boolean(sess.audioWav && sess.audioWav.byteLength > 44);
      const versionNumber =
        typeof sess.version === "number" && Number.isFinite(sess.version)
          ? Math.max(1, Math.round(sess.version))
          : 1;
      const version = versionNumber > 1 ? ` v${versionNumber}` : "";
      suppressSessionDirtyRef.current = true;
      await applyFullSession(sess, `Loaded session "${sess.name}"${version}`);
      setActiveSession({
        id: sess.id,
        name: sess.name,
        version: versionNumber,
        savedAt: sess.savedAt,
      });
      setSessionDirty(false);
      window.setTimeout(() => {
        suppressSessionDirtyRef.current = false;
      }, 400);
      if (!hasAudio) {
        flashStatus(`Loaded "${sess.name}"${version} — session has no audio, keeping the current sample`);
      }
    },
    [pushUndoSnapshot, applyFullSession, flashStatus]
  );

  const handleDeleteNamedSession = useCallback(
    async (id: string) => {
      await deleteSessionRecord(id);
      setSavedSessions(await listSavedSessions());
      if (activeSessionRef.current?.id === id) {
        setActiveSession(null);
      }
      flashStatus("Deleted saved session version");
    },
    [flashStatus]
  );

  const handleDeleteNamedSessionGroup = useCallback(
    async (key: string) => {
      const sessions = await listSavedSessions();
      const group = groupSavedSessions(sessions).find((g) => g.key === key);
      if (!group) {
        flashStatus("Session group not found");
        return;
      }
      if (
        !window.confirm(
          `Delete all ${group.versions.length} versions of "${group.latest.name}"? This cannot be undone.`
        )
      ) {
        return;
      }
      for (const version of group.versions) {
        await deleteSessionRecord(version.id);
      }
      setSavedSessions(await listSavedSessions());
      if (
        activeSessionRef.current &&
        group.versions.some((version) => version.id === activeSessionRef.current?.id)
      ) {
        setActiveSession(null);
      }
      flashStatus(`Deleted ${group.versions.length} versions of "${group.latest.name}"`);
    },
    [flashStatus]
  );

  const handleImportDrumKitFiles = useCallback(
    async (files: FileList) => {
      const ctx = audioEngine.ensureContext();
      const res = await importCustomDrumKitFiles(ctx, files);
      if (res.loaded > 0) {
        setDrumKit(res.kitName);
        setDrumKitLanes({});
        flashStatus(`Imported custom kit "${res.kitName}" (${res.loaded}/6 lanes mapped)`);
      } else {
        flashStatus("No decodable audio files found in selection", {
          label: "Try again",
          run: () => kitInputRef.current?.click(),
        });
      }
    },
    [flashStatus]
  );

  const handleToggleRecordPattern = useCallback(() => {
    const t = dawTransportRef.current;
    if (!t) return;
    if (!isRecordingPattern) {
      if (!t.isRunning()) {
        t.start();
        setIsDawPlaying(true);
      }
      setIsRecordingPattern(true);
      flashStatus("Recording keys — play slices on your keyboard to record onto the active Sampler track");
    } else {
      setIsRecordingPattern(false);
      const count = dawRef.current.tracks
        .filter((tr) => tr.type === "sampler")
        .reduce((acc, tr) => acc + (tr.events?.length || 0), 0);
      flashStatus(`Recorded ${count} chop notes`);
    }
  }, [isRecordingPattern, flashStatus]);

  const handleToggleLoop = useCallback(() => {
    setLoopRegion((lr) => ({ ...lr, enabled: !lr.enabled }));
  }, []);

  // MIDI transport buttons call the same handlers as the UI, through a ref so
  // the router never captures a stale callback.
  useEffect(() => {
    midiTransportActionsRef.current = {
      play: () => {
        if (!dawTransportRef.current?.isRunning()) handleToggleDawPlay();
      },
      stop: () => {
        if (dawTransportRef.current?.isRunning()) handleStopRewind();
      },
      record: handleToggleRecordPattern,
      tapTempo: handleTapTempo,
      loop: handleToggleLoop,
    };
  }, [
    handleToggleDawPlay,
    handleStopRewind,
    handleToggleRecordPattern,
    handleTapTempo,
    handleToggleLoop,
  ]);

  // --- Multi-sample clip engine -------------------------------------------
  /** Decodes a dropped file into a *new* asset (never touches the main buffer). */
  const importSampleFile = useCallback(
    async (file: File): Promise<string | null> => {
      try {
        const ctx = audioEngine.ensureContext();
        const bytes = await file.arrayBuffer();
        const decoded = await ctx.decodeAudioData(bytes.slice(0));
        const assetId = makeAssetId("sample");
        projectAssets.registerBuffer(
          {
            assetId,
            name: file.name.replace(/\.[^.]+$/, "") || "Imported Sample",
            kind: "import",
            license: "user-import",
          },
          decoded
        );
        refreshAssetList();
        return assetId;
      } catch (err) {
        flashStatus(`Could not decode ${file.name}: ${String(err)}`);
        return null;
      }
    },
    [flashStatus, refreshAssetList]
  );

  /** Registers generated audio (test tones, demo material) as a project asset. */
  const createGeneratedAsset = useCallback(
    (buffer: AudioBuffer, name: string, kind: ProjectAsset["kind"] = "generated"): string => {
      const assetId = makeAssetId(kind === "generated" ? "gen" : kind);
      projectAssets.registerBuffer(
        {
          assetId,
          name,
          kind,
          type: "fx",
          license: "original",
        },
        buffer
      );
      refreshAssetList();
      return assetId;
    },
    [refreshAssetList]
  );

  const createSampleClipOnTrack = useCallback(
    (
      trackId: string,
      assetId: string,
      beatStart: number,
      patch?: Partial<SampleClip>
    ): SampleClip | null => {
      const d = dawRef.current;
      const track = d.tracks.find((t) => t.id === trackId);
      if (!track || track.type !== "sampler") return null;
      const asset = projectAssets.get(assetId);
      const buffer = projectAssets.getBuffer(assetId);
      if (!asset && !buffer) {
        flashStatus(`Unknown sample asset: ${assetId}`);
        return null;
      }
      const totalBeats = Math.max(4, d.bars * 4);
      const durationSec = asset?.durationSec ?? buffer?.duration ?? 1;
      const start = Math.max(0, Math.min(totalBeats - 0.25, snapBeat(Number(beatStart) || 0, 0.25)));
      const naturalEnd = start + Math.max(0.25, beatsForAsset(durationSec, d.bpm));
      const clip = makeSampleClip({
        trackId,
        assetId,
        startBeat: start,
        endBeat: Math.min(totalBeats, naturalEnd),
        name: asset?.name,
        color: track.color,
        ...patch,
      });
      // Adding a clip never changes the track's default sample; that would
      // silently re-pitch every existing chop event. assign_sample_to_track /
      // header drops own the default asset.
      setDawTracks((prev) =>
        prev.map((t) =>
          t.id === trackId ? { ...t, clips: [...(t.clips || []), clip] } : t
        )
      );
      return clip;
    },
    [flashStatus]
  );

  /** Drag & drop from the library (or OS file) onto a sampler track/lane. */
  const handleDropSampleOnTrack = useCallback(
    async (trackId: string, payload: SampleDropPayload, beatStart?: number) => {
      const d = dawRef.current;
      const track = d.tracks.find((t) => t.id === trackId);
      if (!track || track.type !== "sampler") return;

      let assetId = payload.assetId;
      if (!assetId && payload.file) {
        assetId = (await importSampleFile(payload.file)) || undefined;
      }
      if (!assetId) {
        flashStatus("Drop a decodable audio file or a library sample onto the track.");
        return;
      }

      let asset = projectAssets.get(assetId);
      if (!asset) {
        // Accept a library card whose metadata hasn't reached the project yet;
        // audio can be attached later by the library loader.
        asset =
          projectAssets.upsertMetadata({
            assetId,
            name: payload.name || assetId,
            kind: "library",
            packId: payload.packId,
            durationSec: payload.durationSec,
            license: "user-import",
            createdAt: Date.now(),
          }) || undefined;
        refreshAssetList();
      }

      const hasAudio = projectAssets.hasAudio(assetId);
      if (beatStart !== undefined && !hasAudio) {
        flashStatus(
          `"${asset?.name || assetId}" has no decoded audio yet — import the file or reload the project first.`
        );
        return;
      }

      const hadContent =
        (track.clips?.length || 0) > 0 || (track.events?.length || 0) > 0;
      pushUndoSnapshot();
      if (beatStart === undefined) {
        // Header drop = assign the track's default sample (its chop events).
        setDawTracks((prev) =>
          prev.map((t) => (t.id === trackId ? { ...t, assetId, noSample: false } : t))
        );
        if (!hadContent) {
          // Empty track: also place a clip at the playhead so it makes sound
          // immediately instead of waiting for the user to draw notes.
          const atBeat = dawTransportRef.current?.getCurrentBeat() ?? 0;
          createSampleClipOnTrack(trackId, assetId, atBeat);
          flashStatus(
            `Assigned "${asset?.name || assetId}" to ${track.name} and added a clip at the playhead`
          );
        } else {
          flashStatus(
            `Assigned "${asset?.name || assetId}" as ${track.name}'s sample (drop on the clip lane to place a clip)`
          );
        }
      } else {
        // Lane drop = add an independent clip; the track default is untouched.
        createSampleClipOnTrack(trackId, assetId, beatStart);
        flashStatus(`Added "${asset?.name || assetId}" clip to ${track.name}`);
      }
      refreshAssetList();
    },
    [createSampleClipOnTrack, flashStatus, importSampleFile, pushUndoSnapshot, refreshAssetList]
  );

  const handleAddSampleClip = useCallback(
    (trackId: string, assetId: string, beatStart: number, durationBeats?: number) => {
      const d = dawRef.current;
      const patch =
        typeof durationBeats === "number" && durationBeats > 0
          ? { endBeat: snapBeat(Number(beatStart) || 0, 0.25) + durationBeats }
          : undefined;
      pushUndoSnapshot();
      const clip = createSampleClipOnTrack(trackId, assetId, beatStart, patch);
      if (clip) flashStatus(`Added clip "${clip.name || clip.assetId}"`);
      return clip;
    },
    [createSampleClipOnTrack, flashStatus, pushUndoSnapshot]
  );

  const handleUpdateSampleClip = useCallback(
    (trackId: string, clipId: string, patch: Partial<SampleClip>) => {
      // Drag gestures call this many times per second: coalesce them into one
      // undo entry per gesture instead of flooding the history stack.
      const now = Date.now();
      if (now - lastClipUndoRef.current > 700) {
        lastClipUndoRef.current = now;
        pushUndoSnapshot();
      }
      setDawTracks((prev) =>
        prev.map((t) => {
          if (t.id !== trackId) return t;
          return {
            ...t,
            clips: (t.clips || []).map((c) =>
              c.id === clipId
                ? makeSampleClip({
                    ...c,
                    ...patch,
                    id: c.id,
                    trackId,
                    assetId: patch.assetId || c.assetId,
                  })
                : c
            ),
          };
        })
      );
    },
    [pushUndoSnapshot]
  );

  const handleRemoveSampleClip = useCallback(
    (trackId: string, clipId: string) => {
      pushUndoSnapshot();
      const d = dawRef.current;
      const track = d.tracks.find((t) => t.id === trackId);
      const target = (track?.clips || []).find((clip) => clip.id === clipId);
      setDawTracks((prev) =>
        prev.map((t) => {
          if (t.id !== trackId) return t;
          if (rippleEnabled && target) {
            return rippleDeleteTrackRange(t, target.startBeat, target.endBeat, {
              bpm: d.bpm,
              playbackSpeed: d.playbackSpeed,
            });
          }
          return { ...t, clips: (t.clips || []).filter((c) => c.id !== clipId) };
        })
      );
      if (rippleEnabled && target) {
        flashStatus(`Ripple-deleted ${target.endBeat - target.startBeat} beats`);
      }
      // PCM intentionally stays cached: clips can be restored by Undo right
      // after deletion, and the registry's LRU byte budget is what bounds
      // memory for genuinely unused assets.
    },
    [flashStatus, pushUndoSnapshot, refreshAssetList, rippleEnabled]
  );

  const handleAssignTrackAsset = useCallback(
    (trackId: string, assetId: string) => {
      const d = dawRef.current;
      const track = d.tracks.find((t) => t.id === trackId);
      if (!track || track.type !== "sampler") return;
      if (track.assetId === assetId) return;
      pushUndoSnapshot();
      setDawTracks((prev) =>
        prev.map((t) => (t.id === trackId ? { ...t, assetId, noSample: false } : t))
      );
      flashStatus(
        `Track "${track.name}" now uses "${projectAssets.get(assetId)?.name || assetId}"`
      );
    },
    [flashStatus, pushUndoSnapshot]
  );

  // -------------------------------------------------------------------------
  // Arrangement folders
  // -------------------------------------------------------------------------
  const handleAddTrackFolder = useCallback(() => {
    pushUndoSnapshot();
    const id = makeFolderId();
    setTrackFolders((prev) => {
      const folder: TrackFolder = {
        id,
        name: `Folder ${prev.length + 1}`,
        color: ["#38bdf8", "#f472b6", "#a78bfa", "#fbbf24", "#34d399"][prev.length % 5],
        collapsed: false,
        muted: false,
        solo: false,
        parentId: null,
      };
      return [...prev, folder];
    });
    // Moving the selected track in immediately makes the new folder visible and
    // usable instead of an empty header floating below the stack.
    const selected = selectedTrackId;
    if (selected) {
      setDawTracks((prev) =>
        prev.map((track) => (track.id === selected ? { ...track, folderId: id } : track))
      );
    }
    flashStatus("Folder created");
  }, [flashStatus, pushUndoSnapshot, selectedTrackId]);

  const handleUpdateTrackFolder = useCallback(
    (folderId: string, patch: Partial<TrackFolder>) => {
      // Collapse/name edits are presentation-only; mute/solo change what the
      // arrangement sounds like and should be undoable.
      if (patch.muted !== undefined || patch.solo !== undefined) pushUndoSnapshot();
      setTrackFolders((prev) =>
        prev.map((folder) => (folder.id === folderId ? { ...folder, ...patch } : folder))
      );
    },
    [pushUndoSnapshot]
  );

  const handleRemoveTrackFolder = useCallback(
    (folderId: string) => {
      pushUndoSnapshot();
      setTrackFolders((prev) => {
        const folder = prev.find((entry) => entry.id === folderId);
        // Children move up to the removed folder's parent rather than vanishing.
        return prev
          .filter((entry) => entry.id !== folderId)
          .map((entry) =>
            entry.parentId === folderId ? { ...entry, parentId: folder?.parentId || null } : entry
          );
      });
      setDawTracks((prev) => prev.map((track) => (track.folderId === folderId ? { ...track, folderId: null } : track)));
      flashStatus("Folder removed (tracks kept)");
    },
    [flashStatus, pushUndoSnapshot]
  );

  const handleAssignTrackFolder = useCallback(
    (trackId: string, folderId: string | null) => {
      pushUndoSnapshot();
      setDawTracks((prev) =>
        prev.map((track) =>
          track.id === trackId ? { ...track, folderId: folderId || null } : track
        )
      );
    },
    [pushUndoSnapshot]
  );

  // -------------------------------------------------------------------------
  // Take lanes, comping and crossfades
  // -------------------------------------------------------------------------
  const addTakeToTrack = useCallback(
    (
      trackId: string,
      assetId: string,
      name: string,
      startBeat: number,
      endBeat: number,
      source: Take["source"]
    ): { laneId: string; takeId: string } | null => {
      const d = dawRef.current;
      const track = d.tracks.find((entry) => entry.id === trackId);
      if (!track) return null;
      const laneId = makeTakeLaneId();
      const takeId = makeTakeId();
      const take: Take = {
        id: takeId,
        laneId,
        assetId,
        name,
        startBeat: Math.max(0, startBeat),
        endBeat: Math.max(startBeat + 0.25, endBeat),
        offsetSec: 0,
        gain: 1,
        source,
        recordedAt: Date.now(),
      };
      setDawTracks((prev) =>
        prev.map((entry) => {
          if (entry.id !== trackId) return entry;
          const lanes = entry.takeLanes || [];
          const existing = lanes.find((lane) => lane.name === name && lane.takes.length === 0);
          if (existing) {
            return {
              ...entry,
              takeLanes: lanes.map((lane) =>
                lane.id === existing.id ? upsertTake(lane, take) : lane
              ),
            };
          }
          const lane: TakeLane = {
            id: laneId,
            trackId,
            name,
            color: entry.color,
            activeTakeId: takeId,
            takes: [take],
            comp: [],
            crossfadeSec: 0.012,
          };
          return { ...entry, takeLanes: [...lanes, lane] };
        })
      );
      return { laneId, takeId };
    },
    []
  );

  const handleStartTakeRecording = useCallback(
    async (trackId: string) => {
      if (recordingTakeTrackId) return;
      if (!takeRecordingSupported()) {
        flashStatus("Take recording needs microphone access (getUserMedia + MediaRecorder).");
        return;
      }
      const recorder = new TakeRecorder();
      try {
        await recorder.start();
        takeRecorderRef.current = recorder;
        const transport = dawTransportRef.current;
        takeRecordMetaRef.current = {
          trackId,
          laneId: "",
          startBeat: transport?.isRunning() ? transport.getCurrentBeat() : transport?.getCurrentBeat() ?? 0,
          wasRunning: Boolean(transport?.isRunning()),
        };
        setRecordingTakeTrackId(trackId);
        setRecordingTakeStatus("Recording take… click Stop when done");
        flashStatus("Recording take from microphone/input");
      } catch (err) {
        recorder.cancel();
        takeRecorderRef.current = null;
        setRecordingTakeTrackId(null);
        setRecordingTakeStatus("");
        flashStatus(String((err as Error)?.message || err));
      }
    },
    [flashStatus, recordingTakeTrackId]
  );

  const handleStopTakeRecording = useCallback(async () => {
    const recorder = takeRecorderRef.current;
    const meta = takeRecordMetaRef.current;
    if (!recorder || !meta) return;
    setRecordingTakeStatus("Decoding take…");
    try {
      const ctx = audioEngine.ensureContext();
      const recorded = await recorder.stop(ctx);
      const transport = dawTransportRef.current;
      const nowBeat = transport?.getCurrentBeat() ?? meta.startBeat;
      const naturalBeats = Math.max(
        0.25,
        beatsForAsset(recorded.durationSec, dawRef.current.bpm, dawRef.current.playbackSpeed)
      );
      const startBeat = meta.startBeat;
      const endBeat = meta.wasRunning
        ? Math.max(startBeat + 0.25, nowBeat)
        : startBeat + naturalBeats;
      const label = `Take ${new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })}`;
      const assetId = registerLoadedAsset(recorded.buffer, label, "capture");
      pushUndoSnapshot();
      addTakeToTrack(meta.trackId, assetId, label, startBeat, endBeat, "recorded");
      flashStatus(`Recorded “${label}” (${recorded.durationSec.toFixed(2)}s) into a take lane`);
    } catch (err) {
      flashStatus(`Take recording failed: ${String((err as Error)?.message || err)}`);
    } finally {
      takeRecorderRef.current = null;
      takeRecordMetaRef.current = null;
      setRecordingTakeTrackId(null);
      setRecordingTakeStatus("");
    }
  }, [addTakeToTrack, flashStatus, pushUndoSnapshot, registerLoadedAsset]);

  const handleImportTakeFile = useCallback(
    async (trackId: string, file: File) => {
      const assetId = await importSampleFile(file);
      if (!assetId) return;
      const asset = projectAssets.get(assetId);
      const durationSec = asset?.durationSec ?? 1;
      const transport = dawTransportRef.current;
      const startBeat = snapBeat(transport?.getCurrentBeat() ?? 0, 0.25);
      const endBeat =
        startBeat + Math.max(0.25, beatsForAsset(durationSec, dawRef.current.bpm, dawRef.current.playbackSpeed));
      pushUndoSnapshot();
      addTakeToTrack(
        trackId,
        assetId,
        file.name.replace(/\.[^.]+$/, "") || asset?.name || "Imported take",
        startBeat,
        endBeat,
        "imported"
      );
      flashStatus(`Imported “${asset?.name || file.name}” as an editable take`);
    },
    [addTakeToTrack, flashStatus, importSampleFile, pushUndoSnapshot]
  );

  const handleUpdateTake = useCallback(
    (trackId: string, laneId: string, takeId: string, patch: Partial<Take>) => {
      pushUndoSnapshot();
      setDawTracks((prev) =>
        prev.map((track) =>
          track.id === trackId
            ? {
                ...track,
                takeLanes: (track.takeLanes || []).map((lane) =>
                  lane.id === laneId
                    ? {
                        ...lane,
                        takes: lane.takes.map((take) =>
                          take.id === takeId ? { ...take, ...patch, id: take.id, laneId } : take
                        ),
                      }
                    : lane
                ),
              }
            : track
        )
      );
    },
    [pushUndoSnapshot]
  );

  const handleRemoveTake = useCallback(
    (trackId: string, laneId: string, takeId: string) => {
      pushUndoSnapshot();
      setDawTracks((prev) =>
        prev.map((track) => {
          if (track.id !== trackId) return track;
          const lanes = (track.takeLanes || [])
            .map((lane) => (lane.id === laneId ? removeTakeFromLane(lane, takeId) : lane))
            .filter((lane): lane is TakeLane => lane !== null);
          return { ...track, takeLanes: lanes };
        })
      );
    },
    [pushUndoSnapshot]
  );

  const handleUpdateTakeLane = useCallback(
    (trackId: string, laneId: string, patch: Partial<TakeLane>) => {
      pushUndoSnapshot();
      setDawTracks((prev) =>
        prev.map((track) =>
          track.id === trackId
            ? {
                ...track,
                takeLanes: (track.takeLanes || []).map((lane) =>
                  lane.id === laneId ? { ...lane, ...patch, id: lane.id, trackId } : lane
                ),
              }
            : track
        )
      );
    },
    [pushUndoSnapshot]
  );

  const handleRemoveTakeLane = useCallback(
    (trackId: string, laneId: string) => {
      pushUndoSnapshot();
      setDawTracks((prev) =>
        prev.map((track) =>
          track.id === trackId
            ? { ...track, takeLanes: (track.takeLanes || []).filter((lane) => lane.id !== laneId) }
            : track
        )
      );
    },
    [pushUndoSnapshot]
  );

  const handleSetActiveTake = useCallback(
    (trackId: string, laneId: string, takeId: string) => {
      pushUndoSnapshot();
      setDawTracks((prev) =>
        prev.map((track) =>
          track.id === trackId
            ? {
                ...track,
                takeLanes: (track.takeLanes || []).map((lane) =>
                  lane.id === laneId ? setActiveTake(lane, takeId) : lane
                ),
              }
            : track
        )
      );
    },
    [pushUndoSnapshot]
  );

  const handleCompRange = useCallback(
    (trackId: string, laneId: string, takeId: string, startBeat: number, endBeat: number) => {
      pushUndoSnapshot();
      const currentTrack = dawRef.current.tracks.find((track) => track.id === trackId);
      const currentLane = currentTrack?.takeLanes?.find((lane) => lane.id === laneId);
      if (currentLane) {
        const painted = applyCompRange(currentLane, takeId, startBeat, endBeat);
        flashStatus(`Comp: ${painted.comp.length} segment${painted.comp.length === 1 ? "" : "s"}`);
      }
      setDawTracks((prev) =>
        prev.map((track) =>
          track.id === trackId
            ? {
                ...track,
                takeLanes: (track.takeLanes || []).map((lane) =>
                  lane.id === laneId
                    ? applyCompRange(lane, takeId, startBeat, endBeat)
                    : lane
                ),
              }
            : track
        )
      );
    },
    [flashStatus, pushUndoSnapshot]
  );

  const handleClearComp = useCallback(
    (trackId: string, laneId: string) => {
      pushUndoSnapshot();
      setDawTracks((prev) =>
        prev.map((track) =>
          track.id === trackId
            ? {
                ...track,
                takeLanes: (track.takeLanes || []).map((lane) =>
                  lane.id === laneId ? clearComp(lane) : lane
                ),
              }
            : track
        )
      );
    },
    [pushUndoSnapshot]
  );

  const handleSetCrossfade = useCallback(
    (trackId: string, leftClipId: string, rightClipId: string, lengthBeats: number, curve: Crossfade["curve"] = "equalPower") => {
      // A crossfade drag updates on every mousemove; coalesce into one undo
      // entry per gesture instead of one per pixel.
      const now = Date.now();
      if (now - lastCrossfadeUndoRef.current > 700) {
        lastCrossfadeUndoRef.current = now;
        pushUndoSnapshot();
      }
      setDawTracks((prev) =>
        prev.map((track) => {
          if (track.id !== trackId) return track;
          const rest = (track.crossfades || []).filter(
            (xfade) => !(xfade.leftClipId === leftClipId && xfade.rightClipId === rightClipId)
          );
          if (!(lengthBeats > 0.0001)) {
            return { ...track, crossfades: rest };
          }
          return {
            ...track,
            crossfades: [
              ...rest,
              {
                id: makeCrossfadeId(),
                trackId,
                leftClipId,
                rightClipId,
                lengthBeats: Math.max(0.0001, lengthBeats),
                curve,
              },
            ],
          };
        })
      );
    },
    [pushUndoSnapshot]
  );

  const handleRemoveCrossfade = useCallback(
    (trackId: string, leftClipId: string, rightClipId: string) => {
      pushUndoSnapshot();
      setDawTracks((prev) =>
        prev.map((track) =>
          track.id === trackId
            ? {
                ...track,
                crossfades: (track.crossfades || []).filter(
                  (xfade) =>
                    !(xfade.leftClipId === leftClipId && xfade.rightClipId === rightClipId)
                ),
              }
            : track
        )
      );
    },
    [pushUndoSnapshot]
  );

  // -------------------------------------------------------------------------
  // Ripple editing
  // -------------------------------------------------------------------------
  const handleRippleDeleteRange = useCallback(
    (startBeat: number, endBeat: number) => {
      const start = Math.max(0, Math.min(startBeat, endBeat));
      const end = Math.max(startBeat, endBeat);
      if (!(end - start > 0.0001)) {
        flashStatus("Select a loop range or a clip to ripple delete");
        return;
      }
      pushUndoSnapshot();
      const state = dawRef.current;
      setDawTracks((prev) =>
        rippleDeleteAcrossTracks(prev, start, end, {
          bpm: state.bpm,
          playbackSpeed: state.playbackSpeed,
        })
      );
      setLoopRegion((prev) =>
        prev.enabled && prev.startBeat >= end
          ? { ...prev, startBeat: prev.startBeat - (end - start), endBeat: prev.endBeat - (end - start) }
          : prev
      );
      flashStatus(`Ripple-deleted ${(end - start).toFixed(2)} beats across all tracks`);
    },
    [flashStatus, pushUndoSnapshot]
  );

  const handleRippleInsertBars = useCallback(
    (count = 1) => {
      const state = dawRef.current;
      const atBeat = dawTransportRef.current?.getCurrentBeat() ?? 0;
      const lengthBeats = beatsPerBar(state.timeSignature) * Math.max(1, Math.round(count));
      pushUndoSnapshot();
      setDawTracks((prev) =>
        rippleInsertAcrossTracks(prev, atBeat, lengthBeats, {
          bpm: state.bpm,
          playbackSpeed: state.playbackSpeed,
        })
      );
      flashStatus(`Inserted ${count} bar${count === 1 ? "" : "s"} at beat ${atBeat.toFixed(2)}`);
    },
    [flashStatus, pushUndoSnapshot]
  );

  /**
   * End-to-end verification inside the real engine: generates two tones,
   * bounces them through the offline arrangement renderer as two independent
   * sampler tracks and probes the result. Never touches the user's tracks.
   */
  const handleVerifyMultisample = useCallback(async () => {
    flashStatus("Testing multi-sample engine — rendering two generated samples…");
    try {
      const report = await runMultiSampleSelfTest();
      refreshAssetList();
      flashStatus(`${report.ok ? "✓" : "⚠"} ${report.message}`);
      return report;
    } catch (err) {
      flashStatus(`Multi-sample self-test failed: ${String(err)}`);
      throw err;
    }
  }, [flashStatus, refreshAssetList]);

  const handleAddDawTrack = useCallback(
    (type: DawTrackType) => {
      pushUndoSnapshot();
      const nt = createNewDawTrack(type, dawTracks.length);
      setDawTracks((prev) => [...prev, nt]);
      setLauncherScenes((prev) =>
        prev.map((scene) => ({
          ...scene,
          slots: { ...scene.slots, [nt.id]: { patternId: null } },
        }))
      );
      setSelectedTrackId(nt.id);
      flashStatus(`Added track: ${nt.name}`);
    },
    [dawTracks.length, flashStatus, pushUndoSnapshot]
  );

  const handleBounceBeatWav = useCallback(async () => {
    flashStatus("Bouncing full multi-track arrangement to WAV...");
    setBusyLabel("Bouncing arrangement");
    try {
      const result = await renderMasterMix(projectAssets.getBuffer(LEGACY_ASSET_ID) || buffer, fxGraph, dawRef.current, {
        playbackActive: Boolean(isDawPlayingRef.current),
      });
      setLastMixReport(result.report);
      const safeName = track.name.replace(/[^a-z0-9]+/gi, "_");
      triggerDownload(result.blob, `${safeName}_Beat_${projectBpm}bpm.wav`);
      const lufs = Number.isFinite(result.report.integratedLufs)
        ? `${result.report.integratedLufs.toFixed(1)} LUFS-I`
        : "silent";
      flashStatus(`Exported full arrangement WAV (${lufs}, ${result.report.truePeakDb.toFixed(1)} dBTP)`);
      pushToast({ kind: "success", message: `Bounced ${safeName}_Beat_${projectBpm}bpm.wav` });
    } catch (err) {
      flashStatus(`⚠ Bounce failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyLabel(null);
    }
  }, [buffer, fxGraph, track.name, projectBpm, flashStatus, pushToast]);

  // ---------------------------------------------------------------------------
  // Arrangement structure, drawn automation and MIDI I/O (workstream C)
  // ---------------------------------------------------------------------------

  const handleUpdateAutomation = useCallback((lanes: AutomationLane[]) => {
    setAutomation(lanes);
  }, []);

  const handleChangeAutomationMode = useCallback(
    (mode: AutomationMode) => {
      pushUndoSnapshot();
      finishAutomationPass();
      setAutomationMode(mode);
      flashStatus(`Automation mode: ${mode}`);
    },
    [flashStatus, finishAutomationPass, pushUndoSnapshot]
  );

  // ---------------------------------------------------------------------------
  // Composition tools: chord track, generation, detection, note transforms,
  // groove templates and per-step drum dynamics.
  // ---------------------------------------------------------------------------
  const resolveCompositionTrack = useCallback(
    (trackId: string | undefined, type: DawTrackType): DawTrack | null => {
      const tracks = dawRef.current.tracks;
      if (trackId) {
        const found = tracks.find((t) => t.id === trackId);
        if (!found) throw new Error(`Track '${trackId}' not found.`);
        if (found.type !== type) {
          throw new Error(`Track '${found.name}' is ${found.type}; this tool needs a ${type} track.`);
        }
        return found;
      }
      return (
        tracks.find((t) => t.id === dawRef.current.selectedTrackId && t.type === type) ||
        tracks.find((t) => t.type === type) ||
        null
      );
    },
    []
  );

  const handleUpdateChordTrack = useCallback(
    (patch: Partial<ChordTrackState>) => {
      pushUndoSnapshot();
      setChordTrack((prev) => sanitizeChordTrack({ ...prev, ...patch }));
    },
    [pushUndoSnapshot]
  );

  const handleSaveChordSet = useCallback(
    (name?: string): { setId: string; name: string; chordCount: number } => {
      const current = dawRef.current.chordTrack;
      if (current.events.length === 0) {
        throw new Error("The chord track has no chords to save. Generate or detect a progression first.");
      }
      pushUndoSnapshot();
      const base = (name && name.trim()) || `Chord set ${current.sets.length + 1}`;
      const setId = `set-${Date.now().toString(36)}`;
      const chordSet = {
        id: setId,
        name: base.slice(0, 80),
        key: current.key,
        scale: current.scale,
        events: JSON.parse(JSON.stringify(current.events)) as ChordEvent[],
      };
      setChordTrack((prev) => ({
        ...prev,
        sets: [...prev.sets, chordSet],
        activeSetId: setId,
        padMode: "set",
      }));
      flashStatus(`Saved chord set "${base}" (${chordSet.events.length} chords)`);
      return { setId, name: base, chordCount: chordSet.events.length };
    },
    [flashStatus, pushUndoSnapshot]
  );

  const handleGenerateChords = useCallback(
    (args: {
      trackId?: string;
      key?: number | string;
      scale?: string;
      presetId?: string;
      degrees?: number[];
      qualityOverrides?: ChordEvent["quality"][];
      seventh?: boolean;
      barsPerChord?: number;
      bars?: number;
      startBeat?: number;
      octave?: number;
      inversionStrategy?: "root" | "voiceLead" | "seeded";
      seed?: number | string;
      rhythm?: ChordRhythm;
      pulseSteps?: number;
      gateSteps?: number;
      velocity?: number;
      bass?: boolean;
      replace?: boolean;
      writeSteps?: boolean;
    }): {
      trackId: string;
      presetId: string | null;
      chordCount: number;
      noteCount: number;
      chords: string[];
      events: ChordEvent[];
    } => {
      const current = dawRef.current;
      const keyArg = args.key;
      const key =
        typeof keyArg === "string"
          ? (() => {
              const parsed = parseChordSymbol(keyArg);
              return parsed ? parsed.root : current.chordTrack.key;
            })()
          : typeof keyArg === "number" && Number.isFinite(keyArg)
            ? ((Math.round(keyArg) % 12) + 12) % 12
            : current.chordTrack.key;
      const scale = args.scale || current.chordTrack.scale;
      const bars = args.bars ?? current.bars;
      const generated = generateProgression({
        key,
        scale,
        presetId: args.presetId,
        degrees: args.degrees,
        qualityOverrides: args.qualityOverrides,
        seventh: args.seventh,
        barsPerChord: args.barsPerChord,
        bars,
        startBeat: args.startBeat,
        octave: args.octave,
        inversionStrategy: args.inversionStrategy,
        seed: args.seed,
      });
      const sig = current.timeSignature;
      const totalSteps = current.bars * stepsPerBar(sig);
      const steps = chordEventsToSteps(generated.events, {
        rhythm: args.rhythm || "hold",
        pulseSteps: args.pulseSteps,
        gateSteps: args.gateSteps,
        velocity: args.velocity,
        bass: args.bass,
        totalSteps,
        startStep: args.startBeat ? Math.round(args.startBeat * 4) : 0,
      });

      pushUndoSnapshot();
      const shouldWrite = args.writeSteps !== false;
      if (shouldWrite) {
        let target = resolveCompositionTrack(args.trackId, "synth");
        let created = false;
        if (!target) {
          target = createNewDawTrack("synth", current.tracks.length, "Chords");
          created = true;
        }
        const targetId = target.id;
        const replace = args.replace !== false && !created;
        const nextSteps = replace
          ? steps
          : dedupeSteps([...(target.synthSteps || []), ...steps]);
        setDawTracks((prev) => {
          if (created) {
            return [...prev, { ...target!, synthSteps: nextSteps }];
          }
          return prev.map((t) => (t.id === targetId ? { ...t, synthSteps: nextSteps } : t));
        });
        if (created) setSelectedTrackId(targetId);
        setChordTrack((prev) => ({
          ...prev,
          key: generated.key,
          scale: generated.scale,
          events: generated.events,
        }));
        const symbols = generated.events.map((event) => chordEventSymbol(event));
        flashStatus(
          `Generated ${generated.events.length} chords (${symbols.join(" – ")}) on ${
            created ? "new synth track" : target.name
          }`
        );
        return {
          trackId: targetId,
          presetId: generated.presetId,
          chordCount: generated.events.length,
          noteCount: nextSteps.length,
          chords: symbols,
          events: generated.events,
        };
      }
      setChordTrack((prev) => ({
        ...prev,
        key: generated.key,
        scale: generated.scale,
        events: generated.events,
      }));
      return {
        trackId: args.trackId || "",
        presetId: generated.presetId,
        chordCount: generated.events.length,
        noteCount: 0,
        chords: generated.events.map((event) => chordEventSymbol(event)),
        events: generated.events,
      };
    },
    [flashStatus, pushUndoSnapshot, resolveCompositionTrack]
  );

  const handleSetChordTrack = useCallback(
    (args: {
      key?: number | string;
      scale?: string;
      enabled?: boolean;
      padMode?: "set" | "degrees";
      activeSetId?: string;
      clear?: boolean;
      events?: Array<{
        beat?: number;
        durationBeats?: number;
        chord?: string;
        root?: number;
        quality?: ChordEvent["quality"];
        inversion?: number;
        octave?: number;
      }>;
      sets?: ChordTrackState["sets"];
    }): ChordTrackState => {
      const current = dawRef.current.chordTrack;
      let key = current.key;
      if (typeof args.key === "number" && Number.isFinite(args.key)) {
        key = ((Math.round(args.key) % 12) + 12) % 12;
      } else if (typeof args.key === "string") {
        const parsed = parseChordSymbol(args.key);
        if (parsed) key = parsed.root;
      }
      const events = args.clear
        ? []
        : Array.isArray(args.events)
          ? args.events.map((item, index) => {
              const parsed = item.chord ? parseChordSymbol(item.chord) : null;
              const root =
                parsed?.root ??
                (typeof item.root === "number" ? ((Math.round(item.root) % 12) + 12) % 12 : 0);
              const quality = (parsed?.quality || item.quality || "maj") as ChordEvent["quality"];
              return {
                id: `chord-agent-${index}-${root}`,
                beat: Math.max(0, Number(item.beat ?? index * 4)),
                durationBeats: Math.max(0.25, Number(item.durationBeats ?? 4)),
                root,
                quality,
                inversion: Math.max(
                  0,
                  Math.min(3, Math.round(Number(item.inversion ?? parsed?.inversion ?? 0)))
                ),
                octave: Math.max(0, Math.min(7, Math.round(Number(item.octave ?? 3)))),
              };
            })
          : current.events;
      pushUndoSnapshot();
      const next = sanitizeChordTrack({
        ...current,
        key,
        scale: args.scale || current.scale,
        enabled: args.enabled ?? current.enabled,
        padMode: args.padMode || current.padMode,
        activeSetId: args.activeSetId || current.activeSetId,
        sets: Array.isArray(args.sets) ? args.sets : current.sets,
        events,
      });
      setChordTrack(next);
      flashStatus(
        `Chord track: ${next.events.length} chord(s) in ${next.scale} — pad mode ${next.padMode}`
      );
      return next;
    },
    [flashStatus, pushUndoSnapshot]
  );

  const handleDetectChords = useCallback(
    (args: {
      trackId?: string;
      startBeat?: number;
      endBeat?: number;
      windowBeats?: number;
      minConfidence?: number;
      octave?: number;
      append?: boolean;
    }): { trackId: string; chordCount: number; chords: string[]; events: ChordEvent[] } => {
      const target = resolveCompositionTrack(args.trackId, "synth");
      if (!target) throw new Error("No synth track to detect chords from.");
      const events = detectChordsFromSteps(target.synthSteps || [], {
        startBeat: args.startBeat,
        endBeat: args.endBeat,
        windowBeats: args.windowBeats,
        minConfidence: args.minConfidence,
        octave: args.octave,
      });
      if (events.length === 0) {
        throw new Error(
          "No confident chords found in that range. Add sustained chord notes (2+ simultaneous pitches) first."
        );
      }
      pushUndoSnapshot();
      const existing = args.append ? dawRef.current.chordTrack.events : [];
      const merged = [...existing, ...events].sort((a, b) => a.beat - b.beat);
      setChordTrack((prev) => sanitizeChordTrack({ ...prev, events: merged }));
      const chords = events.map((event) => chordEventSymbol(event));
      flashStatus(`Detected ${events.length} chords on ${target.name}: ${chords.join(" – ")}`);
      return { trackId: target.id, chordCount: events.length, chords, events };
    },
    [flashStatus, pushUndoSnapshot, resolveCompositionTrack]
  );

  const handleComposeTransform = useCallback(
    (args: {
      trackId?: string;
      op:
        | "arp"
        | "strum"
        | "repeat"
        | "quantize"
        | "humanize"
        | "probability"
        | "ratchet"
        | "flam"
        | "swing"
        | "fitScale"
        | "velocity";
      startBeat?: number;
      endBeat?: number;
      pattern?: "up" | "down" | "updown" | "downup" | "asPlayed" | "random";
      rateSteps?: number;
      octaves?: number;
      gate?: number;
      spreadSteps?: number;
      order?: "up" | "down" | "random";
      velocitySpread?: number;
      divisionSteps?: number;
      repeats?: number;
      velocityDecay?: number;
      grid?: number;
      strength?: number;
      swing?: number;
      timingSteps?: number;
      velocity?: number;
      probability?: number;
      ratchet?: number;
      flam?: number;
      root?: number;
      scale?: string;
      fitMode?: "nearest" | "up" | "down";
      seed?: number | string;
    }): { trackId: string; op: string; before: number; after: number } => {
      const target = resolveCompositionTrack(args.trackId, "synth");
      if (!target) throw new Error("No synth track to edit.");
      const steps = target.synthSteps || [];
      if (steps.length === 0) throw new Error(`Track '${target.name}' has no notes to edit.`);
      const startStep = args.startBeat === undefined ? 0 : Math.round(args.startBeat * 4);
      const endStep = args.endBeat === undefined ? undefined : Math.round(args.endBeat * 4);
      const range = { fromStep: startStep, toStep: endStep };
      let next = steps;
      switch (args.op) {
        case "arp": {
          const result = arpeggiate(steps, {
            pattern: args.pattern,
            rateSteps: args.rateSteps,
            octaves: args.octaves,
            gate: args.gate,
            startStep,
            endStep,
            seed: args.seed,
            velocity: args.velocity,
          });
          next = result.steps;
          break;
        }
        case "strum":
          next = strumSteps(steps, {
            spreadSteps: args.spreadSteps,
            order: args.order,
            velocitySpread: args.velocitySpread,
            seed: args.seed,
            fromStep: startStep,
            toStep: endStep,
          });
          break;
        case "repeat":
          next = repeatSteps(steps, {
            divisionSteps: args.divisionSteps,
            repeats: args.repeats,
            velocityDecay: args.velocityDecay,
            fromStep: startStep,
            toStep: endStep,
          });
          break;
        case "quantize":
          next = quantizeSteps(steps, {
            gridSteps: args.grid,
            strength: args.strength,
            swing: args.swing,
            ...range,
          });
          break;
        case "humanize":
          next = humanizeSteps(steps, {
            timingSteps: args.timingSteps,
            velocity: args.velocity,
            seed: args.seed ?? "humanize",
            ...range,
          });
          break;
        case "probability":
          next = setNoteProbability(steps, args.probability ?? 0.5, range);
          break;
        case "ratchet":
          next = setNoteRatchet(steps, args.ratchet ?? 2, range);
          break;
        case "flam":
          next = setNoteFlam(steps, args.flam ?? 0.2, range);
          break;
        case "swing":
          next = applyNoteSwing(steps, args.swing ?? 0.25, range);
          break;
        case "fitScale":
          next = fitStepsToScale(steps, {
            root: args.root ?? dawRef.current.chordTrack.key,
            scale: (args.scale || dawRef.current.chordTrack.scale) as any,
            mode: args.fitMode,
            ...range,
          });
          break;
        case "velocity":
          next = setStepVelocity(steps, args.velocity ?? 0.8, range);
          break;
        default:
          throw new Error(`Unknown composition op '${args.op}'.`);
      }
      pushUndoSnapshot();
      setDawTracks((prev) =>
        prev.map((t) => (t.id === target.id ? { ...t, synthSteps: next } : t))
      );
      flashStatus(
        `Composition: ${args.op} on ${target.name} (${steps.length} → ${next.length} notes)`
      );
      return { trackId: target.id, op: args.op, before: steps.length, after: next.length };
    },
    [flashStatus, pushUndoSnapshot, resolveCompositionTrack]
  );

  const handleApplyGroove = useCallback(
    (args: {
      trackId?: string;
      templateId?: string;
      template?: GrooveTemplate;
      strength?: number;
      timingAmount?: number;
      velocityAmount?: number;
      kind?: "synth" | "drums";
    }): { trackId: string; applied: boolean; templateId: string; templateName: string } => {
      const requested = args.trackId
        ? dawRef.current.tracks.find((t) => t.id === args.trackId)
        : null;
      const selected = dawRef.current.tracks.find(
        (t) => t.id === dawRef.current.selectedTrackId
      );
      const kind =
        args.kind ||
        (requested
          ? requested.type === "drums"
            ? "drums"
            : "synth"
          : selected
            ? selected.type === "drums"
              ? "drums"
              : "synth"
            : dawRef.current.tracks.some((t) => t.type === "drums")
              ? "drums"
              : "synth");
      const template =
        (args.template && Array.isArray(args.template.cells) ? args.template : null) ||
        findGroovePreset(args.templateId || "") ||
        grooveTemplates.find((g) => g.id === args.templateId);
      if (!template || !Array.isArray(template.cells) || template.cells.length === 0) {
        throw new Error(`Groove template '${args.templateId || ""}' not found.`);
      }
      pushUndoSnapshot();
      if (kind === "drums") {
        const target = resolveCompositionTrack(args.trackId, "drums");
        if (!target || !target.drumGrid) throw new Error("No drum grid to apply the groove to.");
        const dynamics = applyGrooveToDrums(target.drumGrid, template, target.drumDynamics || {}, {
          strength: args.strength,
          timingAmount: args.timingAmount,
          velocityAmount: args.velocityAmount,
        });
        setDawTracks((prev) =>
          prev.map((t) => (t.id === target.id ? { ...t, drumDynamics: dynamics } : t))
        );
        flashStatus(`Applied groove "${template.name}" to ${target.name}`);
        return { trackId: target.id, applied: true, templateId: template.id, templateName: template.name };
      }
      const target = resolveCompositionTrack(args.trackId, "synth");
      if (!target) throw new Error("No synth track to apply the groove to.");
      const next = applyGroove(target.synthSteps || [], template, {
        strength: args.strength,
        timingAmount: args.timingAmount,
        velocityAmount: args.velocityAmount,
      });
      setDawTracks((prev) =>
        prev.map((t) => (t.id === target.id ? { ...t, synthSteps: next } : t))
      );
      flashStatus(`Applied groove "${template.name}" to ${target.name}`);
      return { trackId: target.id, applied: true, templateId: template.id, templateName: template.name };
    },
    [flashStatus, grooveTemplates, pushUndoSnapshot, resolveCompositionTrack]
  );

  const handleExtractGroove = useCallback(
    (args: {
      trackId?: string;
      kind?: "synth" | "drums";
      sizeCells?: number;
      name?: string;
      save?: boolean;
      fromBeat?: number;
      toBeat?: number;
    }): GrooveTemplate => {
      const requested = args.trackId
        ? dawRef.current.tracks.find((t) => t.id === args.trackId)
        : null;
      const selected = dawRef.current.tracks.find(
        (t) => t.id === dawRef.current.selectedTrackId
      );
      const kind =
        args.kind ||
        (requested
          ? requested.type === "drums"
            ? "drums"
            : "synth"
          : selected
            ? selected.type === "drums"
              ? "drums"
              : "synth"
            : dawRef.current.tracks.some((t) => t.type === "drums")
              ? "drums"
              : "synth");
      let steps: Array<{ step: number; midi: number; velocity: number; offsetSteps?: number }> = [];
      let sourceName = "Groove";
      if (kind === "drums") {
        const target = resolveCompositionTrack(args.trackId, "drums");
        if (!target || !target.drumGrid) throw new Error("No drum grid to extract from.");
        sourceName = target.name;
        const maxLen = Math.max(
          1,
          ...Object.values(target.drumGrid).map((lane) => lane?.length || 0)
        );
        for (const [laneId, lane] of Object.entries(target.drumGrid)) {
          if (!lane) continue;
          const dyn = target.drumDynamics?.[laneId as DrumLaneId];
          for (let step = 0; step < maxLen; step++) {
            if (!lane[step % lane.length]) continue;
            steps.push({
              step,
              midi: 36,
              velocity:
                dyn?.velocity && dyn.velocity.length > 0
                  ? dyn.velocity[step % dyn.velocity.length]
                  : 0.9,
              offsetSteps:
                dyn?.offsetSteps && dyn.offsetSteps.length > 0
                  ? dyn.offsetSteps[step % dyn.offsetSteps.length]
                  : 0,
            });
          }
        }
      } else {
        const target = resolveCompositionTrack(args.trackId, "synth");
        if (!target) throw new Error("No synth track to extract from.");
        sourceName = target.name;
        steps = target.synthSteps || [];
      }
      if (steps.length === 0) throw new Error("The selected track has no notes/hits to extract.");
      const fromStep = args.fromBeat === undefined ? undefined : Math.round(args.fromBeat * 4);
      const toStep = args.toBeat === undefined ? undefined : Math.round(args.toBeat * 4);
      const template = extractGroove(steps, {
        sizeCells: args.sizeCells ?? 16,
        name: args.name || `${sourceName} groove`,
        fromStep,
        toStep,
      });
      const save = args.save !== false;
      if (save) {
        pushUndoSnapshot();
        setGrooveTemplates((prev) => [
          ...prev.filter((g) => g.id !== template.id),
          template,
        ]);
      }
      flashStatus(`Extracted groove "${template.name}" from ${sourceName}`);
      return template;
    },
    [flashStatus, pushUndoSnapshot, resolveCompositionTrack]
  );

  const handleSaveGroove = useCallback(
    (template: GrooveTemplate) => {
      pushUndoSnapshot();
      setGrooveTemplates((prev) => [...prev.filter((g) => g.id !== template.id), template]);
      flashStatus(`Saved groove "${template.name}"`);
    },
    [flashStatus, pushUndoSnapshot]
  );

  const handleSetDrumDynamics = useCallback(
    (args: {
      trackId?: string;
      lane: DrumLaneId;
      step?: number;
      velocity?: number | number[];
      probability?: number | number[];
      offsetSteps?: number | number[];
    }): { trackId: string; lane: DrumLaneId; updated: boolean } => {
      const target = resolveCompositionTrack(args.trackId, "drums");
      if (!target || !target.drumGrid) throw new Error("No drum track found.");
      if (!(args.lane in target.drumGrid)) throw new Error(`Unknown drum lane '${args.lane}'.`);
      const laneSteps = target.drumGrid[args.lane] || [];
      const length = Math.max(1, laneSteps.length);
      const current = target.drumDynamics?.[args.lane] || {};
      const applyValue = (
        existing: number[] | undefined,
        value: number | number[] | undefined,
        clamp: (v: number) => number,
        fallback: number
      ): number[] | undefined => {
        if (value === undefined) return existing;
        if (Array.isArray(value)) {
          const next = Array.from({ length }, (_, i) => clamp(Number(value[i] ?? value[value.length - 1] ?? fallback)));
          return next;
        }
        const next = Array.from({ length }, (_, i) => existing?.[i] ?? clamp(fallback));
        if (args.step !== undefined) {
          const index = ((Math.round(args.step) % length) + length) % length;
          next[index] = clamp(Number(value));
        } else {
          for (let i = 0; i < next.length; i++) next[i] = clamp(Number(value));
        }
        return next;
      };
      const velocity = applyValue(current.velocity, args.velocity, (v) => Math.max(0.02, Math.min(1, v)), 0.9);
      const probability = applyValue(current.probability, args.probability, (v) => Math.max(0, Math.min(1, v)), 1);
      const offsets = applyValue(current.offsetSteps, args.offsetSteps, (v) => Math.max(-1, Math.min(1, v)), 0);
      // Pointer painting emits many updates in one gesture; coalesce them into
      // one undo entry like the piano roll's drag edits.
      pushAutoUndo();
      setDawTracks((prev) =>
        prev.map((t) =>
          t.id === target.id
            ? {
                ...t,
                drumDynamics: {
                  ...(t.drumDynamics || {}),
                  [args.lane]: { velocity, probability, offsetSteps: offsets },
                },
              }
            : t
        )
      );
      return { trackId: target.id, lane: args.lane, updated: true };
    },
    [pushAutoUndo, resolveCompositionTrack]
  );

  const handleAuditionChord = useCallback((notes: number[], velocity = 0.78): boolean => {
    if (notes.length === 0) return false;
    const target = resolveCompositionTrack(undefined, "synth");
    const voice = target?.synthVoice || "junoPad";
    const patch = target?.synthPatch || getDefaultSynthPatch(voice);
    try {
      const ctx = audioEngine.ensureContext();
      const dest =
        target?.sendToFx && audioEngine.getFxInput()
          ? audioEngine.getFxInput()!
          : audioEngine.getMasterOutput();
      if (!dest) return false;
      const now = ctx.currentTime + 0.01;
      notes.forEach((midi) => {
        triggerProSynthVoice(
          ctx,
          dest,
          midi,
          voice,
          0.9,
          now,
          velocity,
          patch,
          `chord-pad:${target?.id || "preview"}`
        );
      });
      return true;
    } catch {
      return false;
    }
  }, [resolveCompositionTrack]);

  const handleAuditionChordConfigured = useCallback(
    (notes: number[]) => {
      const ok = handleAuditionChord(notes);
      if (!ok) flashStatus("Could not audition the chord — audio context unavailable.");
    },
    [flashStatus, handleAuditionChord]
  );

  const handleStampChordPad = useCallback(
    (notes: number[], beat: number): { trackId: string; notes: number; step: number } | null => {
      const target = resolveCompositionTrack(undefined, "synth");
      if (!target) {
        flashStatus("Add a synth track before writing chord pads.");
        return null;
      }
      const current = dawRef.current;
      const totalSteps = current.bars * stepsPerBar(current.timeSignature);
      const start = Math.max(0, Math.min(totalSteps - 1, Math.round(beat * 4)));
      const length = Math.max(1, Math.min(16, totalSteps - start));
      const stamped = notes.map((midi) => ({
        step: start,
        midi,
        velocity: 0.8,
        lengthSteps: length,
      }));
      pushUndoSnapshot();
      const next = dedupeSteps([...(target.synthSteps || []), ...stamped]);
      setDawTracks((prev) =>
        prev.map((t) => (t.id === target.id ? { ...t, synthSteps: next } : t))
      );
      return { trackId: target.id, notes: stamped.length, step: start };
    },
    [flashStatus, pushUndoSnapshot, resolveCompositionTrack]
  );

  const handleDeleteGroove = useCallback(
    (id: string) => {
      pushUndoSnapshot();
      setGrooveTemplates((prev) => prev.filter((g) => g.id !== id));
      flashStatus("Deleted groove template");
    },
    [flashStatus, pushUndoSnapshot]
  );

  const handleAddMarker = useCallback(
    (kind: Marker["kind"], beatOverride?: number, nameOverride?: string) => {
      const d = dawRef.current;
      const perBar = beatsPerBar(d.timeSignature);
      const requested =
        typeof beatOverride === "number" && Number.isFinite(beatOverride)
          ? beatOverride
          : Math.round(dawTransportRef.current?.getCurrentBeat() ?? 0);
      const beat = Math.max(
        0,
        Math.min(meterTotalBeats(d.bars, d.timeSignature) - 0.25, requested)
      );
      const count = d.markers.filter((m) => m.kind === kind).length + 1;
      const marker: Marker = {
        id: `mk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        beat,
        name: nameOverride || (kind === "section" ? `Section ${count}` : `Marker ${count}`),
        kind,
        color:
          kind === "section"
            ? ["#38bdf8", "#a78bfa", "#34d399", "#fb923c", "#f472b6", "#facc15"][
                (count - 1) % 6
              ]
            : undefined,
        endBeat:
          kind === "section"
            ? Math.min(meterTotalBeats(d.bars, d.timeSignature), beat + perBar * 4)
            : undefined,
      };
      pushUndoSnapshot();
      setMarkers((prev) => [...prev, marker].sort((a, b) => a.beat - b.beat));
      flashStatus(`Added ${kind} "${marker.name}"`);
      return marker;
    },
    [pushUndoSnapshot, flashStatus]
  );

  const handleChangeTimeSignature = useCallback(
    (sig: TimeSignature) => {
      const next = {
        numerator: Math.max(1, Math.min(16, Math.round(sig.numerator))),
        denominator: [4, 8, 16].includes(sig.denominator) ? sig.denominator : 4,
      };
      pushUndoSnapshot();
      setTimeSignature(next);
      const newTotal = meterTotalBeats(dawRef.current.bars, next);
      setLoopRegion((prev) => ({
        ...prev,
        startBeat: Math.max(0, Math.min(newTotal - 0.5, prev.startBeat)),
        endBeat: Math.max(1, Math.min(newTotal, prev.endBeat)),
      }));
      flashStatus(`Time signature ${next.numerator}/${next.denominator}`);
    },
    [pushUndoSnapshot, flashStatus]
  );

  const handleApplyTemplate = useCallback(
    (id: string) => {
      const template = findTemplate(id);
      if (!template) {
        flashStatus(`⚠ Unknown template "${id}"`);
        return;
      }
      if (
        !window.confirm(
          `Apply "${template.name}"? This replaces the current tracks and arrangement (undo is available).`
        )
      ) {
        return;
      }
      pushUndoSnapshot();
      applyTemplateCore(template);
      flashStatus(`Applied template "${template.name}" — clean FX, 1.0× speed, 0st slices`);
    },
    [pushUndoSnapshot, flashStatus, applyTemplateCore]
  );

  const buildMidiForProject = useCallback(() => {
    const d = dawRef.current;
    return buildArrangementSmf({
      bpm: d.bpm,
      tempoMap: d.tempoMap,
      bars: d.bars,
      slices: d.slices,
      tracks: d.tracks,
      timeSignature: d.timeSignature,
      markers: d.markers,
      respectMute: true,
      conductorTrack: true,
    });
  }, []);

  const handleExportMidi = useCallback(async (download = true) => {
    const { file, trackNotes, warnings } = buildMidiForProject();
    const bytes = writeSmf(file);
    const safeName = (track.name || "dawgify").replace(/[^a-z0-9]+/gi, "_");
    const filename = `${safeName}_${projectBpm}bpm.mid`;
    if (download) {
      triggerDownload(new Blob([bytes as unknown as BlobPart], { type: "audio/midi" }), filename);
    }
    const savedPath = await saveMidiViaBridge(bytes, filename);
    const notes = Object.values(trackNotes).reduce((a, b) => a + b, 0);
    flashStatus(
      `Exported MIDI (${notes} notes, ${file.tracks.length} tracks)${savedPath ? ` → ${savedPath}` : ""}${
        warnings.length ? ` · ${warnings[0]}` : ""
      }`
    );
    return { filename, bytes, savedPath, notes, trackNotes, warnings: [...file.warnings, ...warnings] };
  }, [buildMidiForProject, track.name, projectBpm, flashStatus]);

  interface MidiImportOptionsInternal {
    bytes: Uint8Array;
    mode?: "replace" | "merge";
    trackId?: string;
    useFileTempo?: boolean;
    maxBars?: number;
    /** Ask before replacing existing melodic material (UI imports only). */
    confirmReplace?: boolean;
  }

  const importMidiBytes = useCallback(
    (opts: MidiImportOptionsInternal) => {
      const d = dawRef.current;
      const parsed = parseSmf(opts.bytes);
      const plan = planMidiImport(parsed, {
        maxBars: Number.isFinite(Number(opts.maxBars))
          ? Math.min(MAX_BARS, Math.max(1, Math.round(Number(opts.maxBars))))
          : MAX_BARS,
        defaultBpm: d.bpm,
        fallbackTimeSignature: d.timeSignature,
      });
      if (plan.synthTracks.length === 0 && plan.drumTracks.length === 0) {
        flashStatus("⚠ MIDI file has no importable notes");
        return {
          ok: false,
          error: "No importable notes found in the MIDI file.",
          bpm: plan.bpm ?? d.bpm,
          warnings: plan.warnings,
          stats: plan.stats,
        };
      }
      const hasExistingSynth = d.tracks.some(
        (t) => t.type === "synth" && (t.synthSteps?.length || 0) > 0
      );
      if (
        opts.confirmReplace &&
        (opts.mode || "replace") === "replace" &&
        plan.synthTracks.length > 0 &&
        hasExistingSynth
      ) {
        const proceed = window.confirm(
          "Replace the current synth tracks with the MIDI file?\n\nOK = replace · Cancel = keep the project (agents can use import_midi mode:'merge' to append)."
        );
        if (!proceed) {
          flashStatus("MIDI import cancelled");
          return { ok: false, cancelled: true };
        }
      }
      pushUndoSnapshot();
      const mode = opts.mode || "replace";
      // A drum-only import should not truncate existing melodic content.
      const preserveLength = mode === "merge" || plan.synthTracks.length === 0;
      const targetBars = Math.max(
        1,
        Math.min(MAX_BARS, Math.max(plan.bars, preserveLength ? d.bars : 1))
      );
      const sig = plan.timeSignature || d.timeSignature;
      const perBarSteps = Math.round(beatsPerBar(sig) * 4);

      // Rebuild track list: replace/append synth tracks, reuse or create drums.
      let nextTracks = d.tracks.map((t) => ({ ...t }));
      const warnings = [...plan.warnings];

      // Tempo / meter / length
      if (opts.useFileTempo !== false && plan.bpm) {
        const bpm = clampProjectBpm(plan.bpm, d.bpm);
        setProjectBpm(bpm);
        audioEngine.setBpm(bpm, d.fxBuses.find((b) => b.id === d.activeFxBusId)?.graph || latestRef.current.fxGraph);
        // Import every tempo event, not just the first one: MIDI files with a
        // tempo map now keep it (notes remain beat-based, as in the file).
        if (plan.tempoMap.length > 1) {
          applyTempoMap(
            plan.tempoMap.map((point) => ({
              beat: point.beat,
              bpm: point.bpm,
              curve: "step" as const,
            })),
            {
              bpm,
              totalBeats: meterTotalBeats(targetBars, sig),
            }
          );
          warnings.push(
            `Imported ${plan.tempoMap.length} tempo events as a variable-BPM map`
          );
        } else {
          applyTempoMap(null, { bpm, totalBeats: meterTotalBeats(targetBars, sig) });
        }
      }
      if (plan.timeSignature) setTimeSignature(plan.timeSignature);
      setDawBars(targetBars);
      const newTotalBeats = meterTotalBeats(targetBars, sig);
      const hiddenClips = d.tracks.reduce(
        (acc, t) =>
          acc +
          (t.type === "sampler"
            ? (t.events || []).filter((ev) => ev.beatStart >= newTotalBeats - 1e-6).length
            : 0),
        0
      );
      if (hiddenClips > 0) {
        warnings.push(
          `${hiddenClips} existing clip(s) lie past the imported length and will not play until you extend the bar count`
        );
      }

      // Drums
      for (const drumPlan of plan.drumTracks) {
        let target = opts.trackId
          ? nextTracks.find((t) => t.id === opts.trackId && t.type === "drums")
          : undefined;
        if (!target) target = nextTracks.find((t) => t.type === "drums");
        if (!target) {
          target = createNewDawTrack("drums", nextTracks.length, drumPlan.name);
          nextTracks.push(target);
          warnings.push(`Created drum track "${target.name}"`);
        }
        if (mode === "merge" && target.drumGrid) {
          const lanes: DrumLaneId[] = ["kick", "sub808", "snare", "hatClosed", "hatOpen", "perc"];
          const merged: typeof target.drumGrid = { ...target.drumGrid };
          for (const lane of lanes) {
            const a = target.drumGrid[lane] || [];
            const b = drumPlan.grid[lane] || [];
            const len = Math.max(a.length, b.length);
            const out = new Array<boolean>(len).fill(false);
            for (let i = 0; i < len; i++) out[i] = Boolean(a[i] || b[i]);
            merged[lane] = out;
          }
          target.drumGrid = merged;
        } else {
          target.drumGrid = drumPlan.grid;
          target.mutedBars = [];
          target.mutedDrums = [];
          if (/^Drums \d+$/.test(target.name) && drumPlan.name) target.name = drumPlan.name;
        }
      }

      // Melodic tracks
      const synthTarget = opts.trackId
        ? nextTracks.find((t) => t.id === opts.trackId && t.type === "synth")
        : undefined;
      const synthPlans = plan.synthTracks;
      if (synthTarget && synthPlans.length === 1 && mode === "replace") {
        synthTarget.synthSteps = synthPlans[0].steps;
        const instrumentId = instrumentForMidiProgram(synthPlans[0].program);
        if (instrumentId) synthTarget.instrument = defaultTrackInstrument(instrumentId);
        if (!synthTarget.name || /^Synth \d+$/.test(synthTarget.name)) synthTarget.name = synthPlans[0].name;
      } else {
        if (mode === "replace" && synthPlans.length > 0) {
          nextTracks = nextTracks.filter((t) => t.type !== "synth");
        }
        synthPlans.forEach((sp, i) => {
          const avg =
            sp.steps.length > 0
              ? sp.steps.reduce((acc, n) => acc + n.midi, 0) / sp.steps.length
              : 60;
          const voice: SynthVoiceType =
            avg < 45 ? "moog808" : avg < 58 ? "rhodes" : avg < 70 ? "junoPad" : "crystalBell";
          const created = createNewDawTrack("synth", nextTracks.length + i, sp.name);
          created.synthVoice = voice;
          created.synthSteps = sp.steps;
          created.muted = false;
          const instrumentId = instrumentForMidiProgram(sp.program);
          if (instrumentId) created.instrument = defaultTrackInstrument(instrumentId);
          nextTracks.push(created);
        });
      }

      setDawTracks(nextTracks);
      setSelectedTrackId((cur) =>
        nextTracks.some((t) => t.id === cur) ? cur : nextTracks[0]?.id || cur
      );

      // Merge markers, deduped by beat+name.
      if (plan.markers.length > 0) {
        const seen = new Set(d.markers.map((m) => `${m.beat}:${m.name}`));
        const additions: Marker[] = plan.markers
          .filter((m) => !seen.has(`${m.beat}:${m.name}`))
          .map((m, i) => ({
            id: `mk-imp-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 5)}`,
            beat: m.beat,
            name: m.name,
            kind: m.kind,
            color: m.kind === "section" ? "#38bdf8" : undefined,
          }));
        if (additions.length > 0) {
          setMarkers((prev) => [...prev, ...additions].sort((a, b) => a.beat - b.beat));
        }
      }

      // Automation for removed tracks is meaningless; prune it.
      setAutomation((prev) => prev.filter((l) => nextTracks.some((t) => t.id === l.trackId)));

      const summary = {
        ok: true,
        bpm: opts.useFileTempo === false ? d.bpm : plan.bpm ?? d.bpm,
        bars: targetBars,
        timeSignature: `${(plan.timeSignature || sig).numerator}/${(plan.timeSignature || sig).denominator}`,
        ppq: parsed.ppq,
        fileFormat: parsed.format,
        tempoMap: plan.tempoMap,
        synthTracks: synthPlans.length,
        drumTracks: plan.drumTracks.length,
        importedNotes: plan.stats.importedNotes,
        droppedNotes: plan.stats.droppedNotes,
        markers: plan.markers.length,
        markerNames: plan.markers.map((m) => m.name),
        stepsPerBar: perBarSteps,
        warnings,
      };
      flashStatus(
        `Imported MIDI: ${plan.stats.importedNotes} notes · ${summary.synthTracks} synth / ${summary.drumTracks} drum track(s)`
      );
      return summary;
    },
    [pushUndoSnapshot, flashStatus, applyTempoMap]
  );

  const handleImportMidiFile = useCallback(
    async (file: File) => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        importMidiBytes({ bytes, mode: "replace", confirmReplace: true });
      } catch (err: any) {
        flashStatus(`⚠ MIDI import failed: ${err?.message || err}`);
      }
    },
    [importMidiBytes, flashStatus]
  );

  // --- Notation / score view (real MIDI + MusicXML round-trip) -------------
  const buildScoreNow = useCallback(() => {
    const d = dawRef.current;
    return buildScoreFromArrangement(
      {
        bpm: d.bpm,
        bars: d.bars,
        slices: d.slices,
        tracks: d.tracks,
        timeSignature: d.timeSignature,
        markers: d.markers,
        tempoMap: d.tempoMap,
      },
      {
        title: track.name || "DAWgify Score",
        key: track.key,
      }
    );
  }, [track.name, track.key]);

  useEffect(() => {
    if (activeTab !== "score" || scoreDirty) return;
    setScoreDraft(buildScoreNow());
  }, [
    activeTab,
    scoreDirty,
    dawTracks,
    projectBpm,
    dawBars,
    markers,
    timeSignature,
    effectiveTempoMap,
    buildScoreNow,
  ]);

  const handleScoreChange = useCallback((next: Score) => {
    setScoreDraft(next);
    setScoreDirty(true);
  }, []);

  const handleScoreRefresh = useCallback(() => {
    setScoreDraft(buildScoreNow());
    setScoreDirty(false);
    setScoreStatus("Rebuilt from the arrangement");
    flashStatus("Score refreshed from the arrangement");
  }, [buildScoreNow, flashStatus]);

  const handleScoreApply = useCallback(() => {
    if (!scoreDraft) return;
    pushUndoSnapshot();
    const result = applyScoreToTracks(scoreDraft, dawRef.current.tracks);
    setDawTracks(result.tracks);
    setScoreDirty(false);
    setScoreStatus(
      `Applied ${result.updated} updated / ${result.created} new part(s)${
        result.warnings.length ? ` · ${result.warnings[0]}` : ""
      }`
    );
    flashStatus(
      `Score applied to arrangement (${result.updated} updated, ${result.created} created)${
        result.warnings.length ? ` · ${result.warnings[0]}` : ""
      }`
    );
  }, [flashStatus, pushUndoSnapshot, scoreDraft]);

  const handleScoreExport = useCallback(
    async (
      format: "musicxml" | "midi" | "svg",
      opts: { download?: boolean; includeData?: boolean; filename?: string } = {}
    ) => {
      const score = scoreDraft || buildScoreNow();
      const base = (track.name || "dawgify_score").replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "");
      let bytes: Uint8Array;
      let filename: string;
      let mime: string;
      let stats: Record<string, unknown> = {};
      const requested = typeof opts.filename === "string" ? opts.filename.trim().replace(/[\\/]+/g, "_") : "";
      if (format === "midi") {
        bytes = writeSmf(scoreToSmf(score));
        filename = requested || `${base}_score.mid`;
        mime = "audio/midi";
        stats = { notes: summarizeScore(score).noteCount, ppq: score.ppq };
      } else if (format === "svg") {
        bytes = new TextEncoder().encode(scoreToSvg(score));
        filename = requested || `${base}_score.svg`;
        mime = "image/svg+xml";
        stats = { parts: score.parts.length };
      } else {
        const xml = scoreToMusicXml(score, { composer: track.artist || "DAWgify" });
        bytes = new TextEncoder().encode(xml);
        filename = requested || `${base}_score.musicxml`;
        mime = "application/vnd.recordare.musicxml+xml";
        stats = musicXmlStats(score);
      }
      if (opts.download !== false) {
        triggerDownload(new Blob([bytes as unknown as BlobPart], { type: mime }), filename);
      }
      const savedPath = await saveFileViaBridge(bytes, filename, mime);
      setScoreStatus(`Exported ${filename}${savedPath ? ` → ${savedPath}` : ""}`);
      return {
        filename,
        format,
        savedPath,
        mime,
        bytes: bytes.byteLength,
        stats,
        warnings: score.warnings,
        ...(opts.includeData === false ? {} : { dataBase64: bytesToBase64(bytes) }),
      };
    },
    [buildScoreNow, scoreDraft, track.artist, track.name]
  );

  const handleScorePrint = useCallback(() => {
    const score = scoreDraft || buildScoreNow();
    try {
      printScoreSvg(scoreToSvg(score), track.name || "DAWgify Score");
      setScoreStatus("Opened the print dialog");
    } catch (err: any) {
      flashStatus(`Print failed: ${err?.message || err}`);
    }
  }, [buildScoreNow, flashStatus, scoreDraft, track.name]);

  // --- Video sync ----------------------------------------------------------
  const handleVideoImport = useCallback(
    async (file: File) => {
      setVideoStatus(`Reading ${file.name}…`);
      try {
        const probe = await probeVideoFile(file);
        let playback: { fps: number | null; hasAudio: boolean | null } = { fps: null, hasAudio: null };
        try {
          playback = await detectVideoPlayback(probe.url);
        } catch {}
        const clip = createVideoClip(file, {
          name: file.name,
          fileName: file.name,
          durationSec: probe.durationSec,
          width: probe.width,
          height: probe.height,
          fps: playback.fps || 30,
          hasAudio: playback.hasAudio === true,
          sizeBytes: file.size,
        });
        URL.revokeObjectURL(probe.url);
        await saveVideoBlob(clip.id, file);
        const previous = video.clip;
        setVideo({ clip });
        if (previous && previous.id !== clip.id) {
          deleteVideoBlob(previous.id).catch(() => {});
        }
        const audioLabel =
          playback.hasAudio === null
            ? "audio track not detectable"
            : playback.hasAudio
              ? "audio track detected"
              : "no audio track";
        const message = `Loaded "${clip.name}" · ${videoDurationLabel(clip)} · ${clip.width}×${clip.height} · ${
          clip.fps
        } fps${playback.fps ? " (measured)" : " (default — set fps if needed)"} · ${audioLabel}`;
        setVideoStatus(message);
        flashStatus(message);
      } catch (err: any) {
        setVideoStatus(`Video import failed: ${err?.message || err}`);
        flashStatus(`⚠ Video import failed: ${err?.message || err}`);
      }
    },
    [flashStatus, video.clip]
  );

  const handleVideoUpdate = useCallback((patch: Partial<VideoClip>) => {
    setVideo((prev) => {
      if (!prev.clip) return prev;
      const next = sanitizeVideoSession({ clip: { ...prev.clip, ...patch } });
      return next.clip ? next : prev;
    });
  }, []);

  const handleVideoRemove = useCallback(() => {
    const current = video.clip;
    setVideo({ clip: null });
    setVideoStatus("Video removed");
    if (current) deleteVideoBlob(current.id).catch(() => {});
  }, [video.clip]);

  const handleVideoExportAudio = useCallback(
    async (opts: { download?: boolean; includeData?: boolean; filename?: string } = {}) => {
      const clip = video.clip;
      if (!clip) throw new Error("No video is loaded. Import a video before exporting audio for picture.");
      setVideoStatus("Rendering audio for video…");
      const d = dawRef.current;
      const sourceBuffer = projectAssets.getBuffer(LEGACY_ASSET_ID) || buffer;
      const rendered = await queueHeavyRender(() =>
        renderArrangementAudio(sourceBuffer, fxGraph, d, {
          applyMaster: true,
          includeReturns: true,
          parallel: true,
        })
      );
      const left = rendered.buffer.getChannelData(0);
      const right =
        rendered.buffer.numberOfChannels > 1 ? rendered.buffer.getChannelData(1) : left;
      const plan = buildVideoSyncPlan({
        bpm: d.bpm,
        bars: d.bars,
        timeSignature: d.timeSignature,
        markers: d.markers,
        fps: clip.fps,
        offsetSec: clip.offsetSec,
        videoDurationSec: clip.durationSec,
        videoName: clip.name,
        tempoMap: d.tempoMap,
      });
      const requested =
        typeof opts.filename === "string" ? opts.filename.trim().replace(/[\\/]+/g, "_") : "";
      const requestedBase = requested.replace(/\.[a-z0-9]+$/i, "");
      const pkg = buildVideoExportPackage({
        left,
        right,
        sampleRate: rendered.buffer.sampleRate,
        plan,
        bitDepth: 24,
        fileNameBase: requestedBase || `${track.name}_${clip.name}`,
      });
      const customWavName = requested
        ? /\.[a-z0-9]+$/i.test(requested)
          ? requested
          : `${requested}.wav`
        : "";
      const wavFilename = customWavName || `${pkg.fileNameBase}_video_audio.wav`;
      const csvFilename = `${pkg.fileNameBase}_sync.csv`;
      const jsonFilename = `${pkg.fileNameBase}_sync.json`;
      if (opts.download !== false) {
        triggerDownload(
          new Blob([pkg.wav as unknown as BlobPart], { type: "audio/wav" }),
          wavFilename
        );
        triggerDownload(new Blob([pkg.csv], { type: "text/csv" }), csvFilename);
        triggerDownload(new Blob([pkg.json], { type: "application/json" }), jsonFilename);
      }
      const [wavPath, csvPath, jsonPath] = await Promise.all([
        saveFileViaBridge(pkg.wav, wavFilename, "audio/wav"),
        saveFileViaBridge(new TextEncoder().encode(pkg.csv), csvFilename, "text/csv"),
        saveFileViaBridge(new TextEncoder().encode(pkg.json), jsonFilename, "application/json"),
      ]);
      const message = `Video audio exported · ${plan.markers.length} cue point(s) · ${plan.startTimecode} → ${
        plan.endTimecode
      }${wavPath ? ` → ${wavPath}` : ""}`;
      setVideoStatus(message);
      flashStatus(message);
      return {
        filename: wavFilename,
        savedPath: wavPath,
        csvPath,
        jsonPath,
        sampleRate: rendered.buffer.sampleRate,
        channels: 2,
        durationSec: plan.durationSec,
        fps: plan.fps,
        offsetSec: plan.offsetSec,
        startTimecode: plan.startTimecode,
        endTimecode: plan.endTimecode,
        markers: plan.markers.length,
        warnings: pkg.warnings,
        plan,
        ...(opts.includeData === false
          ? {}
          : { dataBase64: bytesToBase64(pkg.wav) }),
      };
    },
    [buffer, flashStatus, fxGraph, track.name, video.clip]
  );

  // --- Multichannel / ambisonic export ------------------------------------
  const handleExportMultichannel = useCallback(
    async (
      layoutId: string,
      bitDepth: 16 | 24 | 32 = 24,
      opts: { download?: boolean; includeData?: boolean; filename?: string } = {}
    ) => {
      const layout = getChannelLayout(layoutId);
      setMultichannelStatus(`Rendering ${layout.label}…`);
      const d = dawRef.current;
      const sourceBuffer = projectAssets.getBuffer(LEGACY_ASSET_ID) || buffer;
      try {
        const rendered = await queueHeavyRender(() =>
          renderArrangementAudio(sourceBuffer, fxGraph, d, {
            applyMaster: true,
            includeReturns: true,
            parallel: true,
          })
        );
        const left = rendered.buffer.getChannelData(0);
        const right =
          rendered.buffer.numberOfChannels > 1 ? rendered.buffer.getChannelData(1) : left;
        const channels = upmixStereoToLayout(left, right, layout, rendered.buffer.sampleRate);
        const bytes = encodeMultichannelWav({
          channels,
          sampleRate: rendered.buffer.sampleRate,
          layout,
          bitDepth,
          metadata: {
            description: `${track.name || "DAWgify"} — ${layout.label}`,
            originator: "DAWgify",
            originatorReference: `dawgify-${layout.id}`,
            markers: d.markers
              .filter((marker) => marker.beat >= 0)
              .map((marker) => ({
                name: marker.name,
                sample: Math.round(
                  secondsAtBeat(
                    d.tempoMap,
                    marker.beat,
                    meterTotalBeats(d.bars, d.timeSignature),
                    d.bpm
                  ) * rendered.buffer.sampleRate
                ),
              })),
          },
        });
        const base = (track.name || "dawgify").replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "");
        const requested =
          typeof opts.filename === "string" ? opts.filename.trim().replace(/[\\/]+/g, "_") : "";
        const filename =
          requested ||
          `${base}_${layout.id.replace(/[^a-z0-9]+/gi, "_")}_${bitDepth === 32 ? "32f" : bitDepth}.wav`;
        if (opts.download !== false) {
          triggerDownload(new Blob([bytes as unknown as BlobPart], { type: "audio/wav" }), filename);
        }
        const savedPath = await saveFileViaBridge(bytes, filename, "audio/wav");
        const warnings: string[] = [];
        if (layout.ambisonic) warnings.push("Open AmbiX (ACN/SN3D); Dolby Atmos object authoring is not available.");
        else if (layout.channels > 2) warnings.push("Matrix upmix from the stereo master, not a discrete object mix.");
        const info: MultichannelExportInfo = {
          layoutId: layout.id,
          label: layout.label,
          channels: layout.channels,
          mask: layout.mask,
          bitDepth,
          bytes: bytes.byteLength,
          sampleRate: rendered.buffer.sampleRate,
          durationSec: rendered.buffer.duration,
          warnings,
        };
        setMultichannelLast(info);
        setMultichannelStatus(
          `Exported ${filename} · ${layout.channels} ch · mask 0x${layout.mask.toString(16)}${
            savedPath ? ` → ${savedPath}` : ""
          }`
        );
        flashStatus(`Multichannel export: ${layout.label} (${layout.channels} ch)`);
        return {
          ...info,
          filename,
          savedPath,
          ...(opts.includeData === false ? {} : { dataBase64: bytesToBase64(bytes) }),
        };
      } catch (err: any) {
        setMultichannelStatus(`Multichannel export failed: ${err?.message || err}`);
        throw err;
      }
    },
    [buffer, flashStatus, fxGraph, track.name]
  );

  const handleLoopToProject = useCallback(
    (entry: LoopEntry, decoded: AudioBuffer) => {
      const assetId = `loop-${entry.id}`;
      const bpm =
        entry.bpm && entry.bpm >= 40 && entry.bpm <= 300 ? entry.bpm : projectBpm;
      projectAssets.registerBuffer(
        {
          assetId,
          name: entry.name,
          kind: "import",
          type: "loop",
          license: "user-import",
          createdAt: Date.now(),
        },
        decoded
      );
      refreshAssetList();
      const next = sliceByBpm(decoded.duration, bpm, 4, layout);
      const targetId = samplerTargetId();
      commitSlices(next, targetId);
      assignSampleToTrack(targetId, assetId, next);
      setSelectedSliceId(next[0]?.id || null);
      if (targetId) setActiveSamplerTrackId(targetId);
      if (entry.bpm && entry.bpm >= 40 && entry.bpm <= 300) {
        setProjectBpm(clampProjectBpm(entry.bpm, projectBpm));
      }
      setTrack((prev) => ({
        ...prev,
        uri: `dawgify:loop:${entry.id}`,
        name: entry.name,
        artist: "Local loop library",
        bpm,
        key: entry.key || prev.key,
        durationSec: decoded.duration,
        beats: [],
        bars: [],
      }));
      flashStatus(`Added local loop "${entry.name}" (${decoded.duration.toFixed(2)}s, ${next.length} slices)`);
    },
    [
      assignSampleToTrack,
      commitSlices,
      flashStatus,
      layout,
      projectBpm,
      refreshAssetList,
    ]
  );

  // Refs keep the long-lived agent bridge closure on the newest pro-extras
  // state without forcing the bridge to reconnect on every score/video edit.
  const scoreDraftRef = useRef<Score | null>(scoreDraft);
  scoreDraftRef.current = scoreDraft;
  const scoreDirtyRef = useRef(scoreDirty);
  scoreDirtyRef.current = scoreDirty;
  const buildScoreNowRef = useRef(buildScoreNow);
  buildScoreNowRef.current = buildScoreNow;
  const handleScoreExportRef = useRef(handleScoreExport);
  handleScoreExportRef.current = handleScoreExport;
  const videoStateRef = useRef<VideoSessionState>(video);
  videoStateRef.current = video;
  const handleVideoUpdateRef = useRef(handleVideoUpdate);
  handleVideoUpdateRef.current = handleVideoUpdate;
  const handleVideoExportAudioRef = useRef(handleVideoExportAudio);
  handleVideoExportAudioRef.current = handleVideoExportAudio;
  const handleExportMultichannelRef = useRef(handleExportMultichannel);
  handleExportMultichannelRef.current = handleExportMultichannel;
  const handleLoopToProjectRef = useRef(handleLoopToProject);
  handleLoopToProjectRef.current = handleLoopToProject;
  const controllerSettingsRef = useRef(controllerSettings);
  controllerSettingsRef.current = controllerSettings;

  // --- Mix console: strips, snapshots, delivery ---
  const sanitizeFileName = useCallback(
    (name: string) => name.replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "") || "Track",
    []
  );

  const handleChangeStrip = useCallback((trackId: string, strip: ChannelStrip) => {
    setMix((prev) => ({
      ...prev,
      strips: { ...prev.strips, [trackId]: strip },
      activeSnapshotId: null,
    }));
  }, []);

  const handleChangeRouting = useCallback((routing: MixRouting) => {
    setMix((prev) => {
      const normalized = normalizeMixRouting(routing, dawRef.current.tracks);
      return ensureMixState(
        { ...prev, routing: normalized, activeSnapshotId: null },
        dawRef.current.tracks
      );
    });
  }, []);

  const handleChangeMaster = useCallback((patch: Partial<MasterStrip>) => {
    setMix((prev) => ({
      ...prev,
      master: { ...prev.master, ...patch },
      activeSnapshotId: null,
    }));
  }, []);

  const handleChangeReturn = useCallback((id: string, patch: Partial<MixReturn>) => {
    setMix((prev) => ({
      ...prev,
      returns: prev.returns.map((r) => (r.id === id ? { ...r, ...patch } : r)),
      activeSnapshotId: null,
    }));
  }, []);

  const handleCaptureMixSnapshot = useCallback((slot: "A" | "B") => {
    setMix((prev) => {
      const snapshot = captureMixSnapshot(prev, dawRef.current.tracks, slot);
      const snapshots = mergeMixSnapshots(prev.snapshots, snapshot);
      return { ...prev, snapshots, activeSnapshotId: snapshot.id };
    });
    flashStatus(`Captured mix snapshot ${slot}`);
  }, [flashStatus]);

  const handleRecallMixSnapshot = useCallback(
    (snapshotId: string) => {
      const snapshot = mix.snapshots.find((s) => s.id === snapshotId);
      if (!snapshot) {
        flashStatus("Mix snapshot not found");
        return;
      }
      pushUndoSnapshot();
      setDawTracks((prev) =>
        prev.map((t) => {
          const saved = snapshot.tracks.find((s) => s.id === t.id);
          if (!saved) return t;
          return {
            ...t,
            volume: saved.volume,
            pan: saved.pan,
            stereoWidth: saved.stereoWidth,
            muted: saved.muted,
            solo: saved.solo,
          };
        })
      );
      setMix((prev) => {
        const restored = ensureMixState(
          {
            ...prev,
            strips: snapshot.strips,
            master: snapshot.master,
            returns: snapshot.returns || prev.returns,
            routing: snapshot.routing ?? prev.routing,
          },
          dawRef.current.tracks
        );
        return {
          ...prev,
          strips: restored.strips,
          master: { ...snapshot.master },
          returns: restored.returns,
          routing: restored.routing,
          activeSnapshotId: snapshot.id,
        };
      });
      flashStatus(`Recalled mix snapshot "${snapshot.name}"`);
    },
    [mix.snapshots, pushUndoSnapshot, flashStatus]
  );

  /** Saves a render through the hub when online, otherwise downloads it. */
  const saveRenderBlob = useCallback(
    async (blob: Blob, filename: string): Promise<string | null> => {
      if (bridgeOnline) {
        const path = await saveWavViaBridge(blob, filename);
        if (path) return path;
      }
      triggerDownload(blob, filename);
      return null;
    },
    [bridgeOnline]
  );

  // --- Sample intelligence & delivery -------------------------------------
  const bumpLibraryVersion = useCallback(() => setLibraryVersion((v) => v + 1), []);

  const analyzeCurrentSample = useCallback(async () => {
    if (analysisBusy) return;
    setAnalysisBusy(true);
    try {
      let analysis: SampleAnalysis | null = null;
      if (loadedAssetId && libraryClient.getAsset(loadedAssetId)) {
        analysis = await libraryClient.analyzeAsset(loadedAssetId);
      } else if (buffer) {
        const channels: Float32Array[] = [];
        for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
        analysis = analyzeSample({ sampleRate: buffer.sampleRate, channels });
      }
      if (!analysis) {
        flashStatus("Load a sample before analysing");
        return;
      }
      setSampleAnalysis(analysis);
      bumpLibraryVersion();
      flashStatus(
        `Analysed: ${analysis.bpm ? `${analysis.bpm.toFixed(1)} BPM` : "tempo unclear"} · ${
          analysis.key?.name ?? "key unclear"
        } · ${analysis.tags.slice(0, 4).join(", ")}`
      );
    } catch (err) {
      flashStatus(`⚠ Analysis failed: ${String((err as Error)?.message || err)}`);
    } finally {
      setAnalysisBusy(false);
    }
  }, [analysisBusy, buffer, loadedAssetId, bumpLibraryVersion, flashStatus]);

  const analyzeLibrarySamples = useCallback(async () => {
    if (analysisBusy) return;
    setAnalysisBusy(true);
    try {
      await libraryClient.init();
      const ids = libraryClient.unanalyzedAssetIds();
      if (ids.length === 0) {
        flashStatus("Every library asset is already analysed");
        return;
      }
      const result = await libraryClient.analyzeAssets(ids, {
        onProgress: (done, total) => setAnalysisProgress({ done, total }),
      });
      bumpLibraryVersion();
      flashStatus(
        `Analysed ${result.analyzed} sample${result.analyzed === 1 ? "" : "s"}${
          result.failed.length ? ` — ${result.failed.length} failed` : ""
        }`
      );
    } catch (err) {
      flashStatus(`⚠ Library analysis failed: ${String((err as Error)?.message || err)}`);
    } finally {
      setAnalysisProgress(null);
      setAnalysisBusy(false);
    }
  }, [analysisBusy, bumpLibraryVersion, flashStatus]);

  const applyDetectedBpm = useCallback(
    (bpm: number) => {
      const next = clampProjectBpm(bpm);
      setProjectBpm(next);
      flashStatus(`Project tempo set to ${next.toFixed(2)} BPM from analysis`);
    },
    [flashStatus]
  );

  const applyDetectedKey = useCallback(
    (name: string) => {
      setTrack((prev) => ({ ...prev, key: name }));
      flashStatus(`Project key tagged ${name}`);
    },
    [flashStatus]
  );

  const sliceToDetectedGrid = useCallback(async () => {
    if (!sampleAnalysis?.bpm) {
      flashStatus("Analyse the sample to detect a grid first");
      return;
    }
    let source: AudioBuffer | null = buffer;
    if (!source && loadedAssetId) {
      try {
        source = await libraryClient.getAudioBuffer(loadedAssetId);
      } catch {
        source = null;
      }
    }
    if (!source) {
      flashStatus("Load a sample before slicing");
      return;
    }
    const beatsPerBar = sampleAnalysis.beatGrid?.beatsPerBar ?? 4;
    const next = sliceByBpm(source.duration, sampleAnalysis.bpm, beatsPerBar, layout, 32);
    const keyed = reassignKeyBindings(next, layout);
    setSlices(keyed);
    setSelectedSliceId(keyed[0]?.id ?? null);
    flashStatus(
      `Sliced on the detected ${sampleAnalysis.bpm.toFixed(1)} BPM grid (${keyed.length} chops)`
    );
  }, [buffer, loadedAssetId, sampleAnalysis, layout, flashStatus]);

  const exportAnalysisMidi = useCallback(() => {
    if (!sampleAnalysis) {
      flashStatus("Analyse a sample before exporting MIDI");
      return;
    }
    try {
      const result = analysisToMidi(sampleAnalysis, {
        bpm: sampleAnalysis.bpm ?? projectBpm,
        quantizeBeats: 0.25,
      });
      const base = sanitizeFileName(track.name || "DAWgify");
      triggerDownload(
        new Blob([result.bytes as unknown as BlobPart], { type: "audio/midi" }),
        `${base}_${Math.round(result.bpm)}bpm_analysis.mid`
      );
      flashStatus(
        `MIDI exported: ${result.noteCount} notes, ${result.drumCount} drum hits${
          result.quantized ? " (quantised)" : ""
        }`
      );
    } catch (err) {
      flashStatus(`⚠ MIDI export failed: ${String((err as Error)?.message || err)}`);
    }
  }, [sampleAnalysis, projectBpm, track.name, flashStatus, sanitizeFileName]);

  const sendMelodyToSynth = useCallback(() => {
    if (!sampleAnalysis || sampleAnalysis.notes.length === 0) {
      flashStatus("No melody detected to send");
      return;
    }
    const bpm = sampleAnalysis.bpm ?? projectBpm;
    const stepsPerSecond = (bpm / 60) * 4;
    const steps = sampleAnalysis.notes.slice(0, 64).map((note) => ({
      step: Math.max(0, Math.round(note.startSec * stepsPerSecond)),
      midi: note.midi,
      velocity: Math.max(0.1, Math.min(1, note.velocity / 127)),
      lengthSteps: Math.max(1, Math.round(note.durationSec * stepsPerSecond)),
    }));
    const created = createNewDawTrack("synth", dawRef.current.tracks.length, "Analysed Melody");
    const withSteps = { ...created, synthSteps: steps, volume: 0.8 };
    setDawTracks((prev) => [...prev, withSteps]);
    setSelectedTrackId(withSteps.id);
    flashStatus(`Created a synth track with ${steps.length} analysed notes`);
  }, [sampleAnalysis, projectBpm, flashStatus]);

  const handleExportDelivery = useCallback(
    async (opts: ExportAudioOptions): Promise<ExportReport> => {
      const st = dawRef.current;
      let channels: Float32Array[] = [];
      let rate = 44100;
      if (st.tracks.length > 0) {
        flashStatus("Rendering the arrangement for delivery…");
        const sourceBuf = projectAssets.getBuffer(LEGACY_ASSET_ID) || buffer;
        const rendered = await renderArrangementAudio(sourceBuf, fxGraph, st, {
          mix: ensureMixState(mix, st.tracks),
          applyMaster: true,
          includeReturns: true,
          playbackActive: Boolean(isDawPlayingRef.current),
        });
        rate = rendered.buffer.sampleRate;
        for (let c = 0; c < rendered.buffer.numberOfChannels; c++) {
          channels.push(rendered.buffer.getChannelData(c));
        }
      } else if (buffer) {
        rate = buffer.sampleRate;
        for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
      } else {
        throw new Error("Nothing to export — load a sample or add tracks first.");
      }
      const result = await exportAudio(channels, rate, opts);
      const saved = await saveRenderBlob(result.blob, result.filename);
      flashStatus(
        `${result.filename} exported · ${result.report.truePeakDb.toFixed(2)} dBTP${saved ? ` → ${saved}` : ""}`
      );
      return result.report;
    },
    [buffer, fxGraph, mix, saveRenderBlob, flashStatus]
  );

  const probeExportFormats = useCallback(async (rate: number) => {
    const report = await probeCapabilities(rate);
    setCapabilityReport(report);
    return report;
  }, []);

  const handleExportMaster = useCallback(
    async (opts: MixerExportOptions) => {
      const st = dawRef.current;
      if (st.tracks.length === 0) {
        flashStatus("Nothing to bounce — add a track first");
        return;
      }
      flashStatus(
        opts.startBeat !== undefined
          ? `Bouncing bars ${opts.startBeat / 4 + 1}–${(opts.endBeat ?? 0) / 4}…`
          : "Rendering master mix…"
      );
      try {
        const result = await renderMasterMix(projectAssets.getBuffer(LEGACY_ASSET_ID) || buffer, fxGraph, st, {
          ...opts,
          playbackActive: Boolean(isDawPlayingRef.current),
        });
        setLastMixReport(result.report);
        const base = `${sanitizeFileName(track.name)}_Master_${projectBpm}bpm`;
        const rangeTag =
          opts.startBeat !== undefined && opts.endBeat !== undefined
            ? `_${opts.startBeat.toFixed(2)}-${opts.endBeat.toFixed(2)}beats`
            : "";
        const filename = `${base}${rangeTag}.wav`;
        const path = await saveRenderBlob(result.blob, filename);
        const lufs = Number.isFinite(result.report.integratedLufs)
          ? `${result.report.integratedLufs.toFixed(1)} LUFS-I`
          : "silent";
        flashStatus(
          `Master exported (${lufs}, ${result.report.truePeakDb.toFixed(1)} dBTP)${path ? ` → ${path}` : ""}`
        );
      } catch (err) {
        flashStatus(`⚠ Master bounce failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [buffer, fxGraph, track.name, projectBpm, sanitizeFileName, saveRenderBlob, flashStatus]
  );

  const handleExportBus = useCallback(
    async (busId: string, opts: MixExportOptions) => {
      const st = dawRef.current;
      const bus = (st.fxBuses || []).find((b) => b.id === busId);
      if (!bus) {
        flashStatus("Select a valid FX bus to bounce");
        return;
      }
      flashStatus(`Bouncing bus "${bus.name}"…`);
      try {
        const result = await renderBusStem(projectAssets.getBuffer(LEGACY_ASSET_ID) || buffer, fxGraph, st, busId, opts);
        const filename = `${sanitizeFileName(track.name)}_Bus_${sanitizeFileName(bus.name)}_${projectBpm}bpm.wav`;
        const path = await saveRenderBlob(result.blob, filename);
        flashStatus(
          `Bus bounced (${Number.isFinite(result.report.integratedLufs) ? result.report.integratedLufs.toFixed(1) : "silent"} LUFS-I)${path ? ` → ${path}` : ""}`
        );
      } catch (err) {
        flashStatus(`⚠ Bus bounce failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [buffer, fxGraph, track.name, projectBpm, sanitizeFileName, saveRenderBlob, flashStatus]
  );

  const handleExportStems = useCallback(
    async (
      opts: MixerExportOptions & {
        scope: "tracks" | "buses" | "groups" | "both" | "all";
        busId?: string;
        groupId?: string;
      }
    ) => {
      const st = dawRef.current;
      if (st.tracks.length === 0) {
        flashStatus("No tracks to export");
        return;
      }
      type StemEntry = { name: string; report: LoudnessReport; blob?: Blob };
      const stems: StemEntry[] = [];
      const savedPaths: string[] = [];
      const errors: string[] = [];
      const usedNames = new Set<string>();
      const uniqueName = (raw: string) => {
        let candidate = raw;
        let suffix = 2;
        while (usedNames.has(candidate)) {
          candidate = raw.replace(/(\.[^.]+)$/, `_${suffix}$1`);
          suffix++;
        }
        usedNames.add(candidate);
        return candidate;
      };
      const base = `${sanitizeFileName(track.name)}_${projectBpm}bpm`;
      const sourceBuf = projectAssets.getBuffer(LEGACY_ASSET_ID) || buffer;

      // Render sequentially, save through the hub immediately when online (so
      // blobs do not pile up in the renderer's heap), and yield between stems
      // so heavy multi-track exports cannot starve the UI/GC thread.
      const collectStem = async (name: string, render: () => Promise<{ blob: Blob; report: LoudnessReport }>) => {
        try {
          const result = await queueHeavyRender(render);
          if (bridgeOnline) {
            const path = await saveWavViaBridge(result.blob, name);
            if (path) {
              savedPaths.push(path);
              stems.push({ name, report: result.report });
            } else {
              stems.push({ name, blob: result.blob, report: result.report });
            }
          } else {
            stems.push({ name, blob: result.blob, report: result.report });
          }
        } catch (err) {
          errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
      };

      if (opts.scope !== "buses" && opts.scope !== "groups") {
        for (let i = 0; i < st.tracks.length; i++) {
          const t = st.tracks[i];
          flashStatus(`Rendering stem ${i + 1}/${st.tracks.length}: ${t.name}…`);
          const stemName = uniqueName(`${base}_${sanitizeFileName(t.name)}.wav`);
          await collectStem(stemName, () =>
            renderTrackStem(sourceBuf, fxGraph, st, t.id, opts)
          );
        }
      }

      if (opts.scope === "buses" || opts.scope === "both" || opts.scope === "all") {
        const buses = st.fxBuses || [];
        for (const bus of buses) {
          if (opts.busId && bus.id !== opts.busId) continue;
          const hasTracks = st.tracks.some(
            (t) => resolveEffectiveFxBusId(t, buses) === bus.id
          );
          if (!hasTracks) continue;
          flashStatus(`Rendering bus stem "${bus.name}"…`);
          const stemName = uniqueName(`${base}_Bus_${sanitizeFileName(bus.name)}.wav`);
          await collectStem(stemName, () =>
            renderBusStem(sourceBuf, fxGraph, st, bus.id, opts)
          );
        }
      }

      if (opts.scope === "groups" || opts.scope === "all") {
        const plan = computeRoutingPlan(st.tracks, st.mix ?? ensureMixState(undefined, st.tracks));
        // Export top-level group stems. Nested group processing is included in
        // its parent stem; exporting every nested bus would double-count when
        // the stems are summed.
        for (const group of plan.routing.groups) {
          if (opts.groupId && group.id !== opts.groupId) continue;
          const outputs = plan.connectionsBySource.get(group.id) ?? [];
          const topLevel = outputs.some((c) => c.targetId === "master");
          if (!topLevel) continue;
          if ((plan.tracksByGroup.get(group.id) ?? []).length === 0) continue;
          flashStatus(`Rendering group stem "${group.name}"…`);
          const stemName = uniqueName(`${base}_Group_${sanitizeFileName(group.name)}.wav`);
          await collectStem(stemName, () =>
            renderGroupStem(sourceBuf, fxGraph, st, group.id, opts)
          );
        }
      }

      if (stems.length === 0) {
        flashStatus(
          `⚠ No stems rendered${errors.length ? ` — ${errors.join("; ")}` : ""}`
        );
        return { count: 0, savedPaths: [], errors, reports: [] };
      }

      const reports = stems.map((stem) => ({
        name: stem.name,
        lufsIntegrated: Number.isFinite(stem.report.integratedLufs)
          ? stem.report.integratedLufs
          : null,
        truePeakDb: stem.report.truePeakDb,
      }));
      const unsaved = stems.filter((stem): stem is StemEntry & { blob: Blob } => Boolean(stem.blob));
      let downloadedZip = false;
      if (unsaved.length > 0) {
        try {
          const zipEntries = await Promise.all(
            unsaved.map(async (stem) => ({ name: stem.name, data: await blobToBytes(stem.blob) }))
          );
          const zip = createZip(zipEntries);
          triggerDownload(zip, `${base}_stems.zip`);
          downloadedZip = true;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          errors.push(`packaging: ${message}`);
          flashStatus(`⚠ Stem export could not be packaged: ${message}`);
          return {
            count: stems.length,
            savedPaths,
            errors,
            downloadedZip,
            reports,
          };
        }
      }

      const lufsList = stems
        .filter((s) => Number.isFinite(s.report.integratedLufs))
        .map((s) => `${s.name.split("_").pop()?.replace(".wav", "")}: ${s.report.integratedLufs.toFixed(1)}`);
      flashStatus(
        `Exported ${stems.length} stem${stems.length === 1 ? "" : "s"}${
          savedPaths.length ? ` to ${savedPaths.length} hub file${savedPaths.length === 1 ? "" : "s"}` : " (ZIP download)"
        }${errors.length ? ` — ${errors.length} failed` : ""}${lufsList.length ? ` · ${lufsList.join(", ")}` : ""}`
      );
      return {
        count: stems.length,
        savedPaths,
        errors,
        downloadedZip,
        reports,
      };
    },
    [buffer, fxGraph, track.name, projectBpm, bridgeOnline, sanitizeFileName, flashStatus]
  );

  const handleMixReport = useCallback(async () => {
    const st = dawRef.current;
    if (st.tracks.length === 0) {
      flashStatus("Nothing to analyse");
      return;
    }
    flashStatus("Rendering mix for LUFS / true-peak report…");
    try {
      const result = await renderMasterMix(projectAssets.getBuffer(LEGACY_ASSET_ID) || buffer, fxGraph, st, {
        normalize: "off",
        playbackActive: Boolean(isDawPlayingRef.current),
      });
      setLastMixReport(result.report);
      const lufs = Number.isFinite(result.report.integratedLufs)
        ? result.report.integratedLufs.toFixed(1)
        : "silent";
      flashStatus(
        `Mix report: ${lufs} LUFS-I · TP ${result.report.truePeakDb.toFixed(1)} dBTP · crest ${result.report.crestDb.toFixed(1)} dB`
      );
      return result.report;
    } catch (err) {
      flashStatus(`⚠ Mix analysis failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }, [buffer, fxGraph, flashStatus]);

  // --- Render cache: invalidation, performance render, track freeze ----------
  const renderSettingsKey = `${renderSampleRate}|${renderChunkBars}`;
  renderSettingsKeyRef.current = renderSettingsKey;
  useEffect(() => {
    if (lastRenderSettingsRef.current === "") {
      lastRenderSettingsRef.current = renderSettingsKey;
      renderSettingsAppliedRef.current = renderSettingsKey;
      return;
    }
    if (lastRenderSettingsRef.current === renderSettingsKey) {
      renderSettingsAppliedRef.current = renderSettingsKey;
      return;
    }
    lastRenderSettingsRef.current = renderSettingsKey;
    renderAutoSuppressedKeyRef.current = "";
    livePlaybackPinnedRef.current = "";
    renderAheadWindowRef.current = 1;
    lastRenderSettingsChangeAtRef.current =
      typeof performance !== "undefined" ? performance.now() : Date.now();
    setAutoPerformancePending(false);
    // Quality or chunk-layout changes change the rendered chunk geometry, so
    // every performance entry is invalid here.
    const cancelledRender = renderBusyRef.current;
    renderJobRef.current += 1;
    renderBusyRef.current = false;
    setRenderBusy(false);
    setRenderProgress(0);
    setRenderingRange(null);
    removeRenderCacheEntries((entry) => entry.kind === "performance");
    hybridDescriptorSignatureRef.current = "";
    setRenderCacheRevision((v) => v + 1);
    if (cancelledRender) {
      flashStatus("Render quality changed — performance cache cleared");
    } else if (renderPlaybackMode === "performance") {
      setRenderPlaybackMode("live");
      dawTransportRef.current?.setPerformancePlayback(null);
      flashStatus("Render quality changed — live synthesis restored");
    }
    renderSettingsAppliedRef.current = renderSettingsKey;
  }, [renderSettingsKey, renderPlaybackMode, flashStatus, removeRenderCacheEntries]);

  // Project edits only invalidate the cached ranges whose audible content
  // changed. The section fingerprint includes a look-behind window so reverb
  // and delay tails from edits just before a chunk invalidate the next chunk
  // too, without touching unrelated song sections.
  useEffect(() => {
    const before = renderCache.list("performance").length;
    const removed = removeRenderCacheEntries((entry) => {
      if (entry.kind !== "performance") return false;
      if (entry.sampleRate !== renderSampleRate) return true;
      return (
        entry.fingerprint !==
        performanceSectionFingerprint(renderFingerprintState, {
          startBeat: entry.startBeat,
          endBeat: entry.endBeat,
        })
      );
    });
    if (removed > 0) {
      hybridDescriptorSignatureRef.current = "";
      setRenderCacheRevision((v) => v + 1);
    }
    // Even when no cached section changed, the edit may have added content in
    // an uncached range, so let render-ahead re-evaluate immediately.
    renderAutoSuppressedKeyRef.current = "";
    livePlaybackPinnedRef.current = "";
    renderAheadWindowRef.current = 1;
    lastRenderSettingsChangeAtRef.current =
      typeof performance !== "undefined" ? performance.now() : Date.now();
    if (removed > 0 && before !== renderCache.list("performance").length) {
      flashStatus(
        `Cache partially invalidated — ${removed} section${removed === 1 ? "" : "s"} refreshed, the rest kept`
      );
    }
    // `performanceFingerprint` changes on every saveable project edit and
    // `renderFingerprintState` carries the actual data used above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [performanceFingerprint, renderSampleRate]);

  // Restore valid rendered sections and frozen tracks from disk after boot or
  // session load. Validity is decided by the same section/track fingerprints
  // used by live invalidation; stale disk entries are never loaded.
  useEffect(() => {
    if (!persistenceReady) return;
    let cancelled = false;
    const hydrate = async () => {
      const metas = await listPersistedRenderCacheEntries();
      if (cancelled || metas.length === 0) {
        if (!cancelled) setRenderCacheHydrated(true);
        return;
      }
      const state = renderFingerprintStateRef.current;
      const rate = renderSampleRate;
      const tracks = dawRef.current.tracks || [];
      const valid: PersistedRenderCacheMeta[] = [];
      for (const meta of metas) {
        if (meta.kind === "performance") {
          if (meta.sampleRate !== rate) continue;
          const expected = performanceSectionFingerprint(state, {
            startBeat: meta.startBeat,
            endBeat: meta.endBeat,
          });
          if (meta.fingerprint !== expected) continue;
          valid.push(meta);
        } else if (meta.kind === "track") {
          const track = tracks.find((candidate) => candidate.id === meta.trackId);
          const freeze = track?.freeze;
          if (!freeze) continue;
          if (freeze.cacheId !== meta.id || freeze.fingerprint !== meta.fingerprint) continue;
          if (meta.sampleRate !== freeze.sampleRate) continue;
          valid.push(meta);
        }
      }
      valid.sort(
        (a, b) =>
          (a.kind === "track" ? 0 : 1) - (b.kind === "track" ? 0 : 1) ||
          (b.createdAt || 0) - (a.createdAt || 0)
      );
      let loaded = 0;
      for (const meta of valid) {
        if (cancelled) return;
        if (renderCache.has(meta.id) || hydratedDiskCacheIdsRef.current.has(meta.id)) continue;
        if (
          meta.kind === "performance" &&
          renderCache.memoryBytes + Math.max(0, meta.bytes) > renderCache.maxBytes
        ) {
          continue;
        }
        const entry = await fetchPersistedRenderCacheEntry(meta);
        if (cancelled) return;
        hydratedDiskCacheIdsRef.current.add(meta.id);
        if (!entry) continue;
        renderCache.put(entry);
        loaded++;
      }
      if (cancelled) return;
      if (loaded > 0) {
        setRenderCacheRevision((v) => v + 1);
        dawTransportRef.current?.refreshFrozenTracks();
        flashStatus(
          `Restored ${loaded} cached section${loaded === 1 ? "" : "s"} from disk`
        );
      }
      setRenderCacheHydrated(true);
    };
    hydrate().catch(() => {
      if (!cancelled) setRenderCacheHydrated(true);
    });
    return () => {
      cancelled = true;
    };
    // activeSession?.id covers loading a different saved session; the refs
    // read the freshly restored project state for this run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persistenceReady, renderSampleRate, activeSession?.id]);

  // Keep track-freeze buffers pinned against LRU eviction.
  useEffect(() => {
    renderCache.setPinned(
      dawTracks
        .map((track) => track.freeze?.cacheId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    );
  }, [dawTracks, renderCacheRevision]);

  // Remove freezes automatically when their source/strip/tempo dependencies change.
  const staleFreezeIds = useMemo(
    () => staleTrackFreezeIds(dawTracks, renderFingerprintState, renderCache),
    [dawTracks, renderFingerprintState, renderCacheRevision]
  );
  const staleFreezeKey = staleFreezeIds.join("|");
  useEffect(() => {
    if (!renderCacheHydrated || !staleFreezeKey) return;
    const stale = new Set(staleFreezeIds);
    setDawTracks((prev) =>
      prev.map((track) => {
        if (!track.freeze || !stale.has(track.id)) return track;
        const { freeze: _freeze, ...rest } = track;
        return rest;
      })
    );
    removeRenderCacheEntries(
      (entry) => entry.kind === "track" && !!entry.trackId && stale.has(entry.trackId)
    );
    setRenderCacheRevision((v) => v + 1);
    dawTransportRef.current?.refreshFrozenTracks();
    flashStatus("Frozen track source changed — returned to live synthesis");
    // staleFreezeKey intentionally represents the identities; the array is fresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staleFreezeKey, renderCacheHydrated]);

  const handleRenderPerformance = useCallback(
    async (
      opts: {
        mode?: "full" | "sections";
        quality?: RenderQuality;
        chunkBars?: number;
        auto?: boolean;
      } = {}
    ) => {
      if (renderBusyRef.current) {
        flashStatus("A render is already running — cancel it or wait for it to finish");
        return false;
      }
      const mode = opts.mode === "sections" ? "sections" : "full";
      const state = dawRef.current;
      const totalBeats = meterTotalBeats(state.bars, state.timeSignature);
      const sourceBuffer = projectAssets.getBuffer(LEGACY_ASSET_ID) || buffer;
      const fingerprint = renderFingerprintStateRef.current;
      const fingerprintForRange = (startBeat: number, endBeat: number) =>
        performanceSectionFingerprint(fingerprint, { startBeat, endBeat });
      const quality =
        opts.quality === "draft" || opts.quality === "studio"
          ? opts.quality
          : renderQualityRef.current;
      const chunkBars = Math.max(
        1,
        Math.min(16, Math.round(opts.chunkBars ?? renderChunkBarsRef.current))
      );
      const sampleRate = quality === "draft" ? 32000 : 48000;
      const bpm = clampProjectBpm(state.bpm, 94);
      const fullSeconds = tempoMapDurationSeconds(state.tempoMap, totalBeats, bpm);
      const parallelAvailable = isParallelRenderSupported();
      const concurrency = parallelAvailable
        ? resolveRenderConcurrency({
            playbackActive: Boolean(isDawPlayingRef.current),
          })
        : 1;
      // Multi-sample clips that cross a cache boundary are re-triggered by the
      // next segment. Keep the existing 120 s cache boundaries (and a single
      // full-range entry) for clip projects so parallel rendering never adds new
      // seams to cached playback; clip-free projects can use smaller chunks.
      const hasClipLanes = state.tracks.some(
        (track) =>
          (track.clips?.length ?? 0) > 0 ||
          (track.takeLanes?.some((lane) => lane.takes.length > 0) ?? false)
      );
      // Long full renders are split even below the 300 s safety threshold when
      // parallel contexts are available, so a 1–5 minute song actually has
      // multiple chunks to render at once.
      const splitFull =
        mode === "full" &&
        parallelAvailable &&
        concurrency > 1 &&
        fullSeconds > 64 &&
        !hasClipLanes;
      let planned: RenderRange[] =
        mode === "sections" || splitFull
          ? planRenderSections(totalBeats, beatsPerBar(state.timeSignature), chunkBars)
          : [{ startBeat: 0, endBeat: totalBeats }];
      if (mode === "full" && fullSeconds > 300) {
        planned = planRenderSections(totalBeats, beatsPerBar(state.timeSignature), chunkBars);
        flashStatus("Long project — rendering in sections to protect the renderer");
      }
      if (planned.length === 0) {
        flashStatus("Nothing to render");
        return false;
      }
      // Merge contiguous missing chunks into larger offline passes. Rendering
      // an empty 80-bar cache as 20 separate 4-bar OfflineAudioContexts
      // recompiled every track/FX graph 20 times and paid 20 tails; coalescing
      // keeps the ready-map chunk plan but renders a handful of ranges. When
      // chunks render in parallel the span is kept smaller so peak memory stays
      // bounded and there are enough chunks to fill every render thread.
      const usesSectionPlan =
        mode === "sections" || splitFull || (mode === "full" && fullSeconds > 300);
      const coveredPerformanceRange = (section: RenderRange) =>
        renderCache.find(
          (entry) =>
            entry.kind === "performance" &&
            entry.sampleRate === sampleRate &&
            entry.startBeat <= section.startBeat + 0.001 &&
            entry.endBeat >= section.endBeat - 0.001 &&
            entry.fingerprint ===
              performanceSectionFingerprint(fingerprint, {
                startBeat: entry.startBeat,
                endBeat: entry.endBeat,
              })
        ).length > 0;
      if (usesSectionPlan) {
        planned = coalesceMissingRenderRanges(planned, coveredPerformanceRange, {
          bpm,
          tempoMap: state.tempoMap,
          maxSpanSec: concurrency > 1 && !hasClipLanes ? 32 : 120,
        });
      } else {
        // A short full render may already be covered by one full-range entry.
        planned = planned.filter((section) => !coveredPerformanceRange(section));
      }
      if (planned.length === 0) {
        setRenderProgress(1);
        setRenderLastRenderedAt(Date.now());
        if (opts.auto) {
          const fpNow = performanceRenderFingerprint(renderFingerprintStateRef.current);
          if (livePlaybackPinnedRef.current !== fpNow) setAutoPerformancePending(true);
        }
        flashStatus("Performance cache already up to date");
        return true;
      }
      const isFullRange =
        planned.length === 1 &&
        planned[0].startBeat <= 0.001 &&
        planned[0].endBeat >= totalBeats - 0.001;
      const chunkTailSeconds = mode === "full" && isFullRange ? 4 : 3;
      const jobId = ++renderJobRef.current;
      const controller = new AbortController();
      renderAbortRef.current?.abort();
      renderAbortRef.current = controller;
      renderBusyRef.current = true;
      setRenderBusy(true);
      setRenderError(undefined);
      setRenderProgress(0);
      setRenderingRange({
        startBeat: planned[0].startBeat,
        endBeat: planned[planned.length - 1].endBeat,
      });
      try {
        await queueHeavyRender(() =>
          renderSectionsStreaming(
            planned,
            async (section, context) => {
              if (jobId !== renderJobRef.current || context.signal.aborted) {
                throw new RenderCancelledError();
              }
              const rendered = await renderArrangementAudio(sourceBuffer, fxGraph, state, {
                startBeat: section.startBeat,
                endBeat: section.endBeat,
                applyMaster: false,
                bypassOutputHighpass: true,
                includeReturns: true,
                ignoreMuteSolo: false,
                sampleRate,
                tailSeconds: chunkTailSeconds,
              });
              if (jobId !== renderJobRef.current || context.signal.aborted) {
                throw new RenderCancelledError();
              }
              putRenderCacheEntry({
                kind: "performance",
                fingerprint: fingerprintForRange(section.startBeat, section.endBeat),
                startBeat: section.startBeat,
                endBeat: section.endBeat,
                bpm,
                sampleRate,
                label: `${section.startBeat}-${section.endBeat}`,
                buffer: rendered.buffer,
              });
              return rendered.buffer;
            },
            () => undefined,
            {
              concurrency,
              signal: controller.signal,
              onProgress: (completed, total, section) => {
                if (jobId !== renderJobRef.current) return;
                setRenderCacheRevision((v) => v + 1);
                setRenderProgress(completed / total);
                setRenderingRange({
                  startBeat: section.startBeat,
                  endBeat: section.endBeat,
                });
                flashStatus(
                  `Rendering performance cache ${completed}/${total} (${Math.round(
                    (completed / total) * 100
                  )}%)${opts.auto ? " — auto" : ""}${
                    concurrency > 1 ? ` · ${concurrency}×` : ""
                  }…`
                );
              },
              onFallback: (reason) => {
                if (jobId === renderJobRef.current) {
                  flashStatus(
                    `Parallel render unavailable (${reason}) — continuing sequentially`
                  );
                }
              },
            }
          )
        );
        if (jobId !== renderJobRef.current) return false;
        setRenderLastRenderedAt(Date.now());
        setRenderProgress(1);
        flashStatus(
          `Performance cache ready (${planned.length} section${
            planned.length === 1 ? "" : "s"
          }${concurrency > 1 ? ` · ${concurrency}× parallel` : ""})`
        );
        if (opts.auto) {
          const fpNow = performanceRenderFingerprint(renderFingerprintStateRef.current);
          if (livePlaybackPinnedRef.current !== fpNow) setAutoPerformancePending(true);
        }
        return true;
      } catch (err) {
        if (isRenderCancelledError(err) || jobId !== renderJobRef.current) return false;
        if (jobId === renderJobRef.current) {
          const message = err instanceof Error ? err.message : String(err);
          setRenderError(message);
          flashStatus(`Render failed: ${message}`);
        }
        return false;
      } finally {
        if (renderAbortRef.current === controller) renderAbortRef.current = null;
        if (jobId === renderJobRef.current) {
          renderBusyRef.current = false;
          setRenderBusy(false);
          setRenderingRange(null);
        }
      }
    },
    [buffer, fxGraph, flashStatus, queueHeavyRender, putRenderCacheEntry, removeRenderCacheEntries]
  );

  const handleCancelRender = useCallback(() => {
    renderJobRef.current += 1;
    renderAbortRef.current?.abort();
    renderAbortRef.current = null;
    renderBusyRef.current = false;
    renderAutoSuppressedKeyRef.current = renderSettingsKeyRef.current;
    renderAheadWindowRef.current = 1;
    setAutoPerformancePending(false);
    setRenderBusy(false);
    setRenderProgress(0);
    setRenderingRange(null);
    flashStatus("Render cancelled — completed sections remain cached");
  }, [flashStatus]);

  const handleClearRenderCache = useCallback(() => {
    renderJobRef.current += 1;
    renderAbortRef.current?.abort();
    renderAbortRef.current = null;
    renderBusyRef.current = false;
    renderAutoSuppressedKeyRef.current = renderSettingsKeyRef.current;
    renderAheadWindowRef.current = 1;
    setAutoPerformancePending(false);
    renderCache.clear();
    hydratedDiskCacheIdsRef.current.clear();
    void clearPersistedRenderCache();
    setRenderBusy(false);
    setRenderProgress(0);
    setRenderingRange(null);
    setRenderLastRenderedAt(undefined);
    setRenderError(undefined);
    setDawTracks((prev) =>
      prev.map((track) => {
        if (!track.freeze) return track;
        const { freeze: _freeze, ...rest } = track;
        return rest;
      })
    );
    setRenderCacheRevision((v) => v + 1);
    hybridDescriptorSignatureRef.current = "";
    setRenderPlaybackMode("live");
    dawTransportRef.current?.setPerformancePlayback(null);
    flashStatus("Render cache cleared — live synthesis restored");
  }, [flashStatus]);

  const handleSetRenderPlaybackMode = useCallback(
    (mode: "live" | "performance") => {
      if (mode === "live") {
        livePlaybackPinnedRef.current = performanceRenderFingerprint(renderFingerprintStateRef.current);
        hybridDescriptorSignatureRef.current = "";
        setAutoPerformancePending(false);
        dawTransportRef.current?.setPerformancePlayback(null);
        setRenderPlaybackMode("live");
        flashStatus("Playback: live synthesis only");
        return true;
      }
      const descriptor = buildPerformanceDescriptor();
      if (!descriptor) {
        flashStatus(
          renderAutoEnabledRef.current
            ? "Performance cache is still preparing — live playback continues meanwhile"
            : "No current performance render — click Render full or Render sections first"
        );
        return false;
      }
      livePlaybackPinnedRef.current = "";
      hybridDescriptorSignatureRef.current = `${descriptor.fingerprint}:${descriptor.segments
        .map((segment) => segment.id)
        .join("|")}`;
      setAutoPerformancePending(false);
      dawTransportRef.current?.setPerformancePlayback(descriptor);
      setRenderPlaybackMode("performance");
      flashStatus("Playback: cached sections, live fallback");
      return true;
    },
    [isDawPlaying, handleStopRewind, buildPerformanceDescriptor, flashStatus]
  );

  const handleQualityChange = useCallback(
    (quality: RenderQuality) => {
      livePlaybackPinnedRef.current = "";
      setAutoPerformancePending(false);
      hybridDescriptorSignatureRef.current = "";
      setRenderQuality(quality);
      if (renderPlaybackMode === "performance") {
        setRenderPlaybackMode("live");
        dawTransportRef.current?.setPerformancePlayback(null);
      }
    },
    [renderPlaybackMode]
  );
  const handleChunkBarsChange = useCallback(
    (bars: number) => {
      livePlaybackPinnedRef.current = "";
      setAutoPerformancePending(false);
      setRenderChunkBars(Math.max(1, Math.min(16, Math.round(bars))));
      hybridDescriptorSignatureRef.current = "";
      if (renderPlaybackMode === "performance") {
        setRenderPlaybackMode("live");
        dawTransportRef.current?.setPerformancePlayback(null);
      }
    },
    [renderPlaybackMode]
  );

  const handleFreezeTrack = useCallback(
    async (trackId: string, options?: { quality?: RenderQuality }) => {
      const state = dawRef.current;
      const track = state.tracks.find((t) => t.id === trackId);
      if (!track) {
        flashStatus(`Track '${trackId}' not found`);
        return false;
      }
      if (track.freeze) return true;
      const hasContent =
        (track.events && track.events.length > 0) ||
        (track.clips && track.clips.length > 0) ||
        Boolean(track.takeLanes?.some((lane) => lane.takes.length > 0)) ||
        (track.synthSteps && track.synthSteps.length > 0) ||
        (track.drumGrid && Object.values(track.drumGrid).some((row) => row.some(Boolean)));
      if (!hasContent) {
        flashStatus(`"${track.name}" has no arrangement content to freeze`);
        return false;
      }
      const fingerprintState = renderFingerprintStateRef.current;
      const fp = trackFreezeFingerprint(track, fingerprintState);
      const trackQuality = options?.quality || renderQualityRef.current;
      const sampleRate = trackQuality === "draft" ? 32000 : 48000;
      setFreezingTrackIds((prev) => new Set(prev).add(trackId));
      try {
        let entry = renderCache.find(
          (candidate) =>
            candidate.kind === "track" &&
            candidate.trackId === trackId &&
            candidate.fingerprint === fp &&
            candidate.sampleRate === sampleRate
        )[0];
        if (!entry) {
          const rendered = await queueHeavyRender(() =>
            renderTrackFreezeAudio(
              projectAssets.getBuffer(LEGACY_ASSET_ID) || buffer,
              fxGraph,
              state,
              trackId,
              { sampleRate }
            )
          );
          const currentFingerprint = trackFreezeFingerprint(
            dawRef.current.tracks.find((t) => t.id === trackId) || track,
            renderFingerprintStateRef.current
          );
          if (currentFingerprint !== fp) {
            flashStatus("Track changed while freezing — try again");
            return false;
          }
          entry = putRenderCacheEntry({
            kind: "track",
            fingerprint: fp,
            startBeat: 0,
            endBeat: meterTotalBeats(state.bars, state.timeSignature),
            bpm: clampProjectBpm(state.bpm, 94),
            sampleRate,
            trackId,
            label: track.name,
            buffer: rendered.buffer,
          });
        }
        setDawTracks((prev) =>
          prev.map((candidate) =>
            candidate.id === trackId
              ? {
                  ...candidate,
                  freeze: {
                    cacheId: entry!.id,
                    fingerprint: fp,
                    startBeat: entry!.startBeat,
                    endBeat: entry!.endBeat,
                    sampleRate: entry!.sampleRate,
                    quality: trackQuality,
                    createdAt: Date.now(),
                  },
                }
              : candidate
          )
        );
        setRenderCacheRevision((v) => v + 1);
        dawTransportRef.current?.refreshFrozenTracks();
        flashStatus(
          `Frozen "${track.name}" at ${sampleRate / 1000} kHz — fader/pan/FX stay live`
        );
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        flashStatus(`Track freeze failed: ${message}`);
        return false;
      } finally {
        setFreezingTrackIds((prev) => {
          const next = new Set(prev);
          next.delete(trackId);
          return next;
        });
      }
    },
    [buffer, fxGraph, flashStatus, queueHeavyRender, putRenderCacheEntry, removeRenderCacheEntries]
  );

  const handleUnfreezeTrack = useCallback(
    (trackId: string) => {
      const track = dawRef.current.tracks.find((t) => t.id === trackId);
      if (!track) return;
      setDawTracks((prev) =>
        prev.map((candidate) => {
          if (candidate.id !== trackId || !candidate.freeze) return candidate;
          const { freeze: _freeze, ...rest } = candidate;
          return rest;
        })
      );
      removeRenderCacheEntries(
        (entry) => entry.kind === "track" && entry.trackId === trackId
      );
      setRenderCacheRevision((v) => v + 1);
      dawTransportRef.current?.refreshFrozenTracks();
      flashStatus(`Unfroze "${track.name}" — live synthesis restored`);
    },
    [flashStatus, removeRenderCacheEntries]
  );

  // Stable handle for the MCP render command, which is created in a long-lived
  // bridge effect and must see the latest project/cache.
  const renderActionsRef = useRef<{
    render: (opts?: {
      mode?: "full" | "sections";
      quality?: RenderQuality;
      chunkBars?: number;
      auto?: boolean;
    }) => Promise<boolean>;
    clear: () => void;
    freeze: (trackId: string, options?: { quality?: RenderQuality }) => Promise<boolean>;
    unfreeze: (trackId: string) => void;
    setMode: (mode: "live" | "performance") => boolean;
  }>({
    render: handleRenderPerformance,
    clear: handleClearRenderCache,
    freeze: handleFreezeTrack,
    unfreeze: handleUnfreezeTrack,
    setMode: handleSetRenderPlaybackMode,
  });
  renderActionsRef.current = {
    render: handleRenderPerformance,
    clear: handleClearRenderCache,
    freeze: handleFreezeTrack,
    unfreeze: handleUnfreezeTrack,
    setMode: handleSetRenderPlaybackMode,
  };

  const handleToggleAutoRender = useCallback(() => {
    const next = !renderAutoEnabledRef.current;
    renderAutoEnabledRef.current = next;
    setRenderAutoEnabled(next);
    try {
      window.localStorage.setItem("dawgify.render.auto.v1", next ? "1" : "0");
    } catch {}
    if (next) {
      renderAutoSuppressedKeyRef.current = "";
      renderAheadWindowRef.current = 1;
      flashStatus("Auto-render on — caching ahead of playback");
      autoRenderKickRef.current();
    } else {
      setAutoPerformancePending(false);
      flashStatus("Auto-render off");
    }
  }, [flashStatus]);

  // TCP-like adaptive render-ahead: keep the current chunk plus only the
  // lookahead window around the playhead cached. Each completed chunk gives
  // throughput feedback: if it rendered faster than its playback duration the
  // window doubles (1 -> 2 -> 4 -> ...), and if it fell behind playback the
  // window halves back toward 1 so a heavy project never queues the whole song.
  autoRenderKickRef.current = (forceFromPlayback = false) => {
    if (!renderAutoEnabledRef.current) return;
    const key = renderSettingsKeyRef.current;
    if (!forceFromPlayback && renderAutoSuppressedKeyRef.current === key) return;
    if (forceFromPlayback) renderAutoSuppressedKeyRef.current = "";
    void renderAheadStepRef.current(forceFromPlayback);
  };

  renderAheadStepRef.current = async (force = false) => {
    if (!renderAutoEnabledRef.current) return;
    if (!persistenceReady) return;
    if (renderBusyRef.current) return;
    const key = renderSettingsKeyRef.current;
    if (!force && renderAutoSuppressedKeyRef.current === key) return;
    if (
      !force &&
      !isDawPlayingRef.current &&
      Date.now() - lastRenderSettingsChangeAtRef.current < 600
    ) {
      return;
    }
    const state = dawRef.current;
    const fpState = renderFingerprintStateRef.current;
    const sampleRate = renderQualityRef.current === "draft" ? 32000 : 48000;
    const totalBeats = meterTotalBeats(state.bars, state.timeSignature);
    const perBar = Math.max(1, beatsPerBar(state.timeSignature));
    const plan = planRenderSections(totalBeats, perBar, renderChunkBarsRef.current);
    if (plan.length === 0) return;
    const loop = state.loopRegion;
    const loopActive = Boolean(loop?.enabled && loop.endBeat > loop.startBeat + 0.25);
    const sections = loopActive
      ? plan.filter(
          (chunk) =>
            chunk.endBeat > loop.startBeat + 0.001 &&
            chunk.startBeat < loop.endBeat - 0.001
        )
      : plan;
    if (sections.length === 0) return;
    const covered = (section: RenderRange) =>
      renderCache.find(
        (entry) =>
          entry.kind === "performance" &&
          entry.sampleRate === sampleRate &&
          entry.startBeat <= section.startBeat + 0.001 &&
          entry.endBeat >= section.endBeat - 0.001 &&
          entry.fingerprint ===
            performanceSectionFingerprint(fpState, {
              startBeat: entry.startBeat,
              endBeat: entry.endBeat,
            })
      ).length > 0;
    const transport = dawTransportRef.current;
    const playing = Boolean(transport?.isRunning());
    const rawBeat = transport?.getCurrentBeat() ?? playheadStore.getSnapshot().beat;
    const playheadBeat = loopActive
      ? Math.max(
          loop.startBeat,
          Math.min(Math.max(loop.startBeat, loop.endBeat - 0.001), rawBeat)
        )
      : rawBeat;
    // Paused: cache only the current chunk (lookahead 0). Playing: keep the
    // adaptive lookahead window ahead of the current chunk.
    const lookahead = playing ? renderAheadWindowRef.current : 0;
    const picked = selectAdaptiveRenderSection(sections, covered, playheadBeat, lookahead, {
      wrap: loopActive,
    });
    if (!picked) return;
    const section = picked.section;
    const bpm = clampProjectBpm(state.bpm, 94);
    const coveredBefore = sections.reduce((count, chunk) => count + (covered(chunk) ? 1 : 0), 0);
    const startBar = Math.floor(section.startBeat / perBar) + 1;
    const endBar = Math.max(startBar, Math.ceil(section.endBeat / perBar));
    const barLabel = startBar === endBar ? `bar ${startBar}` : `bars ${startBar}–${endBar}`;
    const sourceBuffer = projectAssets.getBuffer(LEGACY_ASSET_ID) || buffer;
    const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    const jobId = ++renderJobRef.current;
    renderBusyRef.current = true;
    setRenderBusy(true);
    setRenderError(undefined);
    setRenderingRange({ startBeat: section.startBeat, endBeat: section.endBeat });
    setRenderProgress(coveredBefore / sections.length);
    flashStatus(
      `Caching ${barLabel} (${coveredBefore + 1}/${sections.length} · lookahead ${lookahead})…`
    );
    try {
      const rendered = await queueHeavyRender(() =>
        renderArrangementAudio(sourceBuffer, fxGraph, state, {
          startBeat: section.startBeat,
          endBeat: section.endBeat,
          applyMaster: false,
          bypassOutputHighpass: true,
          includeReturns: true,
          ignoreMuteSolo: false,
          sampleRate,
          tailSeconds: 3,
        })
      );
      if (jobId !== renderJobRef.current) return;
      putRenderCacheEntry({
        kind: "performance",
        fingerprint: performanceSectionFingerprint(fpState, {
          startBeat: section.startBeat,
          endBeat: section.endBeat,
        }),
        startBeat: section.startBeat,
        endBeat: section.endBeat,
        bpm,
        sampleRate,
        label: `${section.startBeat}-${section.endBeat}`,
        buffer: rendered.buffer,
      });
      const elapsedMs =
        (typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt;
      const playbackMs = Math.max(
        1,
        (tempoMapDurationSeconds(state.tempoMap, section.endBeat, bpm) -
          tempoMapDurationSeconds(state.tempoMap, section.startBeat, bpm)) *
          1000
      );
      if (playing && dawTransportRef.current?.isRunning()) {
        renderAheadWindowRef.current = adaptRenderAheadWindow(
          renderAheadWindowRef.current,
          elapsedMs,
          playbackMs,
          { max: Math.max(1, sections.length) }
        );
      }
      setRenderCacheRevision((v) => v + 1);
      setRenderLastRenderedAt(Date.now());
      setRenderProgress(Math.min(1, (coveredBefore + 1) / sections.length));
      const timeLabel =
        elapsedMs < 1000 ? `${Math.round(elapsedMs)} ms` : `${(elapsedMs / 1000).toFixed(1)} s`;
      flashStatus(
        `Cached ${barLabel} in ${timeLabel} · lookahead ${renderAheadWindowRef.current} chunk${
          renderAheadWindowRef.current === 1 ? "" : "s"
        }`
      );
    } catch (err) {
      if (jobId === renderJobRef.current) {
        const message = err instanceof Error ? err.message : String(err);
        renderAutoSuppressedKeyRef.current = key;
        setRenderError(message);
        flashStatus(`Render ahead failed: ${message}`);
      }
    } finally {
      if (jobId === renderJobRef.current) {
        renderBusyRef.current = false;
        setRenderBusy(false);
        setRenderingRange(null);
      }
    }
  };

  useEffect(() => {
    if (!renderAutoEnabled || !persistenceReady || !renderCacheHydrated) return;
    const interval = window.setInterval(() => {
      void renderAheadStepRef.current();
    }, 120);
    const initial = window.setTimeout(() => {
      void renderAheadStepRef.current();
    }, 80);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(initial);
    };
  }, [renderAutoEnabled, persistenceReady, renderCacheHydrated]);

  // Hybrid playback: as soon as any section is cached, hand the transport the
  // available segments. Cached chunks play from the pre-master mix while any
  // uncached chunks continue through the live engine. New chunks are added to
  // the descriptor as they finish rendering, even during playback.
  useEffect(() => {
    const descriptor = buildPerformanceDescriptor();
    if (!descriptor) {
      if (hybridDescriptorSignatureRef.current !== "") {
        hybridDescriptorSignatureRef.current = "";
        dawTransportRef.current?.setPerformancePlayback(null);
        setRenderPlaybackMode("live");
      }
      return;
    }
    const signature = `${descriptor.fingerprint}:${descriptor.segments
      .map((segment) => segment.id)
      .join("|")}`;
    if (hybridDescriptorSignatureRef.current === signature) return;
    hybridDescriptorSignatureRef.current = signature;
    dawTransportRef.current?.setPerformancePlayback(descriptor);
    setRenderPlaybackMode("performance");
    if (autoPerformancePending) setAutoPerformancePending(false);
  }, [
    renderAutoEnabled,
    renderCacheRevision,
    performanceFingerprint,
    autoPerformancePending,
    buildPerformanceDescriptor,
  ]);

  // Stable handles for the MCP command switch so mix callbacks never force the
  // agent SSE client to reconnect on every fader move.
  const mixActionsRef = useRef({
    exportStems: handleExportStems,
    mixReport: handleMixReport,
  });
  mixActionsRef.current = {
    exportStems: handleExportStems,
    mixReport: handleMixReport,
  };

  // Real-time Live FX on unrecorded live Spotify playback
  const handleToggleLiveFx = useCallback(async () => {
    if (isLiveFx) {
      audioEngine.stopLiveFx();
      setIsLiveFx(false);
      flashStatus("Live FX stopped");
      return;
    }
    audioEngine.compileGraph(fxGraph, projectBpm);
    audioEngine.setLiveFxGain(liveFxGain);
    const health = await checkCaptureBridge();
    setBridgeOnline(health.online);

    if (health.online) {
      const ok = await audioEngine.startLiveFxFromBridge(BRIDGE_URL, () => {
        setIsLiveFx(false);
      });
      if (ok) {
        setIsLiveFx(true);
        flashStatus("Live FX active — routing live Spotify audio through Node FX graph");
        return;
      }
    }

    // Fallback to browser audio input (virtual cable / monitor device)
    const micOk = await audioEngine.startLiveFxFromMic();
    if (micOk) {
      setIsLiveFx(true);
      flashStatus("Live FX active via audio input — tweak Node FX in real time");
    } else {
      flashStatus("Start `npm run bridge` (or allow audio input) to apply Live FX to playing Spotify songs");
    }
  }, [isLiveFx, fxGraph, track.bpm, liveFxGain, flashStatus]);

  // Trigger / Release helpers (also records into DAW pattern when Rec Keys is armed)
  const triggerSlice = useCallback(
    (slice: Slice, chromaticOffset = 0, velocity = 1) => {
      setSelectedSliceId(slice.id);
      recordSliceHit(slice.index, chromaticOffset, velocity);
      return audioEngine.triggerSlice(slice, {
        chromaticOffset,
        velocity,
        buffer: activeBufferRef.current ?? undefined,
        voiceKey: `pad:${activeSamplerIdRef.current || "main"}:${slice.id}:${chromaticOffset}`,
      });
    },
    [recordSliceHit]
  );

  const selectedSlice = slices.find((s) => s.id === selectedSliceId) || slices[0] || null;

  const updateSamplerMapping = useCallback((mapping: SamplerMapping) => {
    const trackId = activeSamplerTrackRef.current?.id;
    if (!trackId) return;
    setDawTracks((prev) =>
      prev.map((t) => (t.id === trackId ? { ...t, samplerMapping: mapping } : t))
    );
  }, []);

  const triggerMappedPad = useCallback(
    (padIndex: number, velocity = 0.9) => {
      const track = activeSamplerTrackRef.current;
      if (!track) return;
      const mapping = track.samplerMapping || createEmptyMapping();
      const result = triggerPadPerformance(
        {
          trackId: track.id,
          mapping,
          slices: slicesRef.current,
          defaultBuffer: activeBufferRef.current,
          resolveBuffer: (assetId) => projectAssets.getBuffer(assetId),
          playbackSpeed,
        },
        padIndex,
        { velocity }
      );
      padVoicesRef.current.set(padIndex, result);
    },
    [playbackSpeed]
  );

  const releaseMappedPad = useCallback((padIndex: number) => {
    const result = padVoicesRef.current.get(padIndex);
    if (!result) return;
    releasePadPerformance(result, "gate");
    padVoicesRef.current.delete(padIndex);
  }, []);

  /**
   * Auditions one mapping zone directly. Granular zones are not necessarily on
   * a pad, so the mapping editor needs a real engine path that resolves the
   * zone and plays it through the same `scheduleMappedVoice` graph used by the
   * arrangement.
   */
  const triggerMappedZoneById = useCallback(
    (zoneId: string) => {
      const track = activeSamplerTrackRef.current;
      const mapping = track?.samplerMapping;
      if (!track || !mapping) return;
      const zone = mapping.zones.find((candidate) => candidate.id === zoneId);
      if (!zone) return;
      const buffer = zone.assetId
        ? projectAssets.getBuffer(zone.assetId)
        : activeBufferRef.current;
      if (!buffer) {
        flashStatus("Zone has no decoded audio yet — load or decode its sample first.");
        return;
      }
      const slice =
        zone.sliceIndex !== undefined ? slicesRef.current[zone.sliceIndex] || null : null;
      const play = resolveZonePlay(zone, {
        key: zone.rootKey,
        velocity: 0.9,
        playbackSpeed,
        assetDurationSec: buffer.duration,
        slice,
      });
      if (!play) return;
      const voiceKey = `zone-audition:${track.id}:${zone.id}`;
      const result = audioEngine.triggerMappedZone(buffer, play, {
        voiceKey,
        chokeGroup: zone.chokeGroup,
      });
      zoneVoicesRef.current.set(zone.id, result);
    },
    [flashStatus, playbackSpeed]
  );

  const releaseMappedZoneById = useCallback((zoneId: string) => {
    const track = activeSamplerTrackRef.current;
    const zone = track?.samplerMapping?.zones.find((candidate) => candidate.id === zoneId);
    const voiceKey = zoneVoicesRef.current.get(zoneId);
    if (voiceKey) audioEngine.releaseVoice(voiceKey, zone?.triggerMode ?? "gate");
    zoneVoicesRef.current.delete(zoneId);
  }, []);

  // --- MIDI controller presets, learn and hardware actions -----------------
  const controllerRuntimeRef = useRef({
    settings: controllerSettings,
    learning: midiLearningBindingId,
  });
  controllerRuntimeRef.current = {
    settings: controllerSettings,
    learning: midiLearningBindingId,
  };

  const applyControllerAction = useCallback(
    (action: ReturnType<typeof resolveMidiEvent>) => {
      if (!action) return;
      const target = action.target;
      if (target.kind === "transport") {
        if (target.action === "play") handleToggleDawPlay();
        else if (target.action === "stop" || target.action === "rewind") handleStopRewind();
        else if (target.action === "record") handleToggleRecordPattern();
        return;
      }
      if (target.kind === "slice") {
        const slice = slicesRef.current[target.index];
        if (slice) triggerSlice(slice, 0, Math.max(0.2, Math.min(1, action.normalized || 1)));
        return;
      }
      if (target.kind === "drum") {
        try {
          const ctx = audioEngine.ensureContext();
          const master = audioEngine.getMasterOutput();
          if (master) triggerDrumVoice(ctx, master, target.lane, ctx.currentTime, Math.max(0.2, action.normalized));
        } catch {}
        return;
      }
      if (target.kind === "master") {
        if (target.param === "dim") {
          setMix((prev) => ({
            ...prev,
            master: { ...prev.master, dim: action.normalized >= 0.5 },
          }));
          return;
        }
        const db = Math.max(-24, Math.min(12, 20 * Math.log10(Math.max(0.001, action.value))));
        setMix((prev) => ({
          ...prev,
          master: { ...prev.master, inputTrimDb: Math.round(db * 10) / 10 },
        }));
        return;
      }
      const applyTrackParam = (track: DawTrack, param: "volume" | "pan" | "send" | "filterCutoff") => {
        if (param === "volume") return { ...track, volume: Math.max(0, Math.min(1.4, action.value)) };
        if (param === "pan") return { ...track, pan: Math.max(-1, Math.min(1, action.value)) };
        if (param === "send") {
          return { ...track, fxSendLevel: Math.max(0, Math.min(1, action.value)) };
        }
        if (track.type === "synth") {
          const patch = track.synthPatch || { ...getDefaultSynthPatch(track.synthVoice || "junoPad") };
          return {
            ...track,
            synthPatch: {
              ...patch,
              filterCutoff: Math.max(40, Math.min(18000, Math.round(action.value))),
            },
          };
        }
        // Non-synth tracks have no per-voice filter; use the channel EQ mid band
        // as the real tonal control and keep it inside the musical range.
        setMix((prev) => {
          const strip = prev.strips[track.id];
          if (!strip) return prev;
          return {
            ...prev,
            strips: {
              ...prev.strips,
              [track.id]: {
                ...strip,
                eq: {
                  ...strip.eq,
                  midFreq: Math.max(200, Math.min(6000, Math.round(action.value))),
                },
              },
            },
          };
        });
        return track;
      };
      if (target.kind === "track") {
        const trackId = dawRef.current.selectedTrackId;
        setDawTracks((prev) =>
          prev.map((track) => (track.id === trackId ? applyTrackParam(track, target.param) : track))
        );
        return;
      }
      if (target.kind === "trackIndex") {
        const track = dawRef.current.tracks[target.index];
        if (!track) return;
        setDawTracks((prev) =>
          prev.map((entry) => (entry.id === track.id ? applyTrackParam(entry, target.param) : entry))
        );
      }
    },
    [handleStopRewind, handleToggleDawPlay, handleToggleRecordPattern, triggerSlice]
  );

  const handleHardwareNote = useCallback(
    (event: ParsedMidiEvent) => {
      if (event.type !== "note") return;
      const voiceKey = `midi:${activeSamplerIdRef.current || "main"}:${event.number}`;
      if (event.value === 0) {
        audioEngine.releaseVoice(voiceKey, "gate");
        return;
      }
      const velocity = Math.max(0.01, Math.min(1, event.value / 127));
      let slice: Slice | null = null;
      let chromaticOffset = 0;
      if (playMode === "chromatic" && selectedSlice) {
        slice = selectedSlice;
        chromaticOffset = event.number - 60;
      } else if (slices.length > 0) {
        const index = (event.number - 36 + 128) % slices.length;
        slice = slices[index] || null;
      }
      if (!slice) return;
      audioEngine.triggerSlice(slice, {
        chromaticOffset,
        velocity,
        voiceKey,
        buffer: activeBufferRef.current ?? undefined,
      });
    },
    [playMode, selectedSlice, slices]
  );

  const handleControllerMidi = useCallback(
    (event: ParsedMidiEvent, deviceName: string) => {
      setMidiLastMessage({
        type: event.type,
        number: event.number,
        channel: event.channel,
        value: event.value,
        deviceName,
      });
      const runtime = controllerRuntimeRef.current;
      if (runtime.learning) {
        if (event.type === "note" && event.value === 0) return;
        const next = learnBinding(runtime.settings, runtime.learning, {
          type: event.type,
          number: event.number,
          channel: event.channel,
        });
        setControllerSettings(next);
        saveControllerSettings(next);
        setMidiLearningBindingId(null);
        setMidiError(null);
        flashStatus(
          `MIDI learned ${event.type.toUpperCase()} ${event.number}${
            event.channel !== undefined ? ` ch${event.channel + 1}` : ""
          }`
        );
        return;
      }
      const preset = getControllerPreset(runtime.settings.presetId);
      const bindings = bindingsForPreset(preset, runtime.settings.overrides);
      const action = resolveMidiEvent(bindings, event);
      if (action) {
        applyControllerAction(action);
        return;
      }
      // Unmapped notes still play the sampler; mapped pads are handled above so
      // a preset never double-triggers the same slice.
      handleHardwareNote(event);
    },
    [applyControllerAction, flashStatus, handleHardwareNote]
  );
  const controllerMidiHandlerRef = useRef(handleControllerMidi);
  controllerMidiHandlerRef.current = handleControllerMidi;

  const handleRequestMidiAccess = useCallback(async () => {
    if (!isWebMidiSupported()) {
      const message = "Web MIDI is not available in this browser (needs Chromium/Spotify).";
      setMidiError(message);
      flashStatus(`⚠ ${message}`);
      return;
    }
    setMidiError(null);
    setMidiEnabled(true);
    flashStatus("Requesting Web MIDI access…");
  }, [flashStatus]);

  // A connected controller with a known preset is selected automatically while
  // the user has not chosen a specific preset yet.
  useEffect(() => {
    if (midiDevices.length === 0) return;
    const matched = midiDevices
      .map((device) => matchControllerPreset(device.name))
      .find((preset) => Boolean(preset));
    if (!matched) return;
    const current = controllerRuntimeRef.current.settings;
    if (current.presetId !== "generic-8") return;
    const next: ControllerSettings = {
      ...current,
      presetId: matched.id,
      deviceId: midiDevices[0]?.id || null,
      deviceName: midiDevices[0]?.name || null,
      overrides: current.overrides.filter((override) =>
        matched.bindings.some((binding) => binding.id === override.bindingId)
      ),
    };
    setControllerSettings(next);
    saveControllerSettings(next);
    flashStatus(`MIDI connected · matched preset "${matched.name}"`);
  }, [midiDevices, flashStatus]);

  const handleControllerPresetChange = useCallback((presetId: string) => {
    const preset = getControllerPreset(presetId);
    setControllerSettings((prev) => {
      const next: ControllerSettings = {
        ...prev,
        presetId: preset.id,
        overrides: prev.overrides.filter((override) =>
          preset.bindings.some((binding) => binding.id === override.bindingId)
        ),
      };
      saveControllerSettings(next);
      return next;
    });
    setMidiLearningBindingId(null);
  }, []);

  const handleControllerLearn = useCallback((bindingId: string | null) => {
    setMidiLearningBindingId(bindingId);
  }, []);

  const handleControllerResetMappings = useCallback(() => {
    setControllerSettings((prev) => {
      const next = { ...prev, overrides: [] };
      saveControllerSettings(next);
      return next;
    });
    setMidiLearningBindingId(null);
    flashStatus("Controller mappings reset to the preset");
  }, [flashStatus]);

  // Suspend Spotify's built-in Mousetrap keyboard shortcuts while DAWgify is mounted
  useEffect(() => {
    if (!lockSpotifyKeys) return;
    const mt = window.Spicetify?.Mousetrap;
    if (!mt) return;

    const origProtoStop = mt.prototype?.stopCallback;
    const origStaticStop = mt.stopCallback;

    if (mt.prototype) {
      mt.prototype.stopCallback = () => true;
    }
    mt.stopCallback = () => true;

    return () => {
      if (mt.prototype && origProtoStop) {
        mt.prototype.stopCallback = origProtoStop;
      }
      if (origStaticStop) {
        mt.stopCallback = origStaticStop;
      }
    };
  }, [lockSpotifyKeys]);

  // Global Laptop Keyboard Handler (Capture Phase — intercepts before Spotify Desktop handles keys)
  useEffect(() => {
    const isTypingInInput = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    };

    // A focused button/link/tab/option/switch/radio owns Space and Enter. The
    // DAW must not swallow the native activation keys of its own controls.
    const isNativeActivation = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el || typeof el.getAttribute !== "function") return false;
      const role = el.getAttribute("role");
      const activatable =
        el.tagName === "BUTTON" ||
        el.tagName === "A" ||
        role === "button" ||
        role === "tab" ||
        role === "option" ||
        role === "switch" ||
        role === "radio";
      return activatable && (e.code === "Space" || e.key === "Enter" || e.key === " ");
    };

    // Focused, keyboard-operable elements own their arrow keys (tab lists,
    // track lists, resize separators, the waveform, FX nodes). Swallowing them
    // in the capture phase would break the keyboard navigation we advertise.
    const NAV_ROLES = new Set([
      "tab",
      "tablist",
      "option",
      "listbox",
      "separator",
      "slider",
      "grid",
      "treeitem",
      "application",
      "group",
      "button",
      "switch",
      "radio",
    ]);
    const ownsArrowKeys = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      if (!el || typeof el.getAttribute !== "function") return false;
      if (el === document.body || el === document.documentElement) return false;
      const role = el.getAttribute("role");
      return el.tabIndex >= 0 || (role ? NAV_ROLES.has(role) : false);
    };

    const shouldBlockSpotifyKey = (e: KeyboardEvent) => {
      if (!lockSpotifyKeys) return false;
      // Allow browser/OS modifier shortcuts (Ctrl/Cmd/Alt) and function keys
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      // Arrow keys belong to the focused control when it is keyboard-operable.
      if (e.key.startsWith("Arrow") && ownsArrowKeys(e.target)) return false;
      if (e.key.length > 1 && !["Space", " ", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key) && e.code !== "Space") {
        return false;
      }
      return true;
    };

    const isInsideLibrary = (target: EventTarget | null) =>
      Boolean((target as HTMLElement | null)?.closest?.(".cl-lib"));

    // Keys the Library rows handle themselves (preview / favorite / load).
    const isLibraryOwnedKey = (e: KeyboardEvent) =>
      e.key === "Enter" || e.key === " " || e.code === "Space" || e.key.toLowerCase() === "f";

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();

      // Command palette & shortcut sheet answer even while a field has focus.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && key === "k") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setPaletteOpen((open) => !open);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && key === "/") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setShortcutsOpen(true);
        return;
      }

      // The render-cache popover is a non-modal surface and must close before
      // the blanket Spotify-key blocker consumes Escape.
      if (e.key === "Escape" && cachePanelOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setCollapsed("sequencer.cachePanel", true);
        window.setTimeout(() => {
          document.querySelector<HTMLButtonElement>(".cl-cache-trigger")?.focus();
        }, 0);
        return;
      }

      if (isTypingInInput(e.target)) return;
      if (isInsideLibrary(e.target)) {
        // The Library owns Space/F/Enter for its focused rows; never let the
        // capture-phase DAW handler hijack them or trigger slice pads. Other
        // keys still block Spotify's global shortcuts.
        if (e.key === "Escape") {
          libraryClient.stopPreview();
          e.preventDefault();
          e.stopImmediatePropagation();
          return;
        }
        if (isLibraryOwnedKey(e)) return;
        if (shouldBlockSpotifyKey(e)) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
        return;
      }

      // Synth/instrument surfaces own musical QWERTY notes and chord audition.
      // Do not let the global sampler-pad handler consume those letters first.
      if (isPlayableSurfaceTarget(e.target) && isPlayableKeyboardKey(e.key)) return;

      // A modal surface owns the keyboard while it is open.
      if (isOverlayOpen()) return;

      // Pro DAW Modifier Keybinds (Undo / Redo / Save Project)
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (key === "z" && !e.shiftKey) {
          e.preventDefault();
          e.stopImmediatePropagation();
          handleUndo();
          return;
        }
        if (key === "y" || (key === "z" && e.shiftKey)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          handleRedo();
          return;
        }
        if (key === "s") {
          e.preventDefault();
          e.stopImmediatePropagation();
          handleSaveProjectJson();
          return;
        }
      }

      if (isNativeActivation(e)) return;

      // Shift+/ = "?" opens the shortcut cheat-sheet.
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === "?") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setShortcutsOpen(true);
        return;
      }

      // Immediately swallow default Spotify shortcuts before they reach Spotify's handlers
      if (shouldBlockSpotifyKey(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }

      if (e.repeat) return;

      if (e.key === "Escape") {
        if (helpOpen) {
          e.preventDefault();
          e.stopImmediatePropagation();
          closeHelpPanel();
          return;
        }
        audioEngine.stopAllVoices();
        audioEngine.stopPreview();
        libraryClient.stopPreview();
        setIsPreviewing(false);
        return;
      }

      // Space is contextual: stop an in-flight preview, preview the sample on
      // the Sampler/Split tabs, and otherwise play/pause the arrangement.
      // Shift+Space keeps the lazy-chop / stop-and-rewind behaviour.
      if (e.code === "Space") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.shiftKey) {
          if (audioEngine.isPreviewing()) {
            const t = audioEngine.getCurrentPlayheadSec();
            if (t !== null && activeBufferRef.current) {
              insertSliceAt(t);
              flashStatus(`Lazy Chopped at ${t.toFixed(2)}s!`);
            }
          } else {
            handleStopRewind();
          }
          return;
        }
        if (audioEngine.isPreviewing()) {
          audioEngine.stopPreview();
          setIsPreviewing(false);
          flashStatus("Preview stopped");
          return;
        }
        if (activeTab === "sampler" || activeTab === "split") {
          const source = activeBufferRef.current;
          if (!source) {
            flashStatus("Load a sample before previewing");
            return;
          }
          const playing = audioEngine.togglePreview(0, source);
          setIsPreviewing(playing);
          flashStatus(playing ? "Previewing — Shift+Space drops a slice marker" : "Preview stopped");
          return;
        }
        handleToggleDawPlay();
        return;
      }

      // Sequencer tab quick toggles: L = Loop Region, M = Metronome
      if (activeTab === "sequencer" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (key === "l") {
          setLoopRegion((lr) => ({ ...lr, enabled: !lr.enabled }));
          flashStatus("Toggled Loop Region");
          return;
        }
        if (key === "m") {
          setMetronome((m) => !m);
          flashStatus("Toggled Metronome");
          return;
        }
      }

      if (playMode === "cue") {
        const cueKeys = ["1", "2", "3", "4", "5", "6", "7", "8", "q", "w", "e", "r", "t", "y", "u", "i"];
        const idx = cueKeys.indexOf(key);
        if (idx >= 0 && cuePoints[idx] !== undefined) {
          seekSpotify(cuePoints[idx]);
        }
        return;
      }

      if (playMode === "chromatic") {
        if (key in CHROMATIC_KEY_MAP && selectedSlice) {
          const semi = CHROMATIC_KEY_MAP[key] + octaveShift * 12;
          recordSliceHit(selectedSlice.index, semi, 1);
          const vk = audioEngine.triggerSlice(selectedSlice, {
            chromaticOffset: semi,
            voiceKey: `chrom:${activeSamplerIdRef.current || "main"}:${semi}`,
            buffer: activeBufferRef.current ?? undefined,
          });
          if (vk) {
            heldKeysRef.current.set(key, { voiceKey: vk, triggerMode: selectedSlice.triggerMode });
            setActiveChromatic((prev) => new Set(prev).add(semi));
          }
        }
        return;
      }

      // Default: Slice Pad mode
      const match = slices.find((s) => s.keyBinding === key);
      if (match) {
        const vk = triggerSlice(match);
        if (vk) {
          heldKeysRef.current.set(key, { voiceKey: vk, triggerMode: match.triggerMode });
        }
      }
    };

    const onKeyPress = (e: KeyboardEvent) => {
      if (isTypingInInput(e.target)) return;
      if (isNativeActivation(e)) return;
      if (isInsideLibrary(e.target)) {
        if (!isLibraryOwnedKey(e) && shouldBlockSpotifyKey(e)) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
        return;
      }
      if (shouldBlockSpotifyKey(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (isTypingInInput(e.target)) return;
      if (isNativeActivation(e)) return;
      if (isInsideLibrary(e.target)) {
        if (!isLibraryOwnedKey(e) && shouldBlockSpotifyKey(e)) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
        return;
      }
      if (shouldBlockSpotifyKey(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }

      const key = e.key.toLowerCase();
      const held = heldKeysRef.current.get(key);
      if (held) {
        audioEngine.releaseVoice(held.voiceKey, held.triggerMode);
        heldKeysRef.current.delete(key);
      }
      if (playMode === "chromatic" && key in CHROMATIC_KEY_MAP) {
        const semi = CHROMATIC_KEY_MAP[key] + octaveShift * 12;
        setActiveChromatic((prev) => {
          const next = new Set(prev);
          next.delete(semi);
          return next;
        });
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keypress", onKeyPress, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keypress", onKeyPress, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [
    lockSpotifyKeys,
    helpOpen,
    closeHelpPanel,
    cachePanelOpen,
    playMode,
    activeTab,
    slices,
    selectedSlice,
    octaveShift,
    cuePoints,
    buffer,
    triggerSlice,
    flashStatus,
    handleUndo,
    handleRedo,
    handleSaveProjectJson,
    handleToggleDawPlay,
    handleStopRewind,
  ]);

  // When moving from a sample-editing tab to the arrangement/mixer/FX views,
  // fold the sampler controls and waveform automatically to give the timeline
  // room; restore the panel when returning to Sampler/Split. A manual toggle
  // always wins over this behavior.
  useEffect(() => {
    if (prevWorkspaceTabRef.current === activeTab) return;
    const previous = prevWorkspaceTabRef.current;
    prevWorkspaceTabRef.current = activeTab;
    const sampleTab = (tab: WorkspaceTab) => tab === "sampler" || tab === "split";
    const arrangementTab = (tab: WorkspaceTab) =>
      tab === "sequencer" ||
      tab === "mixer" ||
      tab === "fusion" ||
      tab === "score" ||
      tab === "pro" ||
      tab === "analyze" ||
      tab === "library" ||
      tab === "patterns";
    if (sampleTab(previous) && arrangementTab(activeTab)) {
      if (!(prefs.collapsed["sample.panel"] ?? false)) setAutoSampleHidden(true);
    } else if (sampleTab(activeTab)) {
      setAutoSampleHidden(false);
    }
  }, [activeTab, prefs.collapsed]);

  // DAW transport controls should not keep keyboard focus after a mouse click:
  // otherwise Space re-activates the button (Loop, Cache, …) instead of
  // starting playback. Keyboard focus via Tab is unaffected.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.detail <= 0) return;
      const target = event.target as HTMLElement | null;
      const button = target?.closest?.(
        ".cl-daw-transport button, .cl-tabs button, .cl-control-strip button"
      ) as HTMLButtonElement | null;
      button?.blur();
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  // MIDI controllers: one router per enabled session. Notes play the selected
  // synth/instrument track (or the selected sampler chromatically), CCs drive
  // the persisted mapping, and clock/transport follow external hardware.
  useEffect(() => {
    if (!midiEnabled) {
      midiInputRef.current?.stop();
      midiInputRef.current = null;
      midiRouterRef.current = null;
      for (const voice of midiVoicesRef.current.values()) {
        voice.handle?.release();
      }
      midiVoicesRef.current.clear();
      setMidiDevices([]);
      setMidiConnected(false);
      setMidiStatus("MIDI input is off");
      return;
    }

    const queueTrackUpdate = (trackId: string, update: (track: DawTrack) => DawTrack) => {
      midiControlQueueRef.current.push({ trackId, update });
      if (midiControlFrameRef.current !== null) return;
      const flush = () => {
        midiControlFrameRef.current = null;
        const queued = midiControlQueueRef.current;
        if (queued.length === 0) return;
        midiControlQueueRef.current = [];
        setDawTracks((prev) => {
          let next = prev;
          for (const item of queued) {
            next = next.map((track) =>
              track.id === item.trackId ? item.update(track) : track
            );
          }
          return next;
        });
      };
      midiControlFrameRef.current =
        typeof requestAnimationFrame === "function"
          ? requestAnimationFrame(flush)
          : (setTimeout(flush, 16) as unknown as number);
    };

    const selectedTrack = (): DawTrack | null => {
      const state = latestRef.current;
      return (
        state.dawTracks.find((track) => track.id === state.selectedTrackId) ||
        state.dawTracks.find((track) => track.type === "synth") ||
        null
      );
    };

    const playMidiNote = (note: MidiPlayedNote) => {
      const track = selectedTrack();
      if (!track) {
        flashStatus("MIDI: add a synth or instrument track first");
        return;
      }
      const previous = midiVoicesRef.current.get(note.id);
      previous?.handle?.release();
      if (previous?.samplerVoiceKey) {
        audioEngine.releaseVoice(previous.samplerVoiceKey, "gate");
      }

      if (track.type === "synth") {
        const handle =
          dawTransportRef.current?.triggerLiveMidiNote(
            track.id,
            note.midi,
            note.velocity
          ) || null;
        if (!handle) return;
        handle.setBendCents(note.bendCents);
        handle.setPressure(note.pressure);
        midiVoicesRef.current.set(note.id, { handle, channel: note.channel });
        return;
      }

      if (track.type === "drums") {
        dawTransportRef.current?.triggerLiveDrumNote(
          track.id,
          note.sourceMidi,
          note.velocity
        );
        midiVoicesRef.current.set(note.id, { handle: null, channel: note.channel });
        return;
      }

      if (track.type === "sampler") {
        const state = latestRef.current;
        const trackSlices =
          Array.isArray(track.slices) && track.slices.length > 0
            ? track.slices
            : state.slices;
        if (trackSlices.length === 0) return;
        const selectedSlice =
          state.playMode === "chromatic"
            ? trackSlices.find((slice) => slice.id === state.selectedSliceId) || trackSlices[0]
            : trackSlices[((note.sourceMidi - 36) % trackSlices.length + trackSlices.length) % trackSlices.length];
        if (!selectedSlice) return;
        const buffer = projectAssets.getBuffer(track.assetId || LEGACY_ASSET_ID) || state.buffer;
        const voiceKey = `midi:${track.id}:${note.sourceMidi}`;
        audioEngine.triggerSlice(selectedSlice, {
          chromaticOffset: state.playMode === "chromatic" ? note.midi - 60 : 0,
          velocity: note.velocity,
          voiceKey,
          buffer: buffer ?? undefined,
        });
        midiVoicesRef.current.set(note.id, {
          handle: null,
          channel: note.channel,
          samplerVoiceKey: voiceKey,
        });
      }
    };

    const releaseMidiNote = (note: MidiPlayedNoteOff) => {
      const voice = midiVoicesRef.current.get(note.id);
      if (!voice) return;
      voice.handle?.release();
      if (voice.samplerVoiceKey) audioEngine.releaseVoice(voice.samplerVoiceKey, "gate");
      midiVoicesRef.current.delete(note.id);
    };

    const applyExpression = (update: MidiExpression) => {
      const voices: Array<[string, { handle: LiveMidiNoteHandle | null; channel: number }]> = [];
      if (update.id) {
        const voice = midiVoicesRef.current.get(update.id);
        if (voice) voices.push([update.id, voice]);
      } else {
        for (const [id, voice] of midiVoicesRef.current) {
          if (voice.channel === update.channel) voices.push([id, voice]);
        }
      }
      for (const [, voice] of voices) {
        if (!voice.handle) continue;
        if (update.bendCents !== undefined) voice.handle.setBendCents(update.bendCents);
        if (update.pressure !== undefined) voice.handle.setPressure(update.pressure);
        if (update.timbre !== undefined) voice.handle.setTimbre(update.timbre);
      }
    };

    const applyControl: MidiRouterSink["control"] = (mapping, value) => {
      const target = mapping.target;
      if (target.kind === "transport") return;
      const track = selectedTrack();
      if (!track) return;
      if (target.kind === "macro") {
        if (!track.instrument) return;
        queueTrackUpdate(track.id, (current) => {
          if (!current.instrument) return current;
          return {
            ...current,
            instrument: {
              ...current.instrument,
              macros: {
                ...current.instrument.macros,
                [target.macroId]: Math.max(0, Math.min(1, value)),
              },
            },
          };
        });
        return;
      }
      if (target.kind === "instrumentParam") {
        if (track.instrument) {
          queueTrackUpdate(track.id, (current) => {
            if (!current.instrument) return current;
            return {
              ...current,
              instrument: {
                ...current.instrument,
                params: { ...(current.instrument.params || {}), [target.param]: value },
              },
            };
          });
        } else if (track.synthPatch && target.param in track.synthPatch) {
          queueTrackUpdate(track.id, (current) => ({
            ...current,
            synthPatch: { ...(current.synthPatch || {}), [target.param]: value } as DawTrack["synthPatch"],
          }));
        }
        return;
      }
      if (target.param === "volume") {
        queueTrackUpdate(track.id, (current) => ({
          ...current,
          volume: Math.max(0, Math.min(1.5, value)),
        }));
      } else if (target.param === "pan") {
        queueTrackUpdate(track.id, (current) => ({
          ...current,
          pan: Math.max(-1, Math.min(1, value)),
        }));
      } else if (target.param === "send") {
        queueTrackUpdate(track.id, (current) => ({
          ...current,
          fxSendLevel: Math.max(0, Math.min(1, value)),
          sendToFx: value > 0.001 || current.sendToFx,
        }));
      } else if (target.param === "fxSendLevel") {
        queueTrackUpdate(track.id, (current) => ({
          ...current,
          fxSendLevel: Math.max(0, Math.min(1, value)),
        }));
      } else if (target.param === "filterCutoff") {
        if (track.instrument) {
          queueTrackUpdate(track.id, (current) => {
            if (!current.instrument) return current;
            return {
              ...current,
              instrument: {
                ...current.instrument,
                params: { ...(current.instrument.params || {}), filterCutoff: value },
              },
            };
          });
        } else {
          queueTrackUpdate(track.id, (current) => ({
            ...current,
            synthPatch: {
              ...(current.synthPatch || {}),
              filterCutoff: Math.max(40, Math.min(18000, value)),
            } as DawTrack["synthPatch"],
          }));
        }
      }
    };

    const handleTransport = (action: MidiRouterSink["transport"] extends never ? never : string) => {
      const actions = midiTransportActionsRef.current;
      if (action === "play") actions.play();
      else if (action === "stop") actions.stop();
      else if (action === "record") actions.record();
      else if (action === "tapTempo") actions.tapTempo();
      else if (action === "loop") actions.loop();
    };

    const handleClock = (state: MidiClockState) => {
      const config = midiMappingStore.snapshot().clock;
      const now = performance.now();
      if (now - midiClockUiRef.current.at > 200 || Math.abs(state.bpm - midiClockUiRef.current.bpm) > 0.4) {
        midiClockUiRef.current = { at: now, bpm: state.bpm };
        setMidiClockState(state);
      }
      if (!config.followBpm || !state.confident || state.bpm <= 0) return;
      const nextBpm = Math.max(
        config.minBpm,
        Math.min(config.maxBpm, Math.round(state.bpm * 10) / 10)
      );
      if (Math.abs(nextBpm - latestRef.current.projectBpm) < 0.4) return;
      setProjectBpm(nextBpm);
      setTempoMapStateRaw(null);
      audioEngine.setBpm(nextBpm, latestRef.current.fxGraph);
    };

    const router = new MidiRouter({
      store: midiMappingStore,
      sink: {
        noteOn: playMidiNote,
        noteOff: releaseMidiNote,
        expression: applyExpression,
        control: applyControl,
        transport: (action) => handleTransport(action),
        clock: (state, event) => {
          handleClock(state);
          if (event.type === "songPosition" && midiMappingStore.snapshot().clock.followTransport) {
            const beat = Math.max(0, state.beatsSinceStart);
            dawTransportRef.current?.seekToBeat(beat);
            playheadStore.set(beat, stepInBar(beat, latestRef.current.timeSignature));
          }
        },
        programChange: (program) => {
          const track = selectedTrack();
          if (!track?.instrument) return;
          const instrumentId = instrumentForMidiProgram(program);
          if (!instrumentId) return;
          queueTrackUpdate(track.id, (current) => ({
            ...current,
            instrument: defaultTrackInstrument(instrumentId),
          }));
        },
      },
      snapNote: (midi) => {
        const state = midiMappingStore.snapshot();
        if (!state.snapNotes) return midi;
        return snapAutotuneMidiNote(midi, state.snapSettings, { midi });
      },
    });
    midiRouterRef.current = router;

    const input = startWebMidiInput({
      onMessage: (data, timestamp, device) => {
        const parsedController = parseControllerMidiMessage(data);
        if (parsedController) controllerMidiHandlerRef.current(parsedController, device.name);
        router.handle(data, timestamp, device.name);
      },
      onDevicesChanged: (devices) => {
        setMidiDevices(devices);
        setMidiConnected(devices.length > 0);
        setMidiStatus(
          devices.length === 0
            ? "MIDI on · waiting for a controller"
            : `${devices.length} MIDI input${devices.length === 1 ? "" : "s"} connected`
        );
      },
      onReady: (devices) => {
        setMidiDevices(devices);
        setMidiConnected(devices.length > 0);
        setMidiStatus(
          devices.length === 0
            ? "MIDI on · waiting for a controller"
            : `${devices.length} MIDI input${devices.length === 1 ? "" : "s"} connected`
        );
      },
      onError: (message) => {
        setMidiStatus(message);
        flashStatus(message);
      },
    });
    midiInputRef.current = input;

    return () => {
      input.stop();
      midiInputRef.current = null;
      midiRouterRef.current = null;
      if (midiControlFrameRef.current !== null) {
        if (typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(midiControlFrameRef.current);
        }
        midiControlFrameRef.current = null;
      }
      for (const voice of midiVoicesRef.current.values()) {
        voice.handle?.release();
        if (voice.samplerVoiceKey) audioEngine.releaseVoice(voice.samplerVoiceKey, "gate");
      }
      midiVoicesRef.current.clear();
    };
  }, [midiEnabled, flashStatus]);
  // Slice operations
  const insertSliceAt = (timeSec: number) => {
    const buf = activeBufferRef.current;
    if (!buf) return;
    const activeId = activeSamplerTrackRef.current?.id || null;
    const currentSlices = slicesRef.current;
    if (currentSlices.length >= 32) {
      flashStatus("Slice limit reached (32). Delete or merge a slice first.");
      return;
    }
    // Backfill stable ordinals for slices loaded from older sessions.
    const prev = currentSlices.map((s, i) => ({ ...s, ordinal: s.ordinal ?? i + 1 }));
    const nextOrdinal =
      prev.reduce((max, s) => Math.max(max, s.ordinal ?? s.index + 1), 0) + 1;
    const keys = getKeysForLayout(layout);
    const freeKey = keys.find((k) => !prev.some((s) => s.keyBinding === k)) || "";
    const stampNew = (slice: Slice): Slice => ({
      ...slice,
      ordinal: nextOrdinal,
      name: `Chop ${nextOrdinal}`,
      keyBinding: freeKey,
      color: SLICE_COLORS[(nextOrdinal - 1) % SLICE_COLORS.length],
    });

    const targetIdx = prev.findIndex(
      (s) => timeSec > s.start + 0.03 && timeSec < s.end - 0.03
    );
    let next: Slice[];
    let shiftFrom: number;
    if (targetIdx >= 0) {
      const orig = prev[targetIdx];
      // Left keeps its id, stable ordinal and key. The new right-hand slice
      // gets the next ordinal; existing slices after it are NOT renumbered.
      const left = { ...orig, end: timeSec };
      const right = stampNew(createSlice(prev.length, timeSec, orig.end, layout));
      next = [...prev.slice(0, targetIdx), left, right, ...prev.slice(targetIdx + 1)];
      shiftFrom = targetIdx + 1;
    } else {
      const newS = stampNew(
        createSlice(prev.length, timeSec, Math.min(buf.duration, timeSec + 1.0), layout)
      );
      next = [...prev, newS].sort((a, b) => a.start - b.start);
      shiftFrom = next.findIndex((s) => s.id === newS.id);
    }
    // Reindex only the internal array position for event/slice-index lookups.
    const reindexed = next.slice(0, 32).map((s, i) => ({ ...s, index: i }));
    commitSlices(reindexed, activeId);
    // Only the active track's own chop bank was edited; its events follow the
    // inserted index. Other sampler tracks keep their independent slices.
    if (activeId && shiftFrom >= 0) {
      setDawTracks((tracks) =>
        tracks.map((t) =>
          t.id === activeId
            ? {
                ...t,
                slices: reindexed,
                events: (t.events || []).map((e) =>
                  e.sliceIndex >= shiftFrom ? { ...e, sliceIndex: e.sliceIndex + 1 } : e
                ),
              }
            : t
        )
      );
    }
  };

  const handleUpdateSlice = (id: string, patch: Partial<Slice>) => {
    patchSlice(id, patch);
  };

  const handleDeleteSlice = (id: string) => {
    const activeId = activeSamplerTrackRef.current?.id || null;
    const base = slicesRef.current.map((s, i) => ({ ...s, ordinal: s.ordinal ?? i + 1 }));
    const idx = base.findIndex((s) => s.id === id);
    const nextSlices = base.filter((s) => s.id !== id).map((s, i) => ({ ...s, index: i }));
    commitSlices(nextSlices, activeId);
    setSelectedSliceId((prev) => (prev === id ? null : prev));
    if (idx >= 0 && activeId) {
      // Keep the active track's events pointing at the same audio slices.
      setDawTracks((tracks) =>
        tracks.map((t) =>
          t.id === activeId
            ? {
                ...t,
                slices: nextSlices,
                events: (t.events || [])
                  .filter((e) => e.sliceIndex !== idx)
                  .map((e) =>
                    e.sliceIndex > idx ? { ...e, sliceIndex: e.sliceIndex - 1 } : e
                  ),
              }
            : t
        )
      );
    }
  };

  const handleLayoutChange = (nextLayout: KeyboardLayout) => {
    setLayout(nextLayout);
    const activeId = activeSamplerTrackRef.current?.id || null;
    const nextActive = reassignKeyBindings(slicesRef.current, nextLayout);
    commitSlices(nextActive, activeId);
    setDawTracks((tracks) =>
      tracks.map((t) => {
        if (t.id === activeId) return { ...t, slices: nextActive };
        if (t.type === "sampler" && Array.isArray(t.slices)) {
          return { ...t, slices: reassignKeyBindings(t.slices, nextLayout) };
        }
        return t;
      })
    );
  };

  const handleBatchPitch = (deltaSemis: number) => {
    commitSlices((prev) =>
      prev.map((s) => ({
        ...s,
        pitchSemitones: deltaSemis === 0 ? 0 : Math.max(-24, Math.min(24, s.pitchSemitones + deltaSemis)),
      }))
    );
    flashStatus(deltaSemis === 0 ? "Reset all slice pitches to 0st" : `Shifted all slices by ${deltaSemis > 0 ? `+${deltaSemis}` : deltaSemis}st`);
  };

  const handleExportSlice = async (slice: Slice) => {
    const renderBuffer = activeBufferRef.current;
    if (!renderBuffer) return;
    flashStatus(`Rendering "${slice.name}" through Fusion FX graph...`);
    const wav = await renderSliceToWav(renderBuffer, slice, fxGraph, projectBpm, 1.8);
    const safeName = track.name.replace(/[^a-z0-9]+/gi, "_");
    triggerDownload(wav, `${safeName}_${slice.name.replace(/\s+/g, "")}_${projectBpm}bpm.wav`);
    flashStatus(`Exported ${slice.name} as WAV!`);
    pushToast({ kind: "success", message: `Exported ${slice.name}.wav` });
  };

  const handleAutotuneParamsChange = useCallback(
    (patch: Partial<AutotuneParams>) => {
      setAutotuneParams((prev) => sanitizeAutotuneParams({ ...prev, ...patch }));
    },
    []
  );

  const handleRenderAutotune = useCallback(
    async (
      params: AutotuneParams,
      region: PsolaRegion | undefined,
      onProgress?: (fraction: number) => void
    ): Promise<StudioAutotuneBufferResult> => {
      const source = activeBufferRef.current;
      if (!source) throw new Error("Load a sample or select a slice first.");
      const ctx = audioEngine.ensureContext();
      onProgress?.(0.05);
      return renderStudioAutotunedBuffer(ctx, source, params, { region, onProgress });
    },
    []
  );

  const handlePreviewAutotune = useCallback((corrected: AudioBuffer, startSec: number) => {
    audioEngine.stopPreview();
    const playing = audioEngine.togglePreview(startSec, corrected);
    setIsPreviewing(playing);
  }, []);

  const handleStopAutotunePreview = useCallback(() => {
    audioEngine.stopPreview();
    setIsPreviewing(false);
  }, []);

  const handleApplyAutotune = useCallback(
    (result: StudioAutotuneBufferResult, scope: "slice" | "sample") => {
      const sampler = activeSamplerTrackRef.current;
      if (!sampler) {
        pushToast({ kind: "error", message: "Select a sampler track before applying Auto-Tune." });
        return;
      }
      pushUndoSnapshot();
      audioEngine.stopPreview();
      setIsPreviewing(false);
      const baseName =
        projectAssets.get(sampler.assetId || LEGACY_ASSET_ID)?.name || sampler.name || "Sample";
      const label = autotuneAssetLabel(
        baseName,
        scope,
        scope === "slice" ? selectedSlice?.name : undefined
      );
      const assetId = registerLoadedAsset(result.buffer, label, "generated");
      setDawTracks((prev) => applyCorrectedAssetToTrack(prev, sampler.id, assetId));
      flashStatus(
        `${scope === "slice" ? "Slice" : "Sample"} Auto-Tuned — new asset “${label}” (Ctrl/Cmd+Z to undo)`
      );
      pushToast({
        kind: "success",
        message: `${label} added · ${result.analysis.targetNote} target · undo restores the original`,
      });
    },
    [
      flashStatus,
      pushToast,
      pushUndoSnapshot,
      registerLoadedAsset,
      selectedSlice?.name,
    ]
  );

  const handlePreviewSampleTools = useCallback(
    (channels: Float32Array[], sampleRate: number, startSec: number) => {
      const ctx = audioEngine.ensureContext();
      const buffer = createAudioBufferFromChannels(ctx, channels, sampleRate);
      audioEngine.stopPreview();
      const playing = audioEngine.togglePreview(startSec, buffer);
      setIsPreviewing(playing);
    },
    []
  );

  const handleStopSampleToolsPreview = useCallback(() => {
    audioEngine.stopPreview();
    setIsPreviewing(false);
  }, []);

  const handleCommitSampleTools = useCallback(
    (channels: Float32Array[], sampleRate: number, label: string, summary: string) => {
      const sampler = activeSamplerTrackRef.current;
      if (!sampler) {
        pushToast({ kind: "error", message: "Select a sampler track before rendering sample tools." });
        return;
      }
      pushUndoSnapshot();
      const ctx = audioEngine.ensureContext();
      const buffer = createAudioBufferFromChannels(ctx, channels, sampleRate);
      const assetId = registerLoadedAsset(buffer, label, "generated");
      setDawTracks((prev) => applyCorrectedAssetToTrack(prev, sampler.id, assetId));
      flashStatus(`Rendered “${label}” and switched the sampler track to the new asset`);
      pushToast({
        kind: "success",
        message: `${label} added · ${summary.slice(0, 120)}${summary.length > 120 ? "…" : ""}`,
      });
    },
    [flashStatus, pushToast, pushUndoSnapshot, registerLoadedAsset]
  );

  const handleToggleJamRecord = async () => {
    if (!isRecordingJam) {
      const ok = audioEngine.startRecording();
      if (ok) {
        setIsRecordingJam(true);
        flashStatus("● Recording your live chop performance through the Fusion FX graph...");
      } else {
        flashStatus("Could not start recording — check that audio is playing and the context is running.", {
          label: "Open help",
          run: () => setHelpOpen(true),
        });
      }
    } else {
      setIsRecordingJam(false);
      flashStatus("Encoding recorded jam to WAV...");
      setBusyLabel("Encoding jam");
      try {
        const wav = await audioEngine.stopRecordingToWav();
        if (wav) {
          const safeName = track.name.replace(/[^a-z0-9]+/gi, "_");
          triggerDownload(wav, `${safeName}_DAWgify_Jam_${projectBpm}bpm.wav`);
          flashStatus("Downloaded recorded jam WAV!");
          pushToast({ kind: "success", message: "Jam WAV downloaded" });
        } else {
          flashStatus("Recording produced no audio — play some pads while armed.", {
            label: "Retry",
            run: () => void handleToggleJamRecord(),
          });
        }
      } finally {
        setBusyLabel(null);
      }
    }
  };

  const handleGraphChange = (next: FxGraphState, structural: boolean) => {
    setFxGraph(next);
    if (structural) {
      audioEngine.compileGraph(next, projectBpm);
    }
  };

  const handleGraphParamChange = (
    nodeId: string,
    params: Record<string, number | string | boolean>
  ) => {
    audioEngine.updateNodeParams(nodeId, params);
    // The bus engine owns the audio for the bus being edited; the main graph is
    // only a fallback path. Push the new values straight into the active bus.
    audioEngine.updateBusNodeParams(activeFxBusId, nodeId, params);
  };

  // --- AI Agent / MCP Live Control Bridge ---
  const clearSequenceTimers = useCallback(() => {
    for (const id of seqTimersRef.current) {
      window.clearTimeout(id);
      window.clearInterval(id);
    }
    seqTimersRef.current = [];
  }, []);

  const latestRef = useRef({
    track,
    buffer,
    slices,
    selectedSliceId,
    fxGraph,
    activeTab,
    playMode,
    layout,
    drumPattern,
    drumVol,
    isCapturingSpotify,
    isRecordingJam,
    dawTracks,
    dawBars,
    swing,
    loopRegion,
    fxBuses,
    controllers,
    playbackSpeed,
    activeFxBusId,
    projectBpm,
    tempoMap: effectiveTempoMap,
    timeSignature,
    automation,
    automationMode,
    automationClips,
    macros,
    modRoutes,
    parameterLinks,
    chordTrack,
    grooveTemplates,
    markers,
    countInBars,
    selectedTrackId,
    drumKit,
    drumKitLanes,
    quantize,
    launcherScenes,
    launcherQuantize,
    launcherPerformanceMode,
    launcherSnapshot,
    loadedAssetId,
    sampleAnalysis,
    mix,
    folders: trackFolders,
  });
  latestRef.current = {
    track,
    buffer,
    slices,
    selectedSliceId,
    fxGraph,
    activeTab,
    playMode,
    layout,
    drumPattern,
    drumVol,
    isCapturingSpotify,
    isRecordingJam,
    dawTracks,
    dawBars,
    swing,
    loopRegion,
    fxBuses,
    controllers,
    playbackSpeed,
    activeFxBusId,
    projectBpm,
    tempoMap: effectiveTempoMap,
    timeSignature,
    automation,
    automationMode,
    automationClips,
    macros,
    modRoutes,
    parameterLinks,
    chordTrack,
    grooveTemplates,
    markers,
    countInBars,
    selectedTrackId,
    drumKit,
    drumKitLanes,
    quantize,
    launcherScenes,
    launcherQuantize,
    launcherPerformanceMode,
    launcherSnapshot,
    loadedAssetId,
    sampleAnalysis,
    mix,
    folders: trackFolders,
  };

  // --- Sample library integration -------------------------------------
  // Loading a library asset replaces the sampler source, preserving the same
  // slice/voice pipeline as Spotify capture and file import. Loops are sliced
  // on the bar grid at their native tempo; one-shots become a single chop.
  const handleLibrarySampleLoaded = useCallback(
    (asset: SampleAsset, decoded: AudioBuffer, preferredTrackId?: string) => {
      const cur = latestRef.current;
      const assetBpm =
        asset.bpm && asset.bpm >= 40 && asset.bpm <= 300 ? asset.bpm : cur.projectBpm;

      // Register the library asset in the project registry so this track can
      // keep playing/editing its own chopped sample independently. The global
      // `buffer` remains the legacy-main sample for old projects.
      setLoadedAssetId(asset.id);
      projectAssets.registerBuffer(
        {
          assetId: asset.id,
          name: asset.name,
          kind: "library",
          packId: asset.packId,
          type: asset.type === "other" ? "fx" : asset.type,
          license: asset.license || "original",
          author: asset.author,
          sourceUrl: asset.source,
        },
        decoded
      );
      refreshAssetList();

      let next: Slice[];
      if (asset.type === "loop") {
        next = sliceByBpm(decoded.duration, assetBpm, 4, cur.layout);
      } else {
        const single = createSlice(0, 0, Math.min(decoded.duration, 60), cur.layout);
        next = [{ ...single, name: asset.name }];
      }

      const preferred = preferredTrackId
        ? cur.dawTracks.find((t) => t.id === preferredTrackId && t.type === "sampler")
        : undefined;
      const target =
        preferred ||
        activeSamplerTrackRef.current ||
        cur.dawTracks.find((t) => t.type === "sampler");
      const targetId = target?.id || null;
      if (targetId) {
        setSelectedTrackId((prev) => (preferred ? targetId : prev));
        setActiveSamplerTrackId(targetId);
      }
      commitSlices(next, targetId);
      assignSampleToTrack(targetId, asset.id, next);
      setSelectedSliceId(next[0]?.id || null);
      audioEngine.compileGraph(cur.fxGraph, assetBpm);
      setTrack({
        uri: `dawgify:asset:${asset.id}`,
        name: asset.name,
        artist: asset.userImported
          ? "Local import"
          : `${asset.author || "DAWgify"} · ${asset.type}`,
        bpm: assetBpm,
        key: asset.key || asset.rootNote || "—",
        durationSec: decoded.duration,
        beats: [],
        bars: [],
      });
      if (asset.type === "loop" && asset.bpm && asset.bpm !== cur.projectBpm) {
        setProjectBpm(clampProjectBpm(asset.bpm, cur.projectBpm));
      }
      setActiveTab("sampler");
      flashStatus(
        `Library: loaded "${asset.name}" into ${
          target?.name || "new sampler"
        } (${decoded.duration.toFixed(2)}s, ${next.length} slice${
          next.length === 1 ? "" : "s"
        })`
      );
    },
    [assignSampleToTrack, commitSlices, flashStatus, refreshAssetList]
  );

  const handleLibraryKitLoaded = useCallback(
    (asset: SampleAsset, kitName: string, loaded: number) => {
      pushUndoSnapshot();
      setDrumKit(kitName);
      setDrumKitLanes({});
      flashStatus(`Library: loaded drum kit "${asset.name}" (${loaded}/6 lanes)`);
    },
    [pushUndoSnapshot, flashStatus]
  );

  const handleLibraryLaneLoaded = useCallback(
    (asset: SampleAsset, lane: DrumLaneId) => {
      setDrumKit("custom");
      setDrumKitLanes((prev) => ({ ...prev, [lane]: asset.id }));
      flashStatus(`Library: "${asset.name}" → ${lane} lane`);
    },
    [flashStatus]
  );

  const handleLibraryDrop = useCallback(
    async (e: React.DragEvent) => {
      const assetId =
        e.dataTransfer.getData("application/x-dawgify-asset") ||
        e.dataTransfer.getData("text/plain");
      if (!assetId) return;
      if (!e.dataTransfer.types.includes("application/x-dawgify-asset")) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        await libraryClient.init();
        const asset = libraryClient.getAsset(assetId);
        if (!asset) return;
        if (asset.type === "drumkit") {
          const result = await libraryClient.loadDrumKit(asset.id);
          handleLibraryKitLoaded(asset, result.kitName, result.loaded);
        } else {
          const decoded = await libraryClient.getAudioBuffer(asset.id);
          handleLibrarySampleLoaded(asset, decoded);
        }
      } catch (err) {
        flashStatus(`Library drop failed: ${String((err as Error)?.message || err)}`);
      }
    },
    [flashStatus, handleLibraryKitLoaded, handleLibrarySampleLoaded]
  );

  const buildStateSnapshot = useCallback(() => {
    const s = latestRef.current;
    return {
      capabilities: AGENT_CAPABILITIES,
      catalogVersion: libraryClient.isInitialized() ? libraryClient.getStats().builtinPackCount : null,
      track: {
        uri: s.track.uri,
        name: s.track.name,
        artist: s.track.artist,
        bpm: s.track.bpm,
        key: s.track.key,
        durationSec: s.buffer ? Number(s.buffer.duration.toFixed(3)) : s.track.durationSec,
      },
      audioLoaded: Boolean(s.buffer),
      library: libraryClient.isInitialized()
        ? {
            ready: libraryClient.isReady(),
            previewing: libraryClient.getPreviewId(),
            stats: libraryClient.getStats(),
          }
        : undefined,
      activeTab: s.activeTab,
      playMode: s.playMode,
      layout: s.layout,
      drumPattern: s.drumPattern,
      drumVolume: s.drumVol,
      isCapturingSpotify: s.isCapturingSpotify,
      isRecordingJam: s.isRecordingJam,
      selectedSliceId: s.selectedSliceId,
      sliceCount: s.slices.length,
      slices: s.slices.map((sl) => ({
        index: sl.index,
        ordinal: sl.ordinal ?? sl.index + 1,
        id: sl.id,
        name: sl.name,
        keyBinding: sl.keyBinding,
        start: Number(sl.start.toFixed(3)),
        end: Number(sl.end.toFixed(3)),
        pitchSemitones: sl.pitchSemitones,
        detuneCents: sl.detuneCents,
        reverse: sl.reverse,
        gain: sl.gain,
        pan: sl.pan,
        triggerMode: sl.triggerMode,
        chokeGroup: sl.chokeGroup,
      })),
      fxGraph: s.fxGraph,
      assets: projectAssets.list().map((a) => ({
        assetId: a.assetId,
        name: a.name,
        kind: a.kind,
        packId: a.packId,
        durationSec: a.durationSec,
        sampleRate: a.sampleRate,
        channels: a.channels,
        loaded: a.loaded,
        license: a.license,
      })),
      assetCache: {
        cachedBuffers: projectAssets.cachedBufferCount(),
        memoryBytes: projectAssets.memoryBytes(),
      },
      daw: {
        bars: s.dawBars,
        swing: s.swing,
        playbackSpeed: s.playbackSpeed,
        loopRegion: s.loopRegion,
        activeFxBusId: s.activeFxBusId,
        projectBpm: s.projectBpm,
        tempoMap: s.tempoMap,
        tempoRange: tempoMapRange(s.tempoMap, s.projectBpm),
        activeSamplerTrackId: activeSamplerTrackRef.current?.id || null,
        drumKit: s.drumKit,
        drumKitLanes: s.drumKitLanes || {},
        tracks: s.dawTracks.map((t) => ({
          id: t.id,
          type: t.type,
          name: t.name,
          volume: t.volume,
          pan: t.pan,
          muted: t.muted,
          solo: t.solo,
          sendToFx: t.sendToFx,
          stereoWidth: t.stereoWidth,
          fxBusId: t.fxBusId,
          effectiveFxBusId: resolveEffectiveFxBusId(t, s.fxBuses),
          synthVoice: t.synthVoice,
          mutedBars: t.mutedBars || [],
          mutedDrums: t.mutedDrums || [],
          drumGrid: t.drumGrid,
          synthSteps: t.synthSteps,
          events: t.events,
          assetId: t.noSample ? "" : t.assetId || LEGACY_ASSET_ID,
          noSample: Boolean(t.noSample),
          assetName: t.noSample
            ? "No sample"
            : projectAssets.get(t.assetId || LEGACY_ASSET_ID)?.name || t.assetId || LEGACY_ASSET_ID,
          clips: t.clips || [],
          patterns: (t.patterns || []).map((pattern) => ({
            id: pattern.id,
            name: pattern.name,
            lengthBeats: pattern.lengthBeats,
            events: pattern.content.events?.length || 0,
            synthNotes: pattern.content.synthSteps?.length || 0,
            drumHits: pattern.content.drumGrid
              ? Object.values(pattern.content.drumGrid).reduce(
                  (sum, lane) => sum + (lane || []).filter(Boolean).length,
                  0
                )
              : 0,
            automationLanes: pattern.automation.length,
          })),
          patternClips: t.patternClips || [],
          activePatternId: t.activePatternId || null,
          folderId: t.folderId || null,
          takeLanes: t.takeLanes || [],
          crossfades: t.crossfades || [],
          sliceCount: (Array.isArray(t.slices) ? t.slices : s.slices).length,
          slices: (Array.isArray(t.slices) ? t.slices : s.slices).map((sl) => ({
            index: sl.index,
            ordinal: sl.ordinal ?? sl.index + 1,
            id: sl.id,
            name: sl.name,
            keyBinding: sl.keyBinding,
            start: Number(sl.start.toFixed(3)),
            end: Number(sl.end.toFixed(3)),
            pitchSemitones: sl.pitchSemitones,
            reverse: sl.reverse,
            gain: sl.gain,
            triggerMode: sl.triggerMode,
          })),
        })),
        fxBuses: s.fxBuses.map((b) => ({
          id: b.id,
          name: b.name,
          volume: b.volume,
          muted: b.muted,
          nodeCount: b.graph.nodes.length,
          graphNodes: b.graph.nodes.map((n) => `${n.id}:${n.type}`),
        })),
        controllers: s.controllers,
        automation: s.automation,
        automationMode: s.automationMode,
        automationClips: s.automationClips,
        macros: s.macros,
        modRoutes: s.modRoutes,
        parameterLinks: s.parameterLinks,
        chordTrack: {
          enabled: s.chordTrack.enabled,
          key: s.chordTrack.key,
          scale: s.chordTrack.scale,
          padMode: s.chordTrack.padMode,
          events: s.chordTrack.events,
          sets: s.chordTrack.sets.map((set) => ({
            id: set.id,
            name: set.name,
            chordCount: set.events.length,
          })),
        },
        grooveTemplates: s.grooveTemplates,
        markers: s.markers,
        timeSignature: s.timeSignature,
        countInBars: s.countInBars,
        launcher: {
          scenes: s.launcherScenes,
          quantizeBeats: s.launcherQuantize,
          performanceMode: s.launcherPerformanceMode,
          active: s.launcherSnapshot.active,
          pending: s.launcherSnapshot.pending,
        },
        folders: s.folders || [],

        mix: {
          master: s.mix.master,
          returns: s.mix.returns,
          activeSnapshotId: s.mix.activeSnapshotId,
          snapshots: s.mix.snapshots.map((snap) => ({
            id: snap.id,
            name: snap.name,
            savedAt: snap.savedAt,
          })),
          strips: s.mix.strips,
          routing: s.mix.routing,
        },
      },
    };
  }, []);

  // Push fresh state snapshots to Hub whenever studio state changes
  useEffect(() => {
    if (!agentConnected) return;
    const t = window.setTimeout(() => {
      agentClientRef.current?.pushState(buildStateSnapshot());
    }, 150);
    return () => window.clearTimeout(t);
  }, [agentConnected, track, buffer, slices, fxGraph, activeTab, playMode, layout, drumPattern, drumVol, dawTracks, dawBars, swing, loopRegion, fxBuses, controllers, playbackSpeed, effectiveTempoMap, projectAssetList, automation, automationMode, automationClips, macros, modRoutes, parameterLinks, chordTrack, grooveTemplates, markers, timeSignature, countInBars, launcherScenes, launcherQuantize, launcherPerformanceMode, launcherSnapshot, buildStateSnapshot]);
  // Latest session/project callbacks for the long-lived agent bridge closure.
  const buildFullSessionRef = useRef(buildFullSession);
  buildFullSessionRef.current = buildFullSession;
  const applyFullSessionRef = useRef(applyFullSession);
  applyFullSessionRef.current = applyFullSession;
  const handleLoadProjectJsonRef = useRef(handleLoadProjectJson);
  handleLoadProjectJsonRef.current = handleLoadProjectJson;

  // Connect SSE AgentBridgeClient
  useEffect(() => {
    const client = new AgentBridgeClient(
      async (action, args) => {
        const cur = latestRef.current;
        const finiteArg = (value: unknown, fallback: number) =>
          typeof value === "number" && Number.isFinite(value) ? value : fallback;

        switch (action) {
          case "get_studio_state":
            return { state: buildStateSnapshot() };

          case "load_demo_sample": {
            pushUndoSnapshot();
            const bpm = Math.max(40, Math.min(240, Number(args.bpm || 94)));
            const loaded = loadDemoSample(bpm, "MCP: loaded Fm9 Demo Sample", cur.layout, cur.fxGraph);
            return {
              ...loaded,
              message: `Loaded demo sample (${loaded.durationSec.toFixed(2)}s, ${bpm} BPM) with ${loaded.sliceCount} slices.`,
            };
          }

          case "sync_spotify_track": {
            const meta = await getCurrentSpotifyTrack();
            if (!meta) return { message: "No active Spotify track found (or running outside Spotify Desktop)." };
            setTrack(meta);
            flashStatus(`MCP: synced Spotify track: ${meta.name} (${meta.bpm} BPM)`);
            return { track: meta };
          }

          case "capture_spotify_audio": {
            const durationSec = Math.max(1, Math.min(30, Number(args.durationSeconds || 8)));
            if (isSpicetifyAvailable()) {
              const meta = await getCurrentSpotifyTrack();
              if (meta) setTrack(meta);
              if (typeof args.seekSeconds === "number") {
                seekSpotify(args.seekSeconds);
              } else if (!window.Spicetify?.Player.isPlaying()) {
                window.Spicetify?.Player.play();
              }
            }
            const started = await startBridgeCapture();
            if (!started) throw new Error("Failed to start capture on local bridge.");
            setIsCapturingSpotify(true);
            flashStatus(`MCP: capturing ${durationSec}s of Spotify audio...`);
            await new Promise((r) => setTimeout(r, durationSec * 1000));
            setIsCapturingSpotify(false);
            const wavBuf = await stopBridgeCapture();
            if (!wavBuf || wavBuf.byteLength < 100) {
              throw new Error("Captured audio was empty — make sure Spotify is playing.");
            }
            const decoded = await audioEngine.decodeAudioFile(wavBuf);
            audioEngine.compileGraph(latestRef.current.fxGraph, latestRef.current.projectBpm);
            setBuffer(decoded);
            const auto = sliceByBpm(decoded.duration, latestRef.current.track.bpm, 1, latestRef.current.layout);
            const targetId = samplerTargetId();
            const assetId = registerLoadedAsset(
              decoded,
              `${latestRef.current.track.name || "Spotify"} (Capture)`,
              "capture"
            );
            commitSlices(auto, targetId);
            assignSampleToTrack(targetId, assetId, auto);
            if (targetId) setActiveSamplerTrackId(targetId);
            setSelectedSliceId(auto[0]?.id || null);
            flashStatus(`MCP: captured ${decoded.duration.toFixed(1)}s from Spotify (${auto.length} slices)`);
            return { durationSec: decoded.duration, sliceCount: auto.length, assetId, trackId: targetId };
          }

          case "auto_slice": {
            pushUndoSnapshot();
            const requestedTrack = args.trackId
              ? cur.dawTracks.find((t) => t.id === String(args.trackId) && t.type === "sampler")
              : null;
            if (args.trackId && !requestedTrack) {
              throw new Error(`Sampler track '${String(args.trackId)}' not found.`);
            }
            const targetTrack = requestedTrack || activeSamplerTrackRef.current;
            const activeBuf = targetTrack
              ? targetTrack.assetId && targetTrack.assetId !== LEGACY_ASSET_ID
                ? projectAssets.getBuffer(targetTrack.assetId)
                : cur.buffer
              : activeBufferRef.current;
            if (!activeBuf) throw new Error("No audio loaded on the target sampler track. Load a sample first.");
            const mode = String(args.mode || "transients");
            let next: Slice[];
            if (mode === "equal") {
              next = sliceEqual(activeBuf.duration, Number(args.count || 16), cur.layout);
            } else if (mode === "bpm") {
              next = sliceByBpm(activeBuf.duration, Number(args.bpm || cur.projectBpm), Number(args.beatsPerSlice || 1), cur.layout);
            } else {
              const sens = Number(args.sensitivity ?? 0.55);
              setSensitivity(sens);
              next = sliceByTransients(activeBuf, sens, cur.layout);
            }
            const targetTrackId = targetTrack?.id || null;
            if (requestedTrack && requestedTrack.id !== activeSamplerTrackRef.current?.id) {
              setDawTracks((prev) =>
                prev.map((t) => (t.id === requestedTrack.id ? { ...t, slices: next } : t))
              );
              setSelectedSliceId(next[0]?.id || null);
              setSelectedTrackId(requestedTrack.id);
              setActiveSamplerTrackId(requestedTrack.id);
            } else {
              commitSlices(next, targetTrackId);
              setSelectedSliceId(next[0]?.id || null);
            }
            flashStatus(`MCP: auto-sliced (${mode}) into ${next.length} chops`);
            return { sliceCount: next.length, trackId: targetTrackId, slices: next.map((s) => ({ index: s.index, ordinal: s.ordinal, key: s.keyBinding, start: Number(s.start.toFixed(2)), end: Number(s.end.toFixed(2)) })) };
          }

          case "edit_slice": {
            pushUndoSnapshot();
            const idx = Number(args.sliceIndex);
            const activeSlices = slicesRef.current;
            const target = activeSlices[idx];
            if (!target) throw new Error(`Slice index ${idx} not found (have ${activeSlices.length} slices).`);
            const patch: Partial<Slice> = {};
            const allowed: Array<keyof Slice> = [
              "name", "start", "end", "pitchSemitones", "detuneCents",
              "reverse", "gain", "pan", "attack", "decay", "sustain", "release",
              "triggerMode", "chokeGroup", "ordinal", "keyBinding",
            ];
            for (const k of allowed) {
              if (args[k] !== undefined) (patch as any)[k] = args[k];
            }
            patchSlice(target.id, patch);
            setSelectedSliceId(target.id);
            const updated = slicesRef.current.find((s) => s.id === target.id) || target;
            flashStatus(`MCP: updated Chop ${updated.ordinal ?? idx + 1}`);
            return { sliceIndex: idx, updated: patch, slice: { ordinal: updated.ordinal, keyBinding: updated.keyBinding } };
          }

          case "batch_edit_slices": {
            pushUndoSnapshot();
            const patch: Partial<Slice> = {};
            const allowed: Array<keyof Slice> = [
              "pitchSemitones", "detuneCents", "reverse", "gain", "pan",
              "attack", "decay", "sustain", "release", "triggerMode", "chokeGroup",
            ];
            for (const k of allowed) {
              if (args[k] !== undefined) (patch as any)[k] = args[k];
            }
            commitSlices((prev) => prev.map((s) => ({ ...s, ...patch })));
            flashStatus(`MCP: updated all ${slicesRef.current.length} slices`);
            return { count: slicesRef.current.length, updated: patch };
          }

          case "trigger_slice": {
            const idx = Number(args.sliceIndex ?? 0);
            const activeSlices = slicesRef.current;
            const target = activeSlices[idx];
            if (!target) throw new Error(`Slice index ${idx} not found.`);
            setSelectedSliceId(target.id);
            audioEngine.triggerSlice(target, {
              chromaticOffset: Number(args.chromaticOffset || 0),
              velocity: Number(args.velocity ?? 1),
              buffer: activeBufferRef.current ?? undefined,
            });
            return { played: target.name, sliceIndex: idx };
          }

          case "play_sequence": {
            const steps: Array<{ sliceIndex: number; beatOffset: number; chromaticOffset?: number; velocity?: number }> =
              Array.isArray(args.steps) ? args.steps : [];
            if (steps.length === 0) throw new Error("steps array is required.");
            const seqBpm = clampProjectBpm(args.bpm ?? cur.projectBpm ?? 94, cur.projectBpm || 94);
            if (args.bpm) {
              setProjectBpm(seqBpm);
              audioEngine.setBpm(seqBpm, cur.fxGraph);
            }
            const beatMs = (60 / seqBpm) * 1000;
            const totalBeats = Number(
              args.lengthBeats ||
                Math.max(4, Math.ceil(Math.max(...steps.map((st) => st.beatOffset)) + 1))
            );
            const loop = Boolean(args.loop ?? false);

            clearSequenceTimers();
            const schedulePass = () => {
              const latestSlices = slicesRef.current;
              for (const step of steps) {
                const delayMs = Math.max(0, Math.round(step.beatOffset * beatMs));
                const tid = window.setTimeout(() => {
                  const sl = latestSlices[step.sliceIndex];
                  if (sl) {
                    setSelectedSliceId(sl.id);
                    audioEngine.triggerSlice(sl, {
                      chromaticOffset: Number(step.chromaticOffset || 0),
                      velocity: Number(step.velocity ?? 1),
                      buffer: activeBufferRef.current ?? undefined,
                    });
                  }
                }, delayMs);
                seqTimersRef.current.push(tid);
              }
            };

            schedulePass();
            if (loop) {
              const loopId = window.setInterval(schedulePass, Math.round(totalBeats * beatMs));
              seqTimersRef.current.push(loopId);
            }
            flashStatus(`MCP: playing ${steps.length}-step chop sequence at ${seqBpm} BPM${loop ? " (looping)" : ""}`);
            return { playingSteps: steps.length, bpm: seqBpm, totalBeats, loop };
          }

          case "stop_audio": {
            clearSequenceTimers();
            audioEngine.stopAllVoices();
            audioEngine.stopPreview();
            setIsPreviewing(false);
            if (args.stopDrums !== false) {
              audioEngine.setDrumPattern("off");
              setDrumPattern("off");
            }
            flashStatus("MCP: stopped audio playback");
            return { stopped: true };
          }

          case "set_groove": {
            const pattern = (args.pattern || cur.drumPattern) as DrumPattern;
            const grooveBpm = args.bpm
              ? clampProjectBpm(args.bpm, cur.projectBpm)
              : cur.projectBpm;
            if (args.bpm) {
              setProjectBpm(grooveBpm);
              audioEngine.setBpm(grooveBpm, cur.fxGraph);
            }
            if (typeof args.volume === "number") {
              const vol = Math.max(0, Math.min(1, args.volume));
              setDrumVol(vol);
              audioEngine.setDrumVolume(vol);
            }
            setDrumPattern(pattern);
            audioEngine.setDrumPattern(pattern);
            flashStatus(`MCP: set groove: ${pattern} @ ${args.bpm || cur.projectBpm} BPM`);
            return { pattern, bpm: args.bpm ? grooveBpm : cur.projectBpm };
          }

          case "apply_fx_preset": {
            pushUndoSnapshot();
            const presetId = String(args.presetId || "stadium_soul");
            const found = FX_PRESETS.find((p) => p.id === presetId);
            if (!found) {
              throw new Error(`Unknown preset '${presetId}'. Available: ${FX_PRESETS.map((p) => p.id).join(", ")}`);
            }
            const cloned: FxGraphState = JSON.parse(JSON.stringify(found.graph));
            setFxGraph(cloned);
            audioEngine.compileGraph(cloned, cur.projectBpm);
            flashStatus(`MCP: loaded Fusion FX preset: ${found.name}`);
            return { preset: found.name, nodeCount: cloned.nodes.length, nodes: cloned.nodes.map((n) => ({ id: n.id, type: n.type, label: n.label })) };
          }

          case "select_fx_bus": {
            const busId = String(args.busId || "");
            const found = cur.fxBuses.find((b) => b.id === busId);
            if (!found) {
              throw new Error(`Unknown FX bus '${busId}'. Available: ${cur.fxBuses.map((b) => b.id).join(", ")}`);
            }
            setActiveFxBusId(busId);
            const cloned = JSON.parse(JSON.stringify(found.graph)) as FxGraphState;
            setFxGraph(cloned);
            audioEngine.compileGraph(cloned, cur.projectBpm);
            flashStatus(`MCP: editing FX bus ${found.name}`);
            return { busId, name: found.name, nodeCount: cloned.nodes.length };
          }

          case "update_fx_bus": {
            const busId = String(args.busId || "");
            const found = cur.fxBuses.find((b) => b.id === busId);
            if (!found) throw new Error(`Unknown FX bus '${busId}'.`);
            const patch: { name?: string; volume?: number; muted?: boolean; color?: string } = {};
            if (typeof args.name === "string") patch.name = args.name;
            if (typeof args.volume === "number") patch.volume = Math.max(0, Math.min(1.4, args.volume));
            if (typeof args.muted === "boolean") patch.muted = args.muted;
            if (typeof args.color === "string") patch.color = args.color;
            setFxBuses((prev) => prev.map((b) => (b.id === busId ? { ...b, ...patch } : b)));
            flashStatus(`MCP: updated FX bus ${found.name}`);
            return { busId, updated: true, patch };
          }

          case "add_fx_bus": {
            const id = `fx-${Date.now().toString(36)}`;
            const presetId = args.presetId ? String(args.presetId) : "";
            const preset = FX_PRESETS.find((p) => p.id === presetId);
            const graph: FxGraphState = JSON.parse(JSON.stringify(preset?.graph || FX_PRESETS[0].graph));
            const nextBus: FxBus = {
              id,
              name: String(args.name || `FX Bus ${cur.fxBuses.length + 1}`),
              color: "#34d399",
              volume: typeof args.volume === "number" ? args.volume : 0.9,
              muted: false,
              graph,
            };
            setFxBuses((prev) => [...prev, nextBus]);
            setActiveFxBusId(id);
            setFxGraph(graph);
            audioEngine.compileGraph(graph, cur.projectBpm);
            flashStatus(`MCP: added FX bus ${nextBus.name}`);
            return { busId: id, name: nextBus.name, nodeCount: graph.nodes.length };
          }

          case "remove_fx_bus": {
            pushUndoSnapshot();
            const busId = String(args.busId || "");
            if (cur.fxBuses.length <= 1) throw new Error("Cannot remove the last FX bus.");
            const remaining = cur.fxBuses.filter((b) => b.id !== busId);
            const fallbackBus = remaining[0];
            setFxBuses(remaining);
            // Never leave tracks pointing at a bus that no longer exists.
            setDawTracks((prev) =>
              prev.map((t) => {
                if (t.fxBusId !== busId) return t;
                return t.sendToFx && fallbackBus
                  ? { ...t, fxBusId: fallbackBus.id }
                  : { ...t, fxBusId: "dry" };
              })
            );
            if (cur.activeFxBusId === busId && fallbackBus) {
              setActiveFxBusId(fallbackBus.id);
              setFxGraph(fallbackBus.graph);
              audioEngine.compileGraph(fallbackBus.graph, cur.projectBpm);
            }
            flashStatus(`MCP: removed FX bus ${busId}`);
            return { busId, removed: true, remaining: remaining.map((b) => b.id) };
          }

          case "add_mod_controller": {
            pushUndoSnapshot();
            const wave = String(args.wave || "sine") as ModControllerWave;
            const targetParam = String(args.targetParam || "volume") as ModControllerParam;
            const curve = Array.isArray(args.curve)
              ? args.curve.map((v: any) => Math.max(0, Math.min(1, Number(v)))).filter((v: number) => Number.isFinite(v))
              : undefined;
            const ctrl: ModController = {
              id: `ctrl-${Date.now().toString(36)}`,
              name: String(args.name || `LFO ${cur.controllers.length + 1}`),
              enabled: args.enabled !== false,
              wave,
              curve: curve && curve.length >= 2 ? curve : undefined,
              rateBeats: Math.max(0.25, Number(args.rateBeats || 4)),
              depth: Math.max(0, Math.min(1, Number(args.depth ?? 0.3))),
              targetTrackId: String(args.targetTrackId || cur.dawTracks[0]?.id || ""),
              targetParam,
            };
            setControllers((prev) => [...prev, ctrl]);
            flashStatus(`MCP: added MOD controller ${ctrl.name}`);
            return { controller: ctrl };
          }

          case "update_mod_controller": {
            pushUndoSnapshot();
            const id = String(args.controllerId || args.id || "");
            const patch: Partial<ModController> = {};
            if (typeof args.name === "string") patch.name = args.name;
            if (typeof args.enabled === "boolean") patch.enabled = args.enabled;
            if (typeof args.wave === "string") patch.wave = args.wave as ModControllerWave;
            if (typeof args.rateBeats === "number") patch.rateBeats = Math.max(0.25, args.rateBeats);
            if (typeof args.depth === "number") patch.depth = Math.max(0, Math.min(1, args.depth));
            if (typeof args.targetTrackId === "string") patch.targetTrackId = args.targetTrackId;
            if (typeof args.targetParam === "string") patch.targetParam = args.targetParam as ModControllerParam;
            if (Array.isArray(args.curve)) {
              const curve = args.curve
                .map((v: any) => Math.max(0, Math.min(1, Number(v))))
                .filter((v: number) => Number.isFinite(v));
              if (curve.length >= 2) {
                patch.curve = curve;
                patch.wave = "custom";
              }
            }
            setControllers((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
            flashStatus("MCP: updated MOD controller");
            return { controllerId: id, updated: true, patch };
          }

          case "remove_mod_controller": {
            pushUndoSnapshot();
            const id = String(args.controllerId || args.id || "");
            setControllers((prev) => prev.filter((c) => c.id !== id));
            flashStatus("MCP: removed MOD controller");
            return { controllerId: id, removed: true };
          }

          case "add_fx_node": {
            pushUndoSnapshot();
            const type = String(args.type) as NodeType;
            const def = NODE_DEFINITIONS[type];
            if (!def || !def.deletable) {
              throw new Error(`Invalid FX node type '${type}'.`);
            }
            const id = `${type}-${Date.now().toString(36)}`;
            const params = { ...createDefaultParams(type), ...(args.params || {}) };
            const outNode = cur.fxGraph.nodes.find((n) => n.type === "output");
            const targetBeforeId = String(args.insertBeforeNodeId || outNode?.id || "");

            // Auto-position nicely before Master Out
            const maxX = Math.max(200, ...cur.fxGraph.nodes.filter((n) => n.type !== "output").map((n) => n.x));
            const newNode: FxNodeData = {
              id,
              type,
              label: String(args.label || def.title),
              x: maxX + 195,
              y: 140,
              bypassed: false,
              params,
            };

            let nextNodes = [...cur.fxGraph.nodes, newNode];
            // Push Master Out to the right if needed
            if (outNode && outNode.x <= newNode.x + 170) {
              nextNodes = nextNodes.map((n) =>
                n.id === outNode.id ? { ...n, x: newNode.x + 210 } : n
              );
            }

            let nextConns = [...cur.fxGraph.connections];
            // Smart inline splice before targetBeforeId (default: Master Out)
            if (args.autoWire !== false && targetBeforeId) {
              const incoming = nextConns.filter((c) => c.toNodeId === targetBeforeId && c.toPort === 0);
              if (incoming.length > 0) {
                nextConns = nextConns.map((c) =>
                  c.toNodeId === targetBeforeId && c.toPort === 0
                    ? { ...c, toNodeId: id, toPort: 0 }
                    : c
                );
              }
              nextConns.push({
                id: `conn-${Date.now().toString(36)}`,
                fromNodeId: id,
                fromPort: 0,
                toNodeId: targetBeforeId,
                toPort: 0,
              });
            }

            const nextGraph: FxGraphState = { nodes: nextNodes, connections: nextConns };
            setFxGraph(nextGraph);
            audioEngine.compileGraph(nextGraph, cur.projectBpm);
            flashStatus(`MCP: added ${newNode.label} node to Fusion FX graph`);
            return { nodeId: id, type, label: newNode.label, params };
          }

          case "update_fx_node": {
            pushUndoSnapshot();
            const nodeId = String(args.nodeId);
            const target = cur.fxGraph.nodes.find((n) => n.id === nodeId);
            if (!target) throw new Error(`FX node '${nodeId}' not found.`);
            const nextParams = { ...target.params, ...(args.params || {}) };
            const nextBypassed = typeof args.bypassed === "boolean" ? args.bypassed : target.bypassed;
            const nextLabel =
              typeof args.label === "string" && args.label.trim()
                ? args.label.trim()
                : target.label;
            const nextNodes = cur.fxGraph.nodes.map((n) =>
              n.id === nodeId
                ? { ...n, label: nextLabel, params: nextParams, bypassed: nextBypassed }
                : n
            );
            const nextGraph: FxGraphState = { nodes: nextNodes, connections: cur.fxGraph.connections };
            setFxGraph(nextGraph);
            if (nextBypassed !== target.bypassed) {
              audioEngine.compileGraph(nextGraph, cur.projectBpm);
              audioEngine.updateNodeParams(nodeId, nextParams);
            } else {
              audioEngine.updateNodeParams(nodeId, nextParams);
            }
            flashStatus(`MCP: updated ${nextLabel}`);
            return {
              nodeId,
              label: nextLabel,
              bypassed: nextBypassed,
              params: nextParams,
            };
          }

          case "remove_fx_node": {
            pushUndoSnapshot();
            const nodeId = String(args.nodeId);
            const target = cur.fxGraph.nodes.find((n) => n.id === nodeId);
            if (!target || !NODE_DEFINITIONS[target.type].deletable) {
              throw new Error(`Node '${nodeId}' cannot be deleted.`);
            }
            const incoming = cur.fxGraph.connections.filter((c) => c.toNodeId === nodeId);
            const outgoing = cur.fxGraph.connections.filter((c) => c.fromNodeId === nodeId);
            let nextConns = cur.fxGraph.connections.filter(
              (c) => c.fromNodeId !== nodeId && c.toNodeId !== nodeId
            );
            if (args.reconnectNeighbors !== false && incoming.length > 0 && outgoing.length > 0) {
              nextConns.push({
                id: `conn-heal-${Date.now().toString(36)}`,
                fromNodeId: incoming[0].fromNodeId,
                fromPort: incoming[0].fromPort,
                toNodeId: outgoing[0].toNodeId,
                toPort: outgoing[0].toPort,
              });
            }
            const nextGraph: FxGraphState = {
              nodes: cur.fxGraph.nodes.filter((n) => n.id !== nodeId),
              connections: nextConns,
            };
            setFxGraph(nextGraph);
            audioEngine.compileGraph(nextGraph, cur.projectBpm);
            flashStatus(`MCP: removed ${target.label} node`);
            return { removed: nodeId };
          }

          case "connect_fx_nodes": {
            pushUndoSnapshot();
            const fromNodeId = String(args.fromNodeId);
            const toNodeId = String(args.toNodeId);
            const toPort = Number(args.toPort || 0);
            const conn = {
              id: `conn-${Date.now().toString(36)}`,
              fromNodeId,
              fromPort: 0,
              toNodeId,
              toPort,
            };
            const nextGraph: FxGraphState = {
              nodes: cur.fxGraph.nodes,
              connections: [...cur.fxGraph.connections, conn],
            };
            setFxGraph(nextGraph);
            audioEngine.compileGraph(nextGraph, cur.projectBpm);
            return { connected: conn };
          }

          case "set_tab": {
            const tab = String(args.tab || "split") as WorkspaceTab;
            setActiveTab(tab);
            return { activeTab: tab };
          }

          case "export_slice_wav": {
            const idx = Number(args.sliceIndex ?? 0);
            const target = slicesRef.current[idx];
            const activeBuf = activeBufferRef.current;
            if (!target || !activeBuf) throw new Error("No slice/buffer available to export.");
            const wav = await renderSliceToWav(activeBuf, target, cur.fxGraph, cur.projectBpm, 1.8);
            const safeName = cur.track.name.replace(/[^a-z0-9]+/gi, "_");
            const filename = `${safeName}_${target.name.replace(/\s+/g, "")}_${cur.projectBpm}bpm.wav`;
            const savedPath = await saveWavViaBridge(wav, filename);
            if (args.download !== false) triggerDownload(wav, filename);
            flashStatus(`MCP: exported ${filename}`);
            return { exported: filename, savedPath };
          }

          // --- Advanced Spotify Crate-Digging & Playback ---
          case "search_spotify": {
            const query = String(args.query || "").trim();
            if (!query) throw new Error("query is required.");
            const results = await searchSpotifyTracks(query, Number(args.limit || 8));
            flashStatus(`MCP: searched Spotify for "${query}" (${results.length} results)`);
            return { query, count: results.length, tracks: results };
          }

          case "play_spotify_track": {
            const uri = String(args.uri || "");
            if (!uri) throw new Error("Spotify track URI is required.");
            await playSpotifyUri(uri, typeof args.seekSeconds === "number" ? args.seekSeconds : undefined);
            await new Promise((r) => setTimeout(r, 350));
            const meta = await getCurrentSpotifyTrack();
            if (meta) setTrack(meta);
            flashStatus(`MCP: playing ${meta?.name || uri}`);
            return { playing: meta || { uri } };
          }

          case "control_spotify_playback": {
            const act = String(args.action || "toggle") as
              | "play"
              | "pause"
              | "toggle"
              | "next"
              | "previous"
              | "seek"
              | "volume";
            const val = typeof args.seekSeconds === "number" ? args.seekSeconds : args.volume;
            controlSpotifyPlayback(act, val);
            return { action: act, ok: true };
          }

          case "get_spotify_track_sections": {
            const info = await getSpotifyTrackSections(args.uri ? String(args.uri) : undefined);
            return info;
          }

          // --- AI Acoustic Listening & Slice Inspection ---
          case "analyze_slices": {
            const activeBuf = activeBufferRef.current;
            if (!activeBuf || slicesRef.current.length === 0) {
              throw new Error("No audio buffer or slices loaded.");
            }
            const report = analyzeSlicesAcoustic(activeBuf, slicesRef.current);
            return {
              track: cur.track.name,
              bpm: cur.track.bpm,
              key: cur.track.key,
              sliceCount: report.length,
              slices: report,
            };
          }

          case "listen_and_analyze": {
            const target = String(args.target || "arrangement"); // "arrangement" | "sample" | "slice"
            const ctx = audioEngine.ensureContext();
            let wavBlob: Blob;
            let decoded: AudioBuffer;
            const filename = `listen_${target}_${Date.now()}.wav`;

            if (target === "slice") {
              const idx = Number(args.sliceIndex ?? 0);
              const sl = slicesRef.current[idx];
              const activeBuf = activeBufferRef.current;
              if (!sl || !activeBuf) throw new Error("Slice or buffer not available.");
              wavBlob = await queueHeavyRender(() =>
                renderSliceToWav(activeBuf, sl, cur.fxGraph, cur.projectBpm, 1.5)
              );
              decoded = await ctx.decodeAudioData(await wavBlob.arrayBuffer());
            } else if (target === "sample") {
              const activeBuf = activeBufferRef.current;
              if (!activeBuf) throw new Error("No sample buffer loaded.");
              // Render the full sample to its exact source duration: no 12 s
              // truncation and no artificial trailing tail silence.
              const fullSlice = createSlice(0, 0, activeBuf.duration, cur.layout);
              wavBlob = await queueHeavyRender(() =>
                renderSliceToWav(
                  activeBuf,
                  fullSlice,
                  cur.fxGraph,
                  cur.projectBpm,
                  0,
                  { exactDuration: activeBuf.duration }
                )
              );
              decoded = await ctx.decodeAudioData(await wavBlob.arrayBuffer());
            } else {
              // Render the full arrangement through the mix console/master path so
              // analysis hears exactly what the app and stem exports hear.
              const mixResult = await queueHeavyRender(() =>
                renderMasterMix(projectAssets.getBuffer(LEGACY_ASSET_ID) || cur.buffer, cur.fxGraph, dawRef.current, {
                  playbackActive: Boolean(isDawPlayingRef.current),
                })
              );
              wavBlob = mixResult.blob;
              decoded = await ctx.decodeAudioData(await wavBlob.arrayBuffer());
            }

            const acoustic = analyzeAudioBuffer(decoded);
            const wavPath = args.saveWav !== false ? await saveWavViaBridge(wavBlob, filename) : null;
            flashStatus(`MCP: analyzed ${target} (${acoustic.tonalSummary})`);
            return {
              target,
              wavPath,
              acoustic,
            };
          }

          // --- Full Unlimited Multi-Track DAW Control ---
          case "add_daw_track": {
            pushUndoSnapshot();
            const type = String(args.type || "synth") as DawTrackType;
            const newTrk = createNewDawTrack(type, dawRef.current.tracks.length, args.name ? String(args.name) : undefined);
            if (typeof args.volume === "number") newTrk.volume = args.volume;
            if (typeof args.pan === "number") newTrk.pan = args.pan;
            if (typeof args.stereoWidth === "number") newTrk.stereoWidth = args.stereoWidth;
            if (typeof args.fxBusId === "string") {
              newTrk.fxBusId = args.fxBusId;
              newTrk.sendToFx = args.fxBusId !== "dry";
            }
            if (typeof args.sendToFx === "boolean") newTrk.sendToFx = args.sendToFx;
            if (type === "synth" && args.synthVoice) newTrk.synthVoice = args.synthVoice as SynthVoiceType;
            if (type === "drums" && args.preset) newTrk.drumGrid = getDrumPresetGrid(args.preset);
            setDawTracks((prev) => [...prev, newTrk]);
            setSelectedTrackId(newTrk.id);
            if (type === "sampler") setActiveSamplerTrackId(newTrk.id);
            flashStatus(`MCP: added ${newTrk.name} (${type})`);
            return { trackId: newTrk.id, name: newTrk.name, type };
          }

          case "select_track": {
            const tid = String(args.trackId || "");
            const target = dawRef.current.tracks.find((t) => t.id === tid);
            if (!target) throw new Error(`Track '${tid}' not found.`);
            setSelectedTrackId(target.id);
            if (target.type === "sampler") setActiveSamplerTrackId(target.id);
            flashStatus(`MCP: selected track ${target.name} (${target.type})`);
            return {
              selectedTrackId: target.id,
              name: target.name,
              type: target.type,
              sliceCount: target.type === "sampler"
                ? (Array.isArray(target.slices) ? target.slices : slicesRef.current).length
                : undefined,
            };
          }

          case "update_daw_track": {
            pushUndoSnapshot();
            const tid = String(args.trackId);
            const target = dawRef.current.tracks.find((t) => t.id === tid);
            if (!target) throw new Error(`Track '${tid}' not found.`);
            const patch: Partial<DawTrack> = {};
            if (typeof args.name === "string") patch.name = args.name;
            if (typeof args.volume === "number") patch.volume = args.volume;
            if (typeof args.pan === "number") patch.pan = args.pan;
            if (typeof args.stereoWidth === "number") patch.stereoWidth = args.stereoWidth;
            if (typeof args.fxBusId === "string") patch.fxBusId = args.fxBusId;
            if (typeof args.muted === "boolean") patch.muted = args.muted;
            if (typeof args.solo === "boolean") patch.solo = args.solo;
            if (typeof args.sendToFx === "boolean") patch.sendToFx = args.sendToFx;
            if (Array.isArray(args.mutedBars)) patch.mutedBars = args.mutedBars.map(Number);
            if (args.synthVoice) patch.synthVoice = args.synthVoice as SynthVoiceType;
            if (args.synthPatch && typeof args.synthPatch === "object") {
              patch.synthPatch = { ...(target.synthPatch || {}), ...(args.synthPatch as Partial<SynthPatch>) } as SynthPatch;
            }
            if (args.preset && target.type === "drums") patch.drumGrid = getDrumPresetGrid(args.preset);
            if (typeof args.assetId === "string" && target.type === "sampler") {
              patch.assetId = args.assetId;
              patch.noSample = false;
            }
            if (Array.isArray(args.clips) && target.type === "sampler") {
              patch.clips = args.clips
                .filter((c: any) => c && typeof c.assetId === "string")
                .map((c: any) => makeSampleClip({ ...c, trackId: tid }));
            }
            if (args.clearClips === true && target.type === "sampler") {
              patch.clips = [];
            }
            if (Array.isArray(args.events) && target.type === "sampler") {
              patch.events = args.events.map((ev: any, i: number) => ({
                id: `mcp-ev-${Date.now().toString(36)}-${i}`,
                sliceIndex: Number(ev.sliceIndex ?? 0),
                beatStart: Number(ev.beatStart ?? 0),
                durationBeats: Number(ev.durationBeats ?? 0.5),
                chromaticOffset: Number(ev.chromaticOffset ?? 0),
                velocity: Number(ev.velocity ?? 1),
                gain: typeof ev.gain === "number" ? Math.max(0, Math.min(4, ev.gain)) : undefined,
                fadeInBeats:
                  typeof ev.fadeInBeats === "number"
                    ? Math.max(0, Math.min(64, ev.fadeInBeats))
                    : undefined,
                fadeOutBeats:
                  typeof ev.fadeOutBeats === "number"
                    ? Math.max(0, Math.min(64, ev.fadeOutBeats))
                    : undefined,
              }));
            }
            if (Array.isArray(args.synthSteps) && target.type === "synth") {
              patch.synthSteps = args.synthSteps.map((s: any) => sanitizeSynthStep(s));
            }
            setDawTracks((prev) => prev.map((t) => (t.id === tid ? { ...t, ...patch } : t)));
            flashStatus(`MCP: updated track ${target.name}`);
            return { trackId: tid, updated: true };
          }

          case "remove_daw_track": {
            const tid = String(args.trackId);
            if (!cur.dawTracks.some((t) => t.id === tid)) {
              throw new Error(`Track '${tid}' not found.`);
            }
            if (cur.dawTracks.length <= 1) {
              throw new Error("Cannot remove the last track.");
            }
            pushUndoSnapshot();
            const remaining = cur.dawTracks.filter((t) => t.id !== tid);
            setDawTracks(remaining);
            // Remove references to the deleted track from automation,
            // controllers, and mixer strips so the project stays valid.
            setAutomation((prev) => prev.filter((lane) => lane.trackId !== tid));
            setControllers((prev) => prev.filter((ctrl) => ctrl.targetTrackId !== tid));
            setMix((prev) => {
              const strips = { ...prev.strips };
              delete strips[tid];
              return { ...prev, strips, activeSnapshotId: null };
            });
            setSelectedTrackId((current) =>
              current === tid && remaining[0] ? remaining[0].id : current
            );
            setActiveSamplerTrackId((prev) => {
              if (prev && prev !== tid && remaining.some((t) => t.id === prev)) return prev;
              return remaining.find((t) => t.type === "sampler")?.id || null;
            });
            return { removed: tid, remaining: remaining.map((t) => t.id) };
          }

          case "set_drum_pattern": {
            pushUndoSnapshot();
            const targetId = args.trackId
              ? String(args.trackId)
              : dawRef.current.tracks.find((t) => t.type === "drums")?.id;
            if (!targetId) throw new Error("No drum track found.");
            setDawTracks((prev) =>
              prev.map((t) => {
                if (t.id !== targetId) return t;
                let nextGrid = t.drumGrid ? { ...t.drumGrid } : getDrumPresetGrid("empty");
                if (args.preset) nextGrid = getDrumPresetGrid(args.preset);
                if (args.grid && typeof args.grid === "object") {
                  for (const [lane, steps] of Object.entries(args.grid)) {
                    if (Array.isArray(steps) && lane in nextGrid) {
                      const len = Math.max(16, Math.min(MAX_BARS * 16, steps.length));
                      (nextGrid as any)[lane] = Array.from({ length: len }, (_, i) => Boolean(steps[i]));
                    }
                  }
                }
                // Align all lanes to the longest so multi-bar patterns stay in sync.
                const maxLen = Math.max(
                  16,
                  ...Object.values(nextGrid).map((a) => a?.length || 0)
                );
                for (const lane of Object.keys(nextGrid) as DrumLaneId[]) {
                  const arr = (nextGrid[lane] || []).slice();
                  while (arr.length < maxLen) arr.push(false);
                  nextGrid[lane] = arr;
                }
                return {
                  ...t,
                  drumGrid: nextGrid,
                  mutedDrums: Array.isArray(args.mutedLanes) ? (args.mutedLanes as DrumLaneId[]) : t.mutedDrums,
                  mutedBars: Array.isArray(args.mutedBars) ? args.mutedBars.map(Number) : t.mutedBars,
                  volume: typeof args.volume === "number" ? args.volume : t.volume,
                };
              })
            );
            flashStatus("MCP: updated Drum Sequencer");
            return { updated: true, trackId: targetId };
          }

          case "set_synth_pattern": {
            pushUndoSnapshot();
            const targetId = args.trackId
              ? String(args.trackId)
              : dawRef.current.tracks.find((t) => t.type === "synth")?.id;
            if (!targetId) throw new Error("No synth track found.");
            setDawTracks((prev) =>
              prev.map((t) => {
                if (t.id !== targetId) return t;
                return {
                  ...t,
                  synthVoice: args.voice ? (args.voice as SynthVoiceType) : t.synthVoice,
                  synthPatch: args.synthPatch ? ({ ...(t.synthPatch || {}), ...args.synthPatch } as SynthPatch) : t.synthPatch,
                  synthSteps: Array.isArray(args.steps)
                    ? args.steps.map((s: any) => sanitizeSynthStep(s))
                    : t.synthSteps,
                  muted: typeof args.muted === "boolean" ? args.muted : t.muted,
                  mutedBars: Array.isArray(args.mutedBars) ? args.mutedBars.map(Number) : t.mutedBars,
                  volume: typeof args.volume === "number" ? args.volume : t.volume,
                };
              })
            );
            flashStatus("MCP: updated Synth Track");
            return { updated: true, trackId: targetId };
          }

          case "import_sample_audio": {
            await libraryClient.init();
            const b64 = String(args.dataBase64 || "").replace(/^data:[^,]*,/, "");
            if (!b64) throw new Error("import_sample_audio requires dataBase64 or filePath.");
            const bytes = base64ToBytes(b64);
            if (bytes.byteLength < 44) throw new Error("Audio payload is empty or truncated.");
            const fileName = String(args.fileName || args.name || "imported-sample.wav");
            const mime = /\.mp3$/i.test(fileName)
              ? "audio/mpeg"
              : /\.ogg$/i.test(fileName)
                ? "audio/ogg"
                : /\.flac$/i.test(fileName)
                  ? "audio/flac"
                  : /\.m4a$/i.test(fileName)
                    ? "audio/mp4"
                    : "audio/wav";
            const file = new File([bytes as unknown as BlobPart], fileName, { type: mime });
            const imported = await libraryClient.importAudioFiles([file], {
              packName: String(args.packName || "Online CC0 Samples"),
            });
            const asset = imported.pack.assets[0];
            if (!asset) {
              throw new Error(
                `Import failed: ${imported.skipped.map((s) => `${s.file}: ${s.reason}`).join("; ") || "no asset created"}`
              );
            }
            const buffer = await libraryClient.getAudioBuffer(asset.id);
            projectAssets.registerBuffer(
              {
                assetId: asset.id,
                name: asset.name,
                kind: "library",
                packId: asset.packId,
                type: asset.type === "other" ? "fx" : asset.type,
                license: "user-import",
                author: String(args.author || "Local import"),
                sourceUrl: String(args.source || "Online audio imported into DAWgify"),
              },
              buffer
            );
            refreshAssetList();
            flashStatus(`MCP: imported sample "${asset.name}"`);
            return {
              assetId: asset.id,
              libraryAssetId: asset.id,
              packId: imported.pack.id,
              packName: imported.pack.name,
              name: asset.name,
              type: asset.type,
              durationSec: Number(buffer.duration.toFixed(3)),
              sampleRate: buffer.sampleRate,
              channels: buffer.numberOfChannels,
              persisted: imported.persisted,
              warnings: imported.warnings,
            };
          }

          case "create_test_sample": {
            const ctx = audioEngine.ensureContext();
            const frequency = Math.max(20, Math.min(12000, Number(args.frequency ?? 440)));
            const seconds = Math.max(0.05, Math.min(30, Number(args.seconds ?? 1)));
            const waveform = ["sine", "square", "saw", "noise"].includes(String(args.waveform))
              ? (String(args.waveform) as "sine" | "square" | "saw" | "noise")
              : "sine";
            const buffer = createToneBuffer(ctx, {
              frequency,
              seconds,
              waveform,
              channels: Number(args.channels) === 2 ? 2 : 1,
              gain: typeof args.gain === "number" ? args.gain : 0.6,
            });
            const name =
              typeof args.name === "string" && args.name.trim()
                ? args.name.trim()
                : `${frequency} Hz ${waveform} test sample`;
            const assetId = createGeneratedAsset(buffer, name);
            flashStatus(`MCP: created sample asset "${name}"`);
            return {
              assetId,
              name,
              durationSec: Number(buffer.duration.toFixed(3)),
              sampleRate: buffer.sampleRate,
              frequency,
              waveform,
            };
          }

          case "assign_sample_to_track": {
            const trackId = args.trackId
              ? String(args.trackId)
              : dawRef.current.tracks.find((t) => t.type === "sampler")?.id;
            if (!trackId) throw new Error("No sampler track found. Add one with add_daw_track.");
            const track = dawRef.current.tracks.find((t) => t.id === trackId);
            if (!track) throw new Error(`Unknown track: ${trackId}`);
            if (track.type !== "sampler") {
              throw new Error(`Track ${trackId} is a ${track.type} track; only sampler tracks hold sample assets.`);
            }

            let assetId = typeof args.assetId === "string" ? args.assetId : "";
            const source = String(args.source || "");
            if (!assetId && source === "demo") {
              const ctx = audioEngine.ensureContext();
              const demo = generateDemoSampleBuffer(ctx, Number(args.bpm || cur.projectBpm));
              assetId = createGeneratedAsset(demo, "Demo Fm9 Vocal Soul Loop", "generated");
            } else if (!assetId && source === "tone") {
              const ctx = audioEngine.ensureContext();
              const tone = createToneBuffer(ctx, {
                frequency: Number(args.frequency ?? 440),
                seconds: Number(args.seconds ?? 1),
                waveform: "sine",
              });
              assetId = createGeneratedAsset(tone, `${Number(args.frequency ?? 440)} Hz test sample`);
            }
            if (!assetId) assetId = LEGACY_ASSET_ID;
            const meta = projectAssets.get(assetId);
            if (!meta && !projectAssets.getBuffer(assetId)) {
              throw new Error(
                `Unknown sample asset "${assetId}". Create one with create_test_sample, or load audio first.`
              );
            }
            pushUndoSnapshot();
            setDawTracks((prev) => prev.map((t) => (t.id === trackId ? { ...t, assetId } : t)));
            refreshAssetList();
            flashStatus(`MCP: ${track.name} → ${meta?.name || assetId}`);
            return {
              trackId,
              assetId,
              name: meta?.name || assetId,
              durationSec: meta?.durationSec,
              loaded: projectAssets.hasAudio(assetId),
              message: `Assigned "${meta?.name || assetId}" as the default sample for ${track.name}. Its chop events now play from this asset.`,
            };
          }

          case "add_sample_clip": {
            const trackId = args.trackId
              ? String(args.trackId)
              : dawRef.current.tracks.find((t) => t.type === "sampler")?.id;
            if (!trackId) throw new Error("No sampler track found. Add one with add_daw_track.");
            const track = dawRef.current.tracks.find((t) => t.id === trackId);
            if (!track) throw new Error(`Unknown track: ${trackId}`);
            if (track.type !== "sampler") {
              throw new Error(`Track ${trackId} is a ${track.type} track; sample clips live on sampler tracks.`);
            }
            const assetId =
              typeof args.assetId === "string" && args.assetId
                ? args.assetId
                : track.assetId || LEGACY_ASSET_ID;
            const meta = projectAssets.get(assetId);
            if (!meta && !projectAssets.getBuffer(assetId)) {
              throw new Error(
                `Unknown sample asset "${assetId}". Create one with create_test_sample or assign a loaded asset first.`
              );
            }
            if (!projectAssets.hasAudio(assetId)) {
              throw new Error(
                `Asset "${assetId}" has no decoded audio in this session. Re-import it or load the project that contains it.`
              );
            }
            const beatStart = Math.max(0, Number(args.beatStart ?? 0));
            const durationBeats =
              typeof args.durationBeats === "number" && args.durationBeats > 0
                ? Number(args.durationBeats)
                : undefined;
            const patch: Partial<SampleClip> = {};
            if (typeof args.offsetSec === "number") patch.offsetSec = Number(args.offsetSec);
            if (typeof args.gain === "number") patch.gain = Number(args.gain);
            if (typeof args.fadeInSec === "number") patch.fadeInSec = Number(args.fadeInSec);
            if (typeof args.fadeOutSec === "number") patch.fadeOutSec = Number(args.fadeOutSec);
            if (typeof args.pitchSemitones === "number") patch.pitchSemitones = Number(args.pitchSemitones);
            if (typeof args.reverse === "boolean") patch.reverse = args.reverse;
            if (typeof args.loop === "boolean") patch.loop = args.loop;
            if (typeof args.name === "string" && args.name) patch.name = args.name;
            if (durationBeats !== undefined) {
              patch.endBeat = snapBeat(beatStart, 0.25) + durationBeats;
            }
            pushUndoSnapshot();
            const clip = createSampleClipOnTrack(trackId, assetId, beatStart, patch);
            if (!clip) throw new Error("Could not create sample clip (invalid track or asset).");
            refreshAssetList();
            flashStatus(`MCP: added sample clip to ${track.name}`);
            return {
              trackId,
              clip,
              assetId,
              assetName: meta?.name || assetId,
              trackAssetId: track.assetId || LEGACY_ASSET_ID,
              message: `Added "${meta?.name || assetId}" clip at beat ${clip.startBeat} (${(
                clip.endBeat - clip.startBeat
              ).toFixed(2)} beats).`,
            };
          }

          case "list_track_samples": {
            const filterId = typeof args.trackId === "string" ? args.trackId : null;
            const tracks = dawRef.current.tracks
              .filter((t) => t.type === "sampler" && (!filterId || t.id === filterId))
              .map((t) => {
                const defaultId = t.assetId || LEGACY_ASSET_ID;
                const defaultAsset = projectAssets.get(defaultId);
                return {
                  trackId: t.id,
                  trackName: t.name,
                  defaultAssetId: defaultId,
                  defaultAssetName: defaultAsset?.name || defaultId,
                  defaultAssetLoaded: projectAssets.hasAudio(defaultId),
                  chopEventCount: (t.events || []).length,
                  clips: (t.clips || []).map((c) => ({
                    ...c,
                    assetName: projectAssets.get(c.assetId)?.name || c.assetId,
                    loaded: projectAssets.hasAudio(c.assetId),
                  })),
                };
              });
            return {
              tracks,
              assets: projectAssets.list().map((a) => ({
                assetId: a.assetId,
                name: a.name,
                kind: a.kind,
                durationSec: a.durationSec,
                sampleRate: a.sampleRate,
                channels: a.channels,
                loaded: a.loaded,
                packId: a.packId,
                license: a.license,
              })),
              cache: {
                cachedBuffers: projectAssets.cachedBufferCount(),
                memoryBytes: projectAssets.memoryBytes(),
              },
            };
          }

          case "get_sampler_mapping": {
            const trackId = args.trackId
              ? String(args.trackId)
              : dawRef.current.tracks.find((t) => t.type === "sampler")?.id;
            const track = dawRef.current.tracks.find((t) => t.id === trackId);
            if (!track) throw new Error(`Unknown sampler track: ${trackId || "(none)"}`);
            if (track.type !== "sampler") throw new Error(`Track ${track.id} is not a sampler track.`);
            return {
              trackId: track.id,
              trackName: track.name,
              slices: (track.slices || slicesRef.current).length,
              mapping: track.samplerMapping || null,
            };
          }

          case "set_sampler_mapping": {
            const trackId = args.trackId
              ? String(args.trackId)
              : dawRef.current.tracks.find((t) => t.type === "sampler")?.id;
            const track = dawRef.current.tracks.find((t) => t.id === trackId);
            if (!track) throw new Error(`Unknown sampler track: ${trackId || "(none)"}`);
            if (track.type !== "sampler") throw new Error(`Track ${track.id} is not a sampler track.`);
            const trackSlices = Array.isArray(track.slices) ? track.slices : slicesRef.current;
            let base =
              args.buildFromSlices === true
                ? createMappingFromSlices(trackSlices)
                : track.samplerMapping
                  ? sanitizeSamplerMapping(track.samplerMapping) || createEmptyMapping()
                  : createEmptyMapping();
            if (args.mapping && typeof args.mapping === "object") {
              const parsed = sanitizeSamplerMapping(args.mapping);
              if (!parsed) throw new Error("mapping has no usable zones or pads.");
              base = parsed;
            } else if (typeof args.json === "string" && args.json.trim()) {
              base = importMapping(args.json, { sampleRate: activeBufferRef.current?.sampleRate });
            }
            if (typeof args.enabled === "boolean") base = { ...base, enabled: args.enabled };
            pushUndoSnapshot();
            setDawTracks((prev) =>
              prev.map((t) => (t.id === track.id ? { ...t, samplerMapping: base } : t))
            );
            flashStatus(
              `MCP: ${track.name} mapping — ${base.zones.length} zones · ${base.pads.length} pads`
            );
            return {
              trackId: track.id,
              enabled: base.enabled,
              zones: base.zones.length,
              pads: base.pads.length,
              chordSets: base.chordSets.length,
              mapping: base,
            };
          }

          case "trigger_pad": {
            const trackId = args.trackId
              ? String(args.trackId)
              : activeSamplerTrackRef.current?.id ||
                dawRef.current.tracks.find((t) => t.type === "sampler")?.id;
            const track = dawRef.current.tracks.find((t) => t.id === trackId);
            if (!track) throw new Error(`Unknown sampler track: ${trackId || "(none)"}`);
            if (track.type !== "sampler") throw new Error(`Track ${track.id} is not a sampler track.`);
            const mapping = track.samplerMapping || createEmptyMapping();
            const trackSlices = Array.isArray(track.slices) ? track.slices : slicesRef.current;
            const result = triggerPadPerformance(
              {
                trackId: track.id,
                mapping,
                slices: trackSlices,
                defaultBuffer: projectAssets.getBuffer(track.assetId || LEGACY_ASSET_ID),
                resolveBuffer: (id) => projectAssets.getBuffer(id),
                playbackSpeed,
              },
              Number(args.padIndex),
              {
                velocity:
                  typeof args.velocity === "number" ? Number(args.velocity) : undefined,
                chordSetId:
                  typeof args.chordSetId === "string" ? args.chordSetId : undefined,
              }
            );
            padVoicesRef.current.set(Number(args.padIndex), result);
            return {
              trackId: track.id,
              padIndex: result.padIndex,
              padIndices: result.padIndices,
              keys: result.keys,
              voices: result.voiceKeys.length,
              zones: result.ticks.map((t) => ({
                zoneId: t.zone.id,
                name: t.zone.name,
                key: t.key,
                velocity: t.play.velocity,
                loop: t.play.loopEnabled,
                chokeGroup: t.play.chokeGroup,
              })),
            };
          }

          case "import_sampler_mapping": {
            const trackId = args.trackId
              ? String(args.trackId)
              : dawRef.current.tracks.find((t) => t.type === "sampler")?.id;
            const track = dawRef.current.tracks.find((t) => t.id === trackId);
            if (!track) throw new Error(`Unknown sampler track: ${trackId || "(none)"}`);
            if (track.type !== "sampler") throw new Error(`Track ${track.id} is not a sampler track.`);
            const mapping = importMapping(String(args.text || ""), {
              sampleRate:
                typeof args.sampleRate === "number" ? Number(args.sampleRate) : undefined,
            });
            pushUndoSnapshot();
            setDawTracks((prev) =>
              prev.map((t) => (t.id === track.id ? { ...t, samplerMapping: mapping } : t))
            );
            flashStatus(`MCP: imported ${mapping.zones.length} mapping zones into ${track.name}`);
            return {
              trackId: track.id,
              zones: mapping.zones.length,
              pads: mapping.pads.length,
              mapping,
            };
          }

          case "export_sampler_mapping": {
            const trackId = args.trackId
              ? String(args.trackId)
              : dawRef.current.tracks.find((t) => t.type === "sampler")?.id;
            const track = dawRef.current.tracks.find((t) => t.id === trackId);
            if (!track) throw new Error(`Unknown sampler track: ${trackId || "(none)"}`);
            if (track.type !== "sampler") throw new Error(`Track ${track.id} is not a sampler track.`);
            const mapping = track.samplerMapping;
            if (!mapping) throw new Error(`Track ${track.name} has no sampler mapping to export.`);
            const format = args.format === "sfz" ? "sfz" : "json";
            const sampleRate =
              typeof args.sampleRate === "number" ? Number(args.sampleRate) : undefined;
            const text =
              format === "sfz"
                ? exportMappingSfz(mapping, { sampleRate })
                : exportMappingJson(mapping);
            return {
              trackId: track.id,
              format,
              bytes: text.length,
              text,
            };
          }

          case "verify_multisample_engine": {
            const opts = {
              frequencyA: typeof args.frequencyA === "number" ? args.frequencyA : undefined,
              frequencyB: typeof args.frequencyB === "number" ? args.frequencyB : undefined,
              bpm: typeof args.bpm === "number" ? args.bpm : undefined,
            };
            const offline = await runMultiSampleSelfTest(opts);
            // Live capture is opt-in: it plays the two tones for ~5 seconds
            // through the speakers before reporting.
            const live =
              args.live === true
                ? await runMultiSampleLiveTest(opts)
                : null;
            refreshAssetList();
            const ok = offline.ok && (!live || live.ok);
            flashStatus(`${ok ? "✓" : "⚠"} ${offline.message}${live ? ` · ${live.message}` : ""}`);
            return {
              ...offline,
              ok,
              live,
              message: live ? `${offline.message} · ${live.message}` : offline.message,
            };
          }

          case "set_arrangement": {
            pushUndoSnapshot();
            if (typeof args.bars === "number") setDawBars(Math.max(1, Math.min(MAX_BARS, args.bars)));
            if (args.quantize) setQuantize(args.quantize as QuantizeGrid);
            if (typeof args.swing === "number") setSwing(Math.max(0, Math.min(0.65, args.swing)));
            if (args.loopRegion && typeof args.loopRegion === "object") {
              const totalBeats =
                clampBars(args.bars ?? dawRef.current.bars, dawRef.current.bars) *
                beatsPerBar(
                  args.timeSignature && typeof args.timeSignature === "object"
                    ? normalizeTimeSignature(args.timeSignature)
                    : dawRef.current.timeSignature
                );
              const rawStart = Number(args.loopRegion.startBeat ?? 0);
              const rawEnd = Number(args.loopRegion.endBeat ?? Math.min(16, totalBeats));
              const startBeat = Number.isFinite(rawStart)
                ? Math.max(0, Math.min(totalBeats - 0.5, rawStart))
                : 0;
              const endBeat = Number.isFinite(rawEnd)
                ? Math.max(startBeat + 0.5, Math.min(totalBeats, rawEnd))
                : Math.min(totalBeats, startBeat + 16);
              setLoopRegion({
                enabled: Boolean(args.loopRegion.enabled) && endBeat > startBeat,
                startBeat,
                endBeat,
              });
            }
            if (typeof args.seekBeat === "number") {
              handleSeekBeat(args.seekBeat);
            }
            if (typeof args.bpm === "number") {
              const bpm = clampProjectBpm(args.bpm, cur.projectBpm);
              setProjectBpm(bpm);
              audioEngine.setBpm(bpm, cur.fxGraph);
            }
            if (Array.isArray(args.events)) {
              const targetId = args.trackId
                ? String(args.trackId)
                : activeSamplerTrackRef.current?.id ||
                  dawRef.current.tracks.find((t) => t.type === "sampler")?.id;
              if (targetId) {
                const nextEvents = args.events.map((ev: any, i: number) => ({
                  id: `mcp-ev-${Date.now().toString(36)}-${i}`,
                  sliceIndex: Number(ev.sliceIndex ?? 0),
                  beatStart: Number(ev.beatStart ?? 0),
                  durationBeats: Number(ev.durationBeats ?? 0.5),
                  chromaticOffset: Number(ev.chromaticOffset ?? 0),
                  velocity: Number(ev.velocity ?? 1),
                  gain: typeof ev.gain === "number" ? Math.max(0, Math.min(4, ev.gain)) : undefined,
                  fadeInBeats:
                    typeof ev.fadeInBeats === "number"
                      ? Math.max(0, Math.min(64, ev.fadeInBeats))
                      : undefined,
                  fadeOutBeats:
                    typeof ev.fadeOutBeats === "number"
                      ? Math.max(0, Math.min(64, ev.fadeOutBeats))
                      : undefined,
                }));
                setDawTracks((prev) =>
                  prev.map((t) => (t.id === targetId ? { ...t, events: nextEvents } : t))
                );
              }
            }
            if (typeof args.play === "boolean") {
              const t = dawTransportRef.current;
              if (args.play && t && !t.isRunning()) {
                t.start();
                setIsDawPlaying(true);
              } else if (!args.play && t && t.isRunning()) {
                t.stop();
                lastDawUiRef.current = 0;
                playheadStore.set(t.getCurrentBeat(), stepInBar(t.getCurrentBeat(), dawRef.current.timeSignature));
                setIsDawPlaying(false);
                setIsRecordingPattern(false);
              }
            }
            flashStatus("MCP: updated DAW arrangement");
            return { updated: true, trackCount: dawRef.current.tracks.length };
          }

          case "list_patterns": {
            const filter = typeof args.trackId === "string" ? args.trackId : null;
            return {
              tracks: dawRef.current.tracks
                .filter((track) => !filter || track.id === filter)
                .map((track) => ({
                  trackId: track.id,
                  trackName: track.name,
                  type: track.type,
                  activePatternId: track.activePatternId || null,
                  usesPatternArrangement:
                    Boolean(track.patternClips && track.patternClips.length > 0),
                  patterns: (track.patterns || []).map((pattern) => ({
                    id: pattern.id,
                    name: pattern.name,
                    lengthBeats: pattern.lengthBeats,
                    events: pattern.content.events?.length || 0,
                    drumHits: pattern.content.drumGrid
                      ? Object.values(pattern.content.drumGrid).reduce(
                          (sum, lane) => sum + (lane || []).filter(Boolean).length,
                          0
                        )
                      : 0,
                    synthNotes: pattern.content.synthSteps?.length || 0,
                    automationLanes: pattern.automation.length,
                  })),
                  clips: track.patternClips || [],
                })),
            };
          }

          case "create_pattern": {
            const trackId =
              (typeof args.trackId === "string" && args.trackId) ||
              dawRef.current.tracks.find((t) => t.id === dawRef.current.selectedTrackId)?.id ||
              dawRef.current.tracks.find((t) => t.type === "sampler")?.id ||
              dawRef.current.tracks[0]?.id;
            const track = dawRef.current.tracks.find((entry) => entry.id === trackId);
            if (!track) throw new Error("No track available for a pattern.");
            pushUndoSnapshot();
            const pattern = createPattern(track, {
              name: typeof args.name === "string" ? args.name : undefined,
              fromTrack: args.fromTrack !== false,
              lengthBeats:
                typeof args.lengthBeats === "number" ? args.lengthBeats : undefined,
              totalBeats: patternTotalBeats(),
              beatsPerBar: beatsPerBar(dawRef.current.timeSignature),
              stepsPerBar: beatsPerBar(dawRef.current.timeSignature) * 4,
            });
            const shouldAddClip = Boolean(args.addClip);
            const totalBeats = patternTotalBeats();
            setDawTracks((prev) =>
              prev.map((entry) =>
                entry.id === track.id
                  ? {
                      ...entry,
                      patterns: [...(entry.patterns || []), pattern],
                      activePatternId: pattern.id,
                      ...(shouldAddClip
                        ? {
                            patternClips: normalizePatternClips(
                              [
                                ...(entry.patternClips || []),
                                makePatternClip(
                                  entry.id,
                                  pattern.id,
                                  0,
                                  Math.min(totalBeats, patternLengthBeats(pattern)),
                                  { loop: true, name: pattern.name, color: pattern.color }
                                ),
                              ],
                              totalBeats
                            ),
                          }
                        : {}),
                    }
                  : entry
              )
            );
            setSelectedPatternByTrack((prev) => ({ ...prev, [track.id]: pattern.id }));
            flashStatus(`MCP: created pattern "${pattern.name}" on ${track.name}`);
            return { pattern, trackId: track.id };
          }

          case "duplicate_pattern": {
            const patternId = String(args.patternId);
            const track =
              dawRef.current.tracks.find((entry) => entry.id === args.trackId) ||
              dawRef.current.tracks.find((entry) =>
                (entry.patterns || []).some((pattern) => pattern.id === patternId)
              );
            const source = track
              ? (track.patterns || []).find((pattern) => pattern.id === patternId)
              : null;
            if (!track || !source) throw new Error(`Unknown pattern: ${patternId}`);
            pushUndoSnapshot();
            const copy = duplicatePattern(
              source,
              track.patterns || [],
              typeof args.name === "string" ? args.name : undefined
            );
            setDawTracks((prev) =>
              prev.map((entry) =>
                entry.id === track.id
                  ? {
                      ...entry,
                      patterns: [...(entry.patterns || []), copy],
                      activePatternId: copy.id,
                    }
                  : entry
              )
            );
            setSelectedPatternByTrack((prev) => ({ ...prev, [track.id]: copy.id }));
            flashStatus(`MCP: duplicated pattern "${source.name}"`);
            return { pattern: copy, trackId: track.id };
          }

          case "rename_pattern": {
            const patternId = String(args.patternId);
            const track =
              dawRef.current.tracks.find((entry) => entry.id === args.trackId) ||
              dawRef.current.tracks.find((entry) =>
                (entry.patterns || []).some((pattern) => pattern.id === patternId)
              );
            if (!track) throw new Error(`Unknown pattern: ${patternId}`);
            pushUndoSnapshot();
            setDawTracks((prev) =>
              prev.map((entry) =>
                entry.id === track.id
                  ? {
                      ...entry,
                      patterns: (entry.patterns || []).map((pattern) =>
                        pattern.id === patternId
                          ? renamePattern(pattern, String(args.name))
                          : pattern
                      ),
                    }
                  : entry
              )
            );
            return { patternId, name: String(args.name), trackId: track.id };
          }

          case "delete_pattern": {
            const patternId = String(args.patternId);
            const track =
              dawRef.current.tracks.find((entry) => entry.id === args.trackId) ||
              dawRef.current.tracks.find((entry) =>
                (entry.patterns || []).some((pattern) => pattern.id === patternId)
              );
            if (!track) throw new Error(`Unknown pattern: ${patternId}`);
            pushUndoSnapshot();
            const result = removePattern(
              track.patterns || [],
              track.patternClips || [],
              patternId
            );
            setDawTracks((prev) =>
              prev.map((entry) =>
                entry.id === track.id
                  ? {
                      ...entry,
                      patterns: result.patterns,
                      patternClips: result.patternClips,
                      activePatternId:
                        entry.activePatternId === patternId
                          ? result.patterns[0]?.id
                          : entry.activePatternId,
                    }
                  : entry
              )
            );
            setLauncherScenes((prev) =>
              prev.map((scene) => {
                const slots = { ...scene.slots };
                for (const [trackKey, slot] of Object.entries(slots)) {
                  if (slot?.patternId === patternId) {
                    slots[trackKey] = { ...slot, patternId: null };
                  }
                }
                return { ...scene, slots };
              })
            );
            setSelectedPatternByTrack((prev) => {
              if (prev[track.id] !== patternId) return prev;
              const next = { ...prev };
              if (result.patterns[0]) next[track.id] = result.patterns[0].id;
              else delete next[track.id];
              return next;
            });
            return { patternId, removedClips: result.removedClipIds, trackId: track.id };
          }

          case "set_pattern_content": {
            const patternId = String(args.patternId);
            const track =
              dawRef.current.tracks.find((entry) => entry.id === args.trackId) ||
              dawRef.current.tracks.find((entry) =>
                (entry.patterns || []).some((pattern) => pattern.id === patternId)
              );
            if (!track) throw new Error(`Unknown pattern: ${patternId}`);
            const existing = (track.patterns || []).find((pattern) => pattern.id === patternId);
            if (!existing) throw new Error(`Unknown pattern: ${patternId}`);
            const content = { ...existing.content };
            if (Array.isArray(args.events)) content.events = args.events;
            if (args.drumGrid && typeof args.drumGrid === "object") {
              content.drumGrid = args.drumGrid;
            }
            if (Array.isArray(args.synthSteps)) content.synthSteps = args.synthSteps;
            const sanitized = sanitizeTrackPatterns(
              [{ ...existing, content, lengthBeats: args.lengthBeats ?? existing.lengthBeats }],
              track.id,
              {
                beatsPerBar: beatsPerBar(dawRef.current.timeSignature),
                stepsPerBar: beatsPerBar(dawRef.current.timeSignature) * 4,
              }
            )[0];
            if (!sanitized) throw new Error("Pattern content could not be sanitized.");
            pushUndoSnapshot();
            setDawTracks((prev) =>
              prev.map((entry) =>
                entry.id === track.id
                  ? {
                      ...entry,
                      patterns: (entry.patterns || []).map((pattern) =>
                        pattern.id === patternId ? sanitized : pattern
                      ),
                    }
                  : entry
              )
            );
            return { pattern: sanitized, trackId: track.id };
          }

          case "add_pattern_clip": {
            const patternId = String(args.patternId);
            const track =
              dawRef.current.tracks.find((entry) => entry.id === args.trackId) ||
              dawRef.current.tracks.find((entry) =>
                (entry.patterns || []).some((pattern) => pattern.id === patternId)
              );
            const pattern = track
              ? (track.patterns || []).find((entry) => entry.id === patternId)
              : null;
            if (!track || !pattern) throw new Error(`Unknown pattern: ${patternId}`);
            const totalBeats = patternTotalBeats();
            const startBeat = Math.max(0, Number(args.startBeat) || 0);
            const endBeat =
              typeof args.endBeat === "number"
                ? Number(args.endBeat)
                : Math.min(totalBeats, startBeat + patternLengthBeats(pattern));
            const clip = makePatternClip(track.id, pattern.id, startBeat, endBeat, {
              loop: args.loop !== false,
              gain: typeof args.gain === "number" ? args.gain : 1,
              velocityScale: typeof args.velocityScale === "number" ? args.velocityScale : 1,
              transposeSemitones:
                typeof args.transposeSemitones === "number" ? args.transposeSemitones : 0,
              name: pattern.name,
              color: pattern.color,
            });
            pushUndoSnapshot();
            setDawTracks((prev) =>
              prev.map((entry) =>
                entry.id === track.id
                  ? {
                      ...entry,
                      patternClips: normalizePatternClips(
                        [...(entry.patternClips || []), clip],
                        totalBeats
                      ),
                    }
                  : entry
              )
            );
            return { clip, trackId: track.id };
          }

          case "update_pattern_clip": {
            const clipId = String(args.clipId);
            const track =
              dawRef.current.tracks.find((entry) => entry.id === args.trackId) ||
              dawRef.current.tracks.find((entry) =>
                (entry.patternClips || []).some((clip) => clip.id === clipId)
              );
            const clip = track
              ? (track.patternClips || []).find((entry) => entry.id === clipId)
              : null;
            if (!track || !clip) throw new Error(`Unknown pattern clip: ${clipId}`);
            const patch: Partial<PatternClip> & { automation?: AutomationLane[] } = {};
            for (const key of [
              "startBeat",
              "endBeat",
              "gain",
              "velocityScale",
              "transposeSemitones",
            ] as const) {
              if (typeof args[key] === "number") patch[key] = Number(args[key]);
            }
            if (typeof args.loop === "boolean") patch.loop = args.loop;
            if (typeof args.muted === "boolean") patch.muted = args.muted;
            if (Array.isArray(args.automationPoints)) {
              let lanes = clip.automation ? clip.automation.map((l) => ({ ...l, points: [...l.points] })) : [];
              const byParam = new Map<string, Array<{ beat: number; value: number; curve?: any }>>();
              for (const point of args.automationPoints) {
                if (!point || typeof point !== "object") continue;
                const param = String(point.param || "volume");
                if (!["volume", "pan", "filterCutoff", "send"].includes(param)) continue;
                const list = byParam.get(param) || [];
                list.push({
                  beat: Math.max(0, Number(point.beat) || 0),
                  value: Number(point.value) || 0,
                  curve: point.curve,
                });
                byParam.set(param, list);
              }
              for (const [param, points] of byParam) {
                lanes = setAutomationLane(
                  lanes,
                  track.id,
                  param as any,
                  points.map((point) =>
                    makeAutomationPoint(point.beat, point.value, param as any, point.curve)
                  )
                );
              }
              patch.automation = lanes;
            }
            pushUndoSnapshot();
            setDawTracks((prev) =>
              prev.map((entry) =>
                entry.id === track.id
                  ? {
                      ...entry,
                      patternClips: normalizePatternClips(
                        (entry.patternClips || []).map((entryClip) =>
                          entryClip.id === clipId
                            ? updatePatternClip(
                                args.clearAutomation === true
                                  ? (() => {
                                      const { automation: _a, ...rest } = entryClip;
                                      return rest as PatternClip;
                                    })()
                                  : entryClip,
                                patch
                              )
                            : entryClip
                        ),
                        patternTotalBeats()
                      ),
                    }
                  : entry
              )
            );
            return { clipId, trackId: track.id, patch };
          }

          case "remove_pattern_clip": {
            const clipId = String(args.clipId);
            const track =
              dawRef.current.tracks.find((entry) => entry.id === args.trackId) ||
              dawRef.current.tracks.find((entry) =>
                (entry.patternClips || []).some((clip) => clip.id === clipId)
              );
            if (!track) throw new Error(`Unknown pattern clip: ${clipId}`);
            pushUndoSnapshot();
            setDawTracks((prev) =>
              prev.map((entry) =>
                entry.id === track.id
                  ? {
                      ...entry,
                      patternClips: (entry.patternClips || []).filter(
                        (clip) => clip.id !== clipId
                      ),
                    }
                  : entry
              )
            );
            return { clipId, trackId: track.id, removed: true };
          }

          case "set_pattern_automation": {
            const patternId = String(args.patternId);
            const track =
              dawRef.current.tracks.find((entry) => entry.id === args.trackId) ||
              dawRef.current.tracks.find((entry) =>
                (entry.patterns || []).some((pattern) => pattern.id === patternId)
              );
            const pattern = track
              ? (track.patterns || []).find((entry) => entry.id === patternId)
              : null;
            if (!track || !pattern) throw new Error(`Unknown pattern: ${patternId}`);
            let lanes = Array.isArray(args.lanes)
              ? sanitizeAutomationLanes(args.lanes, track.id)
              : pattern.automation;
            if (Array.isArray(args.points) && typeof args.param === "string") {
              const param = String(args.param);
              if (!["volume", "pan", "filterCutoff", "send"].includes(param)) {
                throw new Error(`Unknown automation param: ${param}`);
              }
              const points = args.points
                .filter((point: any) => point && typeof point === "object")
                .map((point: any) =>
                  makeAutomationPoint(
                    Number(point.beat) || 0,
                    Number(point.value) || 0,
                    param as any,
                    point.curve
                  )
                );
              lanes = setAutomationLane(lanes, track.id, param as any, points);
            }
            pushUndoSnapshot();
            setDawTracks((prev) =>
              prev.map((entry) =>
                entry.id === track.id
                  ? {
                      ...entry,
                      patterns: (entry.patterns || []).map((entryPattern) =>
                        entryPattern.id === patternId
                          ? { ...entryPattern, automation: lanes, updatedAt: Date.now() }
                          : entryPattern
                      ),
                    }
                  : entry
              )
            );
            return { patternId, trackId: track.id, automationLanes: lanes.length };
          }

          case "list_scenes": {
            return {
              scenes: launcherScenes,
              quantizeBeats: launcherQuantize,
              performanceMode: launcherPerformanceMode,
              active: launcherSnapshot.active,
              pending: launcherSnapshot.pending,
            };
          }

          case "create_scene": {
            pushUndoSnapshot();
            const scene = createScene(
              typeof args.name === "string" ? args.name : `Scene ${launcherScenes.length + 1}`,
              dawRef.current.tracks,
              launcherScenes.length
            );
            if (args.slots && typeof args.slots === "object") {
              for (const [trackId, patternId] of Object.entries(args.slots as Record<string, unknown>)) {
                if (!(trackId in scene.slots)) continue;
                scene.slots[trackId] = {
                  patternId: typeof patternId === "string" ? patternId : null,
                };
              }
            }
            const sanitized = sanitizeScenes(
              [scene],
              dawRef.current.tracks,
              new Map(
                dawRef.current.tracks.map((track) => [
                  track.id,
                  new Set((track.patterns || []).map((pattern) => pattern.id)),
                ])
              )
            )[0];
            setLauncherScenes((prev) => [...prev, sanitized || scene]);
            return { scene: sanitized || scene };
          }

          case "update_scene": {
            const sceneId = String(args.sceneId);
            if (!launcherScenes.some((scene) => scene.id === sceneId)) {
              throw new Error(`Unknown scene: ${sceneId}`);
            }
            pushUndoSnapshot();
            setLauncherScenes((prev) =>
              prev.map((scene) => {
                if (scene.id !== sceneId) return scene;
                const slots = { ...scene.slots };
                if (args.slots && typeof args.slots === "object") {
                  for (const [trackId, patternId] of Object.entries(
                    args.slots as Record<string, unknown>
                  )) {
                    if (!(trackId in slots)) continue;
                    slots[trackId] = {
                      ...(slots[trackId] || { patternId: null }),
                      patternId: typeof patternId === "string" ? patternId : null,
                    };
                  }
                }
                if (args.follow && typeof args.follow === "object") {
                  const action = String((args.follow as any).action || "none");
                  const afterBars = Math.max(1, Math.min(64, Number((args.follow as any).afterBars) || 4));
                  for (const trackId of Object.keys(args.slots || {})) {
                    if (!(trackId in slots)) continue;
                    if (action === "none") {
                      const next = { ...slots[trackId] };
                      delete next.follow;
                      slots[trackId] = next;
                    } else {
                      slots[trackId] = {
                        ...slots[trackId],
                        follow: { action: action as any, afterBars },
                      };
                    }
                  }
                }
                return {
                  ...scene,
                  ...(typeof args.name === "string" && args.name.trim()
                    ? { name: args.name.trim() }
                    : {}),
                  slots,
                };
              })
            );
            return { sceneId, updated: true };
          }

          case "delete_scene": {
            const sceneId = String(args.sceneId);
            if (!launcherScenes.some((scene) => scene.id === sceneId)) {
              throw new Error(`Unknown scene: ${sceneId}`);
            }
            if (launcherSnapshot.active.some((slot) => slot.sceneId === sceneId)) {
              dawTransportRef.current?.stopAllClips();
            }
            pushUndoSnapshot();
            setLauncherScenes((prev) => prev.filter((scene) => scene.id !== sceneId));
            return { sceneId, deleted: true };
          }

          case "launch_scene": {
            const sceneId = String(args.sceneId);
            dawTransportRef.current?.launchScene(sceneId);
            setIsDawPlaying(true);
            flashStatus("MCP: launched scene");
            return { sceneId, launched: true };
          }

          case "launch_scene_slot": {
            const sceneId = String(args.sceneId);
            const trackId = String(args.trackId);
            dawTransportRef.current?.launchSlot(trackId, sceneId);
            setIsDawPlaying(true);
            return { sceneId, trackId, launched: true };
          }

          case "stop_clip": {
            const trackId = String(args.trackId);
            dawTransportRef.current?.stopTrack(trackId);
            return { trackId, stopping: true };
          }

          case "stop_all_clips": {
            dawTransportRef.current?.stopAllClips();
            return { stopping: true };
          }

          case "set_launcher_quantize": {
            const beats = clampLauncherQuantum(Number(args.beats), launcherQuantize);
            setLauncherQuantize(beats);
            return { quantizeBeats: beats };
          }

          case "set_follow_action": {
            const sceneId = String(args.sceneId);
            const trackId = String(args.trackId);
            const action = String(args.action);
            if (!["none", "next", "previous", "random", "stop"].includes(action)) {
              throw new Error(`Unknown follow action: ${action}`);
            }
            const afterBars = Math.max(1, Math.min(64, Number(args.afterBars) || 4));
            setLauncherScenes((prev) =>
              prev.map((scene) => {
                if (scene.id !== sceneId) return scene;
                const current = scene.slots[trackId] || { patternId: null };
                const next = { ...current };
                if (action === "none") delete next.follow;
                else next.follow = { action: action as any, afterBars };
                return { ...scene, slots: { ...scene.slots, [trackId]: next } };
              })
            );
            return { sceneId, trackId, action, afterBars };
          }

          case "set_performance_mode": {
            const enabled = Boolean(args.enabled);
            setLauncherPerformanceMode(enabled);
            dawTransportRef.current?.setPerformanceMode(enabled);
            flashStatus(
              enabled ? "MCP: performance mode on" : "MCP: performance mode off"
            );
            return { performanceMode: enabled };
          }

          case "capture_scene": {
            pushUndoSnapshot();
            const active = launcherSnapshot.active.map((slot) => ({
              trackId: slot.trackId,
              patternId: slot.patternId,
            }));
            const scene = captureSceneAtBeat(
              dawRef.current.tracks,
              launcherScenes,
              readPlayheadBeat(),
              typeof args.name === "string" ? args.name : undefined,
              active
            );
            setLauncherScenes((prev) => [...prev, scene]);
            return { scene, captured: true };
          }

          case "get_launcher_state": {
            return {
              scenes: launcherScenes,
              quantizeBeats: launcherQuantize,
              performanceMode: launcherPerformanceMode,
              active: launcherSnapshot.active,
              pending: launcherSnapshot.pending,
            };
          }

          case "toggle_live_fx": {
            const enable = Boolean(args.enabled);
            if (typeof args.gain === "number") {
              setLiveFxGain(args.gain);
              audioEngine.setLiveFxGain(args.gain);
            }
            if (enable && !audioEngine.isLiveFxActive()) {
              audioEngine.compileGraph(cur.fxGraph, cur.projectBpm);
              const ok = await audioEngine.startLiveFxFromBridge(BRIDGE_URL, () => setIsLiveFx(false));
              setIsLiveFx(ok);
              if (!ok) throw new Error("Failed to start isolated Live FX stream on local Hub.");
            } else if (!enable && audioEngine.isLiveFxActive()) {
              audioEngine.stopLiveFx();
              setIsLiveFx(false);
            }
            return { liveFxActive: audioEngine.isLiveFxActive() };
          }

          case "isolate_stems": {
            const mode = (args.mode === "instrumental" ? "instrumental" : "vocals") as "vocals" | "instrumental";
            const isolated = await handleIsolateStemRef.current(mode);
            if (!isolated) throw new Error("No audio loaded to isolate stems from (or isolation failed).");
            return {
              mode: isolated.mode,
              durationSec: Number(isolated.durationSec.toFixed(2)),
              assetId: isolated.assetId,
              trackId: isolated.trackId,
            };
          }

          case "load_drum_kit": {
            pushUndoSnapshot();
            const kitName = String(args.kitName || "trap-808");
            const ctx = audioEngine.ensureContext();
            const count = await loadDrumKitFromHub(ctx, BRIDGE_URL, kitName);
            setDrumKit(kitName);
            setDrumKitLanes({});
            flashStatus(kitName === "synth" ? "MCP: switched to synth drums" : `MCP: loaded ${kitName} WAV kit (${count} samples)`);
            return { kitName, loadedSamples: count };
          }

          case "set_playback_speed": {
            const spd = Math.max(0.5, Math.min(1.5, Number(args.speed || 1.0)));
            setPlaybackSpeed(spd);
            audioEngine.setPlaybackSpeed(spd);
            flashStatus(`MCP: set sample speed to ${spd.toFixed(2)}x`);
            return { playbackSpeed: spd };
          }

          case "import_midi": {
            let bytes: Uint8Array;
            if (typeof args.dataBase64 === "string" && args.dataBase64.length > 0) {
              bytes = base64ToBytes(args.dataBase64);
            } else if (Array.isArray(args.data)) {
              bytes = Uint8Array.from(args.data.map((n: any) => Number(n) & 0xff));
            } else {
              throw new Error(
                "import_midi requires dataBase64 (Standard MIDI File bytes) or a data byte array."
              );
            }
            const result = importMidiBytes({
              bytes,
              mode: args.mode === "merge" ? "merge" : "replace",
              trackId: args.trackId ? String(args.trackId) : undefined,
              useFileTempo: args.useFileTempo !== false,
              maxBars: typeof args.maxBars === "number" ? args.maxBars : MAX_BARS,
            });
            return result;
          }

          case "export_midi": {
            const result = await handleExportMidi(args.download !== false);
            return {
              filename: result.filename,
              savedPath: result.savedPath,
              notes: result.notes,
              trackNotes: result.trackNotes,
              warnings: result.warnings,
              mimeType: "audio/midi",
              dataBase64:
                args.includeData === false ? undefined : bytesToBase64(result.bytes),
            };
          }

          case "get_score": {
            const score = scoreDraftRef.current || buildScoreNowRef.current();
            const summary = summarizeScore(score);
            return {
              ...summary,
              keyLabel: `${score.key.fifths}:${score.key.mode}`,
              tempoMap: score.tempoMap || null,
              dirty: scoreDirtyRef.current,
              markers: score.markers,
              ...(args.includeNotes === true
                ? {
                    parts: score.parts.map((part) => ({
                      id: part.id,
                      name: part.name,
                      trackId: part.trackId,
                      clef: part.clef,
                      percussion: part.percussion,
                      channel: part.channel,
                      notes: part.notes.map((note) => ({
                        id: note.id,
                        pitch: note.pitch,
                        beat: note.beat,
                        durationBeats: note.durationBeats,
                        velocity: note.velocity,
                        voice: note.voice,
                      })),
                    })),
                  }
                : {}),
            };
          }

          case "export_score": {
            const format = args.format === "midi" || args.format === "svg" ? args.format : "musicxml";
            return await handleScoreExportRef.current(format, {
              download: args.download !== false,
              includeData: args.includeData !== false,
              filename: typeof args.filename === "string" ? args.filename : undefined,
            });
          }

          case "get_channel_layouts":
            return {
              layouts: CHANNEL_LAYOUTS.map((layout) => ({
                id: layout.id,
                label: layout.label,
                channels: layout.channels,
                mask: layout.mask,
                maskHex: `0x${layout.mask.toString(16)}`,
                speakers: layout.speakers,
                ambisonic: layout.ambisonic || null,
                note: layout.note || null,
              })),
              note: AMBISONIC_NOTE,
              dolbyAtmos: false,
            };

          case "export_multichannel": {
            const layoutId = String(args.layout || "5.1");
            const layout = getChannelLayout(layoutId);
            const bitDepth = args.bitDepth === 16 || args.bitDepth === 32 ? args.bitDepth : 24;
            if (!CHANNEL_LAYOUTS.some((entry) => entry.id === layout.id)) {
              throw new Error(`Unknown channel layout '${layoutId}'.`);
            }
            return await handleExportMultichannelRef.current(layout.id, bitDepth, {
              download: args.download !== false,
              includeData: args.includeData === true,
              filename: typeof args.filename === "string" ? args.filename : undefined,
            });
          }

          case "get_video_state": {
            const clip = videoStateRef.current.clip;
            if (!clip) return { clip: null, settings: null, markers: [], warnings: [] };
            const l = latestRef.current;
            const plan = buildVideoSyncPlan({
              bpm: l.projectBpm,
              bars: l.dawBars,
              timeSignature: l.timeSignature,
              markers: l.markers,
              fps: clip.fps,
              offsetSec: clip.offsetSec,
              videoDurationSec: clip.durationSec,
              videoName: clip.name,
              tempoMap: l.tempoMap,
            });
            return {
              clip,
              settings: {
                fps: clip.fps,
                offsetSec: clip.offsetSec,
                dropFrame: plan.dropFrame,
                muted: clip.muted,
                volume: clip.volume,
              },
              plan,
              warnings: plan.warnings,
            };
          }

          case "set_video_sync": {
            const clip = videoStateRef.current.clip;
            if (!clip) {
              featureUnavailable(
                "Video sync",
                "Import a video in Pro → Video before setting an offset or frame rate."
              );
            }
            const patch: Partial<VideoClip> = {};
            if (typeof args.offsetSec === "number") {
              const limit = clip.durationSec > 0 ? clip.durationSec : 24 * 3600;
              patch.offsetSec = Math.max(-limit, Math.min(limit, args.offsetSec));
            }
            if (typeof args.fps === "number") {
              if (!(args.fps >= 1 && args.fps <= 240)) throw new Error("fps must be between 1 and 240.");
              patch.fps = snapFrameRate(args.fps);
            }
            if (typeof args.muted === "boolean") patch.muted = args.muted;
            if (typeof args.volume === "number") {
              patch.volume = Math.max(0, Math.min(1, args.volume));
            }
            handleVideoUpdateRef.current(patch);
            return {
              clip: { ...clip, ...patch },
              settings: {
                fps: patch.fps ?? clip.fps,
                offsetSec: patch.offsetSec ?? clip.offsetSec,
              },
            };
          }

          case "export_video_audio": {
            if (!videoStateRef.current.clip) {
              featureUnavailable(
                "Video export",
                "Import a video in Pro → Video; the export needs the clip offset and duration."
              );
            }
            return await handleVideoExportAudioRef.current({
              download: args.download !== false,
              includeData: args.includeData === true,
              filename: typeof args.filename === "string" ? args.filename : undefined,
            });
          }

          case "list_loops": {
            const entries = await listLoops();
            return {
              count: entries.length,
              entries,
              tags: allLoopTags(entries),
              storage: typeof indexedDB !== "undefined" ? "indexeddb" : "unavailable",
              note: "Local loop library only; no cloud marketplace.",
            };
          }

          case "load_loop": {
            const id = String(args.id || args.loopId || "");
            const entries = await listLoops();
            const entry = entries.find((row) => row.id === id || row.name.toLowerCase() === id.toLowerCase());
            if (!entry) throw new Error(`Loop '${id}' was not found in the local library.`);
            const blob = await getLoopBlob(entry.id);
            if (!blob) throw new Error(`Loop audio for '${entry.name}' is missing from local storage.`);
            const ctx = audioEngine.ensureContext();
            const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
            handleLoopToProjectRef.current(entry, decoded);
            return {
              loaded: true,
              id: entry.id,
              name: entry.name,
              bpm: entry.bpm,
              key: entry.key,
              durationSec: decoded.duration,
            };
          }

          case "list_controller_presets": {
            const settings = controllerSettingsRef.current;
            return {
              presets: CONTROLLER_PRESETS.map((preset) => ({
                id: preset.id,
                name: preset.name,
                vendor: preset.vendor,
                description: preset.description,
                match: preset.match,
                bindings: preset.bindings.map((binding) => ({
                  id: binding.id,
                  label: binding.label,
                  message: binding.message,
                  mode: binding.mode,
                  target: binding.target,
                })),
              })),
              current: settings,
              note: "Web MIDI requires a user gesture in the Pro → Controllers tab.",
            };
          }

          case "set_automation": {
            const trackId = String(args.trackId || cur.selectedTrackId || "");
            const track = cur.dawTracks.find((t) => t.id === trackId);
            if (!track) throw new Error(`Track '${trackId}' not found.`);
            if (args.param !== undefined && !isAutomationParam(args.param)) {
              throw new Error(
                `Unknown automation param '${args.param}'. Use volume, pan, filterCutoff or send.`
              );
            }
            const param = isAutomationParam(args.param) ? args.param : "volume";
            if (param === "filterCutoff" && track.type !== "synth") {
              throw new Error(
                "Filter cutoff automation applies to synth tracks; sampler/drum tracks support volume, pan and send."
              );
            }
            pushUndoSnapshot();
            if (args.clear) {
              setAutomation((prev) =>
                prev.filter((l) => !(l.trackId === trackId && l.param === param))
              );
              return { cleared: true, trackId, param };
            }
            const curve = args.curve === "ease" || args.curve === "hold" ? args.curve : "linear";
            let points = Array.isArray(args.points)
              ? args.points.map((p: any) =>
                  makeAutomationPoint(
                    Number(p.beat ?? 0),
                    Number(p.value ?? 0),
                    param,
                    p.curve === "ease" || p.curve === "hold" ? p.curve : curve
                  )
                )
              : [];
            if (points.length === 0 && typeof args.beat === "number") {
              points = [
                makeAutomationPoint(
                  Number(args.beat),
                  Number(args.value ?? defaultParamValue(param, track)),
                  param,
                  curve
                ),
              ];
            }
            if (points.length === 0) {
              throw new Error("set_automation requires points[] or beat+value.");
            }
            const nextLanes = setAutomationLane(
              cur.automation,
              trackId,
              param,
              points,
              args.enabled !== false
            );
            setAutomation((prev) =>
              setAutomationLane(prev, trackId, param, points, args.enabled !== false)
            );
            const lane = nextLanes.find((l) => l.trackId === trackId && l.param === param);
            flashStatus(`MCP: automation ${param} on ${track.name} (${lane?.points.length || 0} points)`);
            return {
              trackId,
              param,
              enabled: lane?.enabled ?? false,
              pointCount: lane?.points.length ?? 0,
              points: lane?.points ?? [],
            };
          }

          case "set_automation_mode": {
            const mode = args.mode ?? args.automationMode;
            if (!isAutomationMode(mode)) {
              throw new Error("set_automation_mode requires mode read|write|latch|touch|trim.");
            }
            pushUndoSnapshot();
            finishAutomationPass();
            setAutomationMode(mode);
            return { automationMode: mode };
          }

          case "set_automation_clip": {
            const trackId = String(args.trackId || cur.selectedTrackId || "");
            const track = cur.dawTracks.find((t) => t.id === trackId);
            if (!track) throw new Error(`Track '${trackId}' not found.`);
            if (!isAutomationParam(args.param)) {
              throw new Error("set_automation_clip requires param volume|pan|filterCutoff|send.");
            }
            pushUndoSnapshot();
            if (args.clear) {
              const clearId = args.id ? String(args.id) : "";
              setAutomationClips((prev) =>
                prev.filter((clip) =>
                  clearId
                    ? clip.id !== clearId
                    : !(clip.trackId === trackId && clip.param === args.param)
                )
              );
              return { cleared: true, id: clearId || null, trackId, param: args.param };
            }
            const startBeat = Math.max(0, Number(args.startBeat ?? 0));
            const lengthBeats = Math.max(0.25, Number(args.lengthBeats ?? 4));
            const points = (Array.isArray(args.points) ? args.points : []).map((p: any) =>
              makeAutomationPoint(
                Math.max(0, Math.min(lengthBeats, Number(p?.beat ?? 0))),
                Number(p?.value ?? defaultParamValue(args.param, track)),
                args.param,
                p?.curve === "ease" || p?.curve === "hold" ? p.curve : "linear"
              )
            );
            if (points.length === 0) {
              throw new Error("set_automation_clip requires at least one point.");
            }
            const clip = makeAutomationClip(trackId, args.param, startBeat, lengthBeats, points);
            clip.repeats = Math.max(1, Math.min(64, Math.round(Number(args.repeats ?? 1))));
            clip.enabled = args.enabled !== false;
            if (args.id) clip.id = String(args.id);
            setAutomationClips((prev) => {
              const exists = prev.some((c) => c.id === clip.id);
              return exists ? prev.map((c) => (c.id === clip.id ? clip : c)) : [...prev, clip];
            });
            flashStatus(`MCP: automation clip ${args.param} on ${track.name}`);
            return { clip };
          }

          case "create_macro": {
            const name = String(args.name || `Macro ${cur.macros.length + 1}`);
            const macro = makeMacroKnob(name, []);
            if (typeof args.value === "number") {
              macro.value = Math.max(0, Math.min(1, args.value));
            }
            pushUndoSnapshot();
            setMacros((prev) => [...prev, macro]);
            return { macro };
          }

          case "set_macro": {
            const ref = String(args.id || args.name || "");
            const target = cur.macros.find((m) => m.id === ref || m.name === ref);
            if (!target) throw new Error(`Macro '${ref}' not found.`);
            const patch: Partial<MacroKnob> = {};
            if (typeof args.value === "number" && Number.isFinite(args.value)) {
              patch.value = Math.max(0, Math.min(1, args.value));
            }
            if (typeof args.name === "string" && args.name.trim()) patch.name = args.name.trim();
            if (Array.isArray(args.targets)) {
              patch.targets = args.targets
                .filter(
                  (t: any) =>
                    t &&
                    cur.dawTracks.some((track) => track.id === t.trackId) &&
                    isAutomationParam(t.param)
                )
                .map((t: any) => ({
                  trackId: String(t.trackId),
                  param: t.param,
                  min: Number(t.min ?? 0),
                  max: Number(t.max ?? 1),
                  curve: t.curve === "log" ? "log" : "linear",
                }));
            }
            pushUndoSnapshot();
            setMacros((prev) => prev.map((m) => (m.id === target.id ? { ...m, ...patch } : m)));
            return { macro: { ...target, ...patch } };
          }

          case "remove_macro": {
            const ref = String(args.id || args.name || "");
            const target = cur.macros.find((m) => m.id === ref || m.name === ref);
            if (!target) throw new Error(`Macro '${ref}' not found.`);
            pushUndoSnapshot();
            setMacros((prev) => prev.filter((m) => m.id !== target.id));
            setModRoutes((prev) =>
              prev.filter((r) => !(r.source.type === "macro" && r.source.macroId === target.id))
            );
            return { removed: target.id };
          }

          case "set_mod_route": {
            if (!Array.isArray(cur.dawTracks) || cur.dawTracks.length === 0) {
              throw new Error("No tracks available for a modulation route.");
            }
            const targetTrackId = String(args.targetTrackId || cur.selectedTrackId || "");
            if (!cur.dawTracks.some((t) => t.id === targetTrackId)) {
              throw new Error(`Target track '${targetTrackId}' not found.`);
            }
            if (!isAutomationParam(args.targetParam)) {
              throw new Error("set_mod_route requires targetParam volume|pan|filterCutoff|send.");
            }
            let source: ModRoute["source"];
            if (args.source && typeof args.source === "object") {
              if (args.source.type === "macro" && typeof args.source.macroId === "string") {
                source = { type: "macro", macroId: args.source.macroId };
              } else {
                source = {
                  type: "lfo",
                  wave: args.source.wave || "sine",
                  rateBeats: Math.max(0.25, Number(args.source.rateBeats) || 4),
                  phase: Math.max(0, Math.min(1, Number(args.source.phase) || 0)),
                };
              }
            } else if (typeof args.macroId === "string") {
              source = { type: "macro", macroId: args.macroId };
            } else {
              source = {
                type: "lfo",
                wave: args.wave || "sine",
                rateBeats: Math.max(0.25, Number(args.rateBeats) || 4),
              };
            }
            if (source.type === "macro" && !cur.macros.some((m) => m.id === source.macroId)) {
              throw new Error(`Macro '${source.macroId}' not found.`);
            }
            const route = makeModRoute(
              source,
              targetTrackId,
              args.targetParam,
              Number(args.amount ?? 0.5),
              args.mode === "multiply" || args.mode === "replace" ? args.mode : "add"
            );
            if (args.id) route.id = String(args.id);
            pushUndoSnapshot();
            setModRoutes((prev) => {
              const exists = prev.some((r) => r.id === route.id);
              return exists ? prev.map((r) => (r.id === route.id ? route : r)) : [...prev, route];
            });
            return { route };
          }

          case "remove_mod_route": {
            const id = String(args.id || "");
            if (!id) throw new Error("remove_mod_route requires id.");
            pushUndoSnapshot();
            setModRoutes((prev) => prev.filter((r) => r.id !== id));
            return { removed: id };
          }

          case "link_parameter": {
            const sourceTrackId = String(args.sourceTrackId || cur.selectedTrackId || "");
            const targetTrackId = String(args.targetTrackId || sourceTrackId);
            if (!cur.dawTracks.some((t) => t.id === sourceTrackId)) {
              throw new Error(`Source track '${sourceTrackId}' not found.`);
            }
            if (!cur.dawTracks.some((t) => t.id === targetTrackId)) {
              throw new Error(`Target track '${targetTrackId}' not found.`);
            }
            if (!isAutomationParam(args.sourceParam) || !isAutomationParam(args.targetParam)) {
              throw new Error("link_parameter requires sourceParam and targetParam.");
            }
            const link = makeParameterLink(
              sourceTrackId,
              args.sourceParam,
              targetTrackId,
              args.targetParam,
              Number(args.amount ?? 0.5)
            );
            if (args.id) link.id = String(args.id);
            pushUndoSnapshot();
            setParameterLinks((prev) => {
              const exists = prev.some((l) => l.id === link.id);
              return exists ? prev.map((l) => (l.id === link.id ? link : l)) : [...prev, link];
            });
            return { link };
          }

          case "remove_parameter_link": {
            const id = String(args.id || "");
            if (!id) throw new Error("remove_parameter_link requires id.");
            pushUndoSnapshot();
            setParameterLinks((prev) => prev.filter((l) => l.id !== id));
            return { removed: id };
          }

          case "add_marker": {
            const kind = args.kind === "section" ? "section" : "marker";
            const marker = handleAddMarker(
              kind,
              typeof args.beat === "number" ? Number(args.beat) : undefined,
              args.name ? String(args.name) : undefined
            );
            if (typeof args.endBeat === "number" && Number.isFinite(args.endBeat) && kind === "section") {
              const endBeat = Math.max(marker.beat + 0.25, Number(args.endBeat));
              setMarkers((prev) =>
                prev.map((m) => (m.id === marker.id ? { ...m, endBeat } : m))
              );
            }
            if (args.color) {
              setMarkers((prev) =>
                prev.map((m) => (m.id === marker.id ? { ...m, color: String(args.color) } : m))
              );
            }
            return { marker: { ...marker, endBeat: args.endBeat ?? marker.endBeat } };
          }

          case "remove_marker": {
            pushUndoSnapshot();
            const id = args.id ? String(args.id) : "";
            const name = args.name ? String(args.name).toLowerCase() : "";
            const beat = typeof args.beat === "number" ? Number(args.beat) : null;
            const matches = cur.markers.filter((m) =>
              id
                ? m.id === id
                : name
                  ? m.name.toLowerCase() === name
                  : beat !== null
                    ? Math.abs(m.beat - beat) < 0.01
                    : false
            );
            if (matches.length === 0) throw new Error("No marker matched id/name/beat.");
            const removeIds = new Set(matches.map((m) => m.id));
            setMarkers((prev) => prev.filter((m) => !removeIds.has(m.id)));
            return { removed: matches.length, ids: Array.from(removeIds) };
          }

          case "set_time_signature": {
            const numerator = Number(args.numerator);
            const denominator = Number(args.denominator || 4);
            if (!Number.isFinite(numerator) || numerator < 1) {
              throw new Error("set_time_signature requires a positive numerator.");
            }
            handleChangeTimeSignature({ numerator, denominator });
            const applied = normalizeTimeSignature({ numerator, denominator });
            return {
              timeSignature: applied,
              beatsPerBar: beatsPerBar(applied),
            };
          }

          case "set_count_in": {
            const raw = Number(args.bars ?? args.countInBars ?? 0);
            const bars = Number.isFinite(raw) ? Math.max(0, Math.min(2, Math.round(raw))) : 0;
            pushUndoSnapshot();
            setCountInBars(bars);
            return { countInBars: bars };
          }

          case "set_clip_fades": {
            const trackId = String(
              args.trackId || cur.dawTracks.find((t) => t.type === "sampler")?.id || ""
            );
            const track = cur.dawTracks.find((t) => t.id === trackId);
            if (!track || track.type !== "sampler") {
              throw new Error(`Sampler track '${trackId}' not found.`);
            }
            const ids: string[] = Array.isArray(args.eventIds)
              ? args.eventIds.map(String)
              : [];
            const inRange = (beat: number) => {
              if (typeof args.fromBeat !== "number" && typeof args.toBeat !== "number") return true;
              const from = typeof args.fromBeat === "number" ? args.fromBeat : -Infinity;
              const to = typeof args.toBeat === "number" ? args.toBeat : Infinity;
              return beat >= from && beat <= to;
            };
            const patch: Partial<SequencerEvent> = {};
            if (typeof args.gain === "number" && Number.isFinite(args.gain))
              patch.gain = Math.max(0, Math.min(4, args.gain));
            if (typeof args.fadeInBeats === "number" && Number.isFinite(args.fadeInBeats))
              patch.fadeInBeats = Math.max(0, Math.min(64, args.fadeInBeats));
            if (typeof args.fadeOutBeats === "number" && Number.isFinite(args.fadeOutBeats))
              patch.fadeOutBeats = Math.max(0, Math.min(64, args.fadeOutBeats));
            if (Object.keys(patch).length === 0) {
              throw new Error("set_clip_fades requires gain, fadeInBeats or fadeOutBeats.");
            }
            const affected = (cur.dawTracks.find((t) => t.id === trackId)?.events || []).filter(
              (ev) => (ids.length > 0 ? ids.includes(ev.id) : inRange(ev.beatStart))
            );
            if (affected.length === 0) {
              throw new Error("No clips matched eventIds/beat range on that track.");
            }
            const affectedIds = new Set(affected.map((ev) => ev.id));
            pushUndoSnapshot();
            setDawTracks((prev) =>
              prev.map((t) => {
                if (t.id !== trackId) return t;
                return {
                  ...t,
                  events: (t.events || []).map((ev) =>
                    affectedIds.has(ev.id) ? { ...ev, ...patch } : ev
                  ),
                };
              })
            );
            return { trackId, updated: affected.length, patch };
          }

          case "apply_template": {
            const templateId = String(args.templateId || args.id || "");
            const template = findTemplate(templateId);
            if (!template) {
              return {
                applied: false,
                error: `Unknown template '${templateId}'.`,
                templates: ARRANGEMENT_TEMPLATES.map((t) => ({ id: t.id, name: t.name })),
              };
            }
            // Template application through MCP skips the confirm() dialog.
            pushUndoSnapshot();
            const info = applyTemplateCoreRef.current(template);
            flashStatus(`MCP: applied template "${template.name}" — reset FX/speed/slice pitch`);
            return {
              applied: true,
              templateId: info.id,
              bars: info.bars,
              bpm: info.bpm,
              timeSignature: info.timeSignature,
              trackCount: info.trackCount,
            };
          }

          case "bounce_beat_wav": {
            const mixResult = await queueHeavyRender(() =>
              renderMasterMix(projectAssets.getBuffer(LEGACY_ASSET_ID) || cur.buffer, cur.fxGraph, dawRef.current, {
                playbackActive: Boolean(isDawPlayingRef.current),
              })
            );
            const safeName = cur.track.name.replace(/[^a-z0-9]+/gi, "_");
            const filename = String(args.filename || `${safeName}_Beat_${cur.projectBpm}bpm.wav`);
            const savedPath = await saveWavViaBridge(mixResult.blob, filename);
            if (args.download !== false) triggerDownload(mixResult.blob, filename);
            flashStatus(`MCP: bounced full beat -> ${filename}`);
            return {
              filename,
              savedPath,
              loudness: mixResult.report,
              format: mixResult.format,
            };
          }

          // --- Sample library (MCP) -----------------------------------
          case "list_sample_packs": {
            await libraryClient.init();
            const stats = libraryClient.getStats();
            return {
              stats,
              packs: libraryClient.listPacks().map(({ pack, assetCount, audioBytes, builtin }) => ({
                id: pack.id,
                name: pack.name,
                version: pack.version,
                description: pack.description,
                author: pack.author,
                license: pack.license,
                builtin,
                assetCount,
                audioBytes,
                tags: pack.tags || [],
              })),
            };
          }

          case "search_samples": {
            await libraryClient.init();
            const query = String(args.query || "").trim();
            const limit = Math.max(1, Math.min(500, Number(args.limit) || 40));
            const types = Array.isArray(args.types) ? args.types.map(String) : [];
            const matches = libraryClient.searchSamples(query, {
              type: args.type ? (String(args.type) as any) : "all",
              category: args.category ? (String(args.category) as any) : "all",
              packId: args.packId ? String(args.packId) : undefined,
              key: args.key ? String(args.key) : undefined,
              favoritesOnly: Boolean(args.favoritesOnly),
              tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
              bpmMin: args.bpmMin !== undefined ? Number(args.bpmMin) : undefined,
              bpmMax: args.bpmMax !== undefined ? Number(args.bpmMax) : undefined,
              limit: types.length > 0 ? 500 : limit,
            })
              .filter((a) => types.length === 0 || types.includes(a.type))
              .slice(0, limit);
            return {
              query,
              count: matches.length,
              samples: matches.map((a) => ({
                id: a.id,
                name: a.name,
                type: a.type,
                packId: a.packId,
                durationSec: a.durationSec,
                bpm: a.bpm,
                key: a.key,
                rootNote: a.rootNote,
                drumLane: a.drumLane,
                tags: a.tags,
                license: a.license,
                favorite: libraryClient.isFavorite(a.id),
              })),
            };
          }

          case "get_sample_info": {
            await libraryClient.init();
            const ref = String(args.sampleId || args.name || args.id || "");
            const asset = libraryClient.getAsset(ref);
            if (!asset) {
              throw new Error(
                `Sample "${ref}" not found. Use search_samples or list_sample_packs first.`
              );
            }
            const pack = libraryClient.getPack(asset.packId);
            return {
              sample: {
                ...asset,
                favorite: libraryClient.isFavorite(asset.id),
                peaks: libraryClient.getPeaksSync(asset.id, 96),
              },
              pack: pack
                ? {
                    id: pack.id,
                    name: pack.name,
                    version: pack.version,
                    license: pack.license,
                    author: pack.author,
                    builtin: pack.builtin === true,
                  }
                : undefined,
            };
          }

          case "load_sample": {
            await libraryClient.init();
            const ref = String(args.sampleId || args.name || args.id || "");
            const asset = libraryClient.getAsset(ref);
            if (!asset) {
              throw new Error(
                `Sample "${ref}" not found. Use search_samples or list_sample_packs first.`
              );
            }
            if (asset.type === "drumkit") {
              const result = await libraryClient.loadDrumKit(asset.id);
              handleLibraryKitLoaded(asset, result.kitName, result.loaded);
              return {
                loaded: true,
                kind: "drumkit",
                kitName: result.kitName,
                loadedLanes: result.loaded,
                missingLanes: result.missing,
              };
            }
            if (args.lane) {
              const lane = String(args.lane) as DrumLaneId;
              const valid = ["kick", "sub808", "snare", "hatClosed", "hatOpen", "perc"];
              if (!valid.includes(lane)) {
                throw new Error(`Invalid lane "${lane}". Use one of ${valid.join(", ")}.`);
              }
              const name = await libraryClient.loadDrumLane(asset.id, lane);
              handleLibraryLaneLoaded(asset, lane);
              return { loaded: true, kind: "drum-lane", lane, sampleName: name };
            }
            const buffer = await libraryClient.getAudioBuffer(asset.id);
            handleLibrarySampleLoaded(asset, buffer, args.trackId ? String(args.trackId) : undefined);
            return {
              loaded: true,
              kind: "sampler",
              sampleId: asset.id,
              name: asset.name,
              type: asset.type,
              durationSec: Number(buffer.duration.toFixed(2)),
              bpm: asset.bpm || latestRef.current.projectBpm,
              key: asset.key || asset.rootNote,
            };
          }

          case "get_library_stats": {
            await libraryClient.init();
            return {
              ...libraryClient.getStats(),
              storage: await libraryClient.getStorageEstimate(),
              packs: libraryClient.listPacks().map(({ pack, assetCount, builtin }) => ({
                id: pack.id,
                name: pack.name,
                assetCount,
                builtin,
              })),
            };
          }



          case "set_channel_strip": {
            const trackId = String(args.trackId || "");
            const isGroup = (cur.mix.routing?.groups || []).some((g) => g.id === trackId);
            if (!isGroup && !cur.dawTracks.some((t) => t.id === trackId)) {
              throw new Error(`Track or group '${trackId}' not found.`);
            }
            const prev = cur.mix.strips[trackId] || normalizeChannelStrip(undefined, trackId);
            const num = (v: unknown, fallback: number) =>
              typeof v === "number" && Number.isFinite(v) ? v : fallback;
            const merged: ChannelStrip = {
              ...prev,
              inputTrimDb: num(args.inputTrimDb, prev.inputTrimDb),
              outputTrimDb: num(args.outputTrimDb, prev.outputTrimDb),
              latencySamples: num(args.latencySamples, prev.latencySamples ?? 0),
              eq: {
                ...prev.eq,
                ...(args.eq && typeof args.eq === "object" ? args.eq : {}),
                ...(typeof args.eqLow === "number" ? { low: args.eqLow } : {}),
                ...(typeof args.eqMid === "number" ? { mid: args.eqMid } : {}),
                ...(typeof args.eqHigh === "number" ? { high: args.eqHigh } : {}),
                ...(typeof args.midFreq === "number" ? { midFreq: args.midFreq } : {}),
              },
              comp: {
                ...prev.comp,
                ...(args.comp && typeof args.comp === "object" ? args.comp : {}),
                ...(typeof args.compThreshold === "number" ? { threshold: args.compThreshold } : {}),
                ...(typeof args.compRatio === "number" ? { ratio: args.compRatio } : {}),
                ...(typeof args.compAttack === "number" ? { attack: args.compAttack } : {}),
                ...(typeof args.compRelease === "number" ? { release: args.compRelease } : {}),
                ...(typeof args.compMakeupDb === "number" ? { makeupDb: args.compMakeupDb } : {}),
                ...(typeof args.compMix === "number" ? { mix: args.compMix } : {}),
                ...(typeof args.sidechainDepth === "number" ? { sidechainDepth: args.sidechainDepth } : {}),
                ...(typeof args.sidechainRelease === "number" ? { sidechainRelease: args.sidechainRelease } : {}),
                ...("sidechainTrackId" in args
                  ? { sidechainTrackId: args.sidechainTrackId ? String(args.sidechainTrackId) : null }
                  : {}),
              },
              sends: {
                ...prev.sends,
                ...(args.sends && typeof args.sends === "object" ? args.sends : {}),
                ...(typeof args.reverbSend === "number" ? { reverb: args.reverbSend } : {}),
                ...(typeof args.delaySend === "number" ? { delay: args.delaySend } : {}),
              },
            };
            const strip = normalizeChannelStrip(merged, trackId);
            if (
              strip.comp.sidechainTrackId &&
              !cur.dawTracks.some((t) => t.id === strip.comp.sidechainTrackId)
            ) {
              throw new Error(
                `Sidechain key '${strip.comp.sidechainTrackId}' not found. Available: ${cur.dawTracks
                  .map((t) => t.id)
                  .join(", ")}`
              );
            }
            setMix((m) => ({
              ...m,
              strips: { ...m.strips, [trackId]: strip },
              activeSnapshotId: null,
            }));
            flashStatus(`MCP: updated channel strip for ${trackId}`);
            return { trackId, strip };
          }

          case "get_routing": {
            const plan = computeRoutingPlan(cur.dawTracks, cur.mix);
            const record = (map: Map<string, number>) =>
              Object.fromEntries(Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b)));
            return {
              groups: plan.routing.groups,
              vcas: plan.routing.vcas,
              connections: plan.routing.connections,
              laneConnections: plan.routing.laneConnections,
              effective: {
                soloActive: plan.soloActive,
                audibleTracks: Array.from(plan.audibleTracks).sort(),
                audibleGroups: Array.from(plan.audibleGroups).sort(),
                vcaGain: record(plan.vcaGain),
              },
              pdc: {
                totalLatencySamples: plan.totalLatencySamples,
                sourceLatencySamples: record(plan.sourceLatencySamples),
                groupInputLatencySamples: record(plan.groupInputLatencySamples),
                groupOutputLatencySamples: record(plan.groupOutputLatencySamples),
                connectionDelays: record(plan.delaysByConnectionId),
                laneDelays: record(plan.delaysByLaneConnectionId),
              },
            };
          }

          case "add_group_bus": {
            const name = String(args.name || "").trim();
            if (!name) throw new Error("add_group_bus requires a name.");
            const currentRouting = cur.mix.routing || {
              groups: [],
              vcas: [],
              connections: [],
              laneConnections: [],
            };
            const group = createMixGroup(name, undefined, {
              color: typeof args.color === "string" ? args.color : undefined,
              volume: finiteArg(args.volume, 1),
              pan: finiteArg(args.pan, 0),
              stereoWidth: finiteArg(args.stereoWidth, 1),
              muted: args.muted === true,
              solo: args.solo === true,
            });
            const connections = [...currentRouting.connections];
            const parentRaw = args.parentId;
            if (typeof parentRaw === "string" && parentRaw && parentRaw !== "master") {
              if (!currentRouting.groups.some((g) => g.id === parentRaw)) {
                throw new Error(`Parent group '${parentRaw}' not found.`);
              }
              connections.push({
                id: newRoutingConnectionId(),
                sourceId: group.id,
                targetId: parentRaw,
                gain: 1,
                tap: "postFader",
              });
            }
            const normalized = normalizeMixRouting(
              {
                ...currentRouting,
                groups: [...currentRouting.groups, group],
                connections,
              },
              cur.dawTracks
            );
            setMix((prev) =>
              ensureMixState(
                { ...prev, routing: normalized, activeSnapshotId: null },
                dawRef.current.tracks
              )
            );
            flashStatus(`MCP: added group "${group.name}"`);
            return { group, routing: normalized };
          }

          case "update_group_bus": {
            const groupId = String(args.groupId || args.id || "");
            const currentRouting = cur.mix.routing;
            const group = currentRouting?.groups.find((g) => g.id === groupId);
            if (!currentRouting || !group) {
              throw new Error(`Group '${groupId}' not found.`);
            }
            const patched = {
              ...group,
              ...(typeof args.name === "string" ? { name: args.name } : {}),
              ...(typeof args.color === "string" ? { color: args.color } : {}),
              ...(typeof args.volume === "number" ? { volume: args.volume } : {}),
              ...(typeof args.pan === "number" ? { pan: args.pan } : {}),
              ...(typeof args.stereoWidth === "number" ? { stereoWidth: args.stereoWidth } : {}),
              ...(typeof args.muted === "boolean" ? { muted: args.muted } : {}),
              ...(typeof args.solo === "boolean" ? { solo: args.solo } : {}),
            };
            let connections = currentRouting.connections;
            if ("parentId" in args) {
              const parent = args.parentId;
              if (parent !== null && parent !== "master" && typeof parent !== "string") {
                throw new Error("parentId must be a group id, 'master' or null.");
              }
              if (typeof parent === "string" && parent && parent !== "master") {
                if (!currentRouting.groups.some((g) => g.id === parent)) {
                  throw new Error(`Parent group '${parent}' not found.`);
                }
              }
              connections = connections.filter((c) => c.sourceId !== groupId);
              if (typeof parent === "string" && parent && parent !== "master") {
                connections = [
                  ...connections,
                  {
                    id: newRoutingConnectionId(),
                    sourceId: groupId,
                    targetId: parent,
                    gain: 1,
                    tap: "postFader",
                  },
                ];
              }
            }
            const normalized = normalizeMixRouting(
              {
                ...currentRouting,
                groups: currentRouting.groups.map((g) => (g.id === groupId ? patched : g)),
                connections,
              },
              cur.dawTracks
            );
            setMix((prev) => ({
              ...prev,
              routing: normalized,
              activeSnapshotId: null,
            }));
            flashStatus(`MCP: updated group "${patched.name}"`);
            return { group: normalized.groups.find((g) => g.id === groupId), routing: normalized };
          }

          case "remove_group_bus": {
            const groupId = String(args.groupId || args.id || "");
            const currentRouting = cur.mix.routing;
            if (!currentRouting?.groups.some((g) => g.id === groupId)) {
              throw new Error(`Group '${groupId}' not found.`);
            }
            const normalized = normalizeMixRouting(
              {
                ...currentRouting,
                groups: currentRouting.groups.filter((g) => g.id !== groupId),
                connections: currentRouting.connections.filter(
                  (c) => c.sourceId !== groupId && c.targetId !== groupId
                ),
                laneConnections: currentRouting.laneConnections.filter(
                  (c) => c.targetId !== groupId
                ),
              },
              cur.dawTracks
            );
            setMix((prev) =>
              ensureMixState(
                { ...prev, routing: normalized, activeSnapshotId: null },
                dawRef.current.tracks
              )
            );
            flashStatus(`MCP: removed group ${groupId}`);
            return { removed: groupId, routing: normalized };
          }

          case "add_vca": {
            const name = String(args.name || "").trim();
            if (!name) throw new Error("add_vca requires a name.");
            const currentRouting = cur.mix.routing || {
              groups: [],
              vcas: [],
              connections: [],
              laneConnections: [],
            };
            const vca = createMixVca(name, undefined, {
              gainDb: finiteArg(args.gainDb, 0),
              color: typeof args.color === "string" ? args.color : undefined,
              muted: args.muted === true,
              solo: args.solo === true,
              memberIds: Array.isArray(args.memberIds) ? (args.memberIds as string[]) : [],
            });
            const normalized = normalizeMixRouting(
              { ...currentRouting, vcas: [...currentRouting.vcas, vca] },
              cur.dawTracks
            );
            setMix((prev) => ({ ...prev, routing: normalized, activeSnapshotId: null }));
            flashStatus(`MCP: added VCA "${vca.name}"`);
            return { vca: normalized.vcas.find((v) => v.id === vca.id), routing: normalized };
          }

          case "update_vca": {
            const vcaId = String(args.vcaId || args.id || "");
            const currentRouting = cur.mix.routing;
            const vca = currentRouting?.vcas.find((v) => v.id === vcaId);
            if (!currentRouting || !vca) throw new Error(`VCA '${vcaId}' not found.`);
            const patch: Partial<MixVca> = {
              ...(typeof args.name === "string" ? { name: args.name } : {}),
              ...(typeof args.color === "string" ? { color: args.color } : {}),
              ...(typeof args.gainDb === "number" ? { gainDb: args.gainDb } : {}),
              ...(typeof args.muted === "boolean" ? { muted: args.muted } : {}),
              ...(typeof args.solo === "boolean" ? { solo: args.solo } : {}),
              ...(Array.isArray(args.memberIds) ? { memberIds: args.memberIds as string[] } : {}),
            };
            const normalized = normalizeMixRouting(
              {
                ...currentRouting,
                vcas: currentRouting.vcas.map((v) => (v.id === vcaId ? { ...v, ...patch } : v)),
              },
              cur.dawTracks
            );
            setMix((prev) => ({ ...prev, routing: normalized, activeSnapshotId: null }));
            return { vca: normalized.vcas.find((v) => v.id === vcaId), routing: normalized };
          }

          case "remove_vca": {
            const vcaId = String(args.vcaId || args.id || "");
            const currentRouting = cur.mix.routing;
            if (!currentRouting?.vcas.some((v) => v.id === vcaId)) {
              throw new Error(`VCA '${vcaId}' not found.`);
            }
            const normalized = normalizeMixRouting(
              { ...currentRouting, vcas: currentRouting.vcas.filter((v) => v.id !== vcaId) },
              cur.dawTracks
            );
            setMix((prev) => ({ ...prev, routing: normalized, activeSnapshotId: null }));
            return { removed: vcaId, routing: normalized };
          }

          case "set_routing_connection": {
            const sourceId = String(args.sourceId || "");
            const targetId = String(args.targetId || "");
            const currentRouting = cur.mix.routing || {
              groups: [],
              vcas: [],
              connections: [],
              laneConnections: [],
            };
            const isTrack = cur.dawTracks.some((t) => t.id === sourceId);
            const isGroup = currentRouting.groups.some((g) => g.id === sourceId);
            if (!isTrack && !isGroup) throw new Error(`Source '${sourceId}' not found.`);
            if (targetId !== "master" && !currentRouting.groups.some((g) => g.id === targetId)) {
              throw new Error(`Target '${targetId}' not found.`);
            }
            if (sourceId === targetId) throw new Error("A bus cannot route into itself.");
            if (sourceId === "master") throw new Error("Master is not a routing source.");
            const existing = currentRouting.connections.find(
              (c) => c.sourceId === sourceId && c.targetId === targetId
            );
            const gain =
              typeof args.gain === "number" && Number.isFinite(args.gain)
                ? Math.max(0, Math.min(1.5, args.gain))
                : existing?.gain ?? 1;
            const tap =
              args.tap === "preFader" || args.tap === "postFader"
                ? args.tap
                : existing?.tap ?? "postFader";
            const connection = {
              id: existing?.id || newRoutingConnectionId(),
              sourceId,
              targetId,
              gain,
              tap: isGroup ? "postFader" : tap,
            };
            const normalized = normalizeMixRouting(
              {
                ...currentRouting,
                connections: [
                  ...currentRouting.connections.filter(
                    (c) => !(c.sourceId === sourceId && c.targetId === targetId)
                  ),
                  connection,
                ],
              },
              cur.dawTracks
            );
            if (
              !normalized.connections.some(
                (c) => c.sourceId === sourceId && c.targetId === targetId
              )
            ) {
              throw new Error(
                "That connection would create a group feedback loop and was rejected."
              );
            }
            setMix((prev) => ({ ...prev, routing: normalized, activeSnapshotId: null }));
            return {
              connection: normalized.connections.find(
                (c) => c.sourceId === sourceId && c.targetId === targetId
              ),
              routing: normalized,
            };
          }

          case "remove_routing_connection": {
            const connectionId = String(args.connectionId || "");
            const sourceId = String(args.sourceId || "");
            const targetId = String(args.targetId || "");
            if (!connectionId && (!sourceId || !targetId)) {
              throw new Error("Provide connectionId or both sourceId and targetId.");
            }
            const currentRouting = cur.mix.routing || {
              groups: [],
              vcas: [],
              connections: [],
              laneConnections: [],
            };
            const removed = currentRouting.connections.filter((c) =>
              connectionId
                ? c.id === connectionId
                : c.sourceId === sourceId && c.targetId === targetId
            );
            if (removed.length === 0) throw new Error("Routing connection not found.");
            const normalized = normalizeMixRouting(
              {
                ...currentRouting,
                connections: currentRouting.connections.filter(
                  (c) => !removed.some((r) => r.id === c.id)
                ),
              },
              cur.dawTracks
            );
            setMix((prev) => ({ ...prev, routing: normalized, activeSnapshotId: null }));
            return { removed: removed.map((c) => c.id), routing: normalized };
          }

          case "set_drum_lane_output": {
            const trackId = String(args.trackId || "");
            const lane = String(args.lane || "");
            const validLanes = ["kick", "sub808", "snare", "hatClosed", "hatOpen", "perc"];
            const track = cur.dawTracks.find((t) => t.id === trackId);
            if (!track || track.type !== "drums") {
              throw new Error(`Drum track '${trackId}' not found.`);
            }
            if (!validLanes.includes(lane)) {
              throw new Error(`Invalid drum lane '${lane}'.`);
            }
            const targetId = typeof args.targetId === "string" ? args.targetId : "";
            const currentRouting = cur.mix.routing || {
              groups: [],
              vcas: [],
              connections: [],
              laneConnections: [],
            };
            if (targetId && targetId !== "master" && !currentRouting.groups.some((g) => g.id === targetId)) {
              throw new Error(`Target '${targetId}' not found.`);
            }
            const rest = currentRouting.laneConnections.filter(
              (c) => !(c.trackId === trackId && c.lane === lane)
            );
            if (targetId) {
              const gain =
                typeof args.gain === "number" && Number.isFinite(args.gain)
                  ? Math.max(0, Math.min(1.5, args.gain))
                  : 1;
              rest.push({
                id: newLaneRoutingConnectionId(),
                trackId,
                lane: lane as DrumLaneId,
                targetId,
                gain,
              });
            }
            const normalized = normalizeMixRouting(
              { ...currentRouting, laneConnections: rest },
              cur.dawTracks
            );
            setMix((prev) => ({ ...prev, routing: normalized, activeSnapshotId: null }));
            return {
              trackId,
              lane,
              targetId: targetId || null,
              laneConnections: normalized.laneConnections.filter(
                (c) => c.trackId === trackId && c.lane === lane
              ),
            };
          }

          case "set_master_strip": {
            const prev = cur.mix.master;
            const next = normalizeMasterStrip({
              ...prev,
              ...(args.master && typeof args.master === "object" ? args.master : {}),
              ...(typeof args.inputTrimDb === "number" ? { inputTrimDb: args.inputTrimDb } : {}),
              ...(typeof args.ceilingDb === "number" ? { ceilingDb: args.ceilingDb } : {}),
              ...(typeof args.limiterRelease === "number" ? { limiterRelease: args.limiterRelease } : {}),
              ...(typeof args.dimDb === "number" ? { dimDb: args.dimDb } : {}),
              ...(typeof args.targetLufs === "number" ? { targetLufs: args.targetLufs } : {}),
              ...(typeof args.limiterEnabled === "boolean" ? { limiterEnabled: args.limiterEnabled } : {}),
              ...(typeof args.mono === "boolean" ? { mono: args.mono } : {}),
              ...(typeof args.dim === "boolean" ? { dim: args.dim } : {}),
              ...(typeof args.truePeakLimiter === "boolean"
                ? { truePeakLimiter: args.truePeakLimiter }
                : {}),
              ...(typeof args.limiterLookaheadMs === "number"
                ? { limiterLookaheadMs: args.limiterLookaheadMs }
                : {}),
            });
            setMix((m) => ({ ...m, master: next, activeSnapshotId: null }));
            return { master: next };
          }

          case "set_send_return": {
            const returnId = String(args.returnId || args.id || "");
            const existing = cur.mix.returns.find((r) => r.id === returnId);
            if (!existing) {
              throw new Error(`Return '${returnId}' not found. Available: ${cur.mix.returns.map((r) => r.id).join(", ")}`);
            }
            const normalized = normalizeMixReturn(
              {
                ...existing,
                ...(typeof args.level === "number" ? { level: args.level } : {}),
                ...(typeof args.decay === "number" ? { decay: args.decay } : {}),
                ...(typeof args.tone === "number" ? { tone: args.tone } : {}),
                ...(typeof args.feedback === "number" ? { feedback: args.feedback } : {}),
                ...(typeof args.muted === "boolean" ? { muted: args.muted } : {}),
              },
              existing
            );
            const nextReturns = cur.mix.returns.map((r) => (r.id === returnId ? normalized : r));
            setMix((m) => ({ ...m, returns: nextReturns, activeSnapshotId: null }));
            return { returnId, return: normalized, returns: nextReturns };
          }

          case "get_mix_report": {
            const st = { ...dawRef.current, mix: cur.mix };
            const report = describeMix(st, cur.mix);
            const sourceBuf = projectAssets.getBuffer(LEGACY_ASSET_ID) || cur.buffer;
            if (args.render !== false) {
              const result = await queueHeavyRender(() =>
                renderMasterMix(sourceBuf, cur.fxGraph, st, {
                  normalize: "off",
                  playbackActive: Boolean(isDawPlayingRef.current),
                })
              );
              report.loudness = result.report;
              setLastMixReport(result.report);
              await new Promise<void>((resolve) => setTimeout(resolve, 25));
            }
            if (args.includeStems === true) {
              const stems: Array<Record<string, unknown>> = [];
              for (const t of st.tracks) {
                try {
                  const res = await queueHeavyRender(() =>
                    renderTrackStem(sourceBuf, cur.fxGraph, st, t.id, {})
                  );
                  stems.push({
                    trackId: t.id,
                    name: t.name,
                    loudness: res.report,
                  });
                } catch (err) {
                  stems.push({
                    trackId: t.id,
                    name: t.name,
                    error: err instanceof Error ? err.message : String(err),
                  });
                }
                // Yield between OfflineAudioContext renders so Chromium can
                // reclaim the previous render buffer and keep the UI responsive.
                await new Promise<void>((resolve) => setTimeout(resolve, 30));
              }
              return { ...report, stems };
            }
            return report;
          }

          case "get_dynamics_report": {
            const st = { ...dawRef.current, mix: cur.mix };
            const sourceBuf = projectAssets.getBuffer(LEGACY_ASSET_ID) || cur.buffer;
            let rendered = null;
            if (args.render !== false) {
              rendered = await queueHeavyRender(() =>
                renderArrangementAudio(sourceBuf, cur.fxGraph, st, {
                  applyMaster: true,
                  includeReturns: true,
                  playbackActive: Boolean(isDawPlayingRef.current),
                })
              );
            }
            if (!rendered) {
              throw new Error(
                "get_dynamics_report needs a real render; call it with render:true (default)."
              );
            }
            const buf = rendered.buffer;
            const left = buf.getChannelData(0);
            const right = buf.numberOfChannels > 1 ? buf.getChannelData(1) : left;
            const analysis = analyzeStereoBuffer(left, right, {
              sampleRate: buf.sampleRate,
              fftSize: 4096,
              maxFrames: 128,
            });
            let peakBin = 0;
            for (let i = 1; i < analysis.spectrum.db.length; i++) {
              if (analysis.spectrum.db[i] > analysis.spectrum.db[peakBin]) peakBin = i;
            }
            const spectrum =
              args.includeSpectrum === true
                ? {
                    frequencies: Array.from(analysis.spectrum.frequencies),
                    db: Array.from(analysis.spectrum.db),
                  }
                : {
                    bins: analysis.spectrum.db.length,
                    peakHz: Number(analysis.spectrum.frequencies[peakBin].toFixed(1)),
                    peakDb: Number(analysis.spectrum.db[peakBin].toFixed(2)),
                  };
            const requestedNode = typeof args.nodeId === "string" ? args.nodeId : null;
            const perNode: Array<Record<string, unknown>> = [];
            const collect = (
              graph: { nodes: Array<{ id: string; type: string; label: string }> },
              scope: string,
              busId?: string
            ) => {
              for (const n of graph.nodes) {
                if (!isDynamicsNodeType(n.type as NodeType)) continue;
                if (requestedNode && n.id !== requestedNode) continue;
                const meters = busId
                  ? audioEngine.getBusNodeMeters(busId, n.id)
                  : audioEngine.getNodeMeters(n.id);
                perNode.push({
                  nodeId: n.id,
                  type: n.type,
                  label: n.label,
                  scope,
                  gainReductionDb: meters?.gainReductionDb ?? null,
                  bandGainReductionDb: meters?.bandGainReductionDb ?? null,
                  truePeakDb: meters?.truePeakDb ?? null,
                  latencySamples: meters?.latencySamples ?? null,
                  source: meters ? "live-worklet" : "no-signal",
                });
              }
            };
            collect(cur.fxGraph, "main-graph");
            for (const bus of cur.fxBuses || []) {
              collect(bus.graph, "fx-bus", bus.id);
            }
            const masterMeters = audioEngine.getMasterLimiterMeters();
            const worklet = audioEngine.getDynamicsStatus();
            return {
              master: {
                peakDb: Number(analysis.peakDb.toFixed(2)),
                rmsDb: Number(analysis.rmsDb.toFixed(2)),
                truePeakDb: Number(analysis.truePeakDb.toFixed(2)),
                crestDb: Number(analysis.crestDb.toFixed(2)),
                plrDb: Number(analysis.plrDb.toFixed(2)),
                dynamicRangeDb: Number(analysis.dynamicRangeDb.toFixed(2)),
                phaseCorrelation: Number(analysis.phaseCorrelation.toFixed(3)),
                midRmsDb: Number(analysis.midRmsDb.toFixed(2)),
                sideRmsDb: Number(analysis.sideRmsDb.toFixed(2)),
                sideMidRatioDb: Number(analysis.sideMidRatioDb.toFixed(2)),
              },
              bands: analysis.bands.map((b) => ({
                name: b.name,
                lowHz: b.lowHz,
                highHz: b.highHz,
                levelDb: Number.isFinite(b.levelDb) ? Number(b.levelDb.toFixed(2)) : -Infinity,
              })),
              spectrum,
              perNode,
              masterTruePeakLimiter: {
                enabled: Boolean(cur.mix.master.truePeakLimiter),
                gainReductionDb: masterMeters?.gainReductionDb ?? null,
                truePeakDb: masterMeters?.truePeakDb ?? null,
                source: masterMeters ? "live-worklet" : "not-engaged",
              },
              dynamicsWorklet: {
                ready: worklet.ready,
                error: worklet.error ? worklet.error.message : null,
              },
              durationSec: Number(buf.duration.toFixed(3)),
            };
          }

          case "export_stems": {
            const scope = (
              args.scope === "buses" ||
              args.scope === "groups" ||
              args.scope === "both" ||
              args.scope === "all"
                ? args.scope
                : "tracks"
            ) as "tracks" | "buses" | "groups" | "both" | "all";
            const format = args.format === "wav24" ? "wav24" : "wav16";
            const normalizeMode =
              args.normalize === "peak" || args.normalize === "lufs" ? args.normalize : "off";
            const summary = (await mixActionsRef.current.exportStems({
              scope,
              format,
              normalize: normalizeMode,
              targetLufs: typeof args.targetLufs === "number" ? args.targetLufs : cur.mix.master.targetLufs,
              fadeInSec: typeof args.fadeInSec === "number" ? args.fadeInSec : 0,
              fadeOutSec: typeof args.fadeOutSec === "number" ? args.fadeOutSec : 0,
              ...(args.busId ? { busId: String(args.busId) } : {}),
              ...(args.groupId ? { groupId: String(args.groupId) } : {}),
            })) || {
              count: 0,
              savedPaths: [],
              errors: ["No stems rendered"],
              downloadedZip: false,
              reports: [],
            };
            flashStatus(`MCP: exported ${summary.count} stems`);
            return summary;
          }

          case "analyze_sample": {
            const assetId = args.assetId
              ? String(args.assetId)
              : args.useCurrentSample === false
              ? null
              : cur.loadedAssetId;
            let analysis: SampleAnalysis;
            if (assetId && libraryClient.getAsset(assetId)) {
              analysis = await libraryClient.analyzeAsset(assetId, {
                skipNotes: args.skipNotes === true,
                skipDrums: args.skipDrums === true,
                skipKey: args.skipKey === true,
              });
            } else if (cur.buffer) {
              const channels: Float32Array[] = [];
              for (let c = 0; c < cur.buffer.numberOfChannels; c++) channels.push(cur.buffer.getChannelData(c));
              analysis = analyzeSample(
                { sampleRate: cur.buffer.sampleRate, channels },
                { skipNotes: args.skipNotes === true, skipDrums: args.skipDrums === true, skipKey: args.skipKey === true }
              );
            } else {
              throw new Error("No sample loaded: pass assetId or load a sample first.");
            }
            setSampleAnalysis(analysis);
            bumpLibraryVersion();
            flashStatus(`MCP: analysed ${analysis.bpm ? analysis.bpm.toFixed(1) + " BPM" : "sample"}`);
            return {
              assetId: assetId ?? null,
              summary: describeAnalysis(analysis),
              analysis,
            };
          }

          case "get_sample_analysis": {
            const assetId = String(args.assetId || cur.loadedAssetId || "");
            const stored = assetId ? libraryClient.getAnalysis(assetId) : cur.sampleAnalysis;
            if (!stored) {
              return {
                ok: false,
                code: "NOT_ANALYZED",
                error: assetId
                  ? `No stored analysis for '${assetId}'. Run analyze_sample first.`
                  : "No sample analysis available. Run analyze_sample first.",
              };
            }
            return {
              assetId: assetId || null,
              summary: describeAnalysis(stored),
              analysis: args.full === true ? stored : { ...stored, drumHits: stored.drumHits.slice(0, 32), notes: stored.notes.slice(0, 64) },
            };
          }

          case "get_smart_collections": {
            await libraryClient.init();
            const collections = libraryClient.autoCollections().map((match) => ({
              id: match.collection.id,
              name: match.collection.name,
              description: match.collection.description,
              count: match.items.length,
              assetIds: match.items.map((item) => item.id).slice(0, 200),
            }));
            return { analyzed: libraryClient.getAnalysisStats().analyzed, collections };
          }

          case "find_duplicate_samples": {
            await libraryClient.init();
            const groups = libraryClient.findDuplicates();
            return {
              groups: groups.map((group) => ({
                hash: group.hash,
                exact: group.exact,
                near: group.near.map((n) => ({ id: n.id, score: Number(n.score.toFixed(4)) })),
              })),
            };
          }

          case "find_similar_samples": {
            const assetId = String(args.assetId || cur.loadedAssetId || "");
            if (!assetId) throw new Error("Pass assetId (or load a library sample) to find similar samples.");
            if (!libraryClient.getAnalysis(assetId)) {
              await libraryClient.analyzeAsset(assetId);
            }
            const matches = libraryClient.findSimilar(assetId, typeof args.limit === "number" ? args.limit : 8);
            return {
              assetId,
              matches: matches.map((match) => ({
                assetId: match.id,
                name: libraryClient.getAsset(match.id)?.name ?? match.id,
                score: Number(match.score.toFixed(4)),
              })),
            };
          }

          case "export_analysis_midi": {
            const assetId = String(args.assetId || cur.loadedAssetId || "");
            const analysis =
              (assetId ? libraryClient.getAnalysis(assetId) : null) || cur.sampleAnalysis;
            if (!analysis) throw new Error("Analyse a sample first (analyze_sample).");
            const result = analysisToMidi(analysis, {
              bpm: typeof args.bpm === "number" ? args.bpm : analysis.bpm ?? cur.projectBpm,
              quantizeBeats: typeof args.quantizeBeats === "number" ? args.quantizeBeats : 0.25,
              melody: args.melody !== false,
              drums: args.drums !== false,
            });
            const safeName = (cur.track.name || "DAWgify").replace(/[^a-z0-9]+/gi, "_");
            const filename = String(args.filename || `${safeName}_${Math.round(result.bpm)}bpm_analysis.mid`);
            if (args.download === true) {
              triggerDownload(new Blob([result.bytes as unknown as BlobPart], { type: "audio/midi" }), filename);
            }
            return {
              filename,
              bpm: result.bpm,
              noteCount: result.noteCount,
              drumCount: result.drumCount,
              quantized: result.quantized,
              dataBase64: bytesToBase64(result.bytes),
            };
          }

          case "export_audio": {
            const format = String(args.format || "wav24");
            const allowed = ["wav16", "wav24", "wav32f", "flac16", "flac24", "ogg", "aac", "mp3"];
            if (!allowed.includes(format)) {
              throw new Error(`Unsupported export format '${format}'. Use one of: ${allowed.join(", ")}.`);
            }
            if (format === "mp3") {
              return { ok: false, code: "FEATURE_UNAVAILABLE", error: MP3_BLOCKER };
            }
            if ((format === "ogg" || format === "aac") && !args.allowRealtime) {
              const caps = await probeCapabilities(cur.buffer?.sampleRate ?? 44100);
              const cap = caps.capabilities.find((c) => c.format === format);
              if (!cap?.available || cap.realtime) {
                return {
                  ok: false,
                  code: "FEATURE_UNAVAILABLE",
                  error: cap?.reason || `${format} encoding is not available in this browser session.`,
                };
              }
            }
            const st = dawRef.current;
            let channels: Float32Array[] = [];
            let rate = 44100;
            if (st.tracks.length > 0) {
              const rendered = await queueHeavyRender(() =>
                renderArrangementAudio(projectAssets.getBuffer(LEGACY_ASSET_ID) || cur.buffer, cur.fxGraph, st, {
                  mix: ensureMixState(cur.mix, st.tracks),
                  applyMaster: true,
                  includeReturns: true,
                  playbackActive: Boolean(isDawPlayingRef.current),
                })
              );
              rate = rendered.buffer.sampleRate;
              for (let c = 0; c < rendered.buffer.numberOfChannels; c++) channels.push(rendered.buffer.getChannelData(c));
            } else if (cur.buffer) {
              rate = cur.buffer.sampleRate;
              for (let c = 0; c < cur.buffer.numberOfChannels; c++) channels.push(cur.buffer.getChannelData(c));
            } else {
              throw new Error("Nothing to export — load a sample or add tracks first.");
            }
            const safeName = (cur.track.name || "DAWgify").replace(/[^a-z0-9]+/gi, "_");
            const meta = (args.metadata && typeof args.metadata === "object" ? args.metadata : {}) as Record<string, string>;
            const result = await exportAudio(channels, rate, {
              format: format as ExportAudioOptions["format"],
              bitrate: typeof args.bitrate === "number" ? args.bitrate : undefined,
              normalize: args.normalize === "peak" || args.normalize === "lufs" ? args.normalize : "off",
              targetLufs: typeof args.targetLufs === "number" ? args.targetLufs : undefined,
              truePeakDb: typeof args.truePeakDb === "number" ? args.truePeakDb : -1,
              dither: args.dither === "none" || args.dither === "shaped" || args.dither === "tpdf" ? args.dither : "tpdf",
              metadata: {
                title: typeof meta.title === "string" ? meta.title : cur.track.name || "DAWgify Export",
                artist: typeof meta.artist === "string" ? meta.artist : cur.track.artist || "DAWgify",
                album: typeof meta.album === "string" ? meta.album : undefined,
                comment: typeof meta.comment === "string" ? meta.comment : undefined,
                genre: typeof meta.genre === "string" ? meta.genre : undefined,
                date: typeof meta.date === "string" ? meta.date : undefined,
                copyright: typeof meta.copyright === "string" ? meta.copyright : undefined,
              },
              filename: String(args.filename || `${safeName}_${cur.projectBpm}bpm.${format === "flac16" || format === "flac24" ? "flac" : format === "ogg" ? "ogg" : format === "aac" ? "aac" : "wav"}`),
            });
            let savedPath: string | null = null;
            if (args.download !== false) {
              savedPath = await saveRenderBlob(result.blob, result.filename);
            }
            flashStatus(`MCP: exported ${result.filename} (${result.report.truePeakDb.toFixed(2)} dBTP)`);
            return {
              filename: result.filename,
              mimeType: result.mimeType,
              savedPath,
              report: result.report,
              dataBase64: args.includeData === true ? bytesToBase64(result.bytes) : undefined,
            };
          }

          case "bounce_master": {
            const format = args.format === "wav24" ? "wav24" : "wav16";
            const normalizeMode =
              args.normalize === "peak" || args.normalize === "lufs" ? args.normalize : "off";
            const result = await queueHeavyRender(() =>
              renderMasterMix(projectAssets.getBuffer(LEGACY_ASSET_ID) || cur.buffer, cur.fxGraph, { ...dawRef.current, mix: cur.mix }, {
                format,
                normalize: normalizeMode,
                playbackActive: Boolean(isDawPlayingRef.current),
                targetLufs: typeof args.targetLufs === "number" ? args.targetLufs : cur.mix.master.targetLufs,
                fadeInSec: typeof args.fadeInSec === "number" ? args.fadeInSec : 0,
                fadeOutSec: typeof args.fadeOutSec === "number" ? args.fadeOutSec : 0,
              })
            );
            setLastMixReport(result.report);
            const safeName = cur.track.name.replace(/[^a-z0-9]+/gi, "_");
            const filename = String(
              args.filename || `${safeName}_Master_${cur.projectBpm}bpm.wav`
            );
            const savedPath = await saveWavViaBridge(result.blob, filename);
            if (args.download === true || !savedPath) triggerDownload(result.blob, filename);
            flashStatus(`MCP: bounced master -> ${filename}`);
            return {
              filename,
              savedPath,
              loudness: result.report,
              normalizeGainDb: result.normalizeGainDb,
              format,
            };
          }

          case "bounce_selection": {
            const totalBeats = Math.max(4, dawRef.current.bars * 4);
            const startBeat = Math.max(
              0,
              Math.min(totalBeats - 0.25, finiteArg(args.startBeat, 0))
            );
            const endBeat = Math.max(
              startBeat + 0.25,
              Math.min(totalBeats, finiteArg(args.endBeat, totalBeats))
            );
            const format = args.format === "wav24" ? "wav24" : "wav16";
            const normalizeMode =
              args.normalize === "peak" || args.normalize === "lufs" ? args.normalize : "off";
            const result = await queueHeavyRender(() =>
              renderMasterMix(projectAssets.getBuffer(LEGACY_ASSET_ID) || cur.buffer, cur.fxGraph, { ...dawRef.current, mix: cur.mix }, {
                startBeat,
                endBeat,
                format,
                normalize: normalizeMode,
                playbackActive: Boolean(isDawPlayingRef.current),
                targetLufs: typeof args.targetLufs === "number" ? args.targetLufs : cur.mix.master.targetLufs,
                fadeInSec: typeof args.fadeInSec === "number" ? args.fadeInSec : 0,
                fadeOutSec: typeof args.fadeOutSec === "number" ? args.fadeOutSec : 0,
              })
            );
            setLastMixReport(result.report);
            const safeName = cur.track.name.replace(/[^a-z0-9]+/gi, "_");
            const filename = String(
              args.filename ||
                `${safeName}_Range_${startBeat.toFixed(2)}-${endBeat.toFixed(2)}beats_${cur.projectBpm}bpm.wav`
            );
            const savedPath = await saveWavViaBridge(result.blob, filename);
            if (args.download === true || !savedPath) triggerDownload(result.blob, filename);
            flashStatus(`MCP: bounced range -> ${filename}`);
            return {
              filename,
              savedPath,
              startBeat,
              endBeat,
              loudness: result.report,
              normalizeGainDb: result.normalizeGainDb,
            };
          }

          case "get_render_status": {
            const status = renderStatusRef.current;
            return {
              ...status,
              playbackMode: renderPlaybackModeRef.current,
              performanceReady: Boolean(buildPerformanceDescriptorRef.current()),
              frozenTracks: Object.values(trackFreezeStatesRef.current),
              cacheEntries: renderCache
                .list()
                .map((entry) => ({
                  id: entry.id,
                  kind: entry.kind,
                  startBeat: entry.startBeat,
                  endBeat: entry.endBeat,
                  sampleRate: entry.sampleRate,
                  trackId: entry.trackId,
                  bytes: entry.bytes,
                })),
            };
          }

          case "render_performance_mix": {
            const quality =
              args.quality === "draft" || args.quality === "studio"
                ? (args.quality as RenderQuality)
                : null;
            const chunkBars =
              typeof args.chunkBars === "number" && Number.isFinite(args.chunkBars)
                ? Math.max(1, Math.min(16, Math.round(args.chunkBars)))
                : null;
            if (quality) setRenderQuality(quality);
            if (chunkBars) setRenderChunkBars(chunkBars);
            if (quality || chunkBars) {
              // Wait for React to commit the new settings and for the cache
              // invalidation effect to run before rendering with them; otherwise
              // that effect could wipe the freshly rendered chunks.
              const targetQuality = quality || renderQualityRef.current;
              const targetChunkBars = chunkBars || renderChunkBarsRef.current;
              const desiredKey = `${performanceRenderFingerprint(
                renderFingerprintStateRef.current
              )}|${targetQuality === "draft" ? 32000 : 48000}|${targetChunkBars}`;
              const deadline = Date.now() + 1000;
              while (
                renderSettingsAppliedRef.current !== desiredKey &&
                Date.now() < deadline
              ) {
                await new Promise<void>((resolve) => setTimeout(resolve, 10));
              }
            }
            const mode = args.mode === "sections" ? "sections" : "full";
            const renderOpts: {
              mode?: "full" | "sections";
              quality?: RenderQuality;
              chunkBars?: number;
            } = { mode };
            if (quality) renderOpts.quality = quality;
            if (chunkBars) renderOpts.chunkBars = chunkBars;
            if (args.wait === false) {
              void renderActionsRef.current.render(renderOpts).catch(() => {});
              return {
                ok: true,
                started: true,
                mode,
                status: renderStatusRef.current,
              };
            }
            const ok = await renderActionsRef.current.render(renderOpts);
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            if (!ok) {
              throw new Error(
                renderStatusRef.current.error || "Performance mix render did not complete"
              );
            }
            return {
              ok: true,
              started: false,
              mode,
              status: {
                ...renderStatusRef.current,
                performanceReady: Boolean(buildPerformanceDescriptorRef.current()),
              },
            };
          }

          case "set_playback_mode": {
            const mode = args.mode === "performance" ? "performance" : "live";
            const ok = renderActionsRef.current.setMode(mode);
            if (!ok) {
              throw new Error(
                "Performance playback needs a completed render for the current project revision. Run render_performance_mix first."
              );
            }
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            return {
              ok: true,
              mode,
              status: renderStatusRef.current,
            };
          }

          case "clear_render_cache": {
            const clearedBytes = renderCache.memoryBytes;
            const clearedEntries = renderCache.size;
            renderActionsRef.current.clear();
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            return {
              ok: true,
              clearedEntries,
              clearedBytes,
              status: renderStatusRef.current,
            };
          }

          case "freeze_track": {
            const trackId = String(args.trackId || "");
            if (!trackId) throw new Error("freeze_track requires trackId");
            const quality =
              args.quality === "draft" || args.quality === "studio"
                ? (args.quality as RenderQuality)
                : renderQualityRef.current;
            const currentTrack = cur.dawTracks.find((t) => t.id === trackId);
            if (!currentTrack) throw new Error(`Track '${trackId}' not found.`);
            if (args.wait === false) {
              void renderActionsRef.current.freeze(trackId, { quality }).catch(() => {});
              return { ok: true, started: true, trackId };
            }
            const ok = await renderActionsRef.current.freeze(trackId, { quality });
            if (!ok) throw new Error(`Could not freeze track '${trackId}'`);
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            return {
              ok: true,
              trackId,
              freeze: trackFreezeStatesRef.current[trackId],
              status: renderStatusRef.current,
            };
          }

          case "unfreeze_track": {
            const trackId = String(args.trackId || "");
            if (!trackId) throw new Error("unfreeze_track requires trackId");
            if (!cur.dawTracks.some((t) => t.id === trackId)) {
              throw new Error(`Track '${trackId}' not found.`);
            }
            renderActionsRef.current.unfreeze(trackId);
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            return {
              ok: true,
              trackId,
              status: renderStatusRef.current,
            };
          }

          case "create_mix_snapshot": {
            const slot = args.slot === "B" || args.name === "B" ? "B" : "A";
            const name = String(args.name || slot);
            const snapshot = captureMixSnapshot(cur.mix, dawRef.current.tracks, name);
            setMix((prev) => ({
              ...prev,
              snapshots: mergeMixSnapshots(prev.snapshots, snapshot),
              activeSnapshotId: snapshot.id,
            }));
            flashStatus(`MCP: captured mix snapshot ${name}`);
            return { snapshotId: snapshot.id, slot, name };
          }

          case "recall_mix_snapshot": {
            let sid = String(args.snapshotId || "");
            if (!sid) {
              const slotName = args.name === "B" ? "B" : "A";
              sid = cur.mix.snapshots.find((sn) => sn.name === slotName)?.id || "";
            }
            const snapshot = cur.mix.snapshots.find((sn) => sn.id === sid);
            if (!snapshot) throw new Error("Mix snapshot not found.");
            setDawTracks((prev) =>
              prev.map((t) => {
                const saved = snapshot.tracks.find((sn) => sn.id === t.id);
                return saved
                  ? {
                      ...t,
                      volume: saved.volume,
                      pan: saved.pan,
                      stereoWidth: saved.stereoWidth,
                      muted: saved.muted,
                      solo: saved.solo,
                    }
                  : t;
              })
            );
            setMix((prev) => {
              const restored = ensureMixState(
                {
                  ...prev,
                  strips: snapshot.strips,
                  master: snapshot.master,
                  returns: snapshot.returns || prev.returns,
                  routing: snapshot.routing ?? prev.routing,
                },
                dawRef.current.tracks
              );
              return {
                ...prev,
                strips: restored.strips,
                master: { ...snapshot.master },
                returns: restored.returns,
                routing: restored.routing,
                activeSnapshotId: snapshot.id,
              };
            });
            flashStatus(`MCP: recalled mix snapshot "${snapshot.name}"`);
            return { snapshotId: snapshot.id, name: snapshot.name, master: snapshot.master };
          }


          // --- Composition tools: chord track, transforms, grooves, drums ---
          case "get_chord_track": {
            return {
              chordTrack: cur.chordTrack,
              padMode: cur.chordTrack.padMode,
              pads: padChords(cur.chordTrack).map((pad) => ({
                index: pad.index,
                label: pad.label,
                symbol: pad.symbol,
                notes: pad.notes,
              })),
              progressions: PROGRESSION_PRESETS.map((p) => ({
                id: p.id,
                name: p.name,
                scale: p.scale,
                degrees: p.degrees,
                seventh: Boolean(p.seventh),
                description: p.description,
              })),
              chordSets: cur.chordTrack.sets.map((set) => ({
                id: set.id,
                name: set.name,
                key: set.key,
                scale: set.scale,
                chordCount: set.events.length,
              })),
            };
          }

          case "set_chord_track": {
            const next = handleSetChordTrack(args as any);
            return {
              key: next.key,
              scale: next.scale,
              enabled: next.enabled,
              padMode: next.padMode,
              chordCount: next.events.length,
              events: next.events,
            };
          }

          case "generate_chords": {
            const result = handleGenerateChords({
              ...(args as any),
              presetId:
                (args.presetId ? String(args.presetId) : undefined) ||
                (args.progression ? String(args.progression) : undefined),
            } as any);
            return result;
          }

          case "detect_chords": {
            const result = handleDetectChords(args as any);
            return result;
          }

          case "save_chord_set": {
            return handleSaveChordSet(args.name ? String(args.name) : undefined);
          }

          case "arpeggiate": {
            return handleComposeTransform({
              ...(args as any),
              op: "arp",
              trackId: args.trackId ? String(args.trackId) : undefined,
              startBeat: finiteArg(args.startBeat, NaN) || undefined,
              endBeat: finiteArg(args.endBeat, NaN) || undefined,
            });
          }

          case "strum_notes": {
            return handleComposeTransform({
              ...(args as any),
              op: "strum",
              trackId: args.trackId ? String(args.trackId) : undefined,
              startBeat: finiteArg(args.startBeat, NaN) || undefined,
              endBeat: finiteArg(args.endBeat, NaN) || undefined,
            });
          }

          case "note_repeat": {
            return handleComposeTransform({
              ...(args as any),
              op: "repeat",
              trackId: args.trackId ? String(args.trackId) : undefined,
              startBeat: finiteArg(args.startBeat, NaN) || undefined,
              endBeat: finiteArg(args.endBeat, NaN) || undefined,
            });
          }

          case "quantize_notes": {
            return handleComposeTransform({
              ...(args as any),
              op: "quantize",
              trackId: args.trackId ? String(args.trackId) : undefined,
              startBeat: finiteArg(args.startBeat, NaN) || undefined,
              endBeat: finiteArg(args.endBeat, NaN) || undefined,
            });
          }

          case "humanize_notes": {
            return handleComposeTransform({
              ...(args as any),
              op: "humanize",
              trackId: args.trackId ? String(args.trackId) : undefined,
              startBeat: finiteArg(args.startBeat, NaN) || undefined,
              endBeat: finiteArg(args.endBeat, NaN) || undefined,
            });
          }

          case "set_note_expression": {
            const field = String(args.field || "probability");
            const op =
              field === "ratchet"
                ? "ratchet"
                : field === "flam"
                  ? "flam"
                  : field === "swing"
                    ? "swing"
                    : "probability";
            return handleComposeTransform({
              ...(args as any),
              op,
              trackId: args.trackId ? String(args.trackId) : undefined,
              startBeat: finiteArg(args.startBeat, NaN) || undefined,
              endBeat: finiteArg(args.endBeat, NaN) || undefined,
            });
          }

          case "fit_notes_to_scale": {
            return handleComposeTransform({
              ...(args as any),
              op: "fitScale",
              trackId: args.trackId ? String(args.trackId) : undefined,
              startBeat: finiteArg(args.startBeat, NaN) || undefined,
              endBeat: finiteArg(args.endBeat, NaN) || undefined,
              root: finiteArg(args.root, cur.chordTrack.key),
              scale: args.scale ? String(args.scale) : cur.chordTrack.scale,
            });
          }

          case "extract_groove": {
            const template = handleExtractGroove({
              trackId: args.trackId ? String(args.trackId) : undefined,
              kind: args.kind === "drums" ? "drums" : args.kind === "synth" ? "synth" : undefined,
              sizeCells: finiteArg(args.sizeCells, 16),
              name: args.name ? String(args.name) : undefined,
              save: args.save !== false,
              fromBeat: finiteArg(args.fromBeat, NaN) || undefined,
              toBeat: finiteArg(args.toBeat, NaN) || undefined,
            });
            return { template, saved: args.save !== false };
          }

          case "apply_groove": {
            return handleApplyGroove({
              trackId: args.trackId ? String(args.trackId) : undefined,
              templateId: args.templateId ? String(args.templateId) : undefined,
              template: args.template && typeof args.template === "object" ? args.template : undefined,
              strength: typeof args.strength === "number" ? args.strength : undefined,
              timingAmount: typeof args.timingAmount === "number" ? args.timingAmount : undefined,
              velocityAmount:
                typeof args.velocityAmount === "number" ? args.velocityAmount : undefined,
              kind: args.kind === "drums" || args.kind === "synth" ? args.kind : undefined,
            });
          }

          case "list_grooves": {
            return {
              presets: GROOVE_PRESETS.map((preset) => ({
                id: preset.id,
                name: preset.name,
                sizeCells: preset.sizeCells,
                cells: preset.cells,
              })),
              saved: cur.grooveTemplates,
            };
          }

          case "set_drum_dynamics": {
            return handleSetDrumDynamics({
              trackId: args.trackId ? String(args.trackId) : undefined,
              lane: String(args.lane) as DrumLaneId,
              step: typeof args.step === "number" ? args.step : undefined,
              velocity: args.velocity as number | number[] | undefined,
              probability: args.probability as number | number[] | undefined,
              offsetSteps: args.offsetSteps as number | number[] | undefined,
            });
          }

          case "get_capabilities": {
            await libraryClient.init();
            return {
              ...capabilitySnapshot(),
              catalog: libraryClient.getStats(),
              route: { activeTab: cur.activeTab, projectBpm: cur.projectBpm, bars: cur.dawBars },
            };
          }

          case "get_runtime_stats":
            return {
              ...audioEngine.getRuntimeStats(),
              arrangement: {
                tracks: cur.dawTracks.length,
                events: cur.dawTracks.reduce((n, t) => n + (t.events?.length || 0), 0),
                synthNotes: cur.dawTracks.reduce((n, t) => n + (t.synthSteps?.length || 0), 0),
                clips: cur.dawTracks.reduce((n, t) => n + (t.clips?.length || 0), 0),
                automationLanes: cur.automation.length,
                markers: cur.markers.length,
              },
            };

          case "get_project_summary": {
            const totalBeats = meterTotalBeats(cur.dawBars, cur.timeSignature);
            const range = tempoMapRange(cur.tempoMap, cur.projectBpm);
            return {
              projectBpm: cur.projectBpm,
              tempoMap: cur.tempoMap,
              tempo: {
                min: range.min,
                max: range.max,
                points: cur.tempoMap.length,
                fixed: isConstantTempoMap(cur.tempoMap, cur.projectBpm),
                durationSec: Number(
                  tempoMapDurationSeconds(cur.tempoMap, totalBeats, cur.projectBpm).toFixed(3)
                ),
              },
              bars: cur.dawBars,
              timeSignature: cur.timeSignature,
              totalBeats,
              audioDurationSec: cur.buffer ? Number(cur.buffer.duration.toFixed(3)) : 0,
              sliceCount: cur.slices.length,
              drumKit: cur.drumKit,
              swing: cur.swing,
              tracks: cur.dawTracks.map((t) => ({
                id: t.id,
                name: t.name,
                type: t.type,
                volume: t.volume,
                pan: t.pan,
                muted: t.muted,
                solo: t.solo,
                fxBusId: resolveEffectiveFxBusId(t, cur.fxBuses),
                sendToFx: Boolean(t.sendToFx),
                explicitFxBusId: t.fxBusId,
                events: t.events?.length || 0,
                synthNotes: t.synthSteps?.length || 0,
                clips: t.clips?.length || 0,
              })),
              fxBuses: cur.fxBuses.map((b) => ({ id: b.id, name: b.name, muted: b.muted, nodes: b.graph.nodes.length })),
              routing: (() => {
                const plan = computeRoutingPlan(cur.dawTracks, cur.mix);
                return {
                  groups: plan.routing.groups.map((g) => ({ id: g.id, name: g.name, volume: g.volume, muted: g.muted, solo: g.solo })),
                  vcas: plan.routing.vcas.map((v) => ({ id: v.id, name: v.name, gainDb: v.gainDb, members: v.memberIds.length })),
                  connections: plan.routing.connections.length,
                  laneConnections: plan.routing.laneConnections.length,
                  pdcLatencySamples: plan.totalLatencySamples,
                };
              })(),
              controllers: cur.controllers.length,
              automationLanes: cur.automation.length,
              automationMode: cur.automationMode,
              automationClips: cur.automationClips.length,
              macros: cur.macros.length,
              modRoutes: cur.modRoutes.length,
              parameterLinks: cur.parameterLinks.length,
              chordTrack: {
                enabled: cur.chordTrack.enabled,
                key: cur.chordTrack.key,
                scale: cur.chordTrack.scale,
                chords: cur.chordTrack.events.length,
                padMode: cur.chordTrack.padMode,
              },
              chordSets: cur.chordTrack.sets.length,
              grooveTemplates: cur.grooveTemplates.length,
              drumDynamicsTracks: cur.dawTracks.filter((t) => t.drumDynamics).length,
              markers: cur.markers.length,
              templates: ARRANGEMENT_TEMPLATES.length,
            };
          }

          case "validate_project":
            return validateProjectState({
              bpm: cur.projectBpm,
              tempoMap: cur.tempoMap,
              bars: cur.dawBars,
              slices: cur.slices,
              tracks: cur.dawTracks,
              fxBuses: cur.fxBuses,
              routing: cur.mix.routing,
              controllers: cur.controllers,
              automation: cur.automation,
              automationClips: cur.automationClips,
              macros: cur.macros,
              modRoutes: cur.modRoutes,
              parameterLinks: cur.parameterLinks,
              chordTrack: cur.chordTrack,
              markers: cur.markers,
              loopRegion: cur.loopRegion,
              quantize: cur.quantize,
              hasAudio: Boolean(cur.buffer),
              launcher: {
                scenes: cur.launcherScenes,
                quantizeBeats: cur.launcherQuantize,
                performanceMode: cur.launcherPerformanceMode,
              },
            });

          case "get_automation":
            return {
              controllers: cur.controllers,
              automation: cur.automation,
              automationMode: cur.automationMode,
              automationClips: cur.automationClips,
              macros: cur.macros,
              modRoutes: cur.modRoutes,
              parameterLinks: cur.parameterLinks,
              lanesAvailable: true,
              params: ["volume", "pan", "filterCutoff", "send"],
            };

          case "get_tempo_map": {
            const totalBeats = meterTotalBeats(cur.dawBars, cur.timeSignature);
            const range = tempoMapRange(cur.tempoMap, cur.projectBpm);
            return {
              projectBpm: cur.projectBpm,
              points: cur.tempoMap,
              minBpm: range.min,
              maxBpm: range.max,
              fixed: isConstantTempoMap(cur.tempoMap, cur.projectBpm),
              totalBeats,
              durationSec: Number(
                tempoMapDurationSeconds(cur.tempoMap, totalBeats, cur.projectBpm).toFixed(3)
              ),
              currentBpm: Number(
                tempoAtBeat(cur.tempoMap, playheadStore.getSnapshot().beat, cur.projectBpm).toFixed(3)
              ),
            };
          }

          case "set_tempo_map": {
            const totalBeats = meterTotalBeats(cur.dawBars, cur.timeSignature);
            const bpm = clampProjectBpm(
              typeof args.bpm === "number" ? args.bpm : cur.projectBpm,
              cur.projectBpm
            );
            const rawPoints = Array.isArray(args.points) ? args.points : [];
            if (args.clear === true || rawPoints.length === 0) {
              pushUndoSnapshot();
              setTempoMapStateRaw(null);
              if (typeof args.bpm === "number") {
                setProjectBpm(bpm);
                audioEngine.setBpm(bpm, cur.fxGraph);
              }
              return {
                cleared: true,
                projectBpm: bpm,
                points: normalizeTempoMap([], bpm, totalBeats),
                fixed: true,
              };
            }
            const points = rawPoints
              .map((point: any) => ({
                beat: Number(point?.beat ?? 0),
                bpm: Number(point?.bpm ?? bpm),
                curve: point?.curve === "step" ? ("step" as const) : ("linear" as const),
              }))
              .filter((point: any) => Number.isFinite(point.beat) && Number.isFinite(point.bpm));
            if (points.length === 0) {
              throw new Error("set_tempo_map requires points[{beat,bpm,curve}] or clear:true.");
            }
            pushUndoSnapshot();
            if (typeof args.bpm === "number") {
              setProjectBpm(bpm);
              audioEngine.setBpm(bpm, cur.fxGraph);
            }
            applyTempoMap(points, { bpm, totalBeats });
            const normalized = normalizeTempoMap(points, bpm, totalBeats);
            const range = tempoMapRange(normalized, bpm);
            flashStatus(
              `MCP: tempo map — ${normalized.length} point${
                normalized.length === 1 ? "" : "s"
              } (${range.min}–${range.max} BPM)`
            );
            return {
              cleared: false,
              projectBpm: bpm,
              points: normalized,
              minBpm: range.min,
              maxBpm: range.max,
              fixed: isConstantTempoMap(normalized, bpm),
              totalBeats,
              durationSec: Number(
                tempoMapDurationSeconds(normalized, totalBeats, bpm).toFixed(3)
              ),
            };
          }

          case "list_markers":
            return {
              markers: [...cur.markers].sort((a, b) => a.beat - b.beat),
              totalBeats: meterTotalBeats(cur.dawBars, cur.timeSignature),
            };

          case "list_saved_sessions": {
            const sessions = await listSavedSessions();
            setSavedSessions(sessions);
            const groups = groupSavedSessions(sessions).map((group) => ({
              key: group.key,
              name: group.latest.name,
              latestId: group.latest.id,
              latestVersion: group.latest.version,
              versionCount: group.versions.length,
              latestSavedAt: group.latest.savedAt,
              versions: group.versions.map((version) => ({
                id: version.id,
                version: version.version,
                savedAt: version.savedAt,
                previousVersionId: version.previousVersionId,
              })),
            }));
            return { sessions, groups };
          }

          case "save_named_session": {
            const name = String(
              args.name || `${cur.track.name || "DAWgify Session"} (${cur.projectBpm} BPM)`
            ).trim();
            if (!name) throw new Error("save_named_session requires a non-empty name.");
            const existing = await listSavedSessions();
            const plan = planSessionVersion(existing, name);
            const snap = await buildFullSessionRef.current(plan.id, plan.name);
            snap.version = plan.version;
            snap.versionGroup = plan.versionGroup;
            snap.previousVersionId = plan.previousVersionId;
            const saved = await saveSessionRecord(snap);
            if (!saved) {
              throw new Error(
                "Could not save session — persistent session storage is unavailable or unwritable."
              );
            }
            setSavedSessions(await listSavedSessions());
            setActiveSession({
              id: plan.id,
              name: plan.name,
              version: plan.version,
              savedAt: plan.savedAt,
            });
            setSessionDirty(false);
            flashStatus(`Saved session "${plan.name}" v${plan.version}`);
            return {
              ok: true,
              id: plan.id,
              name: plan.name,
              version: plan.version,
              versionGroup: plan.versionGroup,
              previousVersionId: plan.previousVersionId,
              saved: true,
            };
          }

          case "load_named_session": {
            const sessions = await listSavedSessions();
            const wantedId = typeof args.id === "string" ? args.id : "";
            const wantedName = typeof args.name === "string" ? args.name.trim() : "";
            const wantedVersion =
              typeof args.version === "number" && Number.isFinite(args.version)
                ? Math.max(1, Math.round(args.version))
                : null;
            let match = wantedId ? sessions.find((s) => s.id === wantedId) : undefined;
            if (!match && wantedName) {
              const group = sessionVersionGroup(wantedName);
              const versions = sessions
                .filter(
                  (s) =>
                    s.versionGroup === group ||
                    s.name.trim().toLowerCase() === wantedName.toLowerCase()
                )
                .sort((a, b) => b.version - a.version || b.savedAt - a.savedAt);
              match =
                (wantedVersion != null
                  ? versions.find((s) => s.version === wantedVersion)
                  : versions[0]) || undefined;
            }
            if (!match) {
              throw new Error(
                `Session not found${wantedId ? ` (id '${wantedId}')` : wantedName ? ` (name '${args.name}'${wantedVersion ? ` v${wantedVersion}` : ""})` : ""}. Use list_saved_sessions first.`
              );
            }
            const sess = await loadSessionRecord(match.id);
            if (!sess) throw new Error(`Could not read session '${match.id}' from persistent storage.`);
            pushUndoSnapshot();
            suppressSessionDirtyRef.current = true;
            await applyFullSessionRef.current(sess, `Loaded session "${sess.name}"${match.version > 1 ? ` v${match.version}` : ""}`);
            setSavedSessions(await listSavedSessions());
            setActiveSession({
              id: match.id,
              name: sess.name,
              version: match.version,
              savedAt: sess.savedAt,
            });
            setSessionDirty(false);
            window.setTimeout(() => {
              suppressSessionDirtyRef.current = false;
            }, 400);
            return {
              ok: true,
              id: match.id,
              name: sess.name,
              version: match.version,
              bars: sess.bars,
            };
          }

          case "delete_named_session": {
            const sessions = await listSavedSessions();
            const wantedId = typeof args.id === "string" ? args.id : "";
            const wantedName = typeof args.name === "string" ? args.name.trim() : "";
            const allVersions = args.allVersions === true;
            const wantedVersion =
              typeof args.version === "number" && Number.isFinite(args.version)
                ? Math.max(1, Math.round(args.version))
                : null;
            let matches = wantedId
              ? sessions.filter((s) => s.id === wantedId)
              : wantedName
                ? sessions
                    .filter(
                      (s) =>
                        s.versionGroup === sessionVersionGroup(wantedName) ||
                        s.name.trim().toLowerCase() === wantedName.toLowerCase()
                    )
                    .sort((a, b) => b.version - a.version || b.savedAt - a.savedAt)
                : [];
            if (!wantedId && wantedName && !allVersions) {
              matches =
                wantedVersion != null
                  ? matches.filter((s) => s.version === wantedVersion)
                  : matches.slice(0, 1);
            }
            if (matches.length === 0) {
              throw new Error("Session not found. Use list_saved_sessions first.");
            }
            for (const match of matches) await deleteSessionRecord(match.id);
            setSavedSessions(await listSavedSessions());
            if (activeSessionRef.current && matches.some((m) => m.id === activeSessionRef.current?.id)) {
              setActiveSession(null);
            }
            flashStatus(
              matches.length === 1
                ? `Deleted saved session "${matches[0].name}" v${matches[0].version}`
                : `Deleted ${matches.length} versions of "${matches[0].name}"`
            );
            return {
              ok: true,
              deleted: matches.map((m) => m.id),
              name: matches[0].name,
              count: matches.length,
            };
          }

          case "export_project_json": {
            const includeAudio = args.includeAudio !== false;
            const legacyInUse = cur.dawTracks.some(
              (t) =>
                t.type === "sampler" &&
                !t.noSample &&
                (!t.assetId || t.assetId === LEGACY_ASSET_ID)
            );
            const assets = projectAssets.list().filter(
              (a) => a.assetId !== LEGACY_ASSET_ID || legacyInUse || projectAssets.hasAudio(a.assetId)
            );
            const assetAudio: Record<string, string> = {};
            if (includeAudio) {
              for (const asset of assets) {
                if (asset.assetId === LEGACY_ASSET_ID && !legacyInUse) continue;
                const buf = projectAssets.getBuffer(asset.assetId);
                if (!buf) continue;
                try {
                  assetAudio[asset.assetId] = await audioBufferToWavBase64(buf);
                } catch {}
              }
            }
            const payload = {
              version: SESSION_SCHEMA_VERSION,
              schemaVersion: SESSION_SCHEMA_VERSION,
              savedAt: Date.now(),
              track: cur.track,
              projectBpm: cur.projectBpm,
              playbackSpeed: cur.playbackSpeed,
              bars: cur.dawBars,
              loopRegion: cur.loopRegion,
              swing: cur.swing,
              drumKit: cur.drumKit,
              slices: cur.slices,
              tracks: cur.dawTracks,
              selectedTrackId: cur.selectedTrackId,
              fxGraph: cur.fxGraph,
              fxBuses: cur.fxBuses,
              activeFxBusId: cur.activeFxBusId,
              controllers: cur.controllers,
              automation: cur.automation,
              markers: cur.markers,
              timeSignature: cur.timeSignature,
              countInBars: cur.countInBars,
              mix: cur.mix,
              assets,
              assetAudio,
            };
            const safeName = (cur.track.name || "DAWgify").replace(/[^a-z0-9]+/gi, "_");
            const projectJson = JSON.stringify(payload, null, 2);
            return {
              ok: true,
              filename: `${safeName}.dawgify.json`,
              bytes: projectJson.length,
              assets: assets.length,
              embeddedAudio: includeAudio,
              projectJson,
            };
          }

          case "load_project_json": {
            const jsonText = typeof args.json === "string" ? args.json : "";
            if (!jsonText) throw new Error("load_project_json requires json text or filePath.");
            try {
              JSON.parse(jsonText);
            } catch (err) {
              throw new Error(`Project JSON is not valid JSON: ${String((err as Error)?.message || err)}`);
            }
            const file = new File([jsonText], "project.dawgify.json", {
              type: "application/json",
            });
            await handleLoadProjectJsonRef.current(file);
            return { ok: true, loaded: true, bytes: jsonText.length };
          }

          case "set_project_info": {
            const patch: Partial<TrackMetadata> = {};
            if (typeof args.name === "string" && args.name.trim()) patch.name = args.name.trim();
            if (typeof args.artist === "string" && args.artist.trim()) patch.artist = args.artist.trim();
            if (typeof args.key === "string" && args.key.trim()) patch.key = args.key.trim();
            if (typeof args.bpm === "number" && Number.isFinite(args.bpm)) {
              patch.bpm = Math.max(40, Math.min(240, Math.round(args.bpm)));
            }
            setTrack((prev) => ({ ...prev, ...patch }));
            if (patch.name) flashStatus(`Project: ${patch.name}`);
            return { updated: true, patch };
          }

          case "list_templates":
            return {
              templates: ARRANGEMENT_TEMPLATES.map((t) => ({
                id: t.id,
                name: t.name,
                description: t.description,
                bpm: t.bpm,
                bars: t.bars,
                swing: t.swing,
                timeSignature: t.timeSignature,
                markers: t.markers.length,
                drumKit: t.drumKit,
              })),
            };

          default:
            throw new Error(`Unknown action '${action}'`);
        }
      },
      (connected) => {
        setAgentConnected(connected);
        if (connected) {
          setBridgeOnline(true);
          client.pushState(buildStateSnapshot());
        }
      }
    );

    agentClientRef.current = client;
    client.start();
    return () => {
      clearSequenceTimers();
      client.stop();
      agentClientRef.current = null;
    };
  }, [
    buildStateSnapshot,
    clearSequenceTimers,
    pushUndoSnapshot,
    flashStatus,
    handleLibrarySampleLoaded,
    handleLibraryKitLoaded,
    handleLibraryLaneLoaded,
  ]);

  /* ------------------------------------------------------------------ */
  /* UX workstream: shared actions, templates, palette, tips             */
  /* ------------------------------------------------------------------ */

  const rerunSlice = (mode: "transients" | "beat1" | "beat2" | "equal16" | "equal32") => {
    const buf = activeBufferRef.current;
    if (!buf) {
      flashStatus("Load or capture audio before slicing");
      return;
    }
    let next: Slice[];
    if (mode === "transients") next = sliceByTransients(buf, sensitivity, layout);
    else if (mode === "beat1") next = sliceByBpm(buf.duration, track.bpm, 1, layout);
    else if (mode === "beat2") next = sliceByBpm(buf.duration, track.bpm, 2, layout);
    else next = sliceEqual(buf.duration, mode === "equal16" ? 16 : 32, layout);
    commitSlices(next);
    setSelectedSliceId(next[0]?.id || null);
    flashStatus(`Sliced into ${next.length} chops`);
  };

  const handleLoadDrumKitByName = useCallback(
    async (kitName: string) => {
      const ctx = audioEngine.ensureContext();
      const count = await loadDrumKitFromHub(ctx, BRIDGE_URL, kitName);
      setDrumKit(kitName);
      setDrumKitLanes({});
      flashStatus(
        kitName === "synth" ? "Switched to built-in synth drums" : `Loaded ${kitName} WAV kit (${count} samples)`
      );
    },
    [flashStatus]
  );

  const handleAddFxBus = useCallback(() => {
    pushUndoSnapshot();
    const id = `fx-${Date.now().toString(36)}`;
    const nextBus: FxBus = {
      id,
      name: `FX Bus ${fxBuses.length + 1}`,
      color: "#34d399",
      volume: 0.9,
      muted: false,
      graph: JSON.parse(JSON.stringify(FX_PRESETS[0].graph)),
    };
    setFxBuses((prev) => [...prev, nextBus]);
    setActiveFxBusId(id);
    setFxGraph(nextBus.graph);
    flashStatus(`Added ${nextBus.name}`);
  }, [fxBuses.length, pushUndoSnapshot, flashStatus]);

  const handleAddController = useCallback(() => {
    pushUndoSnapshot();
    const id = `ctrl-${Date.now().toString(36)}`;
    const target = dawTracks.find((t) => t.id === selectedTrackId) || dawTracks[0];
    setControllers((prev) => [
      ...prev,
      {
        id,
        name: `LFO ${prev.length + 1}`,
        enabled: true,
        wave: "pump",
        rateBeats: 1,
        depth: 0.45,
        targetTrackId: target?.id || "trk-synth-2",
        targetParam: "volume",
      },
    ]);
    flashStatus("Added LFO controller — edit it in the Sequencer tab");
  }, [dawTracks, selectedTrackId, pushUndoSnapshot, flashStatus]);

  const toggleFxBusMute = useCallback(() => {
    const bus = fxBuses.find((b) => b.id === activeFxBusId);
    if (!bus) return;
    setFxBuses((prev) => prev.map((b) => (b.id === bus.id ? { ...b, muted: !b.muted } : b)));
    flashStatus(`${bus.name} ${bus.muted ? "unmuted" : "muted"}`);
  }, [fxBuses, activeFxBusId, flashStatus]);

  const selectTrackByOffset = (delta: number) => {
    if (dawTracks.length === 0) return;
    const index = dawTracks.findIndex((t) => t.id === selectedTrackId);
    const next = dawTracks[(index + delta + dawTracks.length) % dawTracks.length];
    if (next) {
      setSelectedTrackId(next.id);
      flashStatus(`Selected track: ${next.name}`);
    }
  };

  const toggleSelectedTrackMute = () => {
    const track = dawTracks.find((t) => t.id === selectedTrackId);
    if (!track) return;
    setDawTracks((prev) => prev.map((t) => (t.id === track.id ? { ...t, muted: !t.muted } : t)));
    flashStatus(`${track.name} ${track.muted ? "unmuted" : "muted"}`);
  };

  const toggleSelectedTrackSolo = () => {
    const track = dawTracks.find((t) => t.id === selectedTrackId);
    if (!track) return;
    setDawTracks((prev) => prev.map((t) => (t.id === track.id ? { ...t, solo: !t.solo } : t)));
    flashStatus(`${track.name} ${track.solo ? "unsoloed" : "soloed"}`);
  };

  const duplicateSelectedTrack = () => {
    const orig = dawTracks.find((t) => t.id === selectedTrackId);
    if (!orig) return;
    pushUndoSnapshot();
    const dup: DawTrack = {
      ...JSON.parse(JSON.stringify(orig)),
      id: `trk-${orig.type}-${Date.now().toString(36)}`,
      name: `${orig.name} Copy`,
    };
    setDawTracks((prev) => [...prev, dup]);
    setSelectedTrackId(dup.id);
    flashStatus(`Duplicated ${orig.name}`);
  };

  const applyTemplate = (id: TemplateId) => {
    const template = getTemplate(id);
    pushUndoSnapshot();
    applyTemplateCore({
      id: template.id,
      name: template.name,
      bpm: template.bpm,
      bars: template.bars,
      swing: 0,
      timeSignature: { numerator: 4, denominator: 4 },
      markers: [],
      build: template.build,
    });
    setActiveTab("sequencer");
    flashStatus(`Template "${template.name}" loaded — ${template.bpm} BPM, ${template.bars} bars`);
    pushToast({
      kind: "success",
      message:
        template.needsSample
          ? `"${template.name}" is ready — capture or import audio to fill Main Chops. Ctrl+Z restores the previous arrangement.`
          : `"${template.name}" is ready — press Space to hear it. Ctrl+Z restores the previous arrangement.`,
    });
  };

  const cycleAccent = () => {
    const index = ACCENTS.findIndex((a) => a.id === prefs.accent);
    const next = ACCENTS[(index + 1) % ACCENTS.length];
    updatePreferences({ accent: next.id });
    flashStatus(`Accent: ${next.label}`);
  };

  const resetLayout = () => {
    resetPanelLayout();
    updatePreferences({ collapsed: {} });
    flashStatus("Panel layout reset");
  };

  const hasArrangement = useMemo(
    () =>
      dawTracks.some((t) => {
        if ((t.events?.length || 0) > 0) return true;
        if ((t.synthSteps?.length || 0) > 0) return true;
        if (t.drumGrid) return Object.values(t.drumGrid).some((row) => row.some(Boolean));
        return false;
      }),
    [dawTracks]
  );

  const activeTip = selectContextualTip(
    {
      hasBuffer: Boolean(buffer),
      sliceCount: slices.length,
      hasArrangement,
      activeTab,
      controllerCount: controllers.length,
      isCapturing: isCapturingSpotify,
    },
    prefs.dismissedTips
  );

  const runTipAction = (actionLabel: string) => {
    if (!activeTip) return;
    dismissTip(activeTip.id);
    switch (activeTip.action) {
      case "slice":
        rerunSlice("transients");
        break;
      case "sequencer":
        setActiveTab("sequencer");
        break;
      case "addLfo":
        handleAddController();
        break;
      case "palette":
        setPaletteOpen(true);
        break;
      case "help":
        setHelpOpen(true);
        break;
    }
    void actionLabel;
  };

  const runCommand = (command: CommandDef) => {
    pushRecentCommand(command.id);
    announce(`Running ${command.title}`);
    command.run();
  };

  const paletteCommands = useMemo(
    () =>
      paletteOpen
        ? buildCommands({
            activeTab,
            setTab: (tab) => setActiveTab(tab),
            isPlaying: isDawPlaying,
            isRecordingPattern,
            isPreviewing,
            isLoopEnabled: loopRegion.enabled,
            isMetronomeOn: metronome,
            togglePlay: handleToggleDawPlay,
            stopRewind: handleStopRewind,
            toggleLoop: () => setLoopRegion((lr) => ({ ...lr, enabled: !lr.enabled })),
            toggleMetronome: () => setMetronome((m) => !m),
            tapTempo: handleTapTempo,
            toggleRecordPattern: handleToggleRecordPattern,
            togglePreview: () => {
              if (!activeBufferRef.current) return;
              const playing = audioEngine.togglePreview(0, activeBufferRef.current);
              setIsPreviewing(playing);
              flashStatus(playing ? "Previewing — Shift+Space chops at the playhead" : "Preview stopped");
            },
            panic: () => {
              audioEngine.stopAllVoices();
              audioEngine.stopPreview();
              setIsPreviewing(false);
              flashStatus("All voices stopped");
            },
            isCapturing: isCapturingSpotify,
            isLiveFx,
            isIsolating,
            bridgeOnline,
            toggleCapture: handleToggleSpotifyCapture,
            syncTrack: handleSyncSpotifyTrack,
            toggleLiveFx: handleToggleLiveFx,
            isolateVocals: () => {
              void handleIsolateStem("vocals");
            },
            loadDemo: handleLoadDemo,
            openImport: () => fileInputRef.current?.click(),
            toggleJamRecord: handleToggleJamRecord,
            isRecordingJam,
            openPopout: () => {
              const url = `${BRIDGE_URL}/app`;
              window.open(url, "DAWgifyStudio", "width=1460,height=920,menubar=no,toolbar=no");
              flashStatus(`Opened standalone window (${url})`);
            },
            hasBuffer: Boolean(activeBuffer),
            hasSelection: Boolean(selectedSlice),
            sliceTransients: () => rerunSlice("transients"),
            sliceOneBeat: () => rerunSlice("beat1"),
            sliceHalfBar: () => rerunSlice("beat2"),
            slice16: () => rerunSlice("equal16"),
            slice32: () => rerunSlice("equal32"),
            insertSliceAtPlayhead: () => {
              const t = audioEngine.getCurrentPlayheadSec();
              if (t === null) {
                flashStatus("Start preview first — then insert a chop at the playhead");
                return;
              }
              insertSliceAt(t);
              flashStatus(`Inserted a chop at ${t.toFixed(2)}s`);
            },
            deleteSelectedSlice: () => {
              if (selectedSlice) {
                handleDeleteSlice(selectedSlice.id);
                flashStatus(`Deleted ${selectedSlice.name}`);
              }
            },
            exportSelectedSlice: () => {
              if (selectedSlice) void handleExportSlice(selectedSlice);
            },
            loadDrumKit: handleLoadDrumKitByName,
            importCustomKit: () => kitInputRef.current?.click(),
            setDrumPattern: (pattern) => {
              setDrumPattern(pattern);
              audioEngine.setDrumPattern(pattern);
              flashStatus(`Drum pattern: ${pattern}`);
            },
            addFxBus: handleAddFxBus,
            toggleFxBusMute,
            addLfo: handleAddController,
            selectTrackByOffset,
            toggleSelectedTrackMute,
            toggleSelectedTrackSolo,
            duplicateSelectedTrack,
            saveProject: handleSaveProjectJson,
            openProject: () => projectInputRef.current?.click(),
            saveNamedSession: handleSaveNamedSession,
            undo: handleUndo,
            redo: handleRedo,
            canUndo: undoStack.length > 0,
            canRedo: redoStack.length > 0,
            bounceWav: handleBounceBeatWav,
            keysLocked: lockSpotifyKeys,
            toggleKeysLock: () => {
              setLockSpotifyKeys((v) => !v);
              flashStatus(lockSpotifyKeys ? "Spotify shortcuts released" : "Spotify shortcuts locked to DAWgify");
            },
            toggleControlsStrip: () => setCollapsed("controls", !controlsCollapsed),
            controlsCollapsed,
            toggleHelpPanel: () => setHelpOpen((open) => !open),
            helpOpen,
            cycleAccent,
            toggleReducedMotion: () => updatePreferences({ reducedMotion: !prefs.reducedMotion }),
            reducedMotion: prefs.reducedMotion,
            toggleHighContrast: () => updatePreferences({ highContrast: !prefs.highContrast }),
            highContrast: prefs.highContrast,
            resetLayout,
            applyTemplate,
            openShortcuts: () => setShortcutsOpen(true),
            openTour: () => setTourOpen(true),
          })
        : [],
    // The palette is modal: it only needs a fresh snapshot when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paletteOpen]
  );

  const onTabListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    if (tabs.length === 0) return;
    e.preventDefault();
    const currentIndex = Math.max(
      0,
      tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true")
    );
    let nextIndex = currentIndex;
    if (e.key === "ArrowLeft") nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    else if (e.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabs.length;
    else if (e.key === "Home") nextIndex = 0;
    else if (e.key === "End") nextIndex = tabs.length - 1;
    const nextTab = tabs[nextIndex];
    const tabId = nextTab.dataset.tab as WorkspaceTab | undefined;
    if (tabId) setActiveTab(tabId);
    nextTab.focus();
  };

  return (
    <div
      className="cl-root"
      aria-busy={Boolean(busyLabel)}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("application/x-dawgify-asset")) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }
      }}
      onDrop={handleLibraryDrop}
    >
      <button
        className="cl-skip-link"
        onClick={() => {
          const panel = document.getElementById("cl-workspace-panel");
          panel?.focus();
        }}
      >
        Skip to workspace
      </button>      {/* Spicetify Lucid-style dynamic blurred cover-art / Mica ambient backdrop */}
      <div
        className="cl-lucid-backdrop"
        style={
          track.coverUrl
            ? { backgroundImage: `url(${track.coverUrl})` }
            : undefined
        }
      />
      <div className="cl-lucid-scrim" />

      {/* Top Studio Transport Header */}
      <header className="cl-topbar">
        <div className="cl-brand">
          <div className="cl-logo">
            <IconWave size={16} />
          </div>
          <div className="cl-brand-text">
            <div className="cl-brand-name">
              DAWgify
              {agentConnected && (
                <span
                  className="cl-hub-dot"
                  title="Local Hub connected (Audio Capture & MCP ready)"
                />
              )}
            </div>
            <div
              className="cl-brand-sub cl-brand-session"
              data-testid="session-current"
              data-dirty={sessionDirty ? "true" : "false"}
              title={
                activeSession
                  ? `${activeSession.name} v${activeSession.version} — ${sessionDirty ? "modified since last save" : "saved"}`
                  : "No named session loaded — open More to save"
              }
            >
              <span
                className={`cl-brand-session-dot ${sessionDirty ? "is-dirty" : ""}`}
                aria-hidden="true"
              />
              <span className="cl-brand-session-name">
                {activeSession?.name || "Unsaved session"}
              </span>
              {activeSession?.version ? (
                <span className="cl-brand-session-version">v{activeSession.version}</span>
              ) : null}
              <span className="cl-brand-session-state">
                {activeSession ? (sessionDirty ? "Modified" : "Saved") : "Not saved"}
              </span>
            </div>
          </div>
        </div>

        <div className="cl-track-pill">
          {track.coverUrl && <img src={track.coverUrl} alt="" className="cl-cover" />}
          <div className="cl-track-meta">
            <div className="cl-track-title" title={track.name}>{track.name}</div>
            <div className="cl-track-artist">
              {track.artist} · <span className="cl-key-tag">{track.key}</span>
            </div>
          </div>
          <div className="cl-bpm-box">
            <label htmlFor="cl-project-bpm">BPM</label>
            <Tip label="Project tempo — independent of the sampled track's BPM">
              <input
                id="cl-project-bpm"
                type="number"
                min={40}
                max={240}
                value={projectBpm}
                aria-label="Project tempo in beats per minute"
                onChange={(e) => setProjectBpm(clampProjectBpm(e.target.value, projectBpm))}
              />
            </Tip>
          </div>
        </div>

        <div className="cl-capture-actions" data-tour="capture">
          <button
            className="cl-btn cl-topbar-icon"
            onClick={handleUndo}
            disabled={undoStack.length === 0}
            aria-label="Undo"
            title="Undo (Ctrl+Z)"
          >
            <IconUndo size={14} />
          </button>
          <button
            className="cl-btn cl-topbar-icon"
            onClick={handleRedo}
            disabled={redoStack.length === 0}
            aria-label="Redo"
            title="Redo (Ctrl+Y)"
          >
            <IconRedo size={14} />
          </button>
          <button
            className={`cl-btn ${isCapturingSpotify ? "cl-btn-rec-active" : "cl-btn-primary"}`}
            onClick={handleToggleSpotifyCapture}
            aria-pressed={isCapturingSpotify}
            aria-label={isCapturingSpotify ? "Stop Spotify capture" : "Capture Spotify audio"}
            title={bridgeOnline ? "Capture live Spotify audio via local bridge" : "Run `npm run bridge` to enable live Spotify capture"}
          >
            {isCapturingSpotify ? (
              <>
                <IconStop size={12} /> Stop Capture
              </>
            ) : (
              <>
                <IconRecord size={11} /> Capture{bridgeOnline ? "" : " (Offline)"}
              </>
            )}
          </button>

          <button
            className={`cl-btn ${isLiveFx ? "cl-btn-active" : ""}`}
            onClick={handleToggleLiveFx}
            aria-pressed={isLiveFx}
            aria-label="Toggle live FX on playing Spotify audio"
            title="Apply Node FX graph in real time to the live unrecorded Spotify song playing right now"
          >
            <IconRadio size={12} /> {isLiveFx ? "Live FX On" : "Live FX"}
          </button>
          {isLiveFx && (
            <input
              type="range"
              className="cl-mini-slider"
              min={0}
              max={1.4}
              step={0.05}
              value={liveFxGain}
              title="Live FX wet input level"
              onChange={(e) => {
                const v = Number(e.target.value);
                setLiveFxGain(v);
                audioEngine.setLiveFxGain(v);
              }}
            />
          )}
          {isLiveFx && (
            <EditableNumber
              value={liveFxGain}
              min={0}
              max={1.4}
              step={0.05}
              scale={100}
              suffix="%"
              ariaLabel="Live FX wet input level percentage"
              onChange={(v) => {
                setLiveFxGain(v);
                audioEngine.setLiveFxGain(v);
              }}
            />
          )}

          <details className="cl-capture-more">
            <summary className="cl-btn" title="More capture tools">More</summary>
            <div className="cl-capture-more-pop" role="menu" aria-label="Project and capture tools">
              <span className="cl-more-label">Project</span>
              <button className="cl-btn" onClick={() => void handleSaveNamedSession()} title="Save the full session including audio as a new version">
                Save Session
              </button>
              <button className="cl-btn" onClick={() => void handleBounceBeatWav()} title="Bounce the arrangement to a WAV file">
                <IconDownload size={12} /> Bounce WAV
              </button>
              <button className="cl-btn" onClick={handleLoadDemo}>
                Demo Loop
              </button>
              <span className="cl-more-sep" />
              <span className="cl-more-label">Capture</span>
              {isSpicetifyAvailable() ? (
                <button className="cl-btn" onClick={handleSyncSpotifyTrack} title="Sync current Spotify track BPM & Key">
                  <IconRefresh size={12} /> Sync
                </button>
              ) : null}
              <button className="cl-btn" onClick={() => fileInputRef.current?.click()} aria-label="Import an audio file">
                <IconUpload size={12} /> Import audio
              </button>
              <button
                className={`cl-btn ${isRecordingJam ? "cl-btn-rec-active" : ""}`}
                onClick={handleToggleJamRecord}
                aria-pressed={isRecordingJam}
                aria-label={isRecordingJam ? "Stop recording and save jam WAV" : "Record a live jam to WAV"}
                title="Record live keyboard performance through FX graph to WAV"
              >
                {isRecordingJam ? (
                  <>
                    <IconStop size={12} /> Save WAV
                  </>
                ) : (
                  <>
                    <IconRecord size={11} /> Record jam
                  </>
                )}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*"
                style={{ display: "none" }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleLoadFile(f);
                }}
              />
              <span className="cl-more-sep" />
              <span className="cl-more-label">Tracks</span>
              <button className="cl-btn" onClick={() => handleAddDawTrack("sampler")}>+ Sampler</button>
              <button className="cl-btn" onClick={() => handleAddDawTrack("drums")}>+ Drums</button>
              <button className="cl-btn" onClick={() => handleAddDawTrack("synth")}>+ Synth</button>
              <span className="cl-more-sep" />
              <span className="cl-more-label">Files</span>
              <button className="cl-btn" onClick={() => void handleSaveProjectJson()} title="Export project JSON (Ctrl+S)">
                Export JSON
              </button>
              <button className="cl-btn" onClick={() => projectInputRef.current?.click()} title="Import a saved .dawgify.json project">
                Import JSON
              </button>
              <button className="cl-btn" onClick={() => { void handleVerifyMultisample().catch(() => {}); }} title="Render two generated samples on two sampler tracks and verify playback">
                Test samples
              </button>
              <label className="cl-btn" style={{ cursor: "pointer" }} title="Import a Standard MIDI File into NovaSynth and drum tracks">
                Import MIDI
                <input
                  type="file"
                  accept=".mid,.midi,audio/midi,audio/x-midi"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleImportMidiFile(f);
                    e.target.value = "";
                  }}
                />
              </label>
              <button className="cl-btn" onClick={() => void handleExportMidi()} title="Export the arrangement as a Standard MIDI File">
                Export MIDI
              </button>
              <button
                className="cl-btn"
                onClick={() => setMidiPanelOpen(true)}
                title="MIDI CC learn, MPE, controller presets, monitor and clock sync"
                aria-haspopup="dialog"
              >
                MIDI Controllers
              </button>
            </div>
          </details>
          <span className="cl-capture-sep" aria-hidden="true" />
          <SessionMenu
            compact
            sessions={savedSessions}
            onLoad={handleLoadNamedSession}
            onDelete={handleDeleteNamedSession}
            onDeleteGroup={handleDeleteNamedSessionGroup}
          />
          <button
            className="cl-btn"
            onClick={() => setPaletteOpen(true)}
            aria-keyshortcuts="Control+K Meta+K"
            aria-haspopup="dialog"
            title="Search every action (Ctrl/Cmd+K)"
          >
            <IconCommand size={12} /> Commands
            <kbd className="cl-btn-kbd">{isMac ? "⌘K" : "Ctrl K"}</kbd>
          </button>

          <button
            className={`cl-btn ${midiEnabled ? "cl-btn-active" : ""}`}
            onClick={() => setMidiPanelOpen(true)}
            aria-haspopup="dialog"
            title="MIDI controllers, CC learn, MPE and clock sync"
          >
            MIDI
            {midiDevices.length > 0 ? <span className="cl-midi-count">{midiDevices.length}</span> : null}
          </button>

          <button
            className={`cl-btn ${helpOpen ? "cl-btn-active" : ""}`}
            data-tour="help"
            onClick={() => setHelpOpen((open) => !open)}
            aria-expanded={helpOpen}
            aria-controls="cl-help-panel"
            title="Help, shortcuts, templates and accessibility settings (?)"
          >
            <IconHelp size={13} /> Help
          </button>

          {/* Hidden inputs driven by the command palette */}
          <input
            ref={kitInputRef}
            type="file"
            multiple
            accept="audio/*"
            style={{ display: "none" }}
            aria-hidden="true"
            tabIndex={-1}
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void handleImportDrumKitFiles(e.target.files);
              }
            }}
          />
          <input
            ref={projectInputRef}
            type="file"
            accept=".json,application/json"
            style={{ display: "none" }}
            aria-hidden="true"
            tabIndex={-1}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleLoadProjectJson(f);
            }}
          />
        </div>
      </header>

      {/* Slicer & Groove Control Strip */}
      <div
        className={`cl-control-strip ${controlsCollapsed ? "is-collapsed" : ""}`}
        id="cl-control-strip"
        hidden={controlsCollapsed || samplePanelHidden}
      >
        <div className="cl-strip-group">
          <span className="cl-strip-label">Slice</span>
          <button
            className="cl-btn cl-btn-sm"
            disabled={!activeBuffer}
            onClick={() => rerunSlice("transients")}
            title="Slice at detected transient attacks"
          >
            Transients
          </button>
          <Tip label="Transient sensitivity — higher splits more, including noise">
            <input
              type="range"
              className="cl-mini-slider"
              min={0.15}
              max={0.95}
              step={0.05}
              value={sensitivity}
              aria-label="Transient sensitivity"
              onChange={(e) => setSensitivity(Number(e.target.value))}
            />
          </Tip>
          <EditableNumber
            value={sensitivity}
            min={0.15}
            max={0.95}
            step={0.05}
            scale={100}
            suffix="%"
            ariaLabel="Transient sensitivity percentage"
            onChange={setSensitivity}
          />
          <button
            className="cl-btn cl-btn-sm"
            disabled={!activeBuffer}
            onClick={() => rerunSlice("beat1")}
            title="Slice every beat"
          >
            1 Beat
          </button>
          <button
            className="cl-btn cl-btn-sm"
            disabled={!activeBuffer}
            onClick={() => rerunSlice("beat2")}
            title="Slice every half bar"
          >
            1/2 Bar
          </button>
          <button
            className="cl-btn cl-btn-sm"
            disabled={!activeBuffer}
            onClick={() => rerunSlice("equal16")}
            title="Slice into 16 equal chops"
          >
            16
          </button>
          <button
            className="cl-btn cl-btn-sm"
            disabled={!activeBuffer}
            onClick={() => rerunSlice("equal32")}
            title="Slice into 32 equal chops"
          >
            32
          </button>
          <button
            className={`cl-btn cl-btn-sm ${isIsolating ? "cl-btn-active" : ""}`}
            disabled={!activeBuffer || isIsolating}
            aria-busy={isIsolating}
            title="Isolate pure vocals using frontier BS-RoFormer GPU model (strips original drums & instruments)"
            onClick={() => {
              void handleIsolateStem("vocals");
            }}
          >
            {isIsolating ? "Isolating..." : "Isolate Vocals"}
          </button>
        </div>

        <div className="cl-strip-group">
          <span className="cl-strip-label">Pitch</span>
          <button className="cl-btn cl-btn-sm" onClick={() => handleBatchPitch(-2)} title="Shift all slices -2 semitones">
            −2st
          </button>
          <button className="cl-btn cl-btn-sm" onClick={() => handleBatchPitch(0)}>
            0
          </button>
          <button className="cl-btn cl-btn-sm" onClick={() => handleBatchPitch(2)} title="Shift all slices +2 semitones">
            +2st
          </button>
          <span className="cl-strip-label" style={{ marginLeft: 4 }}>Speed</span>
          <Tip label="Global sample speed — pitch follows unless a slice is pitch-locked">
            <input
              type="range"
              className="cl-mini-slider"
              min={0.5}
              max={1.5}
              step={0.05}
              value={playbackSpeed}
              aria-label="Global sample playback speed"
              onChange={(e) => {
                const v = Number(e.target.value);
                const speed = clampPlaybackSpeed(v);
                setPlaybackSpeed(speed);
                audioEngine.setPlaybackSpeed(speed);
              }}
            />
          </Tip>
          <EditableNumber
            value={playbackSpeed}
            min={0.5}
            max={1.5}
            step={0.05}
            format={(v) => `${v.toFixed(2)}x`}
            scale={1}
            suffix="x"
            ariaLabel="Global sample playback speed multiplier"
            onChange={(v) => {
              const speed = clampPlaybackSpeed(v);
              setPlaybackSpeed(speed);
              audioEngine.setPlaybackSpeed(speed);
            }}
          />
          <button
            className={`cl-btn cl-btn-sm ${isPreviewing ? "cl-btn-active" : ""}`}
            disabled={!activeBuffer}
            aria-pressed={isPreviewing}
            onClick={() => {
              const playing = audioEngine.togglePreview(0, activeBufferRef.current);
              setIsPreviewing(playing);
              if (playing) flashStatus("Previewing — press Shift+Space to drop slice markers");
            }}
          >
            {isPreviewing ? (
              <>
                <IconStop size={11} /> Stop
              </>
            ) : (
              <>
                <IconPlay size={11} /> Preview
              </>
            )}
          </button>
          <button
            className="cl-btn cl-btn-sm"
            onClick={() => {
              audioEngine.stopAllVoices();
              audioEngine.stopPreview();
              setIsPreviewing(false);
            }}
            title="Stop all voices (Esc)"
            aria-label="Panic — stop all voices"
          >
            Panic
          </button>
          <button
            className={`cl-btn cl-btn-sm ${lockSpotifyKeys ? "cl-btn-active" : ""}`}
            onClick={() => setLockSpotifyKeys((v) => !v)}
            aria-pressed={lockSpotifyKeys}
            aria-label={lockSpotifyKeys ? "Spotify keyboard shortcuts are locked; click to release" : "Spotify keyboard shortcuts pass through; click to lock"}
            title="Disable default Spotify keyboard shortcuts while inside DAWgify"
          >
            {lockSpotifyKeys ? <IconLock size={12} /> : <IconUnlock size={12} />}
            {lockSpotifyKeys ? "Keys Locked" : "Keys Free"}
          </button>
          <button
            className="cl-btn cl-btn-sm"
            onClick={() => {
              const url = `${BRIDGE_URL}/app`;
              window.open(url, "DAWgifyStudio", "width=1460,height=920,menubar=no,toolbar=no");
              flashStatus(`Opened standalone window (${url})`);
            }}
            title="Open DAWgify Studio in a standalone / popout window"
            aria-label="Open DAWgify Studio in a standalone window"
          >
            Popout ↗
          </button>
        </div>

        <div className="cl-strip-group">
          <span className="cl-strip-label">Groove</span>
          <select
            className="cl-select"
            aria-label="Drum backing pattern"
            value={drumPattern}
            onChange={(e) => {
              const p = e.target.value as DrumPattern;
              setDrumPattern(p);
              audioEngine.setDrumPattern(p);
            }}
          >
            <option value="off">Off</option>
            <option value="graduation">Graduation Bounce</option>
            <option value="dontoliver">Don Toliver 808</option>
            <option value="boombap">Boom-Bap</option>
            <option value="metronome">Metronome</option>
          </select>
          <input
            type="range"
            className="cl-mini-slider"
            min={0}
            max={1}
            step={0.05}
            value={drumVol}
            aria-label="Drum backing volume"
            title="Drum backing volume"
            onChange={(e) => {
              const v = Number(e.target.value);
              setDrumVol(v);
              audioEngine.setDrumVolume(v);
            }}
          />
          <EditableNumber
            value={drumVol}
            min={0}
            max={1}
            step={0.05}
            scale={100}
            suffix="%"
            ariaLabel="Drum backing volume percentage"
            onChange={(v) => {
              setDrumVol(v);
              audioEngine.setDrumVolume(v);
            }}
          />
        </div>
      </div>

      {/* Interactive Waveform Display */}
      <div className="cl-wave-host" hidden={samplePanelHidden}>
        <WaveformCanvas
          buffer={activeBuffer}
          slices={slices}
          selectedSliceId={selectedSliceId}
          activeSliceIds={activeSliceIds}
          bpm={projectBpm}
          onSelectSlice={setSelectedSliceId}
          onTriggerSlice={(s) => triggerSlice(s)}
          onUpdateSliceBounds={(id, start, end) => handleUpdateSlice(id, { start, end })}
          onInsertSliceAt={insertSliceAt}
          onFileDrop={handleLoadFile}
        />
        <ResizeHandle
          storageKey="waveform.height"
          cssVar="--cl-wave-h"
          defaultSize={136}
          min={72}
          max={400}
          axis="y"
          label="Resize waveform height"
        />
        {busyLabel && (
          <LoadingOverlay
            label={busyLabel}
            hint="Large captures and GPU stems can take a few seconds."
          />
        )}
      </div>

      {activeTip && (
        <TipBar
          tip={activeTip}
          onDismiss={() => dismissTip(activeTip.id)}
          onAction={() => runTipAction(activeTip.actionLabel)}
        />
      )}

      {/* Workspace Mode Switcher */}
      <div className="cl-tabs-bar">
        <div
          className="cl-tabs"
          role="tablist"
          aria-label="Workspace views"
          data-tour="tabs"
          onKeyDown={onTabListKeyDown}
        >
          <button
            role="tab"
            id="cl-tab-sampler"
            data-tab="sampler"
            aria-selected={activeTab === "sampler"}
            aria-controls="cl-workspace-panel"
            tabIndex={activeTab === "sampler" ? 0 : -1}
            className={`cl-tab ${activeTab === "sampler" ? "active" : ""}`}
            onClick={() => setActiveTab("sampler")}
          >
            <IconGrid size={13} /> Sampler
          </button>
          <button
            role="tab"
            id="cl-tab-library"
            data-tab="library"
            aria-selected={activeTab === "library"}
            aria-controls="cl-workspace-panel"
            tabIndex={activeTab === "library" ? 0 : -1}
            className={`cl-tab ${activeTab === "library" ? "active" : ""}`}
            onClick={() => setActiveTab("library")}
            title="Sample library — browse packs, preview, drag to load"
          >
            <IconLibrary size={13} /> Library
          </button>
          <button
            role="tab"
            id="cl-tab-analyze"
            data-tab="analyze"
            aria-selected={activeTab === "analyze"}
            aria-controls="cl-workspace-panel"
            tabIndex={activeTab === "analyze" ? 0 : -1}
            className={`cl-tab ${activeTab === "analyze" ? "active" : ""}`}
            onClick={() => setActiveTab("analyze")}
            title="Sample intelligence — BPM, beat grid, key, notes, groove, tags and collections"
          >
            <IconWave size={13} /> Analyze
          </button>
          <button
            role="tab"
            id="cl-tab-sequencer"
            data-tab="sequencer"
            aria-selected={activeTab === "sequencer"}
            aria-controls="cl-workspace-panel"
            tabIndex={activeTab === "sequencer" ? 0 : -1}
            className={`cl-tab ${activeTab === "sequencer" ? "active" : ""}`}
            onClick={() => setActiveTab("sequencer")}
          >
            <IconSequencer size={13} /> Sequencer
          </button>
          <button
            role="tab"
            id="cl-tab-patterns"
            data-tab="patterns"
            aria-selected={activeTab === "patterns"}
            aria-controls="cl-workspace-panel"
            tabIndex={activeTab === "patterns" ? 0 : -1}
            className={`cl-tab ${activeTab === "patterns" ? "active" : ""}`}
            onClick={() => setActiveTab("patterns")}
            title="Pattern library, pattern clips and scene launcher"
          >
            <IconGrid size={13} /> Patterns
          </button>
          <button
            role="tab"
            id="cl-tab-score"
            data-tab="score"
            aria-selected={activeTab === "score"}
            aria-controls="cl-workspace-panel"
            tabIndex={activeTab === "score" ? 0 : -1}
            className={`cl-tab ${activeTab === "score" ? "active" : ""}`}
            onClick={() => setActiveTab("score")}
            title="Score / notation editor with MIDI and MusicXML round-trip"
          >
            <IconScore size={13} /> Score
          </button>
          <button
            role="tab"
            id="cl-tab-pro"
            data-tab="pro"
            aria-selected={activeTab === "pro"}
            aria-controls="cl-workspace-panel"
            tabIndex={activeTab === "pro" ? 0 : -1}
            className={`cl-tab ${activeTab === "pro" ? "active" : ""}`}
            onClick={() => setActiveTab("pro")}
            title="Video sync, surround/ambisonic export, local loops and MIDI controllers"
          >
            <IconVideo size={13} /> Pro
          </button>
          <button
            role="tab"
            id="cl-tab-mixer"
            data-tab="mixer"
            aria-selected={activeTab === "mixer"}
            aria-controls="cl-workspace-panel"
            tabIndex={activeTab === "mixer" ? 0 : -1}
            className={`cl-tab ${activeTab === "mixer" ? "active" : ""}`}
            onClick={() => setActiveTab("mixer")}
          >
            <IconMixer size={13} /> Mixer
          </button>
          <button
            role="tab"
            id="cl-tab-fusion"
            data-tab="fusion"
            aria-selected={activeTab === "fusion"}
            aria-controls="cl-workspace-panel"
            tabIndex={activeTab === "fusion" ? 0 : -1}
            className={`cl-tab ${activeTab === "fusion" ? "active" : ""}`}
            onClick={() => setActiveTab("fusion")}
          >
            <IconNodes size={13} /> Node FX
          </button>
          <button
            role="tab"
            id="cl-tab-split"
            data-tab="split"
            aria-selected={activeTab === "split"}
            aria-controls="cl-workspace-panel"
            tabIndex={activeTab === "split" ? 0 : -1}
            className={`cl-tab ${activeTab === "split" ? "active" : ""}`}
            onClick={() => setActiveTab("split")}
          >
            <IconSplit size={13} /> Split
          </button>
        </div>

        <div className="cl-tabs-actions">
          <button
            type="button"
            className="cl-btn cl-btn-xs"
            data-testid="open-export"
            onClick={() => setExportOpen(true)}
            title="Delivery — export WAV, FLAC, Ogg Opus or AAC with dither, metadata and true-peak safety"
          >
            <IconDownload size={12} /> Export
          </button>
          <button
            type="button"
            className="cl-btn cl-btn-xs"
            aria-expanded={!samplePanelHidden}
            onClick={() => {
              if (autoSampleHidden) {
                setAutoSampleHidden(false);
              } else {
                setCollapsed("sample.panel", !samplePanelCollapsed);
              }
            }}
            title={samplePanelHidden ? "Show the sampler controls and waveform" : "Hide the sampler controls and waveform"}
          >
            {samplePanelHidden ? "Show sample" : "Hide sample"}
          </button>
        </div>

        <div className="cl-strip-group">
          <button
            className={`cl-btn cl-btn-sm ${controlsCollapsed ? "" : "cl-btn-active"}`}
            onClick={() => setCollapsed("controls", !controlsCollapsed)}
            aria-expanded={!controlsCollapsed}
            aria-controls="cl-control-strip"
            title="Show or hide the slicer and groove strip"
          >
            <IconChevron size={12} className={controlsCollapsed ? "cl-chevron-collapsed" : "cl-chevron-expanded"} />
            Controls
          </button>
          <div className="cl-status-text" title={statusMsg} aria-hidden="true">
            {statusMsg}
          </div>
        </div>
      </div>

      {/* Main Lower Workspace */}
      <div
        className="cl-workspace"
        id="cl-workspace-panel"
        role="tabpanel"
        aria-labelledby={`cl-tab-${activeTab}`}
        tabIndex={-1}
      >
        {activeTab === "library" && (
          <SampleBrowser
            onSampleLoaded={handleLibrarySampleLoaded}
            onDrumKitLoaded={handleLibraryKitLoaded}
            onDrumLaneLoaded={handleLibraryLaneLoaded}
            onStatus={flashStatus}
            projectBpm={projectBpm}
          />
        )}

        {activeTab === "analyze" && (
          <AnalysisPanel
            buffer={buffer}
            assetId={loadedAssetId}
            trackName={track.name || "Current sample"}
            projectBpm={projectBpm}
            analysis={sampleAnalysis}
            busy={analysisBusy}
            progress={analysisProgress}
            libraryVersion={libraryVersion}
            onAnalyze={analyzeCurrentSample}
            onAnalyzeLibrary={analyzeLibrarySamples}
            onApplyBpm={applyDetectedBpm}
            onApplyKey={applyDetectedKey}
            onSliceToGrid={sliceToDetectedGrid}
            onExportMidi={exportAnalysisMidi}
            onSendMelody={sendMelodyToSynth}
            onStatus={flashStatus}
          />
        )}


        {activeTab === "score" && (
          <ScoreEditor
            score={scoreDraft || buildScoreNow()}
            currentBeat={playheadStore.getSnapshot().beat}
            isPlaying={isDawPlaying}
            dirty={scoreDirty}
            onChangeScore={handleScoreChange}
            onBeginEdit={pushAutoUndo}
            onSeekBeat={handleSeekBeat}
            onApplyToArrangement={handleScoreApply}
            onRefreshFromArrangement={handleScoreRefresh}
            onExport={(format) => {
              void handleScoreExport(format).catch((err) =>
                flashStatus(`Score export failed: ${err?.message || err}`)
              );
            }}
            onPrint={handleScorePrint}
            statusMessage={scoreStatus}
          />
        )}
        {activeTab === "pro" && (
          <ProWorkspace
            active={proTab}
            onTab={setProTab}
            video={
              <VideoPanel
                video={video.clip}
                currentBeat={playheadStore.getSnapshot().beat}
                isPlaying={isDawPlaying}
                bpm={projectBpm}
                bars={dawBars}
                timeSignature={timeSignature}
                tempoMap={effectiveTempoMap}
                markers={markers}
                onImportFile={handleVideoImport}
                onUpdateVideo={handleVideoUpdate}
                onRemoveVideo={handleVideoRemove}
                onExportAudio={handleVideoExportAudio}
                onSeekBeat={handleSeekBeat}
                onStatus={setVideoStatus}
              />
            }
            surround={
              <MultichannelPanel
                bpm={projectBpm}
                bars={dawBars}
                timeSignature={timeSignature}
                durationSec={proSongDurationSec}
                sampleRate={renderSampleRate}
                onExport={(layoutId, bitDepth) =>
                  handleExportMultichannel(layoutId, bitDepth, { download: true })
                }
                lastExport={multichannelLast}
                statusMessage={multichannelStatus}
              />
            }
            loops={
              <LoopLibraryPanel
                projectBpm={projectBpm}
                getAudioContext={() => audioEngine.ensureContext()}
                onAddToProject={handleLoopToProject}
                onStatus={flashStatus}
              />
            }
            controllers={
              <ControllerPanel
                settings={controllerSettings}
                devices={midiDevices}
                supported={isWebMidiSupported()}
                connected={midiConnected}
                lastMessage={midiLastMessage}
                learningBindingId={midiLearningBindingId}
                error={midiError}
                onPresetChange={handleControllerPresetChange}
                onRequestAccess={handleRequestMidiAccess}
                onLearn={handleControllerLearn}
                onResetOverrides={handleControllerResetMappings}
                onStatus={flashStatus}
              />
            }
          />
        )}
        {activeTab === "mixer" && (
          <Mixer
            tracks={dawTracks}
            mix={mix}
            buses={fxBuses}
            selectedTrackId={selectedTrackId}
            loopRegion={loopRegion}
            bars={dawBars}
            projectBpm={projectBpm}
            isPlaying={isDawPlaying}
            lastReport={lastMixReport}
            statusMessage={statusMsg}
            onSelectTrack={setSelectedTrackId}
            onUpdateTrack={handleMixerUpdateTrack}
            onChangeStrip={handleChangeStrip}
            onChangeRouting={handleChangeRouting}
            onChangeMaster={handleChangeMaster}
            onChangeReturn={handleChangeReturn}
            onCaptureSnapshot={handleCaptureMixSnapshot}
            onRecallSnapshot={handleRecallMixSnapshot}
            onExportMaster={handleExportMaster}
            onExportStems={handleExportStems}
            onExportBus={handleExportBus}
            onReport={handleMixReport}
            onTogglePlay={handleToggleDawPlay}
          />
        )}
        {activeTab === "patterns" && (
          <PatternsWorkspace
            tracks={dawTracks}
            selectedTrackId={selectedTrackId}
            selectedPatternId={selectedPatternByTrack[selectedTrackId] || null}
            bars={dawBars}
            bpm={projectBpm}
            beatsPerBar={beatsPerBar(timeSignature)}
            scenes={launcherScenes}
            launcher={launcherSnapshot}
            quantizeBeats={launcherQuantize}
            performanceMode={launcherPerformanceMode}
            onSelectTrack={setSelectedTrackId}
            onSelectPattern={handleSelectPattern}
            onCreatePattern={handleCreatePattern}
            onDuplicatePattern={handleDuplicatePattern}
            onRenamePattern={handleRenamePattern}
            onDeletePattern={handleDeletePattern}
            onConvertTrack={handleConvertTrackToPatterns}
            onAddClip={handleAddPatternClip}
            onUpdateClip={handleUpdatePatternClip}
            onRemoveClip={handleRemovePatternClip}
            onSetClipAutomation={handleSetClipAutomation}
            onUpdatePatternAutomation={handleUpdatePatternAutomation}
            onBeginEdit={pushUndoSnapshot}
            onLaunchScene={handleLaunchScene}
            onLaunchSlot={handleLaunchSlot}
            onStopTrack={handleStopTrackClip}
            onStopAll={handleStopAllClips}
            onAddScene={handleAddScene}
            onRenameScene={handleRenameScene}
            onDeleteScene={handleDeleteScene}
            onSetSlotPattern={handleSetSceneSlotPattern}
            onSetFollow={handleSetSceneFollow}
            onSetQuantize={handleSetLauncherQuantize}
            onTogglePerformanceMode={handleToggleLauncherPerformance}
            onCaptureScene={handleCaptureLauncherScene}
          />
        )}
        {activeTab === "sequencer" && (
          <DawSequencer
            isPlaying={isDawPlaying}
            isRecordingPattern={isRecordingPattern}
            bars={dawBars}
            bpm={projectBpm}
            tempoMap={effectiveTempoMap}
            onTempoMapChange={applyTempoMap}
            quantize={quantize}
            loopRegion={loopRegion}
            swing={swing}
            metronome={metronome}
            timeSignature={timeSignature}
            markers={markers}
            automation={automation}
            automationMode={automationMode}
            automationClips={automationClips}
            macros={macros}
            modRoutes={modRoutes}
            parameterLinks={parameterLinks}
            chordTrack={chordTrack}
            grooveTemplates={grooveTemplates}
            countInBars={countInBars}
            onUpdateAutomation={handleUpdateAutomation}
            onChangeAutomationMode={handleChangeAutomationMode}
            onChangeAutomationClips={setAutomationClips}
            onChangeMacros={setMacros}
            onChangeModRoutes={setModRoutes}
            onChangeParameterLinks={setParameterLinks}
            onUpdateChordTrack={handleUpdateChordTrack}
            onGenerateChords={(options) => {
              const cur = dawRef.current;
              handleGenerateChords({
                ...options,
                key: cur.chordTrack.key,
                scale: cur.chordTrack.scale,
                bars: Math.max(options.bars, 1),
              });
            }}
            onDetectChords={() => {
              try {
                handleDetectChords({});
              } catch (err) {
                flashStatus(String((err as Error)?.message || err));
              }
            }}
            onSaveChordSet={() => {
              try {
                const saved = handleSaveChordSet();
                pushToast({ kind: "success", message: `Chord set saved: ${saved.name}` });
              } catch (err) {
                flashStatus(String((err as Error)?.message || err));
              }
            }}
            onAuditionChordNote={(midi) => handleAuditionChordConfigured([midi])}
            onStampChordPad={handleStampChordPad}
            onSaveGroove={handleSaveGroove}
            onSetDrumDynamics={(trackId, lane, patch) => {
              handleSetDrumDynamics({
                trackId,
                lane,
                step: patch.step,
                velocity: patch.velocity,
                probability: patch.probability,
                offsetSteps: patch.offsetSteps,
              });
            }}
            onApplyGrooveToTrack={(trackId, templateId, strength) => {
              try {
                handleApplyGroove({ trackId, templateId, strength });
              } catch (err) {
                flashStatus(String((err as Error)?.message || err));
              }
            }}
            onExtractGrooveFromTrack={(trackId) => {
              try {
                handleExtractGroove({ trackId, save: true });
                pushToast({ kind: "success", message: "Groove extracted from the selected track" });
              } catch (err) {
                flashStatus(String((err as Error)?.message || err));
              }
            }}
            onUpdateMarkers={(next) => setMarkers(next)}
            onAddMarker={(kind) => handleAddMarker(kind)}
            onChangeTimeSignature={handleChangeTimeSignature}
            onChangeCountIn={(n) => {
              pushUndoSnapshot();
              setCountInBars(Math.max(0, Math.min(2, n)));
            }}
            onApplyTemplate={handleApplyTemplate}
            onBeginArrangementEdit={pushUndoSnapshot}
            onImportMidi={(file) => {
              handleImportMidiFile(file).catch(() => {});
            }}
            onExportMidi={() => {
              handleExportMidi().catch((err) => flashStatus(`MIDI export failed: ${err?.message || err}`));
            }}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            savedSessions={savedSessions}
            activeSessionName={activeSession?.name || null}
            activeSessionVersion={activeSession?.version}
            sessionDirty={sessionDirty}
            onSaveNamedSession={handleSaveNamedSession}
            onLoadNamedSession={handleLoadNamedSession}
            onDeleteNamedSession={handleDeleteNamedSession}
            onDeleteNamedSessionGroup={handleDeleteNamedSessionGroup}
            renderStatus={renderStatus}
            trackFreezeStates={trackFreezeStates}
            onRenderPerformance={(opts) => {
              void handleRenderPerformance(opts);
            }}
            onCancelRender={handleCancelRender}
            onClearRenderCache={handleClearRenderCache}
            onRenderQualityChange={handleQualityChange}
            onRenderChunkBarsChange={handleChunkBarsChange}
            onToggleAutoRender={handleToggleAutoRender}
            onFreezeTrack={(trackId) => {
              void handleFreezeTrack(trackId);
            }}
            onUnfreezeTrack={handleUnfreezeTrack}
            fxBuses={fxBuses}
            activeFxBusId={activeFxBusId}
            controllers={controllers}
            onAddFxBus={handleAddFxBus}
            onSelectFxBus={(busId, openNodesTab) => {
              const found = fxBuses.find((b) => b.id === busId);
              if (!found) return;
              setActiveFxBusId(busId);
              setFxGraph(found.graph);
              audioEngine.compileGraph(found.graph, projectBpm);
              if (openNodesTab) setActiveTab("fusion");
              flashStatus(`Editing FX Bus: ${found.name}`);
            }}
            onUpdateFxBus={(busId, patch) => {
              setFxBuses((prev) => prev.map((b) => (b.id === busId ? { ...b, ...patch } : b)));
            }}
            onRemoveFxBus={(busId) => {
              pushUndoSnapshot();
              if (fxBuses.length <= 1) return;
              const next = fxBuses.filter((b) => b.id !== busId);
              const fallbackBus = next[0];
              setFxBuses(next);
              // Never leave tracks pointing at a bus that no longer exists (they
              // would silently fall back to the main FX chain). Re-target them to
              // the surviving default bus, or dry when the track was dry-routed.
              setDawTracks((prev) =>
                prev.map((t) => {
                  if (t.fxBusId !== busId) return t;
                  return t.sendToFx && fallbackBus
                    ? { ...t, fxBusId: fallbackBus.id }
                    : { ...t, fxBusId: "dry" };
                })
              );
              if (activeFxBusId === busId && fallbackBus) {
                setActiveFxBusId(fallbackBus.id);
                setFxGraph(fallbackBus.graph);
                audioEngine.compileGraph(fallbackBus.graph, projectBpm);
              }
            }}
            onAddController={handleAddController}
            onUpdateController={(id, patch) => {
              setControllers((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
            }}
            onRemoveController={(id) => {
              pushUndoSnapshot();
              setControllers((prev) => prev.filter((c) => c.id !== id));
            }}
            slices={slices}
            assets={projectAssetList}
            playbackSpeed={playbackSpeed}
            onAddSampleClip={handleAddSampleClip}
            onUpdateSampleClip={handleUpdateSampleClip}
            onRemoveSampleClip={handleRemoveSampleClip}
            onDropSampleOnTrack={handleDropSampleOnTrack}
            onAssignTrackAsset={handleAssignTrackAsset}
            folders={trackFolders}
            onAddTrackFolder={handleAddTrackFolder}
            onUpdateTrackFolder={handleUpdateTrackFolder}
            onRemoveTrackFolder={handleRemoveTrackFolder}
            onAssignTrackFolder={handleAssignTrackFolder}
            rippleEnabled={rippleEnabled}
            onToggleRipple={() => setRippleEnabled((v) => !v)}
            onRippleDeleteRange={handleRippleDeleteRange}
            onRippleInsertBars={handleRippleInsertBars}
            recordingTakeTrackId={recordingTakeTrackId}
            recordingTakeStatus={recordingTakeStatus}
            onStartTakeRecording={(trackId) => {
              void handleStartTakeRecording(trackId);
            }}
            onStopTakeRecording={() => {
              void handleStopTakeRecording();
            }}
            onImportTakeFile={(trackId, file) => {
              void handleImportTakeFile(trackId, file);
            }}
            onSetActiveTake={handleSetActiveTake}
            onCompRange={handleCompRange}
            onClearComp={handleClearComp}
            onUpdateTake={handleUpdateTake}
            onRemoveTake={handleRemoveTake}
            onUpdateTakeLane={handleUpdateTakeLane}
            onRemoveTakeLane={handleRemoveTakeLane}
            onSetCrossfade={handleSetCrossfade}
            onRemoveCrossfade={handleRemoveCrossfade}
            selectedSliceIndex={selectedSlice?.index ?? 0}
            tracks={dawTracks}
            selectedTrackId={selectedTrackId}
            onSelectTrack={setSelectedTrackId}
            onAddTrack={handleAddDawTrack}
            onDuplicateTrack={(id) => {
              const orig = dawTracks.find((t) => t.id === id);
              if (!orig) return;
              pushUndoSnapshot();
              const dupId = `trk-${orig.type}-${Date.now().toString(36)}`;
              const patternIdMap = new Map<string, string>();
              const patterns = (orig.patterns || []).map((pattern) => {
                const copy = duplicatePattern(pattern, orig.patterns || []);
                patternIdMap.set(pattern.id, copy.id);
                return { ...copy, trackId: dupId };
              });
              const suffix = dupId.slice(-5);
              // Clips, takes, comps and crossfades are track-scoped: re-own and
              // re-id them so the copy is independent of the original while
              // asset references stay shared.
              const clipIdMap = new Map<string, string>();
              const clips = (orig.clips || []).map((c) => {
                const nextId = `${c.id}-${suffix}`;
                clipIdMap.set(c.id, nextId);
                return { ...c, id: nextId, trackId: dupId };
              });
              const takeLanes = (orig.takeLanes || []).map((lane) => {
                const laneId = `${lane.id}-${suffix}`;
                const takeIdMap = new Map<string, string>();
                const takes = lane.takes.map((take) => {
                  const nextId = `${take.id}-${suffix}`;
                  takeIdMap.set(take.id, nextId);
                  return { ...take, id: nextId, laneId };
                });
                const activeBase = lane.activeTakeId
                  ? takeIdMap.get(lane.activeTakeId) || null
                  : takes[0]?.id || null;
                return {
                  ...lane,
                  id: laneId,
                  trackId: dupId,
                  activeTakeId: activeBase || takes[0]?.id || null,
                  takes,
                  comp: lane.comp
                    .filter((segment) => takeIdMap.has(segment.takeId))
                    .map((segment) => ({
                      ...segment,
                      id: `${segment.id}-${suffix}`,
                      takeId: takeIdMap.get(segment.takeId)!,
                    })),
                };
              });
              const crossfades = (orig.crossfades || [])
                .filter(
                  (xfade) =>
                    clipIdMap.has(xfade.leftClipId) && clipIdMap.has(xfade.rightClipId)
                )
                .map((xfade) => ({
                  ...xfade,
                  id: `${xfade.id}-${suffix}`,
                  trackId: dupId,
                  leftClipId: clipIdMap.get(xfade.leftClipId)!,
                  rightClipId: clipIdMap.get(xfade.rightClipId)!,
                }));
              const dup: DawTrack = {
                ...JSON.parse(JSON.stringify(orig)),
                id: dupId,
                name: `${orig.name} Copy`,
                patterns,
                activePatternId: orig.activePatternId
                  ? patternIdMap.get(orig.activePatternId)
                  : patterns[0]?.id,
                clips,
                patternClips: (orig.patternClips || [])
                  .map((clip) => {
                    const mapped = patternIdMap.get(clip.patternId);
                    if (!mapped) return null;
                    return {
                      ...clip,
                      id: `${clip.id}-${suffix}`,
                      trackId: dupId,
                      patternId: mapped,
                    };
                  })
                  .filter(Boolean) as PatternClip[],
                ...(takeLanes.length > 0 ? { takeLanes } : { takeLanes: undefined }),
                ...(crossfades.length > 0 ? { crossfades } : { crossfades: undefined }),
              };
              setDawTracks((prev) => [...prev, dup]);
              setSelectedTrackId(dup.id);
            }}
            onRemoveTrack={(id) => {
              if (dawTracks.length <= 1) return;
              pushUndoSnapshot();
              const remaining = dawTracks.filter((t) => t.id !== id);
              setDawTracks((prev) => (prev.length <= 1 ? prev : prev.filter((t) => t.id !== id)));
              if (selectedTrackId === id && remaining[0]) setSelectedTrackId(remaining[0].id);
              if (activeSamplerTrackId === id) {
                setActiveSamplerTrackId(
                  remaining.find((t) => t.type === "sampler")?.id || null
                );
              }
              setAutomation((prev) => prev.filter((l) => l.trackId !== id));
              setAutomationClips((prev) => prev.filter((c) => c.trackId !== id));
              setControllers((prev) => prev.filter((c) => c.targetTrackId !== id));
              setLauncherScenes((prev) =>
                prev.map((scene) => {
                  if (!(id in scene.slots)) return scene;
                  const slots = { ...scene.slots };
                  delete slots[id];
                  return { ...scene, slots };
                })
              );
              setMacros((prev) =>
                prev.map((m) => ({ ...m, targets: m.targets.filter((t) => t.trackId !== id) }))
              );
              setModRoutes((prev) => prev.filter((r) => r.targetTrackId !== id));
              setParameterLinks((prev) =>
                prev.filter((l) => l.sourceTrackId !== id && l.targetTrackId !== id)
              );
              setMix((prev) => {
                const strips = { ...prev.strips };
                delete strips[id];
                return { ...prev, strips, activeSnapshotId: null };
              });
            }}
            onUpdateTrack={(id, patch) => {
              if ("events" in patch || "synthSteps" in patch || "mutedBars" in patch || "drumGrid" in patch) {
                pushAutoUndo();
              }
              if (typeof patch.volume === "number") {
                recordLiveAutomation(id, "volume", patch.volume, "move");
                scheduleAutomationRelease(id, "volume");
              }
              if (typeof patch.pan === "number") {
                recordLiveAutomation(id, "pan", patch.pan, "move");
                scheduleAutomationRelease(id, "pan");
              }
              if (typeof patch.fxSendLevel === "number") {
                recordLiveAutomation(id, "send", patch.fxSendLevel, "move");
                scheduleAutomationRelease(id, "send");
              }
              if (patch.synthPatch && typeof patch.synthPatch.filterCutoff === "number") {
                recordLiveAutomation(id, "filterCutoff", patch.synthPatch.filterCutoff, "move");
                scheduleAutomationRelease(id, "filterCutoff");
              }
              setDawTracks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
            }}
            onTogglePlay={handleToggleDawPlay}
            onStopRewind={handleStopRewind}
            onSeekBeat={handleSeekBeat}
            onLoopRegionChange={setLoopRegion}
            onSwingChange={setSwing}
            onToggleMetronome={() => setMetronome((m) => !m)}
            onTapTempo={handleTapTempo}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onSaveProject={handleSaveProjectJson}
            onLoadProject={handleLoadProjectJson}
            onToggleRecordPattern={handleToggleRecordPattern}
            onBarsChange={(nextBars) => {
              pushUndoSnapshot();
              setDawBars(nextBars);
              setLoopRegion((lr) => ({
                ...lr,
                startBeat: Math.min(lr.startBeat, Math.max(0, nextBars * 4 - 4)),
                endBeat: Math.min(lr.endBeat, meterTotalBeats(nextBars, timeSignature)),
              }));
            }}
            onQuantizeChange={setQuantize}
            onAddSamplerEvent={(trackId, beatStart, sliceIndex) => {
              pushUndoSnapshot();
              const ev: SequencerEvent = {
                id: `ev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
                sliceIndex,
                beatStart,
                durationBeats: 1.0,
                chromaticOffset: 0,
                velocity: 1,
              };
              setDawTracks((prev) =>
                prev.map((t) => (t.id === trackId ? { ...t, events: [...(t.events || []), ev] } : t))
              );
            }}
            onRemoveSamplerEvent={(trackId, eventId) => {
              pushUndoSnapshot();
              setDawTracks((prev) =>
                prev.map((t) =>
                  t.id === trackId ? { ...t, events: (t.events || []).filter((e) => e.id !== eventId) } : t
                )
              );
            }}
            onUndoSamplerEvent={(trackId) => {
              pushUndoSnapshot();
              setDawTracks((prev) =>
                prev.map((t) =>
                  t.id === trackId ? { ...t, events: (t.events || []).slice(0, -1) } : t
                )
              );
            }}
            onClearSamplerEvents={(trackId) => {
              pushUndoSnapshot();
              setDawTracks((prev) =>
                prev.map((t) => (t.id === trackId ? { ...t, events: [] } : t))
              );
            }}
            onToggleDrumStep={(trackId, lane, step) => {
              pushUndoSnapshot();
              setDawTracks((prev) =>
                prev.map((t) => {
                  if (t.id !== trackId || !t.drumGrid) return t;
                  const current = (t.drumGrid[lane] || Array(16).fill(false)).slice();
                  const toggled = !current[step];
                  // Keep all lanes the same length so multi-bar patterns stay
                  // aligned when editing a bar past a shorter lane's end.
                  const barSteps = Math.max(
                    1,
                    Math.round(beatsPerBar(dawRef.current.timeSignature) * 4)
                  );
                  const targetLen = Math.max(
                    Math.ceil((step + 1) / barSteps) * barSteps,
                    ...Object.values(t.drumGrid).map((a) => a?.length || 0)
                  );
                  const next: typeof t.drumGrid = { ...t.drumGrid };
                  for (const l of Object.keys(t.drumGrid) as DrumLaneId[]) {
                    const srcA = (t.drumGrid[l] || []).slice();
                    const out = srcA.slice();
                    while (out.length < targetLen) out.push(false);
                    next[l] = out;
                  }
                  const row = next[lane] || [];
                  row[step] = toggled;
                  next[lane] = row;
                  return { ...t, drumGrid: next };
                })
              );
            }}
            onToggleDrumMute={(trackId, lane) => {
              setDawTracks((prev) =>
                prev.map((t) => {
                  if (t.id !== trackId) return t;
                  const cur = new Set(t.mutedDrums || []);
                  if (cur.has(lane)) cur.delete(lane);
                  else cur.add(lane);
                  return { ...t, mutedDrums: Array.from(cur) };
                })
              );
            }}
            onLoadDrumPreset={(trackId, preset) => {
              pushUndoSnapshot();
              setDawTracks((prev) =>
                prev.map((t) => (t.id === trackId ? { ...t, drumGrid: getDrumPresetGrid(preset) } : t))
              );
            }}
            drumKit={drumKit}
            onLoadDrumKit={async (kitName) => {
              const ctx = audioEngine.ensureContext();
              const count = await loadDrumKitFromHub(ctx, BRIDGE_URL, kitName);
              setDrumKit(kitName);
              setDrumKitLanes({});
              flashStatus(kitName === "synth" ? "Switched to built-in synth drums" : `Loaded ${kitName} WAV kit (${count} samples)`);
            }}
            onLoadCustomDrumSample={async (lane, file) => {
              const ctx = audioEngine.ensureContext();
              const name = await loadCustomDrumSample(ctx, lane, file);
              setDrumKit("custom");
              setDrumKitLanes({});
              flashStatus(`Loaded ${name} onto ${lane}`);
            }}
            onImportDrumKitFiles={handleImportDrumKitFiles}
            onToggleSynthStep={(trackId, step, midi) => {
              pushUndoSnapshot();
              setDawTracks((prev) =>
                prev.map((t) => {
                  if (t.id !== trackId) return t;
                  const cur = t.synthSteps || [];
                  const exists = cur.some((s) => s.step === step && s.midi === midi);
                  return {
                    ...t,
                    synthSteps: exists
                      ? cur.filter((s) => !(s.step === step && s.midi === midi))
                      : [...cur, { step, midi, velocity: 0.85, lengthSteps: 2 }],
                  };
                })
              );
            }}
            onClearSynthSteps={(trackId) => {
              pushUndoSnapshot();
              setDawTracks((prev) =>
                prev.map((t) => (t.id === trackId ? { ...t, synthSteps: [] } : t))
              );
            }}
            onBounceWav={handleBounceBeatWav}
            onVerifyMultisample={() => {
              handleVerifyMultisample().catch(() => {});
            }}
          />
        )}

        {(activeTab === "sampler" || activeTab === "split") && (
          <div
            className={activeTab === "split" ? "cl-split-top" : "cl-sampler-pane"}
            data-tour="pads"
          >
            {activeTab === "sampler" && (
              <div className="cl-sampler-track-bar" data-testid="sampler-track-bar">
                <div className="cl-strip-group">
                  <span className="cl-strip-label">Sampler Track</span>
                  <select
                    className="cl-select cl-select-sm"
                    aria-label="Active sampler track"
                    value={activeSamplerId || ""}
                    onChange={(e) => {
                      const id = e.target.value;
                      setSelectedTrackId(id);
                      setActiveSamplerTrackId(id);
                    }}
                  >
                    {dawTracks
                      .filter((t) => t.type === "sampler")
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                  </select>
                  <button
                    className="cl-btn cl-btn-xs"
                    title="Add an independent sampler track"
                    onClick={() => {
                      pushUndoSnapshot();
                      const nt = createNewDawTrack("sampler", dawTracks.length);
                      setDawTracks((prev) => [...prev, nt]);
                      setSelectedTrackId(nt.id);
                      setActiveSamplerTrackId(nt.id);
                      flashStatus(`Added sampler track: ${nt.name} — load a sample to chop it independently`);
                    }}
                  >
                    + Sampler
                  </button>
                </div>
                <div className="cl-sampler-track-status">
                  <span className="cl-chip">
                    {projectAssets.get(activeSamplerTrack?.assetId || LEGACY_ASSET_ID)?.name ||
                      (activeSamplerTrack?.assetId && activeSamplerTrack.assetId !== LEGACY_ASSET_ID
                        ? activeSamplerTrack.assetId
                        : "Main Sample")}
                  </span>
                  <span className="cl-sampler-track-meta">
                    {slices.length} chop{slices.length === 1 ? "" : "s"}
                    {activeBuffer ? ` · ${activeBuffer.duration.toFixed(2)}s` : " · no audio yet"}
                    {activeSamplerTrack?.samplerMapping
                      ? ` · ${activeSamplerTrack.samplerMapping.zones.length} mapping zones`
                      : ""}
                  </span>
                  <button
                    className={`cl-btn cl-btn-xs ${mappingOpen ? "active" : ""}`}
                    aria-pressed={mappingOpen}
                    onClick={() => setMappingOpen((open) => !open)}
                    title="Show multisample zones, drum layers and pad performance"
                  >
                    Mapping
                  </button>
                  <button
                    className="cl-btn cl-btn-xs"
                    disabled={!selectedSlice}
                    title="Toggle real granular playback for the selected chop and open the mapping editor"
                    onClick={() => {
                      if (!selectedSlice) return;
                      const track = activeSamplerTrackRef.current;
                      if (!track) return;
                      pushUndoSnapshot();
                      const base =
                        track.samplerMapping ||
                        (slices.length > 0
                          ? createMappingFromSlices(slices)
                          : createEmptyMapping());
                      const existing = base.zones.find(
                        (z) => z.sliceIndex === selectedSlice.index
                      );
                      const zones = existing
                        ? base.zones.map((z) =>
                            z.id === existing.id
                              ? {
                                  ...z,
                                  granular: {
                                    ...(z.granular || DEFAULT_GRANULAR_SETTINGS),
                                    enabled: !z.granular?.enabled,
                                  },
                                }
                              : z
                          )
                        : [
                            ...base.zones,
                            createSamplerZone({
                              name: selectedSlice.name,
                              sliceIndex: selectedSlice.index,
                              gain: selectedSlice.gain,
                              pan: selectedSlice.pan,
                              chokeGroup: selectedSlice.chokeGroup,
                              triggerMode: selectedSlice.triggerMode,
                              granular: { ...DEFAULT_GRANULAR_SETTINGS, enabled: true },
                            }),
                          ];
                      updateSamplerMapping({ ...base, enabled: true, zones });
                      setMappingOpen(true);
                      flashStatus(
                        existing?.granular?.enabled
                          ? `Granular off for “${selectedSlice.name}”`
                          : `Granular on for “${selectedSlice.name}” — adjust grain, spray, scan/cloud and pitch in Mapping`
                      );
                    }}
                  >
                    Granular
                  </button>
                </div>
              </div>
            )}
            {activeBuffer || slices.length > 0 ? (
              <PadKeyboard
                slices={slices}
                selectedSliceId={selectedSliceId}
                activeSliceIds={activeSliceIds}
                activeChromaticNotes={activeChromatic}
                playMode={playMode}
                layout={layout}
                octaveShift={octaveShift}
                cuePoints={cuePoints}
                onPlayModeChange={setPlayMode}
                onLayoutChange={handleLayoutChange}
                onOctaveShiftChange={setOctaveShift}
                onPadDown={(s) => {
                  if (activeSamplerTrack?.samplerMapping?.enabled) {
                    triggerMappedPad(s.index, 0.9);
                  } else {
                    triggerSlice(s);
                  }
                }}
                onPadUp={(s) => {
                  audioEngine.releaseVoice(`pad:${activeSamplerIdRef.current || "main"}:${s.id}:0`, s.triggerMode);
                  if (activeSamplerTrack?.samplerMapping?.enabled) releaseMappedPad(s.index);
                }}
                onChromaticDown={(semi) => {
                  if (!selectedSlice) return;
                  audioEngine.triggerSlice(selectedSlice, {
                    chromaticOffset: semi,
                    voiceKey: `mouse:${activeSamplerIdRef.current || "main"}:${semi}`,
                    buffer: activeBufferRef.current ?? undefined,
                  });
                  setActiveChromatic((prev) => new Set(prev).add(semi));
                }}
                onChromaticUp={(semi) => {
                  if (selectedSlice) {
                    audioEngine.releaseVoice(`mouse:${activeSamplerIdRef.current || "main"}:${semi}`, selectedSlice.triggerMode);
                  }
                  setActiveChromatic((prev) => {
                    const next = new Set(prev);
                    next.delete(semi);
                    return next;
                  });
                }}
                onStampCue={() => {
                  const sec = getSpotifyProgressSec();
                  setCuePoints((prev) => [...prev, sec].slice(0, 16));
                  flashStatus(`Stamped Cue #${cuePoints.length + 1} at ${sec.toFixed(2)}s`);
                }}
                onTriggerCue={(sec) => seekSpotify(sec)}
                onClearCues={() => setCuePoints([])}
              />
            ) : (
              <EmptyState
                templates={TEMPLATES}
                bridgeOnline={bridgeOnline}
                busy={Boolean(busyLabel)}
                hasArrangement={hasArrangement}
                onApplyTemplate={(id) => applyTemplate(id)}
                onLoadDemo={handleLoadDemo}
                onImport={() => fileInputRef.current?.click()}
                onCapture={handleToggleSpotifyCapture}
              />
            )}

            {activeTab === "sampler" && (activeBuffer || slices.length > 0) && (
              <>
                <SliceInspector
                  slice={selectedSlice}
                  maxTime={activeBuffer?.duration}
                  slices={slices}
                  onSelectSlice={setSelectedSliceId}
                  onUpdate={(patch) => {
                    if (selectedSlice) handleUpdateSlice(selectedSlice.id, patch);
                  }}
                  onDelete={handleDeleteSlice}
                  onExportSlice={handleExportSlice}
                  onTrigger={(s) => triggerSlice(s)}
                />
                <AutotuneStudioPanel
                  buffer={activeBuffer}
                  slice={selectedSlice}
                  params={autotuneParams}
                  onParamsChange={handleAutotuneParamsChange}
                  onRender={handleRenderAutotune}
                  onPreview={handlePreviewAutotune}
                  onStopPreview={handleStopAutotunePreview}
                  onApply={handleApplyAutotune}
                />
                <SamplerToolsPanel
                  buffer={activeBuffer}
                  slice={selectedSlice}
                  onPreview={handlePreviewSampleTools}
                  onStopPreview={handleStopSampleToolsPreview}
                  onCommit={handleCommitSampleTools}
                />
              </>
            )}

            {activeTab === "sampler" && mappingOpen && (activeBuffer || slices.length > 0) && (
              <SamplerMappingEditor
                mapping={activeSamplerTrack?.samplerMapping || null}
                slices={slices}
                sampleRate={activeBuffer?.sampleRate}
                onMappingChange={(mapping) => {
                  pushUndoSnapshot();
                  updateSamplerMapping(mapping);
                }}
                onTriggerPad={triggerMappedPad}
                onReleasePad={releaseMappedPad}
                onTriggerZone={triggerMappedZoneById}
                onReleaseZone={releaseMappedZoneById}
                onStatus={flashStatus}
              />
            )}
          </div>
        )}

        {(activeTab === "fusion" || activeTab === "split") && (
          <div className={activeTab === "split" ? "cl-split-bottom" : "cl-fusion-pane"}>
            <NodeEditor
              graph={fxGraph}
              activeBusId={activeFxBusId}
              totalBeats={dawBars * beatsPerBar(timeSignature)}
              onGraphChange={handleGraphChange}
              onParamChange={handleGraphParamChange}
            />
          </div>
        )}
      </div>

      {midiPanelOpen && (
      <MidiPanel
        onClose={() => setMidiPanelOpen(false)}
        devices={midiDevices}
        status={midiStatus}
        enabled={midiEnabled}
        onToggleEnabled={() => {
          setMidiEnabled((value) => {
            const next = !value;
            setMidiStatus(next ? "Requesting MIDI access…" : "MIDI input is off");
            return next;
          });
        }}
        selectedTrackName={
          dawTracks.find((track) => track.id === selectedTrackId)?.name || undefined
        }
        clockState={midiClockState}
      />
      )}

      <HelpPanel
        open={helpOpen}
        onClose={closeHelpPanel}
        templates={TEMPLATES}
        onApplyTemplate={(id) => applyTemplate(id)}
        onOpenTour={() => {
          setHelpOpen(false);
          setTourOpen(true);
        }}
        onOpenShortcuts={() => {
          setHelpOpen(false);
          setShortcutsOpen(true);
        }}
        onResetLayout={resetLayout}
        bridgeOnline={bridgeOnline}
        agentConnected={agentConnected}
        keysLocked={lockSpotifyKeys}
        trackCount={dawTracks.length}
        sliceCount={slices.length}
        bpm={projectBpm}
        activeBusName={fxBuses.find((b) => b.id === activeFxBusId)?.name || "—"}
      />

      <CommandPalette
        open={paletteOpen}
        commands={paletteCommands}
        recentCommandIds={prefs.recentCommands}
        onClose={() => setPaletteOpen(false)}
        onRun={runCommand}
      />

      <ShortcutSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <ExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        capabilities={capabilityReport}
        onProbe={probeExportFormats}
        projectName={track.name || "DAWgify Project"}
        projectBpm={projectBpm}
        projectKey={track.key || "—"}
        sampleRate={
          typeof window !== "undefined" && audioEngine.getContext()
            ? audioEngine.getContext()!.sampleRate
            : 44100
        }
        onExport={handleExportDelivery}
        onStatus={flashStatus}
      />

      <OnboardingTour
        open={tourOpen}
        reducedMotion={prefs.reducedMotion}
        onRequestTab={(tab) => setActiveTab(tab)}
        onClose={(completed) => {
          setTourOpen(false);
          updatePreferences({ onboardingDone: true });
          if (completed) {
            flashStatus("You're set up — press Ctrl/Cmd+K to search every action");
            pushToast({ kind: "success", message: "Tour complete. Ctrl/Cmd+K opens any action by name." });
          }
        }}
      />

      <ToastCenter toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};
