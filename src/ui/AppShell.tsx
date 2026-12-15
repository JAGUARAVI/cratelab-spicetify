import React, { useCallback, useEffect, useRef, useState } from "react";
import { analyzeAudioBuffer, analyzeSlicesAcoustic } from "../audio/AudioAnalyzer";
import { AGENT_CAPABILITIES, capabilitySnapshot } from "../agent/capabilities";
import { featureUnavailable, invalidArg } from "../agent/errors";
import {
  BUILTIN_CATALOG_VERSION,
  catalogStats,
  getSampleInfo,
  kitLanes,
  listPacks,
  searchSamples,
} from "../agent/builtinLibrary";
import {
  arrangementToSmf,
  smfToDrumGrid,
  smfToSynthSteps,
} from "../agent/midiProject";
import { getTemplate, templateSummaries } from "../agent/templates";
import { validateProjectState } from "../agent/validation";
import { base64ToBytes, bytesToBase64, encodeSmf, parseSmf } from "../midi/smf";
import { audioEngine } from "../audio/AudioEngine";
import {
  bounceArrangementToWav,
  createDefaultDawTracks,
  createNewDawTrack,
  DawTransport,
  quantizeBeat,
} from "../audio/DawTransport";
import {
  getDrumPresetGrid,
  importCustomDrumKitFiles,
  loadCustomDrumSample,
  loadDrumKitFromHub,
} from "../audio/DrumSynth";
import { createDefaultParams, FX_PRESETS, NODE_DEFINITIONS } from "../audio/NodeDefinitions";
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
import { encodeWav, renderSliceToWav, triggerDownload } from "../audio/WavExporter";
import { AgentBridgeClient } from "../bridge/agentBridge";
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
  listSavedSessions,
  loadProject,
  loadSessionMirror,
  loadSessionRecord,
  SavedSessionMeta,
  SESSION_SCHEMA_VERSION,
  saveProject,
  saveSessionRecord,
  saveSessionMirror,
} from "../store/persistence";
import {
  DawTrack,
  DawTrackType,
  DrumLaneId,
  DrumPattern,
  FxBus,
  FxGraphState,
  FxNodeData,
  KeyboardLayout,
  LoopRegion,
  ModController,
  ModControllerParam,
  ModControllerWave,
  NodeType,
  PlayMode,
  ProjectMarker,
  QuantizeGrid,
  SequencerEvent,
  Slice,
  SynthPatch,
  SynthVoiceType,
  TrackMetadata,
} from "../types";
import { DawSequencer } from "./DawSequencer";
import {
  IconGrid,
  IconLock,
  IconNodes,
  IconPlay,
  IconRadio,
  IconRecord,
  IconRefresh,
  IconSequencer,
  IconSplit,
  IconStop,
  IconUnlock,
  IconUpload,
  IconWave,
} from "./Icons";
import { MASTER_CHAIN } from "../audio/masterSpec";
import { NodeEditor } from "./NodeEditor";
import { PadKeyboard } from "./PadKeyboard";
import { SliceInspector } from "./SliceInspector";
import { WaveformCanvas } from "./WaveformCanvas";

type WorkspaceTab = "sampler" | "sequencer" | "fusion" | "split";

export const AppShell: React.FC = () => {
  const [track, setTrack] = useState<TrackMetadata>({
    uri: "cratelab:demo",
    name: "Demo — Lush Fm9 Vocal Soul Loop",
    artist: "CrateLab Studio",
    bpm: 94,
    key: "F Minor",
    durationSec: 0,
    beats: [],
    bars: [],
  });
  const [buffer, setBuffer] = useState<AudioBuffer | null>(null);
  const [slices, setSlices] = useState<Slice[]>([]);
  const [selectedSliceId, setSelectedSliceId] = useState<string | null>(null);
  const [activeSliceIds, setActiveSliceIds] = useState<Set<string>>(new Set());
  const [activeChromatic, setActiveChromatic] = useState<Set<number>>(new Set());

  const [fxGraph, setFxGraph] = useState<FxGraphState>(() =>
    JSON.parse(JSON.stringify(FX_PRESETS[0].graph))
  );
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(() => {
    const q = new URLSearchParams(window.location.search).get("tab");
    if (q === "sequencer" || q === "fusion" || q === "sampler" || q === "split") return q;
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

  // Real-time Live FX on unrecorded Spotify playback
  const [isLiveFx, setIsLiveFx] = useState(false);
  const [liveFxGain, setLiveFxGain] = useState(0.85);
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0);

  // Unlimited Multi-Track DAW Sequencer state
  const [dawBars, setDawBars] = useState(4);
  // Project tempo is independent of the sampled Spotify track's source BPM.
  // Spotify metadata sync must never overwrite the DAW tempo.
  const [projectBpm, setProjectBpm] = useState<number>(94);
  const [quantize, setQuantize] = useState<QuantizeGrid>("1/16");
  const [isDawPlaying, setIsDawPlaying] = useState(false);
  const [isRecordingPattern, setIsRecordingPattern] = useState(false);
  const [dawBeat, setDawBeat] = useState(0);
  const [dawStep16, setDawStep16] = useState(0);
  const [dawTracks, setDawTracks] = useState<DawTrack[]>(() => createDefaultDawTracks());
  const [selectedTrackId, setSelectedTrackId] = useState<string>(
    () => new URLSearchParams(window.location.search).get("track") || "trk-sampler-1"
  );
  const [drumKit, setDrumKit] = useState<string>("trap-808");
  const [isIsolating, setIsIsolating] = useState(false);
  const [loopRegion, setLoopRegion] = useState<LoopRegion>({ enabled: false, startBeat: 0, endBeat: 16 });
  const [swing, setSwing] = useState<number>(0);
  const [metronome, setMetronome] = useState<boolean>(false);
  const [fxBuses, setFxBuses] = useState<FxBus[]>(() => [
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
      graph: JSON.parse(JSON.stringify((FX_PRESETS.find((p) => p.id === "sp404_crate") || FX_PRESETS[0]).graph)),
    },
  ]);
  const [activeFxBusId, setActiveFxBusId] = useState<string>("fx-1");
  const [controllers, setControllers] = useState<ModController[]>([]);
  const [savedSessions, setSavedSessions] = useState<SavedSessionMeta[]>([]);
  const [markers, setMarkers] = useState<ProjectMarker[]>([]);

  // 60-step DAW Undo / Redo History Stack
  type HistorySnapshot = {
    dawTracks: DawTrack[];
    dawBars: number;
    loopRegion: LoopRegion;
    swing: number;
    bpm: number;
    playbackSpeed: number;
    slices: Slice[];
    fxBuses: FxBus[];
    activeFxBusId: string;
    controllers: ModController[];
    drumKit: string;
    selectedTrackId: string;
    markers: ProjectMarker[];
  };
  const [undoStack, setUndoStack] = useState<HistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);
  const [persistenceReady, setPersistenceReady] = useState(false);
  const hasSavedSinceBootRef = useRef(false);
  const audioRestorePendingRef = useRef(true);
  const mirrorQuotaWarnedRef = useRef(false);
  const tapTimesRef = useRef<number[]>([]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const heldKeysRef = useRef<Map<string, { voiceKey: string; triggerMode: Slice["triggerMode"] }>>(
    new Map()
  );
  const agentClientRef = useRef<AgentBridgeClient | null>(null);
  const seqTimersRef = useRef<number[]>([]);
  const dawTransportRef = useRef<DawTransport | null>(null);
  const lastDawUiRef = useRef(0);
  const defaultFxBusIdRef = useRef("fx-1");
  const lastFxMirrorRef = useRef<{ busId: string; graph: FxGraphState } | null>(null);
  const activeSlicesTimerRef = useRef<number | null>(null);
  const pendingActiveSlicesRef = useRef<Set<string>>(new Set());
  const audioWavCacheRef = useRef<{ buffer: AudioBuffer | null; wav: ArrayBuffer | null }>({
    buffer: null,
    wav: null,
  });

  const flashStatus = useCallback((msg: string) => {
    setStatusMsg(msg);
  }, []);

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
        uri: "cratelab:demo",
        name: "Demo — Lush Fm9 Vocal Soul Loop",
        artist: "CrateLab Studio",
        bpm,
        key: "F Minor",
        durationSec: demoBuf.duration,
        beats: [],
        bars: [],
      });
      const newSlices = sliceByBpm(demoBuf.duration, bpm, 1, activeLayout);
      setSlices(newSlices);
      setSelectedSliceId(newSlices[0]?.id || null);
      flashStatus(status);
      return { durationSec: demoBuf.duration, sliceCount: newSlices.length, bpm };
    },
    [fxGraph, layout, flashStatus]
  );

  const handleLoadDemo = useCallback(() => {
    loadDemoSample();
  }, [loadDemoSample]);

  // Load Audio File (File picker or drag-and-drop)
  const handleLoadFile = useCallback(
    async (file: File) => {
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
        setSlices(auto);
        setSelectedSliceId(auto[0]?.id || null);
        flashStatus(`Loaded "${cleanName}" (${decoded.duration.toFixed(1)}s) — ${auto.length} slices ready!`);
      } catch (err) {
        flashStatus(`Failed to decode audio file: ${String(err)}`);
      }
    },
    [fxGraph, track.bpm, sensitivity, layout, flashStatus]
  );

  // Sync current Spotify Track metadata
  const handleSyncSpotifyTrack = useCallback(async () => {
    if (!isSpicetifyAvailable()) {
      flashStatus("Not running inside Spotify Desktop — use Drag & Drop or Demo Sample.");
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
        flashStatus("Bridge offline — run `npm run bridge` in terminal to capture live Spotify audio.");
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
        flashStatus("Captured buffer was empty — make sure Spotify is playing audio.");
        return;
      }
      try {
        const decoded = await audioEngine.decodeAudioFile(wavBuf);
        audioEngine.compileGraph(fxGraph, projectBpm);
        setBuffer(decoded);
        const auto = sliceByBpm(decoded.duration, track.bpm, 1, layout);
        setSlices(auto);
        setSelectedSliceId(auto[0]?.id || null);
        flashStatus(`Captured ${decoded.duration.toFixed(1)}s from Spotify! ${auto.length} slices ready.`);
      } catch (err) {
        flashStatus(`Capture decode error: ${String(err)}`);
      }
    }
  }, [isCapturingSpotify, fxGraph, track.bpm, layout, handleSyncSpotifyTrack, flashStatus]);

  // Keep freshest unlimited multi-track DAW arrangement state accessible to DawTransport
  const dawRef = useRef({
    bpm: projectBpm,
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
    markers,
  });
  dawRef.current = {
    bpm: projectBpm,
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
    markers,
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

  // Keep the live multi-bus graph in sync with the bus rack. Offline bounce
  // already routed per fxBusId; this makes live playback match it.
  useEffect(() => {
    audioEngine.syncFxBuses(fxBuses, projectBpm);
    const sampler = dawTracks.find((t) => t.type === "sampler");
    const defaultBusId =
      sampler?.fxBusId && sampler.fxBusId !== "dry"
        ? sampler.fxBusId
        : sampler?.sendToFx
          ? fxBuses[0]?.id || "fx-1"
          : "dry";
    const dest =
      defaultBusId === "dry"
        ? audioEngine.getMasterOutput()
        : audioEngine.getBusInput(defaultBusId) ??
          (sampler?.sendToFx ? audioEngine.getFxInput() : audioEngine.getMasterOutput());
    audioEngine.setDefaultDest(dest);
  }, [fxBuses, projectBpm, dawTracks]);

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

  const captureHistorySnapshot = useCallback((): HistorySnapshot => {
    const d = dawRef.current;
    return {
      dawTracks: JSON.parse(JSON.stringify(d.tracks)) as DawTrack[],
      dawBars: d.bars,
      loopRegion: { ...d.loopRegion },
      swing: d.swing,
      bpm: d.bpm,
      playbackSpeed: d.playbackSpeed,
      slices: JSON.parse(JSON.stringify(d.slices)) as Slice[],
      fxBuses: JSON.parse(JSON.stringify(d.fxBuses)) as FxBus[],
      activeFxBusId: d.activeFxBusId,
      controllers: JSON.parse(JSON.stringify(d.controllers)) as ModController[],
      drumKit: d.drumKit,
      selectedTrackId: d.selectedTrackId,
      markers: JSON.parse(JSON.stringify(d.markers || [])) as ProjectMarker[],
    };
  }, []);

  const applyHistorySnapshot = useCallback((snap: HistorySnapshot) => {
    setDawTracks(snap.dawTracks);
    setDawBars(snap.dawBars);
    setLoopRegion(snap.loopRegion);
    setSwing(snap.swing);
    setProjectBpm(snap.bpm);
    setSlices(snap.slices);
    setFxBuses(snap.fxBuses);
    setActiveFxBusId(snap.activeFxBusId);
    setControllers(snap.controllers);
    setMarkers(snap.markers || []);
    setPlaybackSpeed(snap.playbackSpeed);
    audioEngine.setPlaybackSpeed(snap.playbackSpeed);
    if (snap.drumKit && snap.drumKit !== dawRef.current.drumKit) {
      setDrumKit(snap.drumKit);
      const ctx = audioEngine.ensureContext();
      loadDrumKitFromHub(ctx, BRIDGE_URL, snap.drumKit).catch(() => {});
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
  }, []);

  const pushUndoSnapshot = useCallback(() => {
    const snap = captureHistorySnapshot();
    setUndoStack((prev) => [...prev.slice(-59), snap]);
    setRedoStack([]);
  }, [captureHistorySnapshot]);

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
        setDawBeat(beat);
        setDawStep16(step16);
      }
    );
    dawTransportRef.current = transport;
    return () => {
      transport.stop();
      audioEngine.stopLiveFx();
      dawTransportRef.current = null;
    };
  }, []);

  const recordSliceHit = useCallback((sliceIndex: number, chromaticOffset = 0, velocity = 1) => {
    const d = dawRef.current;
    if (!d.isRecordingPattern || !dawTransportRef.current?.isRunning()) return;
    const rawBeat = dawTransportRef.current.getCurrentBeat();
    const snapped = quantizeBeat(rawBeat, d.quantize, d.bars * 4);
    const ev: SequencerEvent = {
      id: `ev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      sliceIndex,
      beatStart: snapped,
      durationBeats: 0.5,
      chromaticOffset,
      velocity,
    };
    setDawTracks((prev) => {
      const target =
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
      // The 30 fps UI throttle can swallow the transport's final emit, which
      // left the playhead visually ahead of the actual paused position.
      lastDawUiRef.current = 0;
      setDawBeat(t.getCurrentBeat());
      setDawStep16(Math.floor((t.getCurrentBeat() % 4) * 4) % 16);
      setIsDawPlaying(false);
      setIsRecordingPattern(false);
      audioEngine.stopAllVoices();
      flashStatus("Paused");
    } else {
      t.start();
      setIsDawPlaying(true);
      flashStatus("Playing arrangement");
    }
  }, [flashStatus]);

  const handleStopRewind = useCallback(() => {
    const t = dawTransportRef.current;
    if (!t) return;
    t.stop();
    // Transport rewinds to the loop start and emits once, but the throttled
    // callback may drop that emit — force the UI playhead back explicitly.
    lastDawUiRef.current = 0;
    setDawBeat(t.getCurrentBeat());
    setDawStep16(Math.floor((t.getCurrentBeat() % 4) * 4) % 16);
    setIsDawPlaying(false);
    setIsRecordingPattern(false);
    audioEngine.stopAllVoices();
    flashStatus("Stopped & rewound");
  }, [flashStatus]);

  const handleSeekBeat = useCallback((beat: number) => {
    dawTransportRef.current?.seekToBeat(beat);
    setDawBeat(beat);
    setDawStep16(Math.floor((beat % 4) * 4) % 16);
  }, []);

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
      audioEngine.setBpm(bpm, fxGraph);
      flashStatus(`Tap Tempo: ${bpm} BPM`);
    }
  }, [fxGraph, flashStatus]);

  const handleSaveProjectJson = useCallback(() => {
    const d = dawRef.current;
    const payload = {
      version: SESSION_SCHEMA_VERSION,
      savedAt: Date.now(),
      track,
      playbackSpeed: d.playbackSpeed,
      bars: d.bars,
      loopRegion: d.loopRegion,
      swing: d.swing,
      drumKit: d.drumKit,
      slices: d.slices,
      tracks: d.tracks,
      selectedTrackId: d.selectedTrackId,
      fxGraph,
      fxBuses: d.fxBuses,
      activeFxBusId: d.activeFxBusId,
      controllers: d.controllers,
      markers: d.markers || [],
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const safeName = track.name.replace(/[^a-z0-9]+/gi, "_");
    triggerDownload(blob, `${safeName}.cratelab.json`);
    flashStatus(`Saved project ${safeName}.cratelab.json`);
  }, [track, fxGraph, flashStatus]);

  const handleLoadProjectJson = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        if (!data || typeof data !== "object") throw new Error("Project file is not an object");
        if (typeof data.version === "number" && data.version > SESSION_SCHEMA_VERSION) {
          flashStatus(`⚠ Project was saved by a newer CrateLab (v${data.version}) — loading anyway`);
        }
        pushUndoSnapshot();
        if (data.track && typeof data.track === "object") {
          setTrack((prev) => ({ ...prev, ...data.track }));
        }
        if (typeof data.bars === "number" && Number.isFinite(data.bars)) setDawBars(data.bars);
        if (data.loopRegion && typeof data.loopRegion === "object") setLoopRegion(data.loopRegion);
        if (typeof data.swing === "number") setSwing(data.swing);
        if (typeof data.playbackSpeed === "number") {
          setPlaybackSpeed(data.playbackSpeed);
          audioEngine.setPlaybackSpeed(data.playbackSpeed);
        }
        if (Array.isArray(data.slices)) setSlices(data.slices);
        if (Array.isArray(data.tracks) && data.tracks.length > 0) {
          const tracks = data.tracks as DawTrack[];
          setDawTracks(tracks);
          setSelectedTrackId((current) => {
            const prefer = typeof data.selectedTrackId === "string" ? data.selectedTrackId : current;
            return tracks.some((t) => t.id === prefer) ? prefer : tracks[0].id;
          });
        }
        if (Array.isArray(data.fxBuses) && data.fxBuses.length > 0) {
          setFxBuses(data.fxBuses);
          const activeId = typeof data.activeFxBusId === "string" ? data.activeFxBusId : data.fxBuses[0].id;
          setActiveFxBusId(activeId);
          const graphToLoad =
            data.fxBuses.find((b: FxBus) => b.id === activeId)?.graph || data.fxGraph;
          if (graphToLoad) {
            setFxGraph(graphToLoad);
            audioEngine.compileGraph(graphToLoad, data.track?.bpm || track.bpm);
          }
        } else if (data.fxGraph) {
          setFxGraph(data.fxGraph);
          audioEngine.compileGraph(data.fxGraph, data.track?.bpm || track.bpm);
        }
        if (Array.isArray(data.controllers)) setControllers(data.controllers);
        if (Array.isArray(data.markers)) {
          setMarkers(
            data.markers.filter(
              (m: any) => m && typeof m.id === "string" && typeof m.name === "string" && Number.isFinite(m.beat)
            )
          );
        } else {
          setMarkers([]);
        }
        if (typeof data.drumKit === "string" && data.drumKit) {
          setDrumKit(data.drumKit);
          const ctx = audioEngine.ensureContext();
          loadDrumKitFromHub(ctx, BRIDGE_URL, data.drumKit).catch(() => {});
        }
        flashStatus(`Loaded project: ${file.name}`);
      } catch (err: any) {
        flashStatus(`Failed to load project: ${err?.message || err}`);
      }
    },
    [pushUndoSnapshot, track.bpm, flashStatus]
  );

  // --- Full Session Auto-Save & Named Session Persistence (IndexedDB with Audio Recording) ---
  const buildFullSession = useCallback(
    async (id: string, name: string): Promise<FullDawSession> => {
      const d = dawRef.current;
      let audioWav: ArrayBuffer | null = null;
      if (buffer && buffer.length > 0) {
        // Encoding the full sample on every 1.8 s autosave burned serious CPU.
        // Cache the WAV and only re-encode when the loaded buffer actually changes.
        if (audioWavCacheRef.current.buffer === buffer && audioWavCacheRef.current.wav) {
          audioWav = audioWavCacheRef.current.wav;
        } else {
          try {
            audioWav = await encodeWav(buffer).arrayBuffer();
            audioWavCacheRef.current = { buffer, wav: audioWav };
          } catch {}
        }
      }
      return {
        schemaVersion: SESSION_SCHEMA_VERSION,
        id,
        name,
        savedAt: Date.now(),
        track,
        projectBpm,
        playbackSpeed: d.playbackSpeed,
        bars: d.bars,
        loopRegion: d.loopRegion,
        swing: d.swing,
        drumKit,
        slices: d.slices,
        tracks: d.tracks,
        selectedTrackId: d.selectedTrackId,
        fxGraph,
        fxBuses: d.fxBuses,
        activeFxBusId,
        controllers: d.controllers,
        markers: d.markers || [],
        audioWav,
      };
    },
    [buffer, track, projectBpm, drumKit, fxGraph, activeFxBusId]
  );

  const applyFullSession = useCallback(
    async (sess: FullDawSession, label: string) => {
      if (sess.track) setTrack(sess.track);
      const restoredBpm = typeof sess.projectBpm === "number" ? sess.projectBpm : sess.track?.bpm;
      if (typeof restoredBpm === "number") setProjectBpm(restoredBpm);
      if (typeof sess.bars === "number") setDawBars(sess.bars);
      if (sess.loopRegion) setLoopRegion(sess.loopRegion);
      if (typeof sess.swing === "number") setSwing(sess.swing);
      if (typeof sess.playbackSpeed === "number") {
        setPlaybackSpeed(sess.playbackSpeed);
        audioEngine.setPlaybackSpeed(sess.playbackSpeed);
      }
      if (Array.isArray(sess.slices)) {
        setSlices(
          sess.slices.map((s, i) => ({ ...s, ordinal: s.ordinal ?? i + 1, index: i }))
        );
      }
      if (Array.isArray(sess.tracks) && sess.tracks.length > 0) {
        const tracks = sess.tracks;
        setDawTracks(tracks);
        // Keep an explicit ?track= deep link or the current selection when that
        // track still exists; only fall back to the first track otherwise.
        setSelectedTrackId((current) => {
          const prefer = sess.selectedTrackId || current;
          return tracks.some((t) => t.id === prefer) ? prefer : tracks[0].id;
        });
      }
      if (Array.isArray(sess.fxBuses) && sess.fxBuses.length > 0) setFxBuses(sess.fxBuses);
      if (Array.isArray(sess.controllers)) setControllers(sess.controllers);
      setMarkers(Array.isArray(sess.markers) ? sess.markers : []);
      if (sess.fxGraph || (sess.fxBuses && sess.fxBuses.length > 0)) {
        // Make the Node FX editor open the bus that actually carries the sampler
        // track, not a stale `activeFxBusId` pointing at an unused bus.
        const buses = sess.fxBuses || [];
        const trackBusIds = new Set(
          (sess.tracks || [])
            .filter((t) => t.sendToFx && t.fxBusId && t.fxBusId !== "dry")
            .map((t) => t.fxBusId as string)
        );
        const sampler = (sess.tracks || []).find((t) => t.type === "sampler");
        const samplerBus =
          sampler?.fxBusId && sampler.fxBusId !== "dry" ? sampler.fxBusId : undefined;
        let preferredBusId =
          sess.activeFxBusId && buses.some((b) => b.id === sess.activeFxBusId) && trackBusIds.has(sess.activeFxBusId)
            ? sess.activeFxBusId
            : samplerBus || buses[0]?.id;
        if (preferredBusId) setActiveFxBusId(preferredBusId);
        const activeBusGraph = buses.find((b) => b.id === preferredBusId)?.graph;
        const graphToLoad = activeBusGraph || sess.fxGraph;
        if (graphToLoad) {
          setFxGraph(graphToLoad);
          audioEngine.compileGraph(graphToLoad, sess.track?.bpm || 94);
        }
      }
      if (sess.drumKit) {
        setDrumKit(sess.drumKit);
        const ctx = audioEngine.ensureContext();
        loadDrumKitFromHub(ctx, BRIDGE_URL, sess.drumKit).catch(() => {});
      }
      if (sess.audioWav && sess.audioWav.byteLength > 44) {
        try {
          const ctx = audioEngine.ensureContext();
          const decoded = await ctx.decodeAudioData(sess.audioWav.slice(0));
          audioEngine.setBuffer(decoded);
          setBuffer(decoded);
        } catch {}
      }
      flashStatus(label);
    },
    [flashStatus]
  );

  // Restore last Auto-Saved session (including audio recording!) + load saved session list on startup
  useEffect(() => {
    let cancelled = false;

    // 1. Instant synchronous restore of the arrangement from the localStorage mirror.
    //    This cannot hang on IndexedDB and guarantees tracks survive a restart.
    const mirror = loadSessionMirror();
    if (mirror && mirror.tracks.length > 0) {
      applyFullSession(mirror, `Restored last arrangement (${mirror.track?.name || "Untitled"})`).catch(() => {});
    }

    // 2. Full IndexedDB restore (adds the captured/isolated audio recording).
    //    Only apply its state if it is NEWER than the mirror; otherwise a stale
    //    record would overwrite the latest mixer/FX edits.
    listSavedSessions().then(setSavedSessions).catch(() => {});
    const markReady = () => {
      if (cancelled) return;
      setPersistenceReady(true);
    };
    const readyTimer = window.setTimeout(markReady, 2500);
    // Safety valve: if IndexedDB never settles, unblock IDB autosave eventually.
    const audioPendingTimer = window.setTimeout(() => {
      audioRestorePendingRef.current = false;
    }, 15000);
    loadSessionRecord(AUTOSAVE_SESSION_ID)
      .then(async (saved) => {
        if (cancelled || !saved) return;
        if (!mirror || mirror.tracks.length === 0) {
          // No synchronous mirror: fall back to the full IndexedDB session.
          if (saved.tracks && saved.tracks.length > 0) {
            await applyFullSession(
              saved,
              `Restored auto-saved session (${saved.track?.name || "Untitled"}${saved.audioWav ? " + audio" : ""})`
            );
          }
        } else if (saved.audioWav && saved.audioWav.byteLength > 44) {
          // Mirror is authoritative for arrangement/mix; recover only the audio take.
          // Applying the older IDB state here was clobbering newer edits after boot.
          // Skip if the user already loaded different audio, if an autosave with
          // fresher audio has landed, or if the IDB record predates the mirror.
          const userReplacedAudio = latestRef.current.buffer !== null;
          const idbIsOlder = mirror.savedAt > (saved.savedAt || 0);
          if (userReplacedAudio || hasSavedSinceBootRef.current || idbIsOlder) return;
          try {
            const ctx = audioEngine.ensureContext();
            const decoded = await ctx.decodeAudioData(saved.audioWav.slice(0));
            if (cancelled) return;
            audioEngine.setBuffer(decoded);
            setBuffer(decoded);
            flashStatus(`Restored latest arrangement + audio (${saved.track?.name || "Untitled"})`);
          } catch {}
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
      });

    return () => {
      cancelled = true;
      window.clearTimeout(readyTimer);
      window.clearTimeout(audioPendingTimer);
    };
  }, [applyFullSession, flashStatus]);

  // Debounced Auto-Save whenever session state or audio recording changes
  useEffect(() => {
    if (!persistenceReady) return;
    const timer = window.setTimeout(async () => {
      const snap = await buildFullSession(AUTOSAVE_SESSION_ID, "Auto-Save");
      const mirrorOk = saveSessionMirror(snap);
      if (!mirrorOk && !mirrorQuotaWarnedRef.current) {
        mirrorQuotaWarnedRef.current = true;
        flashStatus("⚠ Local autosave mirror is full — auto-save is falling back to IndexedDB.");
      }
      // While the boot audio restore is still in flight, writing a null-audio
      // record would permanently drop the only copy of the captured take. The
      // mirror above already covers arrangement edits, so skip the IDB put.
      const skipAudioWipe = !snap.audioWav && audioRestorePendingRef.current;
      const saved = skipAudioWipe ? false : await saveSessionRecord(snap);
      if (saved) hasSavedSinceBootRef.current = true;
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [persistenceReady, track, projectBpm, buffer, slices, dawTracks, dawBars, loopRegion, swing, playbackSpeed, drumKit, fxGraph, fxBuses, controllers, markers, buildFullSession, flashStatus]);

  const handleSaveNamedSession = useCallback(async () => {
    const defaultName = `${track.name} (${projectBpm} BPM)`;
    const name = window.prompt("Save session name (includes audio recording, tracks, FX & synths):", defaultName);
    if (!name || !name.trim()) return;
    const id = `sess-${Date.now().toString(36)}`;
    const snap = await buildFullSession(id, name.trim());
    const saved = await saveSessionRecord(snap);
    setSavedSessions(await listSavedSessions());
    flashStatus(
      saved
        ? `Saved session "${name.trim()}"`
        : `⚠ Could not save "${name.trim()}" — IndexedDB is unavailable or full (audio recording may be too large).`
    );
  }, [track.name, projectBpm, buildFullSession, flashStatus]);

  const handleLoadNamedSession = useCallback(
    async (id: string) => {
      if (!id) return;
      const sess = await loadSessionRecord(id);
      if (!sess) {
        flashStatus("⚠ Could not read that session from IndexedDB");
        return;
      }
      pushUndoSnapshot();
      const hasAudio = Boolean(sess.audioWav && sess.audioWav.byteLength > 44);
      await applyFullSession(sess, `Loaded session "${sess.name}"`);
      if (!hasAudio) {
        flashStatus(`Loaded "${sess.name}" — session has no audio, keeping the current sample`);
      }
    },
    [pushUndoSnapshot, applyFullSession, flashStatus]
  );

  const handleDeleteNamedSession = useCallback(
    async (id: string) => {
      await deleteSessionRecord(id);
      setSavedSessions(await listSavedSessions());
      flashStatus("Deleted saved session");
    },
    [flashStatus]
  );

  const handleImportDrumKitFiles = useCallback(
    async (files: FileList) => {
      const ctx = audioEngine.ensureContext();
      const res = await importCustomDrumKitFiles(ctx, files);
      if (res.loaded > 0) {
        setDrumKit(res.kitName);
        flashStatus(`Imported custom kit "${res.kitName}" (${res.loaded}/6 lanes mapped)`);
      } else {
        flashStatus("No decodable audio files found in selection");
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

  const handleBounceBeatWav = useCallback(async () => {
    flashStatus("Bouncing full multi-track arrangement to WAV...");
    const wav = await bounceArrangementToWav(buffer, fxGraph, dawRef.current);
    const safeName = track.name.replace(/[^a-z0-9]+/gi, "_");
    triggerDownload(wav, `${safeName}_Beat_${projectBpm}bpm.wav`);
    flashStatus("Exported full arrangement WAV");
  }, [buffer, fxGraph, track.name, projectBpm, flashStatus]);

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
      return audioEngine.triggerSlice(slice, { chromaticOffset, velocity });
    },
    [recordSliceHit]
  );

  const selectedSlice = slices.find((s) => s.id === selectedSliceId) || slices[0] || null;

  // Suspend Spotify's built-in Mousetrap keyboard shortcuts while CrateLab is mounted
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

    const shouldBlockSpotifyKey = (e: KeyboardEvent) => {
      if (!lockSpotifyKeys) return false;
      // Allow browser/OS modifier shortcuts (Ctrl/Cmd/Alt) and function keys
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (e.key.length > 1 && !["Space", " ", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key) && e.code !== "Space") {
        return false;
      }
      return true;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingInInput(e.target)) return;

      const key = e.key.toLowerCase();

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

      // Immediately swallow default Spotify shortcuts before they reach Spotify's handlers
      if (shouldBlockSpotifyKey(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }

      if (e.repeat) return;

      if (e.key === "Escape") {
        audioEngine.stopAllVoices();
        audioEngine.stopPreview();
        setIsPreviewing(false);
        return;
      }

      // Lazy Chop while previewing (Shift + Space)
      if (e.code === "Space" && e.shiftKey && audioEngine.isPreviewing()) {
        const t = audioEngine.getCurrentPlayheadSec();
        if (t !== null && buffer) {
          insertSliceAt(t);
          flashStatus(`Lazy Chopped at ${t.toFixed(2)}s!`);
        }
        return;
      }

      // Transport Space = Play/Pause from Playhead, Shift+Space = Stop & Rewind
      if (e.code === "Space" && !audioEngine.isPreviewing()) {
        if (e.shiftKey) {
          handleStopRewind();
        } else {
          handleToggleDawPlay();
        }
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
            voiceKey: `chrom:${semi}`,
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
      if (shouldBlockSpotifyKey(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (isTypingInInput(e.target)) return;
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

  // Web MIDI Support
  useEffect(() => {
    if (!navigator.requestMIDIAccess) return;
    let midiAccess: MIDIAccess | null = null;

    const onMessage = (ev: MIDIMessageEvent) => {
      const data = ev.data;
      if (!data || data.length < 3) return;
      const [status, note, vel] = data;
      const cmd = status & 0xf0;
      if (cmd === 0x90 && vel > 0) {
        if (playMode === "chromatic" && selectedSlice) {
          audioEngine.triggerSlice(selectedSlice, {
            chromaticOffset: note - 60,
            velocity: vel / 127,
            voiceKey: `midi:${note}`,
          });
        } else {
          const idx = (note - 36 + 128) % Math.max(1, slices.length);
          const s = slices[idx];
          if (s) audioEngine.triggerSlice(s, { velocity: vel / 127, voiceKey: `midi:${note}` });
        }
      } else if (cmd === 0x80 || (cmd === 0x90 && vel === 0)) {
        audioEngine.releaseVoice(`midi:${note}`, "gate");
      }
    };

    navigator
      .requestMIDIAccess()
      .then((access) => {
        midiAccess = access;
        for (const input of access.inputs.values()) {
          input.onmidimessage = onMessage;
        }
      })
      .catch(() => {});

    return () => {
      if (midiAccess) {
        for (const input of midiAccess.inputs.values()) {
          input.onmidimessage = null;
        }
      }
    };
  }, [playMode, slices, selectedSlice]);

  // Slice operations
  const insertSliceAt = (timeSec: number) => {
    if (!buffer) return;
    if (slices.length >= 32) {
      flashStatus("Slice limit reached (32). Delete or merge a slice first.");
      return;
    }
    // Backfill stable ordinals for slices loaded from older sessions.
    const prev = slices.map((s, i) => ({ ...s, ordinal: s.ordinal ?? i + 1 }));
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
        createSlice(prev.length, timeSec, Math.min(buffer.duration, timeSec + 1.0), layout)
      );
      next = [...prev, newS].sort((a, b) => a.start - b.start);
      shiftFrom = next.findIndex((s) => s.id === newS.id);
    }
    // Reindex only the internal array position for event/slice-index lookups.
    const reindexed = next.slice(0, 32).map((s, i) => ({ ...s, index: i }));
    setSlices(reindexed);
    // DAW events reference slices by array index; keep them pointing at the
    // same audio after the insertion.
    setDawTracks((tracks) =>
      tracks.map((t) =>
        t.type === "sampler" && t.events
          ? {
              ...t,
              events: t.events.map((e) =>
                e.sliceIndex >= shiftFrom ? { ...e, sliceIndex: e.sliceIndex + 1 } : e
              ),
            }
          : t
      )
    );
  };

  const handleUpdateSlice = (id: string, patch: Partial<Slice>) => {
    const max = buffer?.duration ?? Number.POSITIVE_INFINITY;
    setSlices((prev) =>
      prev.map((s) => {
        if (s.id !== id) return s;
        const next = { ...s, ...patch };
        if (patch.start !== undefined || patch.end !== undefined) {
          next.start = Math.max(0, Math.min(next.start, next.end - 0.01));
          next.end = Math.min(max, Math.max(next.end, next.start + 0.01));
        }
        return next;
      })
    );
  };

  const handleDeleteSlice = (id: string) => {
    const base = slices.map((s, i) => ({ ...s, ordinal: s.ordinal ?? i + 1 }));
    const idx = base.findIndex((s) => s.id === id);
    // Deleting never renumbers or re-keys the remaining slices.
    setSlices(base.filter((s) => s.id !== id).map((s, i) => ({ ...s, index: i })));
    setSelectedSliceId((prev) => (prev === id ? null : prev));
    if (idx >= 0) {
      // Keep DAW clip events pointing at the same audio slices.
      setDawTracks((tracks) =>
        tracks.map((t) =>
          t.type === "sampler" && t.events
            ? {
                ...t,
                events: t.events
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
    setSlices((prev) => reassignKeyBindings(prev, nextLayout));
  };

  const handleBatchPitch = (deltaSemis: number) => {
    setSlices((prev) =>
      prev.map((s) => ({
        ...s,
        pitchSemitones: deltaSemis === 0 ? 0 : Math.max(-24, Math.min(24, s.pitchSemitones + deltaSemis)),
      }))
    );
    flashStatus(deltaSemis === 0 ? "Reset all slice pitches to 0st" : `Shifted all slices by ${deltaSemis > 0 ? `+${deltaSemis}` : deltaSemis}st`);
  };

  const handleExportSlice = async (slice: Slice) => {
    if (!buffer) return;
    flashStatus(`Rendering "${slice.name}" through Fusion FX graph...`);
    const wav = await renderSliceToWav(buffer, slice, fxGraph, projectBpm, 1.8);
    const safeName = track.name.replace(/[^a-z0-9]+/gi, "_");
    triggerDownload(wav, `${safeName}_${slice.name.replace(/\s+/g, "")}_${projectBpm}bpm.wav`);
    flashStatus(`Exported ${slice.name} as WAV!`);
  };

  const handleToggleJamRecord = async () => {
    if (!isRecordingJam) {
      const ok = audioEngine.startRecording();
      if (ok) {
        setIsRecordingJam(true);
        flashStatus("● Recording your live chop performance through the Fusion FX graph...");
      }
    } else {
      setIsRecordingJam(false);
      flashStatus("Encoding recorded jam to WAV...");
      const wav = await audioEngine.stopRecordingToWav();
      if (wav) {
        const safeName = track.name.replace(/[^a-z0-9]+/gi, "_");
        triggerDownload(wav, `${safeName}_CrateLab_Jam_${projectBpm}bpm.wav`);
        flashStatus("Downloaded recorded jam WAV!");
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
    markers,
    agentConnected,
    bridgeOnline,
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
    markers,
    agentConnected,
    bridgeOnline,
  };

  const buildStateSnapshot = useCallback(() => {
    const s = latestRef.current;
    return {
      track: {
        uri: s.track.uri,
        name: s.track.name,
        artist: s.track.artist,
        bpm: s.track.bpm,
        key: s.track.key,
        durationSec: s.buffer ? Number(s.buffer.duration.toFixed(3)) : s.track.durationSec,
      },
      audioLoaded: Boolean(s.buffer),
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
      daw: {
        bars: s.dawBars,
        swing: s.swing,
        playbackSpeed: s.playbackSpeed,
        loopRegion: s.loopRegion,
        activeFxBusId: s.activeFxBusId,
        projectBpm: s.projectBpm,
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
          synthVoice: t.synthVoice,
          mutedBars: t.mutedBars || [],
          mutedDrums: t.mutedDrums || [],
          drumGrid: t.drumGrid,
          synthSteps: t.synthSteps,
          events: t.events,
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
        markers: s.markers,
      },
      capabilities: AGENT_CAPABILITIES,
      library: {
        catalogVersion: BUILTIN_CATALOG_VERSION,
        stats: catalogStats(),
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
  }, [agentConnected, track, buffer, slices, fxGraph, activeTab, playMode, layout, drumPattern, drumVol, dawTracks, dawBars, swing, loopRegion, fxBuses, controllers, playbackSpeed, markers, buildStateSnapshot]);

  // Connect SSE AgentBridgeClient
  useEffect(() => {
    const client = new AgentBridgeClient(
      async (action, args) => {
        const cur = latestRef.current;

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
            setSlices(auto);
            setSelectedSliceId(auto[0]?.id || null);
            flashStatus(`MCP: captured ${decoded.duration.toFixed(1)}s from Spotify (${auto.length} slices)`);
            return { durationSec: decoded.duration, sliceCount: auto.length };
          }

          case "auto_slice": {
            pushUndoSnapshot();
            if (!cur.buffer) throw new Error("No audio loaded. Call load_demo_sample or capture_spotify_audio first.");
            const mode = String(args.mode || "transients");
            let next: Slice[];
            if (mode === "equal") {
              next = sliceEqual(cur.buffer.duration, Number(args.count || 16), cur.layout);
            } else if (mode === "bpm") {
              next = sliceByBpm(cur.buffer.duration, Number(args.bpm || cur.projectBpm), Number(args.beatsPerSlice || 1), cur.layout);
            } else {
              const sens = Number(args.sensitivity ?? 0.55);
              setSensitivity(sens);
              next = sliceByTransients(cur.buffer, sens, cur.layout);
            }
            setSlices(next);
            setSelectedSliceId(next[0]?.id || null);
            flashStatus(`MCP: auto-sliced (${mode}) into ${next.length} chops`);
            return { sliceCount: next.length, slices: next.map((s) => ({ index: s.index, key: s.keyBinding, start: Number(s.start.toFixed(2)), end: Number(s.end.toFixed(2)) })) };
          }

          case "edit_slice": {
            pushUndoSnapshot();
            const idx = Number(args.sliceIndex);
            const target = cur.slices[idx];
            if (!target) throw new Error(`Slice index ${idx} not found (have ${cur.slices.length} slices).`);
            const patch: Partial<Slice> = {};
            const allowed: Array<keyof Slice> = [
              "name", "start", "end", "pitchSemitones", "detuneCents",
              "reverse", "gain", "pan", "attack", "decay", "sustain", "release",
              "triggerMode", "chokeGroup",
            ];
            for (const k of allowed) {
              if (args[k] !== undefined) (patch as any)[k] = args[k];
            }
            setSlices((prev) => prev.map((s) => (s.id === target.id ? { ...s, ...patch } : s)));
            setSelectedSliceId(target.id);
            flashStatus(`MCP: updated Chop ${idx + 1}`);
            return { sliceIndex: idx, updated: patch };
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
            setSlices((prev) => prev.map((s) => ({ ...s, ...patch })));
            flashStatus(`MCP: updated all ${cur.slices.length} slices`);
            return { count: cur.slices.length, updated: patch };
          }

          case "trigger_slice": {
            const idx = Number(args.sliceIndex ?? 0);
            const target = cur.slices[idx];
            if (!target) throw new Error(`Slice index ${idx} not found.`);
            setSelectedSliceId(target.id);
            audioEngine.triggerSlice(target, {
              chromaticOffset: Number(args.chromaticOffset || 0),
              velocity: Number(args.velocity ?? 1),
            });
            return { played: target.name, sliceIndex: idx };
          }

          case "play_sequence": {
            const steps: Array<{ sliceIndex: number; beatOffset: number; chromaticOffset?: number; velocity?: number }> =
              Array.isArray(args.steps) ? args.steps : [];
            if (steps.length === 0) throw new Error("steps array is required.");
            const seqBpm = Number(args.bpm || cur.projectBpm || 94);
            if (args.bpm) setProjectBpm(seqBpm);
            const beatMs = (60 / seqBpm) * 1000;
            const totalBeats = Number(
              args.lengthBeats ||
                Math.max(4, Math.ceil(Math.max(...steps.map((st) => st.beatOffset)) + 1))
            );
            const loop = Boolean(args.loop ?? false);

            clearSequenceTimers();
            const schedulePass = () => {
              const latestSlices = latestRef.current.slices;
              for (const step of steps) {
                const delayMs = Math.max(0, Math.round(step.beatOffset * beatMs));
                const tid = window.setTimeout(() => {
                  const sl = latestSlices[step.sliceIndex];
                  if (sl) {
                    setSelectedSliceId(sl.id);
                    audioEngine.triggerSlice(sl, {
                      chromaticOffset: Number(step.chromaticOffset || 0),
                      velocity: Number(step.velocity ?? 1),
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
            if (args.bpm) {
              const b = Number(args.bpm);
              setProjectBpm(b);
              audioEngine.setBpm(b, cur.fxGraph);
            }
            if (typeof args.volume === "number") {
              setDrumVol(args.volume);
              audioEngine.setDrumVolume(args.volume);
            }
            setDrumPattern(pattern);
            audioEngine.setDrumPattern(pattern);
            flashStatus(`MCP: set groove: ${pattern} @ ${args.bpm || cur.projectBpm} BPM`);
            return { pattern, bpm: args.bpm || cur.projectBpm };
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
            const structural = nextBypassed !== target.bypassed;
            const nextNodes = cur.fxGraph.nodes.map((n) =>
              n.id === nodeId ? { ...n, params: nextParams, bypassed: nextBypassed } : n
            );
            const nextGraph: FxGraphState = { nodes: nextNodes, connections: cur.fxGraph.connections };
            setFxGraph(nextGraph);
            if (structural) {
              audioEngine.compileGraph(nextGraph, cur.projectBpm);
            } else {
              audioEngine.updateNodeParams(nodeId, nextParams);
            }
            flashStatus(`MCP: tweaked ${target.label}`);
            return { nodeId, bypassed: nextBypassed, params: nextParams };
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
            const target = cur.slices[idx];
            if (!target || !cur.buffer) throw new Error("No slice/buffer available to export.");
            const wav = await renderSliceToWav(cur.buffer, target, cur.fxGraph, cur.projectBpm, 1.8);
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
            if (!cur.buffer || cur.slices.length === 0) {
              throw new Error("No audio buffer or slices loaded.");
            }
            const report = analyzeSlicesAcoustic(cur.buffer, cur.slices);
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
              const sl = cur.slices[idx];
              if (!sl || !cur.buffer) throw new Error("Slice or buffer not available.");
              wavBlob = await renderSliceToWav(cur.buffer, sl, cur.fxGraph, cur.projectBpm, 1.5);
              decoded = await ctx.decodeAudioData(await wavBlob.arrayBuffer());
            } else if (target === "sample") {
              if (!cur.buffer) throw new Error("No sample buffer loaded.");
              decoded = cur.buffer;
              const fullSlice = createSlice(0, 0, Math.min(cur.buffer.duration, 12), cur.layout);
              wavBlob = await renderSliceToWav(cur.buffer, fullSlice, cur.fxGraph, cur.projectBpm, 1.0);
              decoded = await ctx.decodeAudioData(await wavBlob.arrayBuffer());
            } else {
              // Render full multi-track arrangement (Chops + Fusion FX + 6-lane Drums + Bass/Synth)
              wavBlob = await bounceArrangementToWav(cur.buffer, cur.fxGraph, dawRef.current);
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
            flashStatus(`MCP: added ${newTrk.name} (${type})`);
            return { trackId: newTrk.id, name: newTrk.name, type };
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
            if (Array.isArray(args.events) && target.type === "sampler") {
              patch.events = args.events.map((ev: any, i: number) => ({
                id: `mcp-ev-${Date.now().toString(36)}-${i}`,
                sliceIndex: Number(ev.sliceIndex ?? 0),
                beatStart: Number(ev.beatStart ?? 0),
                durationBeats: Number(ev.durationBeats ?? 0.5),
                chromaticOffset: Number(ev.chromaticOffset ?? 0),
                velocity: Number(ev.velocity ?? 1),
              }));
            }
            if (Array.isArray(args.synthSteps) && target.type === "synth") {
              patch.synthSteps = args.synthSteps.map((s: any) => ({
                step: Math.max(0, Math.floor(Number(s.step))),
                midi: Number(s.midi),
                velocity: Number(s.velocity ?? 0.85),
                lengthSteps: typeof s.lengthSteps === "number" ? s.lengthSteps : undefined,
              }));
            }
            setDawTracks((prev) => prev.map((t) => (t.id === tid ? { ...t, ...patch } : t)));
            flashStatus(`MCP: updated track ${target.name}`);
            return { trackId: tid, updated: true };
          }

          case "remove_daw_track": {
            pushUndoSnapshot();
            const tid = String(args.trackId);
            setDawTracks((prev) => (prev.length > 1 ? prev.filter((t) => t.id !== tid) : prev));
            return { removed: tid };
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
                      const len = Math.max(16, Math.min(512, steps.length));
                      (nextGrid as any)[lane] = Array.from({ length: len }, (_, i) => Boolean(steps[i]));
                    }
                  }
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
                    ? args.steps.map((s: any) => ({
                        step: Math.max(0, Math.floor(Number(s.step))),
                        midi: Number(s.midi),
                        velocity: Number(s.velocity ?? 0.85),
                        lengthSteps: typeof s.lengthSteps === "number" ? s.lengthSteps : undefined,
                      }))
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

          case "set_arrangement": {
            pushUndoSnapshot();
            if (typeof args.bars === "number") setDawBars(Math.max(1, Math.min(32, args.bars)));
            if (args.quantize) setQuantize(args.quantize as QuantizeGrid);
            if (typeof args.swing === "number") setSwing(Math.max(0, Math.min(0.65, args.swing)));
            if (args.loopRegion && typeof args.loopRegion === "object") {
              setLoopRegion({
                enabled: Boolean(args.loopRegion.enabled),
                startBeat: Number(args.loopRegion.startBeat ?? 0),
                endBeat: Number(args.loopRegion.endBeat ?? 16),
              });
            }
            if (typeof args.seekBeat === "number") {
              handleSeekBeat(args.seekBeat);
            }
            if (typeof args.bpm === "number") {
              setProjectBpm(args.bpm);
              audioEngine.setBpm(args.bpm, cur.fxGraph);
            }
            if (Array.isArray(args.events)) {
              const targetId = args.trackId
                ? String(args.trackId)
                : dawRef.current.tracks.find((t) => t.type === "sampler")?.id;
              if (targetId) {
                const nextEvents = args.events.map((ev: any, i: number) => ({
                  id: `mcp-ev-${Date.now().toString(36)}-${i}`,
                  sliceIndex: Number(ev.sliceIndex ?? 0),
                  beatStart: Number(ev.beatStart ?? 0),
                  durationBeats: Number(ev.durationBeats ?? 0.5),
                  chromaticOffset: Number(ev.chromaticOffset ?? 0),
                  velocity: Number(ev.velocity ?? 1),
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
                setDawBeat(t.getCurrentBeat());
                setDawStep16(Math.floor((t.getCurrentBeat() % 4) * 4) % 16);
                setIsDawPlaying(false);
                setIsRecordingPattern(false);
              }
            }
            flashStatus("MCP: updated DAW arrangement");
            return { updated: true, trackCount: dawRef.current.tracks.length };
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
            if (!cur.buffer) throw new Error("No audio loaded to isolate stems from.");
            const mode = (args.mode === "instrumental" ? "instrumental" : "vocals") as "vocals" | "instrumental";
            setIsIsolating(true);
            flashStatus(`MCP: isolating ${mode} with BS-RoFormer GPU...`);
            try {
              const wavBlob = encodeWav(cur.buffer);
              const stemArr = await isolateStemsViaBridge(wavBlob, mode);
              const decoded = await audioEngine.decodeAudioFile(stemArr);
              audioEngine.compileGraph(cur.fxGraph, cur.projectBpm);
              setBuffer(decoded);
              flashStatus(`MCP: isolated ${mode} cleanly (${decoded.duration.toFixed(1)}s)`);
              return { mode, durationSec: Number(decoded.duration.toFixed(2)) };
            } finally {
              setIsIsolating(false);
            }
          }

          case "load_drum_kit": {
            pushUndoSnapshot();
            const kitName = String(args.kitName || "trap-808");
            const ctx = audioEngine.ensureContext();
            const count = await loadDrumKitFromHub(ctx, BRIDGE_URL, kitName);
            setDrumKit(kitName);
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

          case "bounce_beat_wav": {
            const wav = await bounceArrangementToWav(cur.buffer, cur.fxGraph, dawRef.current);
            const safeName = cur.track.name.replace(/[^a-z0-9]+/gi, "_");
            const filename = String(args.filename || `${safeName}_Beat_${cur.projectBpm}bpm.wav`);
            const savedPath = await saveWavViaBridge(wav, filename);
            if (args.download !== false) triggerDownload(wav, filename);
            flashStatus(`MCP: bounced full beat -> ${filename}`);
            return { filename, savedPath };
          }

          // --- Library, MIDI, automation/markers, mixer, templates & diagnostics ---
          case "get_capabilities": {
            return {
              ...capabilitySnapshot(),
              catalogVersion: BUILTIN_CATALOG_VERSION,
              catalog: catalogStats(),
            };
          }

          case "get_runtime_stats": {
            const runtime = audioEngine.getRuntimeStats();
            return {
              ...runtime,
              ui: {
                activeTab: cur.activeTab,
                agentConnected: cur.agentConnected,
                bridgeOnline: cur.bridgeOnline,
              },
              project: {
                tracks: cur.dawTracks.length,
                events: cur.dawTracks.reduce((n, t) => n + (t.events?.length || 0), 0),
                synthNotes: cur.dawTracks.reduce((n, t) => n + (t.synthSteps?.length || 0), 0),
                drumSteps: cur.dawTracks.reduce(
                  (n, t) => n + (t.drumGrid ? Object.values(t.drumGrid).reduce((m, a) => m + a.filter(Boolean).length, 0) : 0),
                  0
                ),
                slices: cur.slices.length,
                fxBuses: cur.fxBuses.length,
                controllers: cur.controllers.length,
                markers: (cur.markers || []).length,
              },
              note: "activeVoices/masterGraphNodes should return to baseline after stop_audio — use this to spot voice or graph leaks.",
            };
          }

          case "get_project_summary": {
            const totalBeats = Math.max(4, cur.dawBars * 4);
            return {
              track: { uri: cur.track.uri, name: cur.track.name, artist: cur.track.artist },
              bpm: cur.projectBpm,
              bars: cur.dawBars,
              totalBeats,
              audioLoaded: Boolean(cur.buffer),
              audioDurationSec: cur.buffer ? Number(cur.buffer.duration.toFixed(3)) : 0,
              sliceCount: cur.slices.length,
              tracks: cur.dawTracks.map((t) => ({
                id: t.id,
                type: t.type,
                name: t.name,
                volume: t.volume,
                muted: t.muted,
                solo: t.solo,
                fxBusId: t.fxBusId || (t.sendToFx ? cur.fxBuses[0]?.id || "dry" : "dry"),
                eventCount: t.events?.length || 0,
                synthNoteCount: t.synthSteps?.length || 0,
              })),
              fxBuses: cur.fxBuses.map((b) => ({ id: b.id, name: b.name, muted: b.muted, nodes: b.graph.nodes.length })),
              controllers: cur.controllers.length,
              markers: (cur.markers || []).length,
              drumKit: dawRef.current.drumKit,
            };
          }

          case "validate_project": {
            return validateProjectState({
              bpm: cur.projectBpm,
              bars: cur.dawBars,
              slices: cur.slices,
              tracks: cur.dawTracks,
              fxBuses: cur.fxBuses,
              controllers: cur.controllers,
              markers: cur.markers || [],
              loopRegion: cur.loopRegion,
              hasAudio: Boolean(cur.buffer),
            });
          }

          case "list_sample_packs": {
            return {
              catalogVersion: BUILTIN_CATALOG_VERSION,
              packs: listPacks(),
              stats: catalogStats(),
              fullBrowserAvailable: AGENT_CAPABILITIES.libraryFullBrowser.available,
              note: "Built-in catalogue only. The full IndexedDB sample browser is not merged in this build; drum kits are served by the local Hub.",
            };
          }

          case "search_samples": {
            const query = String(args.query || args.q || "");
            const assets = searchSamples(query, {
              type: args.type ? String(args.type) : undefined,
              packId: args.packId ? String(args.packId) : undefined,
              license: args.license ? String(args.license) : undefined,
              limit: typeof args.limit === "number" ? args.limit : undefined,
            });
            return {
              query,
              count: assets.length,
              assets,
              note: "Search covers the built-in catalogue; user-imported packs are only searchable in builds with the library workstream.",
            };
          }

          case "get_sample_info": {
            const id = String(args.assetId || args.id || args.sampleId || "");
            if (!id) invalidArg("assetId is required (e.g. 'demo-fm9-loop' or 'kit:trap-808:kick').");
            const asset = getSampleInfo(id);
            if (!asset) {
              invalidArg(`Unknown sample '${id}'.`, {
                available: searchSamples("", { limit: 12 }).map((a) => a.id),
              });
            }
            return {
              asset,
              lanes: asset.kitId ? kitLanes(asset.kitId).map((a) => ({ id: a.id, name: a.name, lane: a.drumLane })) : [],
              loadable: Boolean(asset.loadable || asset.generated || asset.kitId),
              loadHint: asset.generated
                ? "Call load_sample({assetId}) to load the procedural demo loop."
                : asset.kitId
                  ? "Call load_sample({assetId}) to load the whole drum kit, or load_drum_kit({kitName})."
                  : "This asset needs the full library workstream.",
            };
          }

          case "load_sample": {
            const id = String(args.assetId || args.id || args.sampleId || "");
            if (!id) invalidArg("assetId is required (see search_samples / list_sample_packs).");
            const asset = getSampleInfo(id);
            if (!asset) {
              invalidArg(`Unknown sample '${id}'.`, {
                available: searchSamples("", { limit: 12 }).map((a) => a.id),
              });
            }
            if (asset.generated) {
              pushUndoSnapshot();
              const bpm = Math.max(
                40,
                Math.min(240, typeof args.bpm === "number" && Number.isFinite(args.bpm) ? args.bpm : asset.bpm || 94)
              );
              const loaded = loadDemoSample(bpm, `MCP: loaded ${asset.name}`, cur.layout, cur.fxGraph);
              return { assetId: id, mode: "generated-loop", ...loaded };
            }
            if (asset.kitId) {
              pushUndoSnapshot();
              const ctx = audioEngine.ensureContext();
              const loadedSamples = await loadDrumKitFromHub(ctx, BRIDGE_URL, asset.kitId);
              if (loadedSamples === 0) {
                throw new Error(
                  `Drum kit '${asset.kitId}' is not installed (Hub /kits returned no samples). Use load_drum_kit('synth') or import a kit in the UI.`
                );
              }
              setDrumKit(asset.kitId);
              flashStatus(`MCP: loaded drum kit ${asset.kitId} (${loadedSamples} samples)`);
              return {
                assetId: id,
                mode: "drum-kit",
                kitId: asset.kitId,
                loadedSamples,
                lane: asset.drumLane || null,
              };
            }
            featureUnavailable(
              "Loading this sample asset",
              "Only the built-in generated loop and installed drum kits can be loaded in this build. Use load_drum_kit or capture_spotify_audio for audio.",
              { assetId: id }
            );
          }

          case "assign_sample_to_track": {
            const trackId = String(args.trackId || "");
            const target = dawRef.current.tracks.find((t) => t.id === trackId);
            if (!target) invalidArg(`Unknown track '${trackId}'.`, { tracks: dawRef.current.tracks.map((t) => t.id) });
            if (target.type !== "sampler") invalidArg(`Track '${target.name}' is a ${target.type} track; only sampler tracks accept samples.`);
            const assetId = String(args.assetId || args.sampleId || "");
            if (!getSampleInfo(assetId)) invalidArg(`Unknown sample '${assetId}'.`);
            featureUnavailable(
              "Multi-sample track assignment",
              "This build has one global sampler buffer shared by every sampler track. Load audio with load_sample/load_demo_sample and schedule it with set_arrangement events.",
              { trackId, assetId, capability: "multiSampleClips" }
            );
          }

          case "add_sample_clip": {
            const trackId = String(args.trackId || "");
            const target = dawRef.current.tracks.find((t) => t.id === trackId);
            if (!target) invalidArg(`Unknown track '${trackId}'.`, { tracks: dawRef.current.tracks.map((t) => t.id) });
            const assetId = String(args.assetId || args.sampleId || "");
            if (!getSampleInfo(assetId)) invalidArg(`Unknown sample '${assetId}'.`);
            featureUnavailable(
              "Multi-sample timeline clips",
              "Timeline clips reference the global sampler buffer in this build. Use set_arrangement / update_daw_track events instead.",
              { trackId, capability: "multiSampleClips" }
            );
          }

          case "export_midi": {
            const ppq = Math.max(24, Math.min(9600, Number(args.ppq) || 480));
            const project = arrangementToSmf(dawRef.current.tracks, cur.projectBpm, ppq);
            if (project.tracks.length === 0) {
              invalidArg("No MIDI-exportable notes in the arrangement. Program synth steps, drum steps or sampler events first.");
            }
            const bytes = encodeSmf(project);
            const noteCount = project.tracks.reduce((sum, t) => sum + t.notes.length, 0);
            const safeName = (cur.track.name || "CrateLab").replace(/[^a-z0-9]+/gi, "_");
            let filename = String(args.filename || `${safeName}_${cur.projectBpm}bpm.mid`);
            if (!/\.midi?$/i.test(filename)) filename += ".mid";
            if (args.download === true) {
              triggerDownload(new Blob([bytes.slice().buffer as ArrayBuffer], { type: "audio/midi" }), filename);
            }
            flashStatus(`MCP: exported MIDI (${noteCount} notes, ${project.tracks.length} tracks)`);
            return {
              filename,
              encoding: "base64",
              base64: bytesToBase64(bytes),
              bytes: bytes.length,
              trackCount: project.tracks.length,
              noteCount,
              bpm: cur.projectBpm,
              ppq,
            };
          }

          case "import_midi": {
            const dataArg = args.base64 ?? args.data ?? args.bytes;
            let bytes: Uint8Array;
            if (typeof dataArg === "string" && dataArg.length > 2_800_000) {
              invalidArg("MIDI payload exceeds the 2 MB import limit.");
            }
            if (typeof dataArg === "string") {
              try {
                bytes = base64ToBytes(dataArg);
              } catch {
                invalidArg("base64 is not valid MIDI data.");
              }
            } else if (Array.isArray(dataArg)) {
              const nums = dataArg.map((n: any) => Number(n));
              if (nums.length === 0 || nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
                invalidArg("data must be an array of bytes (integers 0..255).");
              }
              bytes = Uint8Array.from(nums);
            } else {
              invalidArg("Provide base64 (SMF bytes) or data (byte array).");
            }
            if (bytes.length === 0) invalidArg("MIDI payload is empty.");
            if (bytes.length > 2_000_000) invalidArg("MIDI payload exceeds the 2 MB import limit.");
            let parsed: ReturnType<typeof parseSmf>;
            try {
              parsed = parseSmf(bytes);
            } catch (err: any) {
              invalidArg(`Could not parse MIDI: ${err?.message || err}`);
            }
            const requestedTarget = String(args.target || "auto");
            const requestedTrack = args.trackId
              ? dawRef.current.tracks.find((t) => t.id === String(args.trackId))
              : undefined;
            if (args.trackId && !requestedTrack) {
              invalidArg(`Unknown track '${args.trackId}'.`, { tracks: dawRef.current.tracks.map((t) => t.id) });
            }
            if (requestedTarget === "sampler" || requestedTrack?.type === "sampler") {
              featureUnavailable(
                "MIDI import to sampler tracks",
                "Import MIDI into a synth track (melodic) or drum track (GM percussion) in this build.",
                { capability: "pianoRoll" }
              );
            }
            const hasMelodic = parsed.tracks.some((t) => t.channel !== 9 && t.notes.length > 0);
            // An explicit trackId is authoritative; otherwise follow the target
            // hint, then auto-detect melodic vs percussion content.
            const targetType: "synth" | "drums" = requestedTrack
              ? requestedTrack.type === "synth"
                ? "synth"
                : "drums"
              : requestedTarget === "drums"
                ? "drums"
                : requestedTarget === "synth"
                  ? "synth"
                  : hasMelodic
                    ? "synth"
                    : "drums";
            const target = requestedTrack || dawRef.current.tracks.find((t) => t.type === targetType);
            if (!target) invalidArg(`No ${targetType} track available to import into. Add one with add_daw_track.`);
            if (target.type !== targetType) {
              invalidArg(`Track '${target.name}' is a ${target.type} track, not ${targetType}.`);
            }
            const targetBars = Math.max(
              cur.dawBars,
              Math.min(32, Math.ceil(parsed.durationTicks / parsed.ppq / 4) || cur.dawBars)
            );
            const applyTempo = args.applyTempo !== false && Number.isFinite(parsed.bpm);
            pushUndoSnapshot();
            let result: Record<string, any>;
            if (target.type === "drums") {
              const imported = smfToDrumGrid(parsed, targetBars);
              if (!imported.grid) {
                invalidArg("No General MIDI drum notes (channel 10) found to map onto drum lanes.");
              }
              setDawTracks((prev) =>
                prev.map((t) => (t.id === target.id ? { ...t, drumGrid: imported.grid! } : t))
              );
              setDawBars(targetBars);
              result = { imported: imported.summary, unmappedNotes: imported.unmapped, target: target.id, type: "drums" };
            } else {
              const imported = smfToSynthSteps(parsed, targetBars * 16);
              if (imported.steps.length === 0) invalidArg("No melodic notes found in the MIDI file.");
              setDawTracks((prev) =>
                prev.map((t) => (t.id === target.id ? { ...t, synthSteps: imported.steps } : t))
              );
              setDawBars(targetBars);
              result = { imported: imported.summary, target: target.id, type: "synth" };
            }
            if (applyTempo) {
              setProjectBpm(parsed.bpm);
              audioEngine.setBpm(parsed.bpm, cur.fxGraph);
            }
            flashStatus(`MCP: imported MIDI into ${target.name}`);
            return {
              ...result,
              bpm: applyTempo ? parsed.bpm : cur.projectBpm,
              bars: targetBars,
              format: parsed.format,
              ppq: parsed.ppq,
              timeSignature: parsed.timeSignature,
              applyTempo,
            };
          }

          case "set_automation": {
            if (Array.isArray(args.points)) {
              featureUnavailable(
                "Drawn automation lanes",
                "This build supports MOD controllers (wave/curve). Pass { trackId, param, wave, rateBeats, depth, curve } instead of points[].",
                { capability: "automationLanes" }
              );
            }
            const trackId = String(args.trackId || cur.dawTracks[0]?.id || "");
            const target = cur.dawTracks.find((t) => t.id === trackId);
            if (!target) invalidArg(`Unknown track '${trackId}'.`, { tracks: cur.dawTracks.map((t) => t.id) });
            const param = String(args.param || args.targetParam || "volume");
            if (!["volume", "pan", "filterCutoff"].includes(param)) {
              invalidArg(`param '${param}' is not automatable; use volume, pan or filterCutoff.`);
            }
            const wave = String(args.wave || "sine");
            if (!["pump", "sine", "triangle", "saw", "square", "custom"].includes(wave)) {
              invalidArg(`Unknown wave '${wave}'.`);
            }
            const depth = Number.isFinite(args.depth) ? Math.max(0, Math.min(1, args.depth)) : 0.3;
            const rateBeats = Number.isFinite(args.rateBeats) ? Math.max(0.25, args.rateBeats) : 4;
            let curve: number[] | undefined;
            if (Array.isArray(args.curve)) {
              if (args.curve.length < 2 || args.curve.length > 64) {
                invalidArg("curve needs 2..64 points (0..1).");
              }
              const cleaned = args.curve
                .map((v: any) => Math.max(0, Math.min(1, Number(v))))
                .filter((v: number) => Number.isFinite(v));
              if (cleaned.length < 2) invalidArg("curve needs at least 2 finite points (0..1).");
              curve = cleaned;
            }
            const existingId = args.controllerId ? String(args.controllerId) : "";
            if (existingId && !cur.controllers.some((c) => c.id === existingId)) {
              invalidArg(`Unknown controllerId '${existingId}'.`, { controllers: cur.controllers.map((c) => c.id) });
            }
            const existing = existingId
              ? cur.controllers.find((c) => c.id === existingId)
              : cur.controllers.find((c) => c.targetTrackId === trackId && c.targetParam === param);
            if (wave === "custom" && !curve && !(existing?.curve && existing.curve.length >= 2)) {
              invalidArg("wave 'custom' requires a curve of 2..64 points.");
            }
            pushUndoSnapshot();
            if (existing) {
              const patch: Partial<ModController> = {
                ...(typeof args.enabled === "boolean" ? { enabled: args.enabled } : {}),
                wave: (curve ? "custom" : wave) as ModControllerWave,
                rateBeats,
                depth,
                targetTrackId: trackId,
                targetParam: param as ModControllerParam,
                ...(curve ? { curve } : {}),
              };
              if (typeof args.name === "string") patch.name = args.name;
              setControllers((prev) => prev.map((c) => (c.id === existing.id ? { ...c, ...patch } : c)));
              flashStatus(`MCP: updated automation on ${target.name}`);
              return {
                controller: { ...existing, ...patch },
                mode: "updated",
                warnings:
                  param === "filterCutoff" && target.type !== "synth"
                    ? ["filterCutoff automation only affects synth tracks; this track will not change."]
                    : [],
              };
            }
            const controller: ModController = {
              id: `ctrl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
              name: String(args.name || `${param} automation`),
              enabled: args.enabled !== false,
              wave: (curve ? "custom" : wave) as ModControllerWave,
              ...(curve ? { curve } : {}),
              rateBeats,
              depth,
              targetTrackId: trackId,
              targetParam: param as ModControllerParam,
            };
            setControllers((prev) => [...prev, controller]);
            flashStatus(`MCP: added automation on ${target.name}`);
            return {
              controller,
              mode: "added",
              warnings:
                param === "filterCutoff" && target.type !== "synth"
                  ? ["filterCutoff automation only affects synth tracks; this track will not change."]
                  : [],
            };
          }

          case "get_automation": {
            return {
              controllers: cur.controllers,
              count: cur.controllers.length,
              lanesAvailable: AGENT_CAPABILITIES.automationLanes.available,
              note: "MOD controllers automate volume/pan/filterCutoff. Drawn automation lanes are not merged in this build.",
            };
          }

          case "add_marker": {
            const beat = Number(args.beat);
            const totalBeats = Math.max(4, cur.dawBars * 4);
            if (!Number.isFinite(beat) || beat < 0 || beat > totalBeats) {
              invalidArg(`beat must be within 0..${totalBeats} (got ${args.beat}).`);
            }
            const marker: ProjectMarker = {
              id: `marker-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
              name: String(args.name || `Marker ${(cur.markers || []).length + 1}`),
              beat: Number(beat.toFixed(3)),
              color: typeof args.color === "string" ? args.color : undefined,
            };
            pushUndoSnapshot();
            setMarkers((prev) => [...prev, marker].sort((a, b) => a.beat - b.beat));
            flashStatus(`MCP: added marker ${marker.name} @ beat ${marker.beat}`);
            return { marker, count: (cur.markers || []).length + 1 };
          }

          case "list_markers": {
            return {
              markers: [...(cur.markers || [])].sort((a, b) => a.beat - b.beat),
              count: (cur.markers || []).length,
              totalBeats: Math.max(4, cur.dawBars * 4),
            };
          }

          case "remove_marker": {
            const id = String(args.markerId || args.id || "");
            if (!id) invalidArg("markerId is required.");
            const existing = (cur.markers || []).find((m) => m.id === id);
            if (!existing) invalidArg(`Unknown marker '${id}'.`, { markers: (cur.markers || []).map((m) => m.id) });
            pushUndoSnapshot();
            setMarkers((prev) => prev.filter((m) => m.id !== id));
            return { removed: id, count: Math.max(0, (cur.markers || []).length - 1) };
          }

          case "set_channel_strip": {
            const trackId = String(args.trackId || "");
            const target = cur.dawTracks.find((t) => t.id === trackId);
            if (!target) invalidArg(`Unknown track '${trackId}'.`, { tracks: cur.dawTracks.map((t) => t.id) });
            const patch: Partial<DawTrack> = {};
            const applied: string[] = [];
            const unsupported: string[] = [];
            const ignored: string[] = [];
            const num = (v: any): number | undefined => {
              if (typeof v === "number" && Number.isFinite(v)) return v;
              if (typeof v === "string" && v.trim() !== "") {
                const n = Number(v);
                return Number.isFinite(n) ? n : undefined;
              }
              return undefined;
            };
            if (typeof args.name === "string" && args.name.trim()) { patch.name = args.name.trim(); applied.push("name"); }
            const volume = num(args.volume);
            if (volume !== undefined) { patch.volume = Math.max(0, Math.min(1.5, volume)); applied.push("volume"); }
            const pan = num(args.pan);
            if (pan !== undefined) { patch.pan = Math.max(-1, Math.min(1, pan)); applied.push("pan"); }
            const widthArg = num(args.stereoWidth) ?? num(args.width);
            if (typeof widthArg === "number") { patch.stereoWidth = Math.max(0, Math.min(2, widthArg)); applied.push("stereoWidth"); }
            if (typeof args.muted === "boolean") { patch.muted = args.muted; applied.push("muted"); }
            if (typeof args.solo === "boolean") { patch.solo = args.solo; applied.push("solo"); }
            if (typeof args.sendToFx === "boolean") { patch.sendToFx = args.sendToFx; applied.push("sendToFx"); }
            if (typeof args.fxBusId === "string") {
              if (args.fxBusId !== "dry" && !cur.fxBuses.some((b) => b.id === args.fxBusId)) {
                invalidArg(`Unknown FX bus '${args.fxBusId}'.`, { buses: ["dry", ...cur.fxBuses.map((b) => b.id)] });
              }
              patch.fxBusId = args.fxBusId;
              applied.push("fxBusId");
            }
            for (const key of ["eq3", "eq", "compressor", "comp", "sends", "return"]) {
              if (args[key] !== undefined) unsupported.push(key);
            }
            const known = new Set([
              "trackId", "name", "volume", "pan", "stereoWidth", "width", "muted",
              "solo", "sendToFx", "fxBusId", "eq3", "eq", "compressor", "comp",
              "sends", "return", "target",
            ]);
            for (const key of Object.keys(args)) {
              if (!known.has(key)) ignored.push(key);
            }
            if (applied.length > 0) {
              pushUndoSnapshot();
              setDawTracks((prev) => prev.map((t) => (t.id === trackId ? { ...t, ...patch } : t)));
              flashStatus(`MCP: updated channel strip ${target.name}`);
            }
            return {
              trackId,
              applied,
              unsupported,
              ignored,
              warnings: [
                ...(unsupported.length > 0
                  ? ["Channel-strip EQ/compressor/sends are not available in this build; only volume/pan/width/mute/solo/FX routing were applied."]
                  : []),
                ...(ignored.length > 0 ? [`Ignored unknown channel-strip keys: ${ignored.join(", ")}`] : []),
              ],
            };
          }

          case "get_mix_report": {
            const hasSolo = cur.dawTracks.some((t) => t.solo);
            return {
              bpm: cur.projectBpm,
              bars: cur.dawBars,
              hasSolo,
              tracks: cur.dawTracks.map((t) => {
                const audible = hasSolo ? t.solo : !t.muted;
                const gainDb = t.volume > 0 ? Number((20 * Math.log10(t.volume)).toFixed(2)) : null;
                return {
                  id: t.id,
                  name: t.name,
                  type: t.type,
                  volume: t.volume,
                  gainDb,
                  pan: t.pan,
                  stereoWidth: t.stereoWidth ?? 1,
                  muted: t.muted,
                  solo: t.solo,
                  audible,
                  fxBusId: t.fxBusId || (t.sendToFx ? cur.fxBuses[0]?.id || "dry" : "dry"),
                  sendToFx: t.sendToFx,
                  mutedBars: t.mutedBars || [],
                  eventCount: t.events?.length || 0,
                  synthNoteCount: t.synthSteps?.length || 0,
                };
              }),
              master: {
                ...MASTER_CHAIN,
                measured: false,
                note: "LUFS/true-peak measurement is not available in the live UI; bounce and analyse the WAV for metered values.",
              },
              note: "Mix report is derived from channel state; no offline render was performed.",
            };
          }

          case "export_stems": {
            featureUnavailable(
              "Stem export",
              "Only the full master bounce is available in this build: call bounce_beat_wav, or mute/solo tracks and bounce separately.",
              { capability: "stems" }
            );
          }

          case "list_templates": {
            return {
              templates: templateSummaries(),
              current: { bpm: cur.projectBpm, bars: cur.dawBars, swing: cur.swing, tracks: cur.dawTracks.length },
            };
          }

          case "apply_template": {
            const templateId = String(args.templateId || args.id || args.name || "");
            const template = getTemplate(templateId);
            if (!template) {
              invalidArg(`Unknown template '${templateId}'.`, { templates: templateSummaries().map((t) => t.id) });
            }
            const bpmArg = typeof args.bpm === "number" && Number.isFinite(args.bpm) ? args.bpm : template.bpm;
            const barsArg = typeof args.bars === "number" && Number.isFinite(args.bars) ? args.bars : template.bars;
            const nextBpm = Math.max(40, Math.min(240, bpmArg));
            const nextBars = Math.max(1, Math.min(32, Math.round(barsArg)));
            pushUndoSnapshot();
            const nextTracks = template.tracks.map((spec, i) => {
              const trk = createNewDawTrack(spec.type, i, spec.name);
              trk.volume = spec.volume;
              if (typeof spec.pan === "number") trk.pan = spec.pan;
              if (typeof spec.stereoWidth === "number") trk.stereoWidth = spec.stereoWidth;
              if (typeof spec.sendToFx === "boolean") trk.sendToFx = spec.sendToFx;
              if (spec.fxBusId) trk.fxBusId = spec.fxBusId;
              if (spec.muted) trk.muted = true;
              if (spec.type === "drums") {
                trk.drumGrid = getDrumPresetGrid(spec.drumPreset || "empty");
                trk.mutedDrums = [];
              }
              if (spec.type === "synth") {
                trk.synthVoice = spec.synthVoice || "moog808";
                trk.synthSteps = (spec.synthNotes || []).map((n) => ({
                  step: n.step,
                  midi: n.midi,
                  velocity: n.velocity ?? 0.85,
                  lengthSteps: n.lengthSteps,
                }));
              }
              return trk;
            });
            setDawTracks(nextTracks);
            setSelectedTrackId(nextTracks[0]?.id || "");
            setProjectBpm(nextBpm);
            audioEngine.setBpm(nextBpm, cur.fxGraph);
            setDawBars(nextBars);
            setSwing(template.swing);
            setLoopRegion({ enabled: false, startBeat: 0, endBeat: nextBars * 4 });
            // Controllers/markers point at the previous track ids. Clear them by
            // default so the new arrangement cannot inherit dangling automation.
            if (args.keepAutomation !== true) setControllers([]);
            if (args.keepMarkers !== true) setMarkers([]);
            if (template.fxPresetId) {
              const preset = FX_PRESETS.find((p) => p.id === template.fxPresetId);
              if (preset) {
                const cloned: FxGraphState = JSON.parse(JSON.stringify(preset.graph));
                setFxGraph(cloned);
                audioEngine.compileGraph(cloned, nextBpm);
              }
            }
            flashStatus(`MCP: applied template ${template.name}`);
            return {
              templateId: template.id,
              bpm: nextBpm,
              bars: nextBars,
              swing: template.swing,
              fxPresetId: template.fxPresetId || null,
              trackIds: nextTracks.map((t) => t.id),
              audioKept: Boolean(cur.buffer),
              automationCleared: args.keepAutomation !== true,
              markersCleared: args.keepMarkers !== true,
              note: "Loaded audio is kept; only the arrangement/FX/controllers/markers were replaced. Undo restores the previous arrangement.",
            };
          }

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
  }, [buildStateSnapshot, clearSequenceTimers, pushUndoSnapshot, flashStatus]);

  return (
    <div className="cl-root">
      {/* Spicetify Lucid-style dynamic blurred cover-art / Mica ambient backdrop */}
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
              CrateLab
              {agentConnected && (
                <span
                  className="cl-hub-dot"
                  title="Local Hub connected (Audio Capture & MCP ready)"
                />
              )}
            </div>
            <div className="cl-brand-sub">Sampler</div>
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
            <label>BPM</label>
            <input
              type="number"
              min={40}
              max={240}
              value={projectBpm}
              onChange={(e) => setProjectBpm(Number(e.target.value) || 120)}
            />
          </div>
        </div>

        <div className="cl-capture-actions">
          <button
            className={`cl-btn ${isCapturingSpotify ? "cl-btn-rec-active" : "cl-btn-primary"}`}
            onClick={handleToggleSpotifyCapture}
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

          {isSpicetifyAvailable() && (
            <button className="cl-btn" onClick={handleSyncSpotifyTrack} title="Sync current Spotify track BPM & Key">
              <IconRefresh size={12} /> Sync
            </button>
          )}

          <button className="cl-btn" onClick={() => fileInputRef.current?.click()}>
            <IconUpload size={12} /> Import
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

          <button className="cl-btn" onClick={handleLoadDemo}>
            Demo Loop
          </button>

          <button
            className={`cl-btn ${isRecordingJam ? "cl-btn-rec-active" : ""}`}
            onClick={handleToggleJamRecord}
            title="Record live keyboard performance through FX graph to WAV"
          >
            {isRecordingJam ? (
              <>
                <IconStop size={12} /> Save WAV
              </>
            ) : (
              <>
                <IconRecord size={11} /> Record
              </>
            )}
          </button>
        </div>
      </header>

      {/* Slicer & Groove Control Strip */}
      <div className="cl-control-strip">
        <div className="cl-strip-group">
          <span className="cl-strip-label">Slice</span>
          <button
            className="cl-btn cl-btn-sm"
            disabled={!buffer}
            onClick={() => {
              if (!buffer) return;
              const s = sliceByTransients(buffer, sensitivity, layout);
              setSlices(s);
              setSelectedSliceId(s[0]?.id || null);
              flashStatus(`Transient sliced into ${s.length} chops`);
            }}
          >
            Transients
          </button>
          <input
            type="range"
            className="cl-mini-slider"
            min={0.15}
            max={0.95}
            step={0.05}
            value={sensitivity}
            title="Transient sensitivity"
            onChange={(e) => setSensitivity(Number(e.target.value))}
          />
          <button
            className="cl-btn cl-btn-sm"
            disabled={!buffer}
            onClick={() => {
              if (!buffer) return;
              const s = sliceByBpm(buffer.duration, track.bpm, 1, layout);
              setSlices(s);
              setSelectedSliceId(s[0]?.id || null);
            }}
          >
            1 Beat
          </button>
          <button
            className="cl-btn cl-btn-sm"
            disabled={!buffer}
            onClick={() => {
              if (!buffer) return;
              const s = sliceByBpm(buffer.duration, track.bpm, 2, layout);
              setSlices(s);
              setSelectedSliceId(s[0]?.id || null);
            }}
          >
            1/2 Bar
          </button>
          <button
            className="cl-btn cl-btn-sm"
            disabled={!buffer}
            onClick={() => {
              if (!buffer) return;
              const s = sliceEqual(buffer.duration, 16, layout);
              setSlices(s);
              setSelectedSliceId(s[0]?.id || null);
            }}
          >
            16
          </button>
          <button
            className="cl-btn cl-btn-sm"
            disabled={!buffer}
            onClick={() => {
              if (!buffer) return;
              const s = sliceEqual(buffer.duration, 32, layout);
              setSlices(s);
              setSelectedSliceId(s[0]?.id || null);
            }}
          >
            32
          </button>
          <button
            className={`cl-btn cl-btn-sm ${isIsolating ? "cl-btn-active" : ""}`}
            disabled={!buffer || isIsolating}
            title="Isolate pure vocals using frontier BS-RoFormer GPU model (strips original drums & instruments)"
            onClick={async () => {
              if (!buffer) return;
              setIsIsolating(true);
              flashStatus("Isolating vocals with BS-RoFormer GPU...");
              try {
                const wavBlob = encodeWav(buffer);
                const stemArr = await isolateStemsViaBridge(wavBlob, "vocals");
                const decoded = await audioEngine.decodeAudioFile(stemArr);
                audioEngine.compileGraph(fxGraph, projectBpm);
                setBuffer(decoded);
                flashStatus("Isolated pure vocals — ready to chop over your drums");
              } catch (err) {
                flashStatus(String(err));
              } finally {
                setIsIsolating(false);
              }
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
          <span className="cl-strip-label" style={{ marginLeft: 4 }}>Speed {playbackSpeed.toFixed(2)}x</span>
          <input
            type="range"
            className="cl-mini-slider"
            min={0.5}
            max={1.5}
            step={0.05}
            value={playbackSpeed}
            title="Global sample playback speed (0.5x half-time to 1.5x sped-up)"
            onChange={(e) => {
              const v = Number(e.target.value);
              setPlaybackSpeed(v);
              audioEngine.setPlaybackSpeed(v);
            }}
          />
          <button
            className={`cl-btn cl-btn-sm ${isPreviewing ? "cl-btn-active" : ""}`}
            disabled={!buffer}
            onClick={() => {
              const playing = audioEngine.togglePreview(0);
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
          >
            Panic
          </button>
          <button
            className={`cl-btn cl-btn-sm ${lockSpotifyKeys ? "cl-btn-active" : ""}`}
            onClick={() => setLockSpotifyKeys((v) => !v)}
            title="Disable default Spotify keyboard shortcuts while inside CrateLab"
          >
            {lockSpotifyKeys ? <IconLock size={12} /> : <IconUnlock size={12} />}
            {lockSpotifyKeys ? "Keys Locked" : "Keys Free"}
          </button>
          <button
            className="cl-btn cl-btn-sm"
            onClick={() => {
              const url = `${BRIDGE_URL}/app`;
              window.open(url, "CrateLabStudio", "width=1460,height=920,menubar=no,toolbar=no");
              flashStatus(`Opened standalone window (${url})`);
            }}
            title="Open CrateLab Studio in a standalone / popout window"
          >
            Popout ↗
          </button>
        </div>

        <div className="cl-strip-group">
          <span className="cl-strip-label">Groove</span>
          <select
            className="cl-select"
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
            title="Drum backing volume"
            onChange={(e) => {
              const v = Number(e.target.value);
              setDrumVol(v);
              audioEngine.setDrumVolume(v);
            }}
          />
        </div>
      </div>

      {/* Interactive Waveform Display */}
      <WaveformCanvas
        buffer={buffer}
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

      {/* Workspace Mode Switcher */}
      <div className="cl-tabs-bar">
        <div className="cl-tabs">
          <button
            className={`cl-tab ${activeTab === "sampler" ? "active" : ""}`}
            onClick={() => setActiveTab("sampler")}
          >
            <IconGrid size={13} /> Sampler
          </button>
          <button
            className={`cl-tab ${activeTab === "sequencer" ? "active" : ""}`}
            onClick={() => setActiveTab("sequencer")}
          >
            <IconSequencer size={13} /> Sequencer
          </button>
          <button
            className={`cl-tab ${activeTab === "fusion" ? "active" : ""}`}
            onClick={() => setActiveTab("fusion")}
          >
            <IconNodes size={13} /> Node FX
          </button>
          <button
            className={`cl-tab ${activeTab === "split" ? "active" : ""}`}
            onClick={() => setActiveTab("split")}
          >
            <IconSplit size={13} /> Split
          </button>
        </div>

        <div className="cl-strip-group">
          <button
            className={`cl-btn cl-btn-sm ${isDawPlaying ? "cl-btn-active" : ""}`}
            onClick={handleToggleDawPlay}
          >
            {isDawPlaying ? <IconStop size={11} /> : <IconPlay size={11} />}
            {isDawPlaying ? "Stop Beat" : "Play Beat"}
          </button>
          <button
            className={`cl-btn cl-btn-sm ${isRecordingPattern ? "cl-btn-rec-active" : ""}`}
            onClick={handleToggleRecordPattern}
            title="Arm keystroke recording to capture your slice hits into the Sequencer"
          >
            <IconRecord size={11} /> {isRecordingPattern ? "Rec Keys..." : "Rec Keys"}
          </button>
          <div className="cl-status-text">{statusMsg}</div>
        </div>
      </div>

      {/* Main Lower Workspace */}
      <div className="cl-workspace">
        {activeTab === "sequencer" && (
          <DawSequencer
            isPlaying={isDawPlaying}
            isRecordingPattern={isRecordingPattern}
            currentBeat={dawBeat}
            currentStep16={dawStep16}
            bars={dawBars}
            quantize={quantize}
            loopRegion={loopRegion}
            swing={swing}
            metronome={metronome}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            savedSessions={savedSessions}
            onSaveNamedSession={handleSaveNamedSession}
            onLoadNamedSession={handleLoadNamedSession}
            onDeleteNamedSession={handleDeleteNamedSession}
            fxBuses={fxBuses}
            activeFxBusId={activeFxBusId}
            controllers={controllers}
            onAddFxBus={() => {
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
            }}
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
            onAddController={() => {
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
            }}
            onUpdateController={(id, patch) => {
              setControllers((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
            }}
            onRemoveController={(id) => {
              pushUndoSnapshot();
              setControllers((prev) => prev.filter((c) => c.id !== id));
            }}
            slices={slices}
            selectedSliceIndex={selectedSlice?.index ?? 0}
            tracks={dawTracks}
            selectedTrackId={selectedTrackId}
            onSelectTrack={setSelectedTrackId}
            onAddTrack={(type) => {
              pushUndoSnapshot();
              const nt = createNewDawTrack(type, dawTracks.length);
              setDawTracks((prev) => [...prev, nt]);
              setSelectedTrackId(nt.id);
              flashStatus(`Added track: ${nt.name}`);
            }}
            onDuplicateTrack={(id) => {
              const orig = dawTracks.find((t) => t.id === id);
              if (!orig) return;
              pushUndoSnapshot();
              const dup: DawTrack = {
                ...JSON.parse(JSON.stringify(orig)),
                id: `trk-${orig.type}-${Date.now().toString(36)}`,
                name: `${orig.name} Copy`,
              };
              setDawTracks((prev) => [...prev, dup]);
              setSelectedTrackId(dup.id);
            }}
            onRemoveTrack={(id) => {
              pushUndoSnapshot();
              setDawTracks((prev) => {
                if (prev.length <= 1) return prev;
                const next = prev.filter((t) => t.id !== id);
                if (selectedTrackId === id && next[0]) setSelectedTrackId(next[0].id);
                return next;
              });
            }}
            onUpdateTrack={(id, patch) => {
              if ("events" in patch || "synthSteps" in patch || "mutedBars" in patch || "drumGrid" in patch) {
                pushUndoSnapshot();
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
                endBeat: Math.min(lr.endBeat, nextBars * 4),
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
                  const row = [...(t.drumGrid[lane] || Array(16).fill(false))];
                  row[step] = !row[step];
                  return { ...t, drumGrid: { ...t.drumGrid, [lane]: row } };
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
              flashStatus(kitName === "synth" ? "Switched to built-in synth drums" : `Loaded ${kitName} WAV kit (${count} samples)`);
            }}
            onLoadCustomDrumSample={async (lane, file) => {
              const ctx = audioEngine.ensureContext();
              const name = await loadCustomDrumSample(ctx, lane, file);
              setDrumKit("custom");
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
          />
        )}

        {(activeTab === "sampler" || activeTab === "split") && (
          <div className={activeTab === "split" ? "cl-split-top" : "cl-sampler-pane"}>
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
                triggerSlice(s);
              }}
              onPadUp={(s) => {
                audioEngine.releaseVoice(`${s.id}:0`, s.triggerMode);
              }}
              onChromaticDown={(semi) => {
                if (!selectedSlice) return;
                audioEngine.triggerSlice(selectedSlice, {
                  chromaticOffset: semi,
                  voiceKey: `mouse:${semi}`,
                });
                setActiveChromatic((prev) => new Set(prev).add(semi));
              }}
              onChromaticUp={(semi) => {
                if (selectedSlice) {
                  audioEngine.releaseVoice(`mouse:${semi}`, selectedSlice.triggerMode);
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

            {activeTab === "sampler" && (
              <SliceInspector
                slice={selectedSlice}
                maxTime={buffer?.duration}
                slices={slices}
                onSelectSlice={setSelectedSliceId}
                onUpdate={(patch) => {
                  if (selectedSlice) handleUpdateSlice(selectedSlice.id, patch);
                }}
                onDelete={handleDeleteSlice}
                onExportSlice={handleExportSlice}
                onTrigger={(s) => triggerSlice(s)}
              />
            )}
          </div>
        )}

        {(activeTab === "fusion" || activeTab === "split") && (
          <div className={activeTab === "split" ? "cl-split-bottom" : "cl-fusion-pane"}>
            <NodeEditor
              graph={fxGraph}
              activeBusId={activeFxBusId}
              onGraphChange={handleGraphChange}
              onParamChange={handleGraphParamChange}
            />
          </div>
        )}
      </div>
    </div>
  );
};
