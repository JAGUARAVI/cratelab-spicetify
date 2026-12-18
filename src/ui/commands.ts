/**
 * Command catalogue for the Ctrl/Cmd+K palette.
 *
 * The palette owns presentation + keyboard handling; this module owns the
 * vocabulary (titles, categories, aliases, shortcut hints) and the fuzzy
 * matcher. Every entry is a thin adapter over an existing AppShell action, so
 * commands can never diverge from what the UI buttons do.
 */

import type { TemplateId } from "./templates";

export type CommandCategory =
  | "Workspace"
  | "Transport"
  | "Capture"
  | "Sample"
  | "Slice"
  | "Library"
  | "FX"
  | "Mixer"
  | "Session"
  | "Export"
  | "View"
  | "Help";

export interface CommandDef {
  id: string;
  title: string;
  category: CommandCategory;
  /** Extra search terms (synonyms, old names, concepts). */
  keywords?: string[];
  /** Displayed as a keyboard keycap on the right. */
  shortcut?: string;
  /** Short right-aligned state label, e.g. "On" / "Off". */
  state?: string;
  enabled?: boolean;
  run: () => void;
}

export interface CommandContext {
  activeTab:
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
  setTab: (
    tab:
      | "sampler"
      | "library"
      | "analyze"
      | "sequencer"
      | "patterns"
      | "score"
      | "pro"
      | "fusion"
      | "split"
      | "mixer"
  ) => void;

  isPlaying: boolean;
  isRecordingPattern: boolean;
  isPreviewing: boolean;
  isLoopEnabled: boolean;
  isMetronomeOn: boolean;
  togglePlay: () => void;
  stopRewind: () => void;
  toggleLoop: () => void;
  toggleMetronome: () => void;
  tapTempo: () => void;
  toggleRecordPattern: () => void;
  togglePreview: () => void;
  panic: () => void;

  isCapturing: boolean;
  isLiveFx: boolean;
  isIsolating: boolean;
  bridgeOnline: boolean;
  toggleCapture: () => void;
  syncTrack: () => void;
  toggleLiveFx: () => void;
  isolateVocals: () => void;

  loadDemo: () => void;
  openImport: () => void;
  toggleJamRecord: () => void;
  isRecordingJam: boolean;
  openPopout: () => void;

  hasBuffer: boolean;
  hasSelection: boolean;
  sliceTransients: () => void;
  sliceOneBeat: () => void;
  sliceHalfBar: () => void;
  slice16: () => void;
  slice32: () => void;
  insertSliceAtPlayhead: () => void;
  deleteSelectedSlice: () => void;
  exportSelectedSlice: () => void;

  loadDrumKit: (kit: string) => void;
  importCustomKit: () => void;
  setDrumPattern: (pattern: "off" | "graduation" | "dontoliver" | "boombap" | "metronome") => void;

  addFxBus: () => void;
  toggleFxBusMute: () => void;
  addLfo: () => void;

  selectTrackByOffset: (delta: number) => void;
  toggleSelectedTrackMute: () => void;
  toggleSelectedTrackSolo: () => void;
  duplicateSelectedTrack: () => void;

  saveProject: () => void;
  openProject: () => void;
  saveNamedSession: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;

  bounceWav: () => void;

  keysLocked: boolean;
  toggleKeysLock: () => void;
  toggleControlsStrip: () => void;
  controlsCollapsed: boolean;
  toggleHelpPanel: () => void;
  helpOpen: boolean;
  cycleAccent: () => void;
  toggleReducedMotion: () => void;
  reducedMotion: boolean;
  toggleHighContrast: () => void;
  highContrast: boolean;
  resetLayout: () => void;
  applyTemplate: (id: TemplateId) => void;

  openShortcuts: () => void;
  openTour: () => void;
}

export function buildCommands(ctx: CommandContext): CommandDef[] {
  const cmd = (
    id: string,
    title: string,
    category: CommandCategory,
    run: () => void,
    extra: Partial<CommandDef> = {}
  ): CommandDef => ({ id, title, category, run, ...extra });

  return [
    /* Workspace */
    cmd("tab.sampler", "Go to Sampler", "Workspace", () => ctx.setTab("sampler"), {
      keywords: ["pads", "chop", "keyboard"],
      state: ctx.activeTab === "sampler" ? "Current" : undefined,
    }),
    cmd("tab.patterns", "Go to Patterns & Scenes", "Workspace", () => ctx.setTab("patterns"), {
      keywords: ["pattern", "patterns", "scene", "launcher", "clip launcher", "performance"],
    }),
    cmd("tab.sequencer", "Go to Sequencer", "Workspace", () => ctx.setTab("sequencer"), {
      keywords: ["arrange", "tracks", "timeline", "playlist"],
      state: ctx.activeTab === "sequencer" ? "Current" : undefined,
    }),
    cmd("tab.score", "Go to Score / notation", "Workspace", () => ctx.setTab("score"), {
      keywords: ["notation", "sheet music", "musicxml", "midi", "staves"],
      state: ctx.activeTab === "score" ? "Current" : undefined,
    }),
    cmd("tab.pro", "Go to Pro extras", "Workspace", () => ctx.setTab("pro"), {
      keywords: ["video", "surround", "ambisonic", "loops", "controllers", "atmos"],
      state: ctx.activeTab === "pro" ? "Current" : undefined,
    }),
    cmd("tab.fusion", "Go to Node FX", "Workspace", () => ctx.setTab("fusion"), {
      keywords: ["fx", "nodes", "graph", "effects", "bus"],
      state: ctx.activeTab === "fusion" ? "Current" : undefined,
    }),
    cmd("tab.library", "Go to Sample Library", "Workspace", () => ctx.setTab("library"), {
      keywords: ["samples", "packs", "browse"],
      state: ctx.activeTab === "library" ? "Current" : undefined,
    }),
    cmd("tab.mixer", "Go to Mix Console", "Workspace", () => ctx.setTab("mixer"), {
      keywords: ["mix", "master", "fader", "eq", "compressor"],
      state: ctx.activeTab === "mixer" ? "Current" : undefined,
    }),
    cmd("tab.split", "Go to Split view", "Workspace", () => ctx.setTab("split"), {
      keywords: ["pads and fx", "dual"],
      state: ctx.activeTab === "split" ? "Current" : undefined,
    }),

    /* Transport */
    cmd("transport.play", ctx.isPlaying ? "Pause beat" : "Play beat", "Transport", ctx.togglePlay, {
      keywords: ["transport", "space", "start"],
      shortcut: "Space",
    }),
    cmd("transport.rewind", "Stop and return to loop start", "Transport", ctx.stopRewind, {
      keywords: ["rewind", "home", "transport"],
      shortcut: "Shift+Space",
    }),
    cmd("transport.loop", "Toggle loop region", "Transport", ctx.toggleLoop, {
      keywords: ["cycle", "repeat"],
      shortcut: "L",
      state: ctx.isLoopEnabled ? "On" : "Off",
    }),
    cmd("transport.metronome", "Toggle metronome", "Transport", ctx.toggleMetronome, {
      keywords: ["click", "count"],
      shortcut: "M",
      state: ctx.isMetronomeOn ? "On" : "Off",
    }),
    cmd("transport.tap", "Tap tempo", "Transport", ctx.tapTempo, { keywords: ["bpm", "tempo"] }),
    cmd("transport.recordKeys", "Arm keystroke recording", "Transport", ctx.toggleRecordPattern, {
      keywords: ["record", "capture keys", "pattern"],
      state: ctx.isRecordingPattern ? "Armed" : undefined,
    }),
    cmd("transport.preview", ctx.isPreviewing ? "Stop preview" : "Preview sample", "Transport", ctx.togglePreview, {
      keywords: ["listen", "audition"],
      enabled: ctx.hasBuffer,
    }),
    cmd("transport.panic", "Panic — stop all voices", "Transport", ctx.panic, {
      keywords: ["stop", "silence", "all notes off", "emergency"],
      shortcut: "Esc",
    }),

    /* Capture */
    cmd("capture.spotify", ctx.isCapturing ? "Stop Spotify capture" : "Capture Spotify audio", "Capture", ctx.toggleCapture, {
      keywords: ["record", "sample", "input", "bridge"],
      state: ctx.bridgeOnline ? undefined : "Bridge offline",
    }),
    cmd("capture.sync", "Sync current Spotify track", "Capture", ctx.syncTrack, {
      keywords: ["metadata", "bpm", "key"],
    }),
    cmd("capture.liveFx", "Toggle Live FX", "Capture", ctx.toggleLiveFx, {
      keywords: ["realtime", "monitor", "effects"],
      state: ctx.isLiveFx ? "On" : "Off",
    }),
    cmd("capture.isolate", "Isolate vocals", "Capture", ctx.isolateVocals, {
      keywords: ["stem", "acapella", "separate", "ai"],
      enabled: ctx.hasBuffer && !ctx.isIsolating,
    }),

    /* Sample */
    cmd("sample.demo", "Load demo loop", "Sample", ctx.loadDemo, {
      keywords: ["example", "start", "fm9"],
    }),
    cmd("sample.import", "Import audio file…", "Sample", ctx.openImport, {
      keywords: ["load", "wav", "mp3", "open", "drag"],
    }),
    cmd("sample.jam", ctx.isRecordingJam ? "Stop and save jam WAV" : "Record jam to WAV", "Sample", ctx.toggleJamRecord, {
      keywords: ["record", "performance", "bounce"],
    }),
    cmd("sample.popout", "Open standalone window", "Sample", ctx.openPopout, {
      keywords: ["popout", "detach", "window", "studio"],
    }),

    /* Slice */
    cmd("slice.transients", "Slice by transients", "Slice", ctx.sliceTransients, {
      keywords: ["auto", "detect", "chop"],
      enabled: ctx.hasBuffer,
    }),
    cmd("slice.oneBeat", "Slice every 1 beat", "Slice", ctx.sliceOneBeat, {
      keywords: ["grid", "beat", "chop"],
      enabled: ctx.hasBuffer,
    }),
    cmd("slice.halfBar", "Slice every 1/2 bar", "Slice", ctx.sliceHalfBar, {
      keywords: ["grid", "bar", "chop"],
      enabled: ctx.hasBuffer,
    }),
    cmd("slice.16", "Slice into 16 equal chops", "Slice", ctx.slice16, {
      keywords: ["even", "grid", "pads"],
      enabled: ctx.hasBuffer,
    }),
    cmd("slice.32", "Slice into 32 equal chops", "Slice", ctx.slice32, {
      keywords: ["even", "grid", "pads"],
      enabled: ctx.hasBuffer,
    }),
    cmd("slice.insert", "Insert chop at playhead", "Slice", ctx.insertSliceAtPlayhead, {
      keywords: ["lazy chop", "add marker"],
      enabled: ctx.hasBuffer,
    }),
    cmd("slice.delete", "Delete selected chop", "Slice", ctx.deleteSelectedSlice, {
      keywords: ["remove", "slice"],
      enabled: ctx.hasSelection,
    }),
    cmd("slice.export", "Export selected chop as WAV", "Slice", ctx.exportSelectedSlice, {
      keywords: ["save", "download", "slice"],
      enabled: ctx.hasSelection,
    }),

    /* Library / groove */
    cmd("library.kit808", "Load TR-808 drum kit", "Library", () => ctx.loadDrumKit("trap-808"), {
      keywords: ["kit", "drums", "808", "samples"],
    }),
    cmd("library.kitSynth", "Use built-in synth drums", "Library", () => ctx.loadDrumKit("synth"), {
      keywords: ["kit", "drums", "synth", "no samples"],
    }),
    cmd("library.kitImport", "Import custom drum kit…", "Library", ctx.importCustomKit, {
      keywords: ["kit", "samples", "wav", "folder"],
    }),
    cmd("library.patternGraduation", "Drum pattern: Graduation bounce", "Library", () => ctx.setDrumPattern("graduation"), {
      keywords: ["groove", "preset"],
    }),
    cmd("library.patternToliver", "Drum pattern: Don Toliver 808", "Library", () => ctx.setDrumPattern("dontoliver"), {
      keywords: ["groove", "preset"],
    }),
    cmd("library.patternBoombap", "Drum pattern: Boom-bap", "Library", () => ctx.setDrumPattern("boombap"), {
      keywords: ["groove", "preset"],
    }),
    cmd("library.patternOff", "Drum pattern: Off", "Library", () => ctx.setDrumPattern("off"), {
      keywords: ["stop", "groove"],
    }),

    /* FX */
    cmd("fx.addBus", "Add FX bus", "FX", ctx.addFxBus, { keywords: ["send", "return", "aux"] }),
    cmd("fx.muteBus", "Mute / unmute active FX bus", "FX", ctx.toggleFxBusMute, {
      keywords: ["send", "mute"],
    }),
    cmd("fx.addLfo", "Add LFO controller", "FX", ctx.addLfo, {
      keywords: ["modulation", "pump", "automation"],
    }),

    /* Mixer */
    cmd("mixer.nextTrack", "Select next track", "Mixer", () => ctx.selectTrackByOffset(1), {
      keywords: ["channel", "strip"],
    }),
    cmd("mixer.prevTrack", "Select previous track", "Mixer", () => ctx.selectTrackByOffset(-1), {
      keywords: ["channel", "strip"],
    }),
    cmd("mixer.mute", "Mute / unmute selected track", "Mixer", ctx.toggleSelectedTrackMute, {
      keywords: ["silence"],
    }),
    cmd("mixer.solo", "Solo / unsolo selected track", "Mixer", ctx.toggleSelectedTrackSolo, {
      keywords: ["isolate"],
    }),
    cmd("mixer.duplicate", "Duplicate selected track", "Mixer", ctx.duplicateSelectedTrack, {
      keywords: ["copy", "clone"],
    }),

    /* Session */
    cmd("session.saveJson", "Export project JSON", "Session", ctx.saveProject, {
      keywords: ["save", "download", "backup"],
      shortcut: "Ctrl+S",
    }),
    cmd("session.openJson", "Import project JSON…", "Session", ctx.openProject, {
      keywords: ["load", "open", "restore"],
    }),
    cmd("session.saveNamed", "Save named session", "Session", ctx.saveNamedSession, {
      keywords: ["snapshot", "version", "save as"],
    }),
    cmd("session.undo", "Undo", "Session", ctx.undo, {
      keywords: ["history", "back"],
      shortcut: "Ctrl+Z",
      enabled: ctx.canUndo,
    }),
    cmd("session.redo", "Redo", "Session", ctx.redo, {
      keywords: ["history", "forward"],
      shortcut: "Ctrl+Shift+Z",
      enabled: ctx.canRedo,
    }),

    /* Export */
    cmd("export.bounce", "Bounce arrangement to WAV", "Export", ctx.bounceWav, {
      keywords: ["render", "master", "download", "mixdown"],
    }),
    cmd("export.slice", "Export selected chop as WAV", "Export", ctx.exportSelectedSlice, {
      keywords: ["render", "download"],
      enabled: ctx.hasSelection,
    }),

    /* View */
    cmd("view.keysLock", "Toggle Spotify key lock", "View", ctx.toggleKeysLock, {
      keywords: ["keyboard", "shortcuts", "mousetrap", "spotify"],
      state: ctx.keysLocked ? "Locked" : "Free",
    }),
    cmd("view.controls", "Toggle dense control strip", "View", ctx.toggleControlsStrip, {
      keywords: ["panels", "layout", "collapse", "slicer"],
      state: ctx.controlsCollapsed ? "Collapsed" : "Expanded",
    }),
    cmd("view.help", "Toggle help & settings panel", "View", ctx.toggleHelpPanel, {
      keywords: ["settings", "preferences", "guide"],
      state: ctx.helpOpen ? "Open" : "Closed",
    }),
    cmd("view.accent", "Cycle accent colour", "View", ctx.cycleAccent, {
      keywords: ["theme", "colour", "color", "appearance"],
    }),
    cmd("view.motion", "Toggle reduced motion", "View", ctx.toggleReducedMotion, {
      keywords: ["animation", "accessibility", "vestibular"],
      state: ctx.reducedMotion ? "On" : "Off",
    }),
    cmd("view.contrast", "Toggle high contrast", "View", ctx.toggleHighContrast, {
      keywords: ["accessibility", "visibility", "contrast"],
      state: ctx.highContrast ? "On" : "Off",
    }),
    cmd("view.resetLayout", "Reset panel layout", "View", ctx.resetLayout, {
      keywords: ["size", "restore", "defaults", "layout"],
    }),
    cmd("view.templateSpotify", "New session: Spotify flip", "View", () => ctx.applyTemplate("spotify-flip"), {
      keywords: ["template", "start", "flip", "chop"],
    }),
    cmd("view.templateDrum", "New session: Drum loop", "View", () => ctx.applyTemplate("drum-loop"), {
      keywords: ["template", "start", "boom bap"],
    }),
    cmd("view.templateSynth", "New session: Synth beat", "View", () => ctx.applyTemplate("synth-beat"), {
      keywords: ["template", "start", "rhodes"],
    }),
    cmd("view.templateEmpty", "New session: Empty", "View", () => ctx.applyTemplate("empty"), {
      keywords: ["template", "blank", "start"],
    }),

    /* Help */
    cmd("help.shortcuts", "Keyboard shortcuts", "Help", ctx.openShortcuts, {
      keywords: ["cheat sheet", "keys", "bindings"],
      shortcut: "?",
    }),
    cmd("help.tour", "Replay onboarding tour", "Help", ctx.openTour, {
      keywords: ["welcome", "guide", "learn"],
    }),
  ];
}

/* ------------------------------------------------------------------ */
/* Fuzzy matching                                                      */
/* ------------------------------------------------------------------ */

function normalize(value: string): string {
  return value.toLowerCase().replace(/[_\-–—]/g, " ");
}

/** Score a command against a query. 0 means "no match". */
export function scoreCommand(command: CommandDef, query: string): number {
  const q = normalize(query.trim());
  if (!q) return 1;
  const title = normalize(command.title);
  const haystackParts = [title, command.category.toLowerCase(), ...(command.keywords || []).map(normalize)];
  const haystack = haystackParts.join(" ");

  const direct = title.indexOf(q);
  if (direct === 0) return 1000;
  if (direct > 0) return 700 - direct;

  // Subsequence match over title + keywords, rewarding word starts and runs.
  let score = 0;
  let hayIndex = 0;
  let streak = 0;
  for (const ch of q) {
    if (ch === " ") continue;
    const found = haystack.indexOf(ch, hayIndex);
    if (found === -1) return 0;
    const prev = found > 0 ? haystack[found - 1] : " ";
    streak = found === hayIndex ? streak + 1 : 1;
    score += 10 + streak * 6;
    if (prev === " " || prev === ":") score += 14;
    hayIndex = found + 1;
  }
  // Prefer shorter titles when the score is otherwise equal.
  return Math.max(1, score - title.length * 0.2);
}

export interface HighlightRange {
  start: number;
  end: number;
}

/** Contiguous ranges of `text` that matched `query`, for inline highlighting. */
export function highlightRanges(text: string, query: string): HighlightRange[] {
  const q = normalize(query.trim());
  if (!q) return [];
  const hay = normalize(text);
  // Changing the string length would misalign highlight offsets.
  if (hay.length !== text.length) return [];
  const flat = q.replace(/ /g, "");
  if (!flat) return [];
  const ranges: HighlightRange[] = [];
  let index = 0;
  for (const ch of flat) {
    const found = hay.indexOf(ch, index);
    if (found === -1) return [];
    const last = ranges[ranges.length - 1];
    if (last && last.end === found) last.end = found + 1;
    else ranges.push({ start: found, end: found + 1 });
    index = found + 1;
  }
  return ranges;
}

export function filterCommands(commands: CommandDef[], query: string): CommandDef[] {
  if (!query.trim()) return commands;
  return commands
    .map((command) => ({ command, score: scoreCommand(command, query) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.command);
}
