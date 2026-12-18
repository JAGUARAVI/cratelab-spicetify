import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditableNumber } from "./EditableNumber";
import { ChordTrackState, DawTrack, GrooveTemplate, SynthStep } from "../types";
import { sanitizeSynthStep } from "../arrangement/sanitize";
import {
  SCALES,
  SCALE_LABELS,
  ScaleId,
  isBlackKey,
  isInScale,
  midiName,
  snapToScale,
} from "../arrangement/scales";
import { chordAtBeat, dedupeSteps } from "../composition/chords";
import { chordEventSymbol, chordMidiNotes, chordPitchClasses } from "../composition/theory";
import { CompositionBar } from "./CompositionBar";
import { AutotuneMidiPanel, AutotuneMidiPreview } from "./AutotuneMidiPanel";
import {
  AutotuneMidiSnapSettings,
  AutotuneTargetNote,
  DEFAULT_AUTOTUNE_MIDI_SETTINGS,
  autotuneMidiScaleLabel,
  buildTargetTimelineFromSynthSteps,
  chordPitchClassesFromNotes,
  sanitizeAutotuneMidiSettings,
  snapAutotuneSynthSteps,
  synthStepKey,
} from "../autotune/midi";
import {
  clearAutotuneMidiFollow,
  setAutotuneMidiFollowFromTrack,
} from "../autotune/midiFollow";

/**
 * Professional piano roll for NovaSynth tracks.
 *
 * - Draw / erase / select tools, drag-move (multi-note), right-edge resize.
 * - Multi-select (shift-click, marquee, Ctrl+A), copy / paste / duplicate,
 *   duplicate-to-next-bar, delete, arrow-key nudging.
 * - Scale lock + scale highlighting + "snap to scale" cleanup.
 * - Ghost notes from other synth tracks (visible behind the active notes).
 * - Velocity lane with drag painting, plus a velocity slider for the selection.
 * - Quantize to the current snap grid and musical humanize (timing + velocity).
 *
 * All edits flow through `onUpdateTrack({ synthSteps })`, so undo, autosave and
 * MIDI export see them exactly like edits made anywhere else.
 */

const ROW_H = 13;
const KEY_W = 46;

const SNAP_OPTIONS: { id: string; steps: number }[] = [
  { id: "1/16", steps: 1 },
  { id: "1/8", steps: 2 },
  { id: "1/4", steps: 4 },
  { id: "1/2", steps: 8 },
  { id: "bar", steps: 16 },
];

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function keyOf(n: { step: number; midi: number }): string {
  return `${n.step}:${n.midi}`;
}

function normalizeSteps(steps: SynthStep[], totalSteps: number): SynthStep[] {
  const map = new Map<string, SynthStep>();
  for (const n of steps) {
    if (!Number.isFinite(n.step) || !Number.isFinite(n.midi)) continue;
    if (n.step < 0 || n.step >= totalSteps) continue;
    if (n.midi < 12 || n.midi > 108) continue;
    const sanitized = sanitizeSynthStep(n);
    map.set(keyOf(n), {
      ...sanitized,
      step: Math.round(n.step),
      midi: Math.round(n.midi),
      velocity: clamp(n.velocity, 0.05, 1),
      lengthSteps: Math.max(1, Math.round(n.lengthSteps ?? 1)),
    });
  }
  return Array.from(map.values()).sort((a, b) => a.step - b.step || a.midi - b.midi);
}

interface PianoRollProps {
  track: DawTrack;
  bars: number;
  stepsPerBar: number;
  currentBeat: number;
  isPlaying: boolean;
  onUpdateTrack: (patch: Partial<DawTrack>) => void;
  onAudition?: (midi: number, velocity: number) => void;
  onBeginEdit?: () => void;
  ghostSteps?: SynthStep[];
  onSeekBeat?: (beat: number) => void;
  chordTrack?: ChordTrackState;
  grooves?: GrooveTemplate[];
  onSaveGroove?: (template: GrooveTemplate) => void;
}

export const PianoRoll: React.FC<PianoRollProps> = ({
  track,
  bars,
  stepsPerBar,
  currentBeat,
  isPlaying,
  onUpdateTrack,
  onAudition,
  onBeginEdit,
  ghostSteps,
  onSeekBeat,
  chordTrack,
  grooves = [],
  onSaveGroove,
}) => {
  const totalSteps = Math.max(1, bars * stepsPerBar);
  const steps: SynthStep[] = track.synthSteps || [];

  const [tool, setTool] = useState<"draw" | "erase" | "select">("draw");
  const [snapId, setSnapId] = useState<string>("1/16");
  const [noteLen, setNoteLen] = useState<number>(2);
  const [baseOctave, setBaseOctave] = useState<number>(() => {
    const v = track.synthVoice || "junoPad";
    return v === "moog808" || v === "donSub" || v === "acidBass" ? 1 : 3;
  });
  const [octaveSpan, setOctaveSpan] = useState<1 | 2>(1);
  const [viewBars, setViewBars] = useState<1 | 2 | 4 | 8>(2);
  const [viewStartBar, setViewStartBar] = useState<number>(0);
  const [scaleRoot, setScaleRoot] = useState<number>(0);
  const [scaleMode, setScaleMode] = useState<ScaleId>("minor");
  const [scaleLock, setScaleLock] = useState<boolean>(false);
  const [showGhosts, setShowGhosts] = useState<boolean>(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [clipboard, setClipboard] = useState<SynthStep[]>([]);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [status, setStatus] = useState<string>("");
  const [stampChordId, setStampChordId] = useState<string>("");

  // Auto-Tune MIDI: scale-snap and MIDI-follow controls. Settings stay in sync
  // with the existing Key/Scale toolbar selects, so the panel never edits a
  // different key than the one used by drawing/scale lock.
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

  const gridRef = useRef<HTMLDivElement | null>(null);
  const velRef = useRef<HTMLDivElement | null>(null);
  const keyHandlerRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const dragHappenedRef = useRef(false);
  const stepsRef = useRef<SynthStep[]>(steps);
  stepsRef.current = steps;

  const snapSteps = useMemo(() => {
    const found = SNAP_OPTIONS.find((s) => s.id === snapId);
    if (!found) return 1;
    return snapId === "bar" ? stepsPerBar : found.steps;
  }, [snapId, stepsPerBar]);

  const visibleBars = Math.max(1, Math.min(viewBars, bars - viewStartBar));
  const viewSteps = visibleBars * stepsPerBar;
  const viewStartStep = viewStartBar * stepsPerBar;
  const topMidi = Math.min(108, (baseOctave + 1) * 12 + octaveSpan * 12);
  const rowCount = octaveSpan * 12 + 1;
  const gridHeight = rowCount * ROW_H;

  useEffect(() => {
    const maxStart = Math.max(0, bars - 1);
    if (viewStartBar > maxStart) setViewStartBar(maxStart);
  }, [bars, viewStartBar]);

  useEffect(() => () => dragCleanupRef.current?.(), []);

  const flash = (msg: string) => {
    setStatus(msg);
    window.setTimeout(() => setStatus((cur) => (cur === msg ? "" : cur)), 1800);
  };

  const commit = useCallback(
    (next: SynthStep[], keep?: Set<string>) => {
      const normalized = normalizeSteps(next, totalSteps);
      onUpdateTrack({ synthSteps: normalized });
      if (keep) {
        const alive = new Set(normalized.map(keyOf));
        setSelected(new Set(Array.from(keep).filter((k) => alive.has(k))));
      }
    },
    [onUpdateTrack, totalSteps]
  );

  const selectedNotes = useMemo(
    () => steps.filter((n) => selected.has(keyOf(n))),
    [steps, selected]
  );

  const targetNotes = selectedNotes.length > 0 ? selectedNotes : steps;

  const selectedPitchClasses = useMemo(
    () => chordPitchClassesFromNotes(selectedNotes),
    [selectedNotes]
  );

  useEffect(() => {
    setAutotuneSettings((prev) => {
      const mode = scaleMode === "chromatic" ? "chromatic" : "scale";
      if (prev.key === scaleRoot && prev.scale === scaleMode && prev.mode === mode) return prev;
      return { ...prev, key: scaleRoot, scale: scaleMode, mode };
    });
  }, [scaleRoot, scaleMode]);

  useEffect(() => {
    if (autotuneSettings.chordPitchClasses.length === 0) return;
    setAutotuneSettings((prev) => {
      const same =
        prev.chordPitchClasses.length === selectedPitchClasses.length &&
        prev.chordPitchClasses.every((pc, i) => pc === selectedPitchClasses[i]);
      return same ? prev : { ...prev, chordPitchClasses: selectedPitchClasses };
    });
  }, [selectedPitchClasses, autotuneSettings.chordPitchClasses.length]);

  const updateAutotuneSettings = useCallback(
    (patch: Partial<AutotuneMidiSnapSettings>) => {
      setAutotuneSettings((prev) => sanitizeAutotuneMidiSettings({ ...prev, ...patch }));
      setAutotuneMessage("");
    },
    []
  );

  const autotunePreview: AutotuneMidiPreview = useMemo(() => {
    const empty: AutotuneMidiPreview = {
      selectionChanged: 0,
      trackChanged: 0,
      selectionTotal: 0,
      trackTotal: 0,
      outsideRange: 0,
    };
    if (!autotuneOpen) return empty;
    const selectionResult = snapAutotuneSynthSteps(steps, autotuneSettings, {
      scope: "selection",
      selection: selected,
    });
    const trackResult = snapAutotuneSynthSteps(steps, autotuneSettings, { scope: "track" });
    return {
      selectionChanged: selectionResult.changed,
      trackChanged: trackResult.changed,
      selectionTotal: selectionResult.examined,
      trackTotal: trackResult.examined,
      outsideRange:
        selectionResult.examined > 0 ? selectionResult.outsideRange : trackResult.outsideRange,
    };
  }, [autotuneOpen, steps, autotuneSettings, selected]);

  const autotuneFollowNotes: AutotuneTargetNote[] = useMemo(
    () =>
      autotuneFollow
        ? buildTargetTimelineFromSynthSteps(
            autotuneFollowSource === "selection" ? selectedNotes : steps,
            { transitionMs: autotuneSettings.transitionMs }
          )
        : [],
    [
      autotuneFollow,
      autotuneFollowSource,
      selectedNotes,
      steps,
      autotuneSettings.transitionMs,
    ]
  );

  const autotuneOwner = `pianoroll:${track.id}`;
  useEffect(() => {
    if (!autotuneFollow) {
      clearAutotuneMidiFollow(autotuneOwner);
      return;
    }
    setAutotuneMidiFollowFromTrack(track, {
      owner: autotuneOwner,
      enabled: true,
      source: autotuneFollowSource,
      key: autotuneSettings.key,
      scale: autotuneSettings.scale,
      mode: autotuneSettings.mode,
      transitionMs: autotuneSettings.transitionMs,
      selectedSynthKeys: new Set(selectedNotes.map(synthStepKey)),
    });
    return () => clearAutotuneMidiFollow(autotuneOwner);
  }, [
    autotuneFollow,
    autotuneFollowSource,
    autotuneOwner,
    track,
    selectedNotes,
    autotuneSettings.key,
    autotuneSettings.scale,
    autotuneSettings.mode,
    autotuneSettings.transitionMs,
  ]);

  const followNoteKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const note of autotuneFollowNotes) {
      keys.add(`${Math.round(note.startBeat * 4)}:${note.midi}`);
    }
    return keys;
  }, [autotuneFollowNotes]);

  const applyAutotune = useCallback(
    (scope: "selection" | "track") => {
      const result = snapAutotuneSynthSteps(steps, autotuneSettings, {
        scope,
        selection: selected,
      });
      if (result.examined === 0) {
        setAutotuneMessage(
          scope === "selection" ? "Select notes first" : "This track has no notes"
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
      onBeginEdit?.();
      if (scope === "selection") {
        // Re-apply the caller's selection to the moved notes so the user can
        // keep nudging or transposing the same phrase.
        commit(result.after, result.selection);
      } else {
        const alive = new Set(result.after.map(synthStepKey));
        commit(result.after, new Set(Array.from(selected).filter((key) => alive.has(key))));
      }
      setAutotuneMessage(
        `Auto-Tuned ${result.changed} note${result.changed === 1 ? "" : "s"} to ${autotuneMidiScaleLabel(
          {
            mode: autotuneSettings.mode,
            key: autotuneSettings.key,
            scale: autotuneSettings.scale,
          }
        )}`
      );
    },
    [steps, autotuneSettings, selected, onBeginEdit, commit]
  );

  const stepAtClientX = (clientX: number): number => {
    const el = gridRef.current;
    if (!el) return viewStartStep;
    const rect = el.getBoundingClientRect();
    const rel = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 0.999999);
    return viewStartStep + Math.floor(rel * viewSteps);
  };

  const midiAtClientY = (clientY: number): number => {
    const el = gridRef.current;
    if (!el) return topMidi;
    const rect = el.getBoundingClientRect();
    const row = clamp(Math.floor((clientY - rect.top) / ROW_H), 0, rowCount - 1);
    return clamp(topMidi - row, 12, 108);
  };

  const snapStepDown = (step: number): number => Math.floor(step / snapSteps) * snapSteps;
  const snapStepNear = (step: number): number => Math.round(step / snapSteps) * snapSteps;

  const resolveDrawMidi = (midi: number): number =>
    scaleLock ? clamp(snapToScale(midi, scaleRoot, scaleMode), 12, 108) : midi;

  const addNote = (step: number, midi: number) => {
    const start = clamp(snapStepDown(step), 0, totalSteps - 1);
    const pitch = resolveDrawMidi(midi);
    const exists = steps.some((n) => n.step === start && n.midi === pitch);
    onBeginEdit?.();
    if (exists) {
      flash(`${midiName(pitch)} already has a note at this step`);
      return;
    }
    const note: SynthStep = {
      step: start,
      midi: pitch,
      velocity: 0.8,
      lengthSteps: clamp(noteLen, 1, totalSteps - start),
    };
    commit([...steps, note], new Set([keyOf(note)]));
    onAudition?.(pitch, 0.8);
    flash(`Added ${midiName(pitch)} at step ${start + 1}`);
  };

  const eraseNote = (note: SynthStep) => {
    onBeginEdit?.();
    const key = keyOf(note);
    commit(
      steps.filter((n) => keyOf(n) !== key),
      new Set(Array.from(selected).filter((k) => k !== key))
    );
  };

  const startNoteDrag = (
    e: React.MouseEvent,
    note: SynthStep,
    mode: "move" | "resize"
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = gridRef.current;
    if (!el) return;
    keyHandlerRef.current?.focus();
    const rect = el.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const key = keyOf(note);
    const alreadySelected = selected.has(key);

    if (e.shiftKey && alreadySelected && tool !== "erase") {
      const next = new Set(selected);
      next.delete(key);
      setSelected(next);
      return;
    }

    let baseSelection = selected;
    if (!alreadySelected) {
      baseSelection = e.shiftKey ? new Set([...selected, key]) : new Set([key]);
      setSelected(baseSelection);
    }

    if (tool === "erase" || e.altKey) {
      onBeginEdit?.();
      commit(steps.filter((n) => keyOf(n) !== key));
      return;
    }

    const origin = steps.map((n) => ({ ...n }));
    const dragKeys = new Set(baseSelection);
    const group = origin.filter((n) => dragKeys.has(keyOf(n)));
    const minGroupStep = Math.min(...group.map((n) => n.step));
    const maxGroupEnd = Math.max(...group.map((n) => n.step + (n.lengthSteps ?? 1)));
    const minGroupMidi = Math.min(...group.map((n) => n.midi));
    const maxGroupMidi = Math.max(...group.map((n) => n.midi));
    dragHappenedRef.current = false;
    let began = false;

    const onMove = (me: MouseEvent) => {
      const dx = me.clientX - startX;
      const dy = me.clientY - startY;
      if (!dragHappenedRef.current && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      if (!dragHappenedRef.current) {
        dragHappenedRef.current = true;
        onBeginEdit?.();
        began = true;
      }
      const rawDeltaSteps = Math.round((dx / Math.max(1, rect.width)) * viewSteps);
      const deltaSteps = Math.round(rawDeltaSteps / snapSteps) * snapSteps;
      if (mode === "move") {
        const deltaMidi = -Math.round(dy / ROW_H);
        const clampedStep = clamp(deltaSteps, -minGroupStep, totalSteps - maxGroupEnd);
        const clampedMidi = clamp(deltaMidi, 12 - minGroupMidi, 108 - maxGroupMidi);
        const moved = group.map((n) => ({
          ...n,
          step: n.step + clampedStep,
          midi: n.midi + clampedMidi,
          ...(typeof n.slideToMidi === "number"
            ? { slideToMidi: clamp(n.slideToMidi + clampedMidi, 12, 108) }
            : {}),
        }));
        const movedKeys = new Set(moved.map(keyOf));
        // Dropping any unselected note the selection lands on, then appending the
        // moved notes last, means the moved material always wins the collision
        // instead of being silently overwritten by the note it replaced.
        const rest = origin.filter(
          (n) => !dragKeys.has(keyOf(n)) && !movedKeys.has(keyOf(n))
        );
        const nextKeys = new Set(moved.map(keyOf));
        commit([...rest, ...moved], nextKeys);
      } else {
        const newLen = clamp(
          Math.round((noteLenCandidate(rect, dx, origin, key)) / snapSteps) * snapSteps,
          snapSteps,
          totalSteps - note.step
        );
        const next = origin.map((n) =>
          keyOf(n) === key ? { ...n, lengthSteps: newLen } : n
        );
        commit(next, dragKeys);
      }
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      dragCleanupRef.current = null;
      if (began) flash(mode === "move" ? "Moved note(s)" : "Resized note");
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = onUp;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  function noteLenCandidate(
    rect: DOMRect,
    dx: number,
    origin: SynthStep[],
    key: string
  ): number {
    const orig = origin.find((n) => keyOf(n) === key)?.lengthSteps ?? 1;
    const rawEnd = orig + Math.round((dx / Math.max(1, rect.width)) * viewSteps);
    return Math.max(snapSteps, rawEnd);
  }

  const startMarquee = (e: React.MouseEvent) => {
    const el = gridRef.current;
    if (!el) return;
    keyHandlerRef.current?.focus();
    const rect = el.getBoundingClientRect();
    const x0 = clamp(e.clientX - rect.left, 0, rect.width);
    const y0 = clamp(e.clientY - rect.top, 0, rect.height);
    let moved = false;
    const additive = e.shiftKey;
    const base = additive ? new Set(selected) : new Set<string>();

    const onMove = (me: MouseEvent) => {
      moved = true;
      const x1 = clamp(me.clientX - rect.left, 0, rect.width);
      const y1 = clamp(me.clientY - rect.top, 0, rect.height);
      setMarquee({ x0, y0, x1, y1 });
      const left = Math.min(x0, x1);
      const right = Math.max(x0, x1);
      const top = Math.min(y0, y1);
      const bottom = Math.max(y0, y1);
      const hit = new Set(base);
      for (const n of steps) {
        const nx0 = ((n.step - viewStartStep) / viewSteps) * rect.width;
        const nx1 = nx0 + Math.max(1, (n.lengthSteps ?? 1) / viewSteps) * rect.width;
        const ny0 = (topMidi - n.midi) * ROW_H;
        const ny1 = ny0 + ROW_H;
        if (nx1 >= left && nx0 <= right && ny1 >= top && ny0 <= bottom) hit.add(keyOf(n));
      }
      setSelected(hit);
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      dragCleanupRef.current = null;
      setMarquee(null);
      if (!moved) setSelected(additive ? base : new Set());
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = onUp;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const onGridPointerDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const step = stepAtClientX(e.clientX);
    const midi = midiAtClientY(e.clientY);
    if (tool === "select") {
      startMarquee(e);
    } else if (tool === "erase") {
      // erase is handled on notes; clicking empty space does nothing
    } else {
      addNote(step, midi);
      keyHandlerRef.current?.focus();
    }
  };

  const setVelocityAt = (step: number, value: number) => {
    const v = clamp(value, 0.05, 1);
    const liveSteps = stepsRef.current;
    const hasSelectedAtStep = selectedNotes.some((n) => n.step === step);
    const next = liveSteps.map((n) => {
      if (n.step !== step) return n;
      if (hasSelectedAtStep && !selected.has(keyOf(n))) return n;
      return { ...n, velocity: v };
    });
    commit(next, selected);
  };

  const startVelocityPaint = (e: React.MouseEvent) => {
    const el = velRef.current;
    if (!el) return;
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    onBeginEdit?.();
    const apply = (clientX: number, clientY: number) => {
      const relX = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 0.999999);
      const col = Math.floor(relX * viewSteps);
      const step = viewStartStep + col;
      const relY = 1 - clamp((clientY - rect.top) / Math.max(1, rect.height), 0, 1);
      setVelocityAt(step, relY);
    };
    apply(e.clientX, e.clientY);
    const onMove = (me: MouseEvent) => apply(me.clientX, me.clientY);
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      dragCleanupRef.current = null;
    };
    dragCleanupRef.current?.();
    dragCleanupRef.current = onUp;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const copySelection = () => {
    if (selectedNotes.length === 0) return;
    const minStep = Math.min(...selectedNotes.map((n) => n.step));
    setClipboard(selectedNotes.map((n) => ({ ...n, step: n.step - minStep })));
    flash(`Copied ${selectedNotes.length} note(s)`);
  };

  const pasteAtPlayhead = () => {
    if (clipboard.length === 0) return;
    onBeginEdit?.();
    const currentStep = Math.round(currentBeat * 4);
    const origin = clamp(snapStepDown(currentStep), 0, totalSteps - 1);
    const pasted: SynthStep[] = [];
    for (const n of clipboard) {
      const step = origin + n.step;
      if (step < 0 || step >= totalSteps) continue;
      pasted.push({ ...n, step });
    }
    if (pasted.length === 0) {
      flash("Paste position is outside the arrangement");
      return;
    }
    commit([...steps, ...pasted], new Set(pasted.map(keyOf)));
    flash(`Pasted ${pasted.length} note(s)`);
  };

  const duplicateSelection = () => {
    if (selectedNotes.length === 0) return;
    onBeginEdit?.();
    const minStep = Math.min(...selectedNotes.map((n) => n.step));
    const duped = selectedNotes
      .map((n) => ({ ...n, step: n.step + stepsPerBar }))
      .filter((n) => n.step < totalSteps);
    if (duped.length === 0) {
      flash("No room to duplicate to the next bar");
      return;
    }
    commit([...steps, ...duped], new Set(duped.map(keyOf)));
    flash(`Duplicated ${duped.length} note(s) to the next bar`);
  };

  const deleteSelection = () => {
    if (selectedNotes.length === 0) return;
    onBeginEdit?.();
    const keys = new Set(selectedNotes.map(keyOf));
    commit(steps.filter((n) => !keys.has(keyOf(n))), new Set());
    flash(`Deleted ${keys.size} note(s)`);
  };

  const quantizeSelection = () => {
    if (targetNotes.length === 0) return;
    onBeginEdit?.();
    const keys = new Set(targetNotes.map(keyOf));
    const next = steps.map((n) =>
      keys.has(keyOf(n))
        ? { ...n, step: clamp(snapStepNear(n.step), 0, totalSteps - 1) }
        : n
    );
    commit(next, selected);
    flash(`Quantized ${keys.size} note(s) to ${snapId}`);
  };

  const humanizeSelection = () => {
    if (targetNotes.length === 0) return;
    onBeginEdit?.();
    const keys = new Set(targetNotes.map(keyOf));
    const next = steps.map((n) => {
      if (!keys.has(keyOf(n))) return n;
      const stepJitter = Math.round((Math.random() - 0.5) * 2);
      const velJitter = (Math.random() - 0.5) * 0.22;
      return {
        ...n,
        step: clamp(n.step + stepJitter, 0, totalSteps - 1),
        velocity: clamp(n.velocity + velJitter, 0.05, 1),
      };
    });
    commit(next, selected);
    flash(`Humanized ${keys.size} note(s)`);
  };

  const legatoSelection = () => {
    if (targetNotes.length === 0) return;
    onBeginEdit?.();
    const keys = new Set(targetNotes.map(keyOf));
    const sorted = [...steps].sort((a, b) => a.step - b.step);
    const next = steps.map((n) => {
      if (!keys.has(keyOf(n))) return n;
      const nextStart = sorted.find((o) => o.step > n.step)?.step ?? totalSteps;
      return { ...n, lengthSteps: clamp(nextStart - n.step, 1, totalSteps - n.step) };
    });
    commit(next, selected);
    flash("Extended notes to legato");
  };

  const snapSelectionToScale = () => {
    if (targetNotes.length === 0) return;
    onBeginEdit?.();
    const keys = new Set(targetNotes.map(keyOf));
    const snapped = targetNotes.map((n) => ({
      ...n,
      midi: clamp(snapToScale(n.midi, scaleRoot, scaleMode), 12, 108),
    }));
    const snappedKeys = new Set(snapped.map(keyOf));
    const rest = steps.filter((n) => !keys.has(keyOf(n)) && !snappedKeys.has(keyOf(n)));
    commit([...rest, ...snapped], snappedKeys);
    flash(`Snapped ${keys.size} note(s) to ${NOTE_LABEL(scaleRoot)} ${SCALE_LABELS[scaleMode]}`);
  };

  const selectAllInView = () => {
    const hit = steps.filter(
      (n) => n.step >= viewStartStep && n.step < viewStartStep + viewSteps
    );
    setSelected(new Set(hit.map(keyOf)));
    flash(`Selected ${hit.length} note(s) in view`);
  };

  const clearCurrentView = () => {
    onBeginEdit?.();
    commit(
      steps.filter((n) => n.step < viewStartStep || n.step >= viewStartStep + viewSteps),
      new Set()
    );
    flash("Cleared notes in view");
  };

  const transposeSelection = (semitones: number) => {
    if (targetNotes.length === 0) return;
    onBeginEdit?.();
    const keys = new Set(targetNotes.map(keyOf));
    const moved = targetNotes.map((n) => ({
      ...n,
      midi: clamp(n.midi + semitones, 12, 108),
    }));
    const movedKeys = new Set(moved.map(keyOf));
    const rest = steps.filter((n) => !keys.has(keyOf(n)) && !movedKeys.has(keyOf(n)));
    commit([...rest, ...moved], movedKeys);
  };

  const nudgeSelection = (deltaStep: number, deltaMidi: number) => {
    if (selectedNotes.length === 0) return;
    onBeginEdit?.();
    const minStep = Math.min(...selectedNotes.map((n) => n.step));
    const maxEnd = Math.max(...selectedNotes.map((n) => n.step + (n.lengthSteps ?? 1)));
    const minMidi = Math.min(...selectedNotes.map((n) => n.midi));
    const maxMidi = Math.max(...selectedNotes.map((n) => n.midi));
    const ds = clamp(deltaStep, -minStep, totalSteps - maxEnd);
    const dm = clamp(deltaMidi, 12 - minMidi, 108 - maxMidi);
    if (ds === 0 && dm === 0) return;
    const keys = new Set(selectedNotes.map(keyOf));
    const moved = selectedNotes.map((n) => ({ ...n, step: n.step + ds, midi: n.midi + dm }));
    const movedKeys = new Set(moved.map(keyOf));
    const rest = steps.filter((n) => !keys.has(keyOf(n)) && !movedKeys.has(keyOf(n)));
    commit([...rest, ...moved], movedKeys);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target && (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA")) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (k === "c") {
        e.preventDefault();
        copySelection();
      } else if (k === "v") {
        e.preventDefault();
        pasteAtPlayhead();
      } else if (k === "d") {
        e.preventDefault();
        duplicateSelection();
      } else if (k === "a") {
        e.preventDefault();
        selectAllInView();
      }
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      deleteSelection();
      return;
    }
    if (e.key === "Escape") {
      setSelected(new Set());
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      nudgeSelection(-snapSteps, 0);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      nudgeSelection(snapSteps, 0);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      nudgeSelection(0, e.shiftKey ? 12 : 1);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      nudgeSelection(0, e.shiftKey ? -12 : 1);
    }
  };

  const rows = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < rowCount; i++) out.push(topMidi - i);
    return out;
  }, [rowCount, topMidi]);

  const stepsInView = useMemo(
    () => steps.filter((n) => n.step >= viewStartStep && n.step < viewStartStep + viewSteps),
    [steps, viewStartStep, viewSteps]
  );
  const ghostsInView = useMemo(
    () =>
      (ghostSteps || []).filter(
        (n) => n.step >= viewStartStep && n.step < viewStartStep + viewSteps
      ),
    [ghostSteps, viewStartStep, viewSteps]
  );

  const velocityByStep = useMemo(() => {
    const map = new Map<number, { max: number; count: number }>();
    for (const n of steps) {
      const cur = map.get(n.step) || { max: 0, count: 0 };
      map.set(n.step, { max: Math.max(cur.max, n.velocity), count: cur.count + 1 });
    }
    return map;
  }, [steps]);

  const beginPlayheadDrag = (e: React.MouseEvent) => {
    if (!onSeekBeat) return;
    e.preventDefault();
    e.stopPropagation();
    const grid = gridRef.current;
    if (!grid) return;
    const rect = grid.getBoundingClientRect();
    const seek = (clientX: number) => {
      const norm = Math.max(0, Math.min(0.999999, (clientX - rect.left) / rect.width));
      const step = viewStartStep + norm * viewSteps;
      onSeekBeat(Math.min(bars - 0.25, step / 4));
    };
    seek(e.clientX);
    const onMove = (me: MouseEvent) => seek(me.clientX);
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      dragCleanupRef.current = null;
    };
    dragCleanupRef.current?.();
    dragCleanupRef.current = onUp;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const playheadSteps = currentBeat * 4;
  const playheadPct =
    playheadSteps >= viewStartStep && playheadSteps <= viewStartStep + viewSteps
      ? ((playheadSteps - viewStartStep) / viewSteps) * 100
      : null;

  const selectedVelocity =
    selectedNotes.length > 0
      ? selectedNotes.reduce((acc, n) => acc + n.velocity, 0) / selectedNotes.length
      : 0;

  const chordEvents = chordTrack?.enabled ? chordTrack.events : [];
  const visibleChords = chordEvents.filter(
    (event) =>
      event.beat + event.durationBeats > viewStartStep / 4 &&
      event.beat < (viewStartStep + viewSteps) / 4
  );
  const viewChord = chordEvents.length > 0 ? chordAtBeat(chordEvents, viewStartStep / 4) : null;
  const viewChordTones = viewChord ? chordPitchClasses(viewChord) : [];
  const selectedStampEvent =
    chordEvents.find((event) => event.id === stampChordId) || viewChord || chordEvents[0] || null;
  const transformFrom = targetNotes.length
    ? Math.min(...targetNotes.map((n) => n.step))
    : 0;
  const transformTo = targetNotes.length
    ? Math.max(...targetNotes.map((n) => n.step + (n.lengthSteps ?? 1)))
    : totalSteps;

  const stampChord = () => {
    if (!selectedStampEvent) return;
    onBeginEdit?.();
    const start = clamp(snapStepDown(Math.round(currentBeat * 4)), 0, totalSteps - 1);
    const notes: SynthStep[] = chordMidiNotes(selectedStampEvent).map((midi) => ({
      step: start,
      midi,
      velocity: 0.8,
      lengthSteps: clamp(noteLen, 1, totalSteps - start),
    }));
    const next = dedupeSteps([...steps, ...notes]);
    commit(next, new Set(notes.map(keyOf)));
    flash(`Stamped ${chordEventSymbol(selectedStampEvent)} at step ${start + 1}`);
  };

  return (
    <div
      className="cl-pr"
      ref={keyHandlerRef}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="cl-pr-toolbar">
        <div className="cl-pr-group">
          <span className="cl-pr-tool-lbl">Tool</span>
          {(
            [
              ["draw", "Draw"],
              ["erase", "Erase"],
              ["select", "Select"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              className={`cl-chip ${tool === id ? "active" : ""}`}
              onClick={() => setTool(id)}
              title={id === "draw" ? "Click empty grid to add · drag notes to move" : id === "erase" ? "Click notes to erase" : "Drag a box to select notes"}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="cl-pr-group">
          <span className="cl-pr-tool-lbl">Snap</span>
          <select className="cl-select cl-select-xs" value={snapId} onChange={(e) => setSnapId(e.target.value)}>
            {SNAP_OPTIONS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.id}
              </option>
            ))}
          </select>
          <span className="cl-pr-tool-lbl">Len</span>
          <select
            className="cl-select cl-select-xs"
            value={noteLen}
            onChange={(e) => setNoteLen(Number(e.target.value))}
          >
            <option value={1}>1/16</option>
            <option value={2}>1/8</option>
            <option value={3}>3/16</option>
            <option value={4}>1/4</option>
            <option value={6}>3/8</option>
            <option value={8}>1/2</option>
            <option value={16}>1 Bar</option>
          </select>
        </div>

        <div className="cl-pr-group">
          <span className="cl-pr-tool-lbl">Oct</span>
          <button className="cl-btn cl-btn-xs" onClick={() => setBaseOctave((o) => Math.max(0, o - 1))} title="View down one octave">
            -
          </button>
          <span className="cl-pr-badge">
            C{baseOctave}–C{baseOctave + octaveSpan}
          </span>
          <button className="cl-btn cl-btn-xs" onClick={() => setBaseOctave((o) => Math.min(7, o + 1))} title="View up one octave">
            +
          </button>
          <button
            className={`cl-btn cl-btn-xs ${octaveSpan === 2 ? "active" : ""}`}
            onClick={() => setOctaveSpan((s) => (s === 1 ? 2 : 1))}
          >
            {octaveSpan} Oct
          </button>
        </div>

        <div className="cl-pr-group">
          <span className="cl-pr-tool-lbl">View</span>
          <select
            className="cl-select cl-select-xs"
            value={viewBars}
            onChange={(e) => {
              const n = Number(e.target.value) as 1 | 2 | 4 | 8;
              setViewBars(n);
              setViewStartBar((b) => Math.min(b, Math.max(0, bars - n)));
            }}
          >
            {[1, 2, 4, 8].map((n) => (
              <option key={n} value={n}>
                {n} bar{n > 1 ? "s" : ""}
              </option>
            ))}
          </select>
          <button
            className="cl-btn cl-btn-xs"
            onClick={() => setViewStartBar((b) => Math.max(0, b - visibleBars))}
            disabled={viewStartBar <= 0}
            title="Previous page"
          >
            ‹
          </button>
          <span className="cl-pr-badge">
            {viewStartBar + 1}–{viewStartBar + visibleBars}/{bars}
          </span>
          <button
            className="cl-btn cl-btn-xs"
            onClick={() => setViewStartBar((b) => Math.min(Math.max(0, bars - visibleBars), b + visibleBars))}
            disabled={viewStartBar + visibleBars >= bars}
            title="Next page"
          >
            ›
          </button>
        </div>

        <div className="cl-pr-group">
          <span className="cl-pr-tool-lbl">Scale</span>
          <select className="cl-select cl-select-xs" value={scaleRoot} onChange={(e) => setScaleRoot(Number(e.target.value))}>
            {NOTE_NAMES_FOR_SELECT.map((n, i) => (
              <option key={n} value={i}>
                {n}
              </option>
            ))}
          </select>
          <select
            className="cl-select cl-select-xs"
            value={scaleMode}
            onChange={(e) => setScaleMode(e.target.value as ScaleId)}
          >
            {(Object.keys(SCALES) as ScaleId[]).map((id) => (
              <option key={id} value={id}>
                {SCALE_LABELS[id]}
              </option>
            ))}
          </select>
          <button
            className={`cl-chip ${scaleLock ? "active" : ""}`}
            onClick={() => setScaleLock((v) => !v)}
            title="Lock drawing to the selected scale"
          >
            Lock
          </button>
          <button className="cl-btn cl-btn-xs" onClick={snapSelectionToScale} title="Move selected notes to the nearest scale pitch">
            Fit
          </button>
        </div>

        <div className="cl-pr-group">
          <button
            className={`cl-chip ${autotuneOpen ? "active" : ""} ${autotuneFollow ? "follow-on" : ""}`}
            onClick={() => setAutotuneOpen((v) => !v)}
            title="Scale-snap notes, or feed these notes to the live Auto-Tune node as a target melody"
            aria-expanded={autotuneOpen}
          >
            Auto-Tune MIDI
          </button>
        </div>

        {chordEvents.length > 0 && (
          <div className="cl-pr-group">
            <span className="cl-pr-tool-lbl">Chord</span>
            <select
              className="cl-select cl-select-xs"
              value={selectedStampEvent?.id || ""}
              aria-label="Chord to stamp"
              onChange={(e) => setStampChordId(e.target.value)}
            >
              {chordEvents.map((event) => (
                <option key={event.id} value={event.id}>
                  {chordEventSymbol(event)}
                </option>
              ))}
            </select>
            <button
              className="cl-btn cl-btn-xs"
              onClick={stampChord}
              title="Insert the selected chord at the playhead"
            >
              Stamp
            </button>
            {viewChord && (
              <span className="cl-pr-badge" title="Chord sounding at the current view">
                {chordEventSymbol(viewChord)}
              </span>
            )}
          </div>
        )}

        <div className="cl-pr-group">
          <button className="cl-btn cl-btn-xs" onClick={quantizeSelection} title="Quantize selected (or all) notes to the snap grid">
            Quantize
          </button>
          <button className="cl-btn cl-btn-xs" onClick={humanizeSelection} title="Add musical timing/velocity variation">
            Humanize
          </button>
          <button className="cl-btn cl-btn-xs" onClick={legatoSelection} title="Extend notes to the next note start">
            Legato
          </button>
          <button className="cl-btn cl-btn-xs" onClick={duplicateSelection} title="Duplicate selection to the next bar">
            Dup →
          </button>
          <button className="cl-btn cl-btn-xs" onClick={() => transposeSelection(-12)} title="Transpose selection (or all) down an octave">
            -12
          </button>
          <button className="cl-btn cl-btn-xs" onClick={() => transposeSelection(12)} title="Transpose selection (or all) up an octave">
            +12
          </button>
        </div>

        <div className="cl-pr-group">
          <button className="cl-btn cl-btn-xs" onClick={copySelection} disabled={selectedNotes.length === 0}>
            Copy
          </button>
          <button className="cl-btn cl-btn-xs" onClick={pasteAtPlayhead} disabled={clipboard.length === 0}>
            Paste
          </button>
          <button className="cl-btn cl-btn-xs" onClick={deleteSelection} disabled={selectedNotes.length === 0}>
            Del
          </button>
          <button className="cl-btn cl-btn-xs" onClick={selectAllInView} title="Select all notes in view">
            All
          </button>
          <button className="cl-btn cl-btn-xs" onClick={clearCurrentView} title="Clear notes in the visible bars">
            Clear
          </button>
          <button
            className={`cl-chip ${showGhosts ? "active" : ""}`}
            onClick={() => setShowGhosts((v) => !v)}
            title="Show notes from other synth tracks"
          >
            Ghost
          </button>
        </div>

        {selectedNotes.length > 0 && (
          <div className="cl-pr-group cl-pr-vel-selected">
            <span className="cl-pr-tool-lbl">{selectedNotes.length} sel · Vel</span>
            <input
              type="range"
              className="cl-pan-slider"
              min={0.05}
              max={1}
              step={0.05}
              value={selectedVelocity}
              onChange={(e) => {
                const v = Number(e.target.value);
                const keys = new Set(selectedNotes.map(keyOf));
                commit(
                  steps.map((n) => (keys.has(keyOf(n)) ? { ...n, velocity: v } : n)),
                  selected
                );
              }}
            />
            <EditableNumber
              className="cl-pr-badge"
              value={selectedVelocity}
              min={0.05}
              max={1}
              step={0.05}
              format={(v) => `${Math.round(v * 100)}%`}
              ariaLabel="Selected note velocity percentage"
              onChange={(v) => {
                const keys = new Set(selectedNotes.map(keyOf));
                commit(
                  steps.map((n) => (keys.has(keyOf(n)) ? { ...n, velocity: v } : n)),
                  selected
                );
              }}
            />
          </div>
        )}
      </div>

      {autotuneOpen && (
        <AutotuneMidiPanel
          keyRoot={scaleRoot}
          scale={scaleMode}
          onKeyChange={setScaleRoot}
          onScaleChange={setScaleMode}
          settings={autotuneSettings}
          onSettingsChange={updateAutotuneSettings}
          selectedPitchClasses={selectedPitchClasses}
          selectedCount={selectedNotes.length}
          totalCount={steps.length}
          onApplySelection={() => applyAutotune("selection")}
          onApplyTrack={() => applyAutotune("track")}
          preview={autotunePreview}
          followEnabled={autotuneFollow}
          onFollowChange={setAutotuneFollow}
          followSource={autotuneFollowSource}
          onFollowSourceChange={setAutotuneFollowSource}
          followNotes={autotuneFollowNotes}
          currentBeat={currentBeat}
          message={autotuneMessage}
        />
      )}

      {autotuneFollow && autotuneFollowNotes.length > 0 && (
        <div className="cl-pr-target-lane" aria-label="MIDI follow target lane">
          <span className="cl-pr-target-lane-lbl">TARGET</span>
          <div className="cl-pr-target-lane-track">
            {autotuneFollowNotes.map((note, index) => {
              const startStep = note.startBeat * 4;
              if (startStep < viewStartStep || startStep >= viewStartStep + viewSteps) return null;
              const widthSteps = Math.max(0.25, note.durationBeats * 4);
              return (
                <span
                  key={`${note.midi}-${note.startBeat}-${index}`}
                  className="cl-pr-target-note"
                  style={{
                    left: `${((startStep - viewStartStep) / viewSteps) * 100}%`,
                    width: `${Math.max(0.6, (widthSteps / viewSteps) * 100)}%`,
                  }}
                  title={`${midiName(note.midi)} follow target`}
                >
                  {midiName(note.midi)}
                </span>
              );
            })}
          </div>
        </div>
      )}

      <div className="cl-pr-body">
        <div className="cl-pr-keys" style={{ width: KEY_W }}>
          {rows.map((midi) => {
            const black = isBlackKey(midi);
            const inScale = isInScale(midi, scaleRoot, scaleMode);
            const isRoot = ((midi - scaleRoot) % 12 + 12) % 12 === 0;
            return (
              <button
                key={midi}
                className={`cl-pr-key ${black ? "black" : "white"} ${inScale ? "in-scale" : ""} ${isRoot ? "root" : ""}`}
                style={{ height: ROW_H }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onAudition?.(midi, 0.8);
                }}
                title={`Audition ${midiName(midi)}`}
              >
                {midi % 12 === 0 || isRoot ? midiName(midi) : ""}
              </button>
            );
          })}
        </div>

        <div className="cl-pr-main">
          {visibleChords.length > 0 && (
            <div className="cl-pr-chord-strip" role="group" aria-label="Chord track ruler">
              {visibleChords.map((event) => {
                const start = (event.beat * 4 - viewStartStep) / viewSteps;
                const width = (event.durationBeats * 4) / viewSteps;
                return (
                  <div
                    key={`chord-${event.id}`}
                    className={`cl-pr-chord-chip ${
                      currentBeat >= event.beat && currentBeat < event.beat + event.durationBeats
                        ? "now"
                        : ""
                    }`}
                    style={{
                      left: `${Math.max(0, start) * 100}%`,
                      width: `${Math.max(0.5, Math.min(1 - Math.max(0, start), width) * 100)}%`,
                    }}
                    title={`${chordEventSymbol(event)} — ${event.durationBeats} beats`}
                  >
                    {chordEventSymbol(event)}
                  </div>
                );
              })}
            </div>
          )}
          <div
            className={`cl-pr-grid tool-${tool}`}
            ref={gridRef}
            style={{ height: gridHeight }}
            onMouseDown={onGridPointerDown}
          >
            {rows.map((midi) => {
              const black = isBlackKey(midi);
              const inScale = isInScale(midi, scaleRoot, scaleMode);
              return (
                <div
                  key={midi}
                  className={`cl-pr-row ${black ? "black" : "white"} ${inScale ? "in-scale" : "out-scale"} ${
                    viewChordTones.includes(((midi % 12) + 12) % 12) ? "chord-tone" : ""
                  }`}
                  style={{ height: ROW_H }}
                />
              );
            })}

            <div
              className="cl-pr-gridlines"
              style={{
                backgroundSize: `${100 / viewSteps}% 100%, ${100 / Math.max(1, visibleBars)}% 100%`,
              }}
            />

            {showGhosts &&
              ghostsInView.map((n) => {
                const top = (topMidi - n.midi) * ROW_H;
                if (top < 0 || top > gridHeight - ROW_H) return null;
                return (
                  <div
                    key={`g-${keyOf(n)}`}
                    className="cl-pr-ghost"
                    style={{
                      left: `${((n.step - viewStartStep) / viewSteps) * 100}%`,
                      width: `${Math.max(0.5, ((n.lengthSteps ?? 1) / viewSteps) * 100)}%`,
                      top,
                      height: ROW_H - 2,
                    }}
                    title={`${midiName(n.midi)} (ghost)`}
                  />
                );
              })}

            {stepsInView.map((n) => {
              const key = keyOf(n);
              const selectedNote = selected.has(key);
              const top = (topMidi - n.midi) * ROW_H;
              if (top < 0 || top > gridHeight - ROW_H) return null;
              const inScale = isInScale(n.midi, scaleRoot, scaleMode);
              return (
                <div
                  key={key}
                  className={`cl-pr-note ${selectedNote ? "selected" : ""} ${
                    inScale ? "" : "out-scale"
                  } ${followNoteKeys.has(key) ? "follow-target" : ""}`}
                  style={{
                    left: `${((n.step - viewStartStep) / viewSteps) * 100}%`,
                    width: `${Math.max(0.35, ((n.lengthSteps ?? 1) / viewSteps) * 100)}%`,
                    top: top + 1,
                    height: ROW_H - 2,
                    opacity: 0.35 + n.velocity * 0.65,
                  }}
                  title={`${midiName(n.midi)} · step ${n.step + 1} · vel ${Math.round(n.velocity * 100)} · drag to move, right edge to resize, alt+click to erase`}
                  onMouseDown={(e) => startNoteDrag(e, n, "move")}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    eraseNote(n);
                  }}
                >
                  <span className="cl-pr-note-label">{midiName(n.midi)}</span>
                  <div
                    className="cl-pr-note-resize"
                    onMouseDown={(e) => startNoteDrag(e, n, "resize")}
                    title="Drag to resize"
                  />
                </div>
              );
            })}

            {marquee && (
              <div
                className="cl-pr-marquee"
                style={{
                  left: Math.min(marquee.x0, marquee.x1),
                  top: Math.min(marquee.y0, marquee.y1),
                  width: Math.abs(marquee.x1 - marquee.x0),
                  height: Math.abs(marquee.y1 - marquee.y0),
                }}
              />
            )}

            {playheadPct !== null && (
              <>
                <div className="cl-pr-playhead" style={{ left: `${playheadPct}%` }} />
                {onSeekBeat ? (
                  <div
                    className="cl-pr-playhead-hit"
                    style={{ left: `${playheadPct}%` }}
                    title="Drag the playhead"
                    onMouseDown={beginPlayheadDrag}
                  />
                ) : null}
              </>
            )}
          </div>

          <div className="cl-pr-velocity">
            <div className="cl-pr-vel-title">
              <span>VEL</span>
              <span>{selectedNotes.length > 0 ? `${selectedNotes.length} selected` : "drag to set velocity"}</span>
            </div>
            <div
              className="cl-pr-vel-lane"
              ref={velRef}
              onMouseDown={startVelocityPaint}
              title="Drag up/down to set the velocity of notes starting at that step"
            >
              {Array.from({ length: viewSteps }, (_, i) => {
                const step = viewStartStep + i;
                const entry = velocityByStep.get(step);
                const isNow = isPlaying && Math.round(currentBeat * 4) === step;
                return (
                  <div key={step} className={`cl-pr-vel-slot ${isNow ? "now" : ""}`}>
                    {entry && (
                      <div
                        className="cl-pr-vel-bar"
                        style={{ height: `${Math.round(entry.max * 100)}%` }}
                        title={`Step ${step + 1}: ${entry.count} note(s), max vel ${Math.round(entry.max * 100)}`}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <div className="cl-pr-footer">
        <span>
          {steps.length} note(s) · view bars {viewStartBar + 1}–{viewStartBar + visibleBars}
        </span>
        <span>{status}</span>
        <span className="cl-pr-hint">Shift+click multi-select · Alt+click erase · Ctrl+C/V/D · Arrows nudge</span>
      </div>
    </div>
  );
};

const NOTE_NAMES_FOR_SELECT = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

function NOTE_LABEL(pc: number): string {
  return NOTE_NAMES_FOR_SELECT[((pc % 12) + 12) % 12];
}
