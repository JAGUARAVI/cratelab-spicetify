import React, { useMemo, useState } from "react";
import type {
  AutomationClip,
  AutomationLane,
  AutomationMode,
  AutomationParam,
  DawTrack,
  MacroKnob,
  ModRoute,
  ParameterLink,
} from "../types";
import {
  AUTOMATION_PARAM_LIST,
  AUTOMATION_PARAMS,
  defaultParamValue,
  formatParamValue,
  makeAutomationClip,
  makeAutomationPoint,
  makeMacroKnob,
  makeModRoute,
  makeParameterLink,
} from "../automation/automation";
import { EditableNumber } from "./EditableNumber";

/**
 * Automation record modes, automation clips, macro knobs, parameter links and
 * the modulation matrix. All state edits are pure arrays owned by AppShell so
 * they participate in undo/redo and persistence like every other project edit.
 */

interface AutomationModulationPanelProps {
  tracks: DawTrack[];
  selectedTrackId: string;
  automationMode: AutomationMode;
  automationLanes: AutomationLane[];
  automationClips: AutomationClip[];
  macros: MacroKnob[];
  modRoutes: ModRoute[];
  parameterLinks: ParameterLink[];
  currentBeat: number;
  totalBeats: number;
  onChangeMode: (mode: AutomationMode) => void;
  onChangeClips: (clips: AutomationClip[]) => void;
  onChangeMacros: (macros: MacroKnob[]) => void;
  onChangeRoutes: (routes: ModRoute[]) => void;
  onChangeLinks: (links: ParameterLink[]) => void;
  onBeginEdit?: () => void;
}

const MODE_HELP: Record<AutomationMode, string> = {
  read: "Read only: moving a control never writes automation.",
  write: "Write: touching a control replaces the envelope from that point.",
  latch: "Latch: after release the last value keeps writing until playback stops.",
  touch: "Touch: writes while held, then returns to the previous curve.",
  trim: "Trim: shifts the existing envelope by a relative offset.",
};

const MODES: AutomationMode[] = ["read", "write", "latch", "touch", "trim"];

export const AutomationModulationPanel: React.FC<AutomationModulationPanelProps> = ({
  tracks,
  selectedTrackId,
  automationMode,
  automationLanes,
  automationClips,
  macros,
  modRoutes,
  parameterLinks,
  currentBeat,
  totalBeats,
  onChangeMode,
  onChangeClips,
  onChangeMacros,
  onChangeRoutes,
  onChangeLinks,
  onBeginEdit,
}) => {
  const [open, setOpen] = useState(true);
  const [clipParam, setClipParam] = useState<AutomationParam>("volume");
  const selectedTrack = tracks.find((t) => t.id === selectedTrackId) || tracks[0];
  const trackName = (id: string) => tracks.find((t) => t.id === id)?.name || "Track";

  const startBeat = useMemo(
    () => Math.max(0, Math.min(totalBeats - 0.25, Math.round(currentBeat * 4) / 4)),
    [currentBeat, totalBeats]
  );

  if (!open) {
    return (
      <div className="cl-daw-section">
        <div className="cl-daw-sec-hdr">
          <span className="cl-daw-sec-title">
            Automation Modes · Macros · Mod Matrix ({macros.length} macros · {modRoutes.length} routes)
          </span>
          <button className="cl-btn cl-btn-xs" onClick={() => setOpen(true)}>
            Open
          </button>
        </div>
      </div>
    );
  }

  const addMacro = () => {
    onBeginEdit?.();
    onChangeMacros([...macros, makeMacroKnob(`Macro ${macros.length + 1}`, [])]);
  };
  const addTarget = (macro: MacroKnob) => {
    if (!selectedTrack) return;
    onBeginEdit?.();
    const param: AutomationParam = selectedTrack.type === "synth" ? "filterCutoff" : "volume";
    const base = defaultParamValue(param, selectedTrack);
    onChangeMacros(
      macros.map((m) =>
        m.id === macro.id
          ? {
              ...m,
              targets: [
                ...m.targets,
                {
                  trackId: selectedTrack.id,
                  param,
                  min: 0,
                  max: Math.max(base, 1),
                  curve: "linear",
                },
              ],
            }
          : m
      )
    );
  };
  const addClip = () => {
    if (!selectedTrack) return;
    onBeginEdit?.();
    const param: AutomationParam = "volume";
    const base = defaultParamValue(param, selectedTrack);
    const clip = makeAutomationClip(selectedTrack.id, param, startBeat, 4, [
      makeAutomationPoint(0, Math.max(0, base * 0.25), param, "linear"),
      makeAutomationPoint(4, base, param, "linear"),
    ]);
    onChangeClips([...automationClips, clip]);
  };
  const updateClip = (id: string, patch: Partial<AutomationClip>) => {
    onChangeClips(automationClips.map((clip) => (clip.id === id ? { ...clip, ...patch } : clip)));
  };
  const addClipPoint = (clip: AutomationClip) => {
    const lastBeat = clip.points.reduce((max, point) => Math.max(max, point.beat), 0);
    const beat = Math.min(
      Math.max(0, clip.lengthBeats - 0.25),
      Math.min(clip.lengthBeats, lastBeat + clip.lengthBeats / Math.max(2, clip.points.length + 1))
    );
    onBeginEdit?.();
    updateClip(clip.id, {
      points: [
        ...clip.points,
        makeAutomationPoint(
          beat,
          defaultParamValue(clip.param, tracks.find((t) => t.id === clip.trackId)),
          clip.param,
          "linear"
        ),
      ].sort((a, b) => a.beat - b.beat),
    });
  };
  const captureClipFromLane = () => {
    if (!selectedTrack) return;
    const lane = automationLanes.find(
      (candidate) => candidate.trackId === selectedTrack.id && candidate.param === clipParam
    );
    if (!lane || lane.points.length === 0) {
      return;
    }
    const start = startBeat;
    const length = Math.max(
      0.25,
      Math.min(
        totalBeats - start,
        Math.max(4, lane.points[lane.points.length - 1].beat - lane.points[0].beat)
      )
    );
    const points = lane.points
      .filter((point) => point.beat <= start + length + 1e-6)
      .map((point) =>
        makeAutomationPoint(
          Math.max(0, Math.min(length, point.beat - start)),
          point.value,
          lane.param,
          point.curve
        )
      )
      .sort((a, b) => a.beat - b.beat);
    if (points.length === 0) return;
    onBeginEdit?.();
    onChangeClips([...automationClips, makeAutomationClip(selectedTrack.id, lane.param, start, length, points)]);
  };
  const addLink = () => {
    if (!selectedTrack) return;
    onBeginEdit?.();
    onChangeLinks([
      ...parameterLinks,
      makeParameterLink(selectedTrack.id, "volume", selectedTrack.id, "send", 0.5),
    ]);
  };
  const addRoute = () => {
    if (!selectedTrack) return;
    const macro = macros[0];
    onBeginEdit?.();
    onChangeRoutes([
      ...modRoutes,
      macro
        ? makeModRoute({ type: "macro", macroId: macro.id }, selectedTrack.id, "volume", 0.4, "add")
        : makeModRoute({ type: "lfo", wave: "sine", rateBeats: 4 }, selectedTrack.id, "volume", 0.4, "add"),
    ]);
  };

  return (
    <div className="cl-daw-section cl-auto-mod">
      <div className="cl-daw-sec-hdr">
        <span className="cl-daw-sec-title">
          Automation Modes · Macros · Modulation Matrix
          <span className="cl-daw-sec-hint" style={{ marginLeft: 8 }}>
            {MODE_HELP[automationMode]}
          </span>
        </span>
        <div className="cl-strip-group">
          <select
            className="cl-select cl-select-xs"
            value={automationMode}
            onChange={(e) => {
              onBeginEdit?.();
              onChangeMode(e.target.value as AutomationMode);
            }}
            title="Automation record mode"
          >
            {MODES.map((mode) => (
              <option key={mode} value={mode}>
                {mode.toUpperCase()}
              </option>
            ))}
          </select>
          <button className="cl-btn cl-btn-xs" onClick={() => setOpen(false)}>
            Collapse
          </button>
        </div>
      </div>

      <div className="cl-auto-mod-grid">
        <div className="cl-auto-mod-col">
          <div className="cl-mini-label">MACRO KNOBS</div>
          {macros.length === 0 ? (
            <span className="cl-daw-sec-hint">No macros yet. A macro drives any mapped parameter from one knob.</span>
          ) : (
            macros.map((macro) => (
              <div key={macro.id} className="cl-macro-card">
                <div className="cl-macro-head">
                  <input
                    className="cl-input cl-input-xs cl-macro-name"
                    value={macro.name}
                    aria-label="Macro name"
                    onChange={(e) => {
                      onBeginEdit?.();
                      onChangeMacros(
                        macros.map((m) => (m.id === macro.id ? { ...m, name: e.target.value } : m))
                      );
                    }}
                  />
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={macro.value}
                    aria-label={`${macro.name} value`}
                    onPointerDown={() => onBeginEdit?.()}
                    onChange={(e) =>
                      onChangeMacros(
                        macros.map((m) =>
                          m.id === macro.id ? { ...m, value: Number(e.target.value) } : m
                        )
                      )
                    }
                  />
                  <span className="cl-auto-readout">{Math.round(macro.value * 100)}%</span>
                  <button
                    className="cl-btn cl-btn-xs"
                    onClick={() => {
                      onBeginEdit?.();
                      onChangeMacros(macros.filter((m) => m.id !== macro.id));
                      onChangeRoutes(
                        modRoutes.filter(
                          (r) => !(r.source.type === "macro" && r.source.macroId === macro.id)
                        )
                      );
                    }}
                    title="Delete macro and routes that use it"
                  >
                    ✕
                  </button>
                </div>
                {macro.targets.map((target, index) => (
                  <div key={`${macro.id}-${index}`} className="cl-macro-target">
                    <select
                      className="cl-select cl-select-xs"
                      value={target.trackId}
                      onChange={(e) =>
                        onChangeMacros(
                          macros.map((m) =>
                            m.id === macro.id
                              ? {
                                  ...m,
                                  targets: m.targets.map((t, i) =>
                                    i === index ? { ...t, trackId: e.target.value } : t
                                  ),
                                }
                              : m
                          )
                        )
                      }
                    >
                      {tracks.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                    <select
                      className="cl-select cl-select-xs"
                      value={target.param}
                      onChange={(e) =>
                        onChangeMacros(
                          macros.map((m) =>
                            m.id === macro.id
                              ? {
                                  ...m,
                                  targets: m.targets.map((t, i) =>
                                    i === index
                                      ? { ...t, param: e.target.value as AutomationParam }
                                      : t
                                  ),
                                }
                              : m
                          )
                        )
                      }
                    >
                      {AUTOMATION_PARAM_LIST.map((param) => (
                        <option key={param} value={param}>
                          {AUTOMATION_PARAMS[param].label}
                        </option>
                      ))}
                    </select>
                    <EditableNumber
                      value={target.min}
                      min={AUTOMATION_PARAMS[target.param].min}
                      max={AUTOMATION_PARAMS[target.param].max}
                      step={target.param === "filterCutoff" ? 10 : 0.01}
                      format={(v) => String(Math.round(v))}
                      ariaLabel="Macro minimum"
                      onBeginEdit={onBeginEdit}
                      onChange={(v) =>
                        onChangeMacros(
                          macros.map((m) =>
                            m.id === macro.id
                              ? {
                                  ...m,
                                  targets: m.targets.map((t, i) =>
                                    i === index ? { ...t, min: v } : t
                                  ),
                                }
                              : m
                          )
                        )
                      }
                    />
                    <span className="cl-auto-readout">→</span>
                    <EditableNumber
                      value={target.max}
                      min={AUTOMATION_PARAMS[target.param].min}
                      max={AUTOMATION_PARAMS[target.param].max}
                      step={target.param === "filterCutoff" ? 10 : 0.01}
                      format={(v) => String(Math.round(v))}
                      ariaLabel="Macro maximum"
                      onBeginEdit={onBeginEdit}
                      onChange={(v) =>
                        onChangeMacros(
                          macros.map((m) =>
                            m.id === macro.id
                              ? {
                                  ...m,
                                  targets: m.targets.map((t, i) =>
                                    i === index ? { ...t, max: v } : t
                                  ),
                                }
                              : m
                          )
                        )
                      }
                    />
                    <select
                      className="cl-select cl-select-xs"
                      value={target.curve || "linear"}
                      onChange={(e) =>
                        onChangeMacros(
                          macros.map((m) =>
                            m.id === macro.id
                              ? {
                                  ...m,
                                  targets: m.targets.map((t, i) =>
                                    i === index
                                      ? { ...t, curve: e.target.value === "log" ? "log" : "linear" }
                                      : t
                                  ),
                                }
                              : m
                          )
                        )
                      }
                    >
                      <option value="linear">Lin</option>
                      <option value="log">Log</option>
                    </select>
                    <button
                      className="cl-btn cl-btn-xs"
                      onClick={() =>
                        onChangeMacros(
                          macros.map((m) =>
                            m.id === macro.id
                              ? { ...m, targets: m.targets.filter((_, i) => i !== index) }
                              : m
                          )
                        )
                      }
                    >
                      ✕
                    </button>
                  </div>
                ))}
                <button className="cl-btn cl-btn-xs" onClick={() => addTarget(macro)}>
                  + Target
                </button>
              </div>
            ))
          )}
          <button className="cl-btn cl-btn-xs cl-btn-primary" onClick={addMacro}>
            + Macro
          </button>
        </div>

        <div className="cl-auto-mod-col">
          <div className="cl-mini-label">AUTOMATION CLIPS</div>
          {automationClips.length === 0 ? (
            <span className="cl-daw-sec-hint">
              Self-contained automation blocks repeat with the arrangement.
            </span>
          ) : (
            automationClips.map((clip) => (
              <div key={clip.id} className="cl-auto-clip-card">
                <div className="cl-auto-clip-row">
                  <span className="cl-auto-name">{trackName(clip.trackId)}</span>
                  <select
                    className="cl-select cl-select-xs"
                    value={clip.param}
                    onChange={(e) => {
                      onBeginEdit?.();
                      updateClip(clip.id, { param: e.target.value as AutomationParam });
                    }}
                  >
                    {AUTOMATION_PARAM_LIST.map((param) => (
                      <option key={param} value={param}>
                        {AUTOMATION_PARAMS[param].label}
                      </option>
                    ))}
                  </select>
                  <label className="cl-chord-check" title="Enable or bypass this clip">
                    <input
                      type="checkbox"
                      checked={clip.enabled}
                      onChange={(e) => {
                        onBeginEdit?.();
                        updateClip(clip.id, { enabled: e.target.checked });
                      }}
                    />
                    On
                  </label>
                  <EditableNumber
                    value={clip.startBeat}
                    min={0}
                    max={totalBeats}
                    step={0.25}
                    ariaLabel="Clip start beat"
                    onBeginEdit={onBeginEdit}
                    onChange={(v) => {
                      onBeginEdit?.();
                      updateClip(clip.id, { startBeat: v });
                    }}
                  />
                  <EditableNumber
                    value={clip.lengthBeats}
                    min={0.25}
                    max={totalBeats}
                    step={0.25}
                    suffix="beats"
                    ariaLabel="Clip length"
                    onBeginEdit={onBeginEdit}
                    onChange={(v) => {
                      onBeginEdit?.();
                      updateClip(clip.id, { lengthBeats: v });
                    }}
                  />
                  <EditableNumber
                    value={clip.repeats}
                    min={1}
                    max={64}
                    step={1}
                    suffix="×"
                    ariaLabel="Clip repeats"
                    onBeginEdit={onBeginEdit}
                    onChange={(v) => {
                      onBeginEdit?.();
                      updateClip(clip.id, { repeats: Math.max(1, Math.round(v)) });
                    }}
                  />
                  <span className="cl-auto-readout">{clip.points.length} pt</span>
                  <button
                    className="cl-btn cl-btn-xs"
                    onClick={() => {
                      onBeginEdit?.();
                      onChangeClips(automationClips.filter((c) => c.id !== clip.id));
                    }}
                  >
                    ✕
                  </button>
                </div>
                <div className="cl-auto-clip-points">
                  {clip.points.map((point) => (
                    <div key={point.id} className="cl-auto-clip-point">
                      <EditableNumber
                        value={point.beat}
                        min={0}
                        max={clip.lengthBeats}
                        step={0.25}
                        ariaLabel="Clip point beat"
                        onBeginEdit={onBeginEdit}
                        onChange={(v) => {
                          onBeginEdit?.();
                          updateClip(clip.id, {
                            points: clip.points
                              .map((p) => (p.id === point.id ? { ...p, beat: v } : p))
                              .sort((a, b) => a.beat - b.beat),
                          });
                        }}
                      />
                      <EditableNumber
                        value={point.value}
                        min={AUTOMATION_PARAMS[clip.param].min}
                        max={AUTOMATION_PARAMS[clip.param].max}
                        step={clip.param === "filterCutoff" ? 10 : 0.01}
                        format={(v) => formatParamValue(clip.param, v)}
                        ariaLabel="Clip point value"
                        onBeginEdit={onBeginEdit}
                        onChange={(v) => {
                          onBeginEdit?.();
                          updateClip(clip.id, {
                            points: clip.points.map((p) =>
                              p.id === point.id ? { ...p, value: v } : p
                            ),
                          });
                        }}
                      />
                      <select
                        className="cl-select cl-select-xs"
                        value={point.curve}
                        aria-label="Clip point curve"
                        onChange={(e) => {
                          onBeginEdit?.();
                          updateClip(clip.id, {
                            points: clip.points.map((p) =>
                              p.id === point.id
                                ? { ...p, curve: e.target.value as AutomationClip["points"][number]["curve"] }
                                : p
                            ),
                          });
                        }}
                      >
                        <option value="linear">Lin</option>
                        <option value="ease">Ease</option>
                        <option value="hold">Hold</option>
                      </select>
                      <button
                        className="cl-btn cl-btn-xs"
                        aria-label="Remove clip point"
                        onClick={() => {
                          onBeginEdit?.();
                          updateClip(clip.id, {
                            points: clip.points.filter((p) => p.id !== point.id),
                          });
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                  <button
                    className="cl-btn cl-btn-xs"
                    onClick={() => addClipPoint(clip)}
                    disabled={clip.points.length >= 64}
                  >
                    + Point
                  </button>
                </div>
              </div>
            ))
          )}
          <div className="cl-auto-clip-actions">
            <select
              className="cl-select cl-select-xs"
              value={clipParam}
              aria-label="Clip capture parameter"
              onChange={(e) => setClipParam(e.target.value as AutomationParam)}
            >
              {AUTOMATION_PARAM_LIST.map((param) => (
                <option key={param} value={param}>
                  {AUTOMATION_PARAMS[param].label}
                </option>
              ))}
            </select>
            <button
              className="cl-btn cl-btn-xs"
              onClick={captureClipFromLane}
              disabled={
                !automationLanes.some(
                  (lane) => lane.trackId === selectedTrack?.id && lane.param === clipParam && lane.points.length > 0
                )
              }
              title="Copy the selected track's drawn lane into an editable automation clip"
            >
              From lane
            </button>
            <button className="cl-btn cl-btn-xs cl-btn-primary" onClick={addClip}>
              + Clip at {startBeat.toFixed(2)}
            </button>
          </div>
        </div>

        <div className="cl-auto-mod-col">
          <div className="cl-mini-label">PARAMETER LINKS</div>
          {parameterLinks.length === 0 ? (
            <span className="cl-daw-sec-hint">
              Make one parameter follow another (for example pan follows filter movement).
            </span>
          ) : (
            parameterLinks.map((link) => (
              <div key={link.id} className="cl-link-row">
                <select
                  className="cl-select cl-select-xs"
                  value={link.sourceTrackId}
                  onChange={(e) =>
                    onChangeLinks(
                      parameterLinks.map((l) =>
                        l.id === link.id ? { ...l, sourceTrackId: e.target.value } : l
                      )
                    )
                  }
                >
                  {tracks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
                <select
                  className="cl-select cl-select-xs"
                  value={link.sourceParam}
                  onChange={(e) =>
                    onChangeLinks(
                      parameterLinks.map((l) =>
                        l.id === link.id
                          ? { ...l, sourceParam: e.target.value as AutomationParam }
                          : l
                      )
                    )
                  }
                >
                  {AUTOMATION_PARAM_LIST.map((param) => (
                    <option key={param} value={param}>
                      {AUTOMATION_PARAMS[param].label}
                    </option>
                  ))}
                </select>
                <span className="cl-auto-readout">→</span>
                <select
                  className="cl-select cl-select-xs"
                  value={link.targetTrackId}
                  onChange={(e) =>
                    onChangeLinks(
                      parameterLinks.map((l) =>
                        l.id === link.id ? { ...l, targetTrackId: e.target.value } : l
                      )
                    )
                  }
                >
                  {tracks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
                <select
                  className="cl-select cl-select-xs"
                  value={link.targetParam}
                  onChange={(e) =>
                    onChangeLinks(
                      parameterLinks.map((l) =>
                        l.id === link.id
                          ? { ...l, targetParam: e.target.value as AutomationParam }
                          : l
                      )
                    )
                  }
                >
                  {AUTOMATION_PARAM_LIST.map((param) => (
                    <option key={param} value={param}>
                      {AUTOMATION_PARAMS[param].label}
                    </option>
                  ))}
                </select>
                <EditableNumber
                  value={link.amount}
                  min={-1}
                  max={1}
                  step={0.05}
                  format={(v) => String(Math.round(v * 100))}
                  suffix="%"
                  ariaLabel="Link amount"
                  onBeginEdit={onBeginEdit}
                  onChange={(v) =>
                    onChangeLinks(parameterLinks.map((l) => (l.id === link.id ? { ...l, amount: v } : l)))
                  }
                />
                <button
                  className="cl-btn cl-btn-xs"
                  onClick={() => onChangeLinks(parameterLinks.filter((l) => l.id !== link.id))}
                >
                  ✕
                </button>
              </div>
            ))
          )}
          <button className="cl-btn cl-btn-xs cl-btn-primary" onClick={addLink}>
            + Link
          </button>
        </div>

        <div className="cl-auto-mod-col">
          <div className="cl-mini-label">MODULATION MATRIX</div>
          {modRoutes.length === 0 ? (
            <span className="cl-daw-sec-hint">Route an LFO or a macro into any track parameter.</span>
          ) : (
            modRoutes.map((route) => (
              <div key={route.id} className="cl-route-row">
                <select
                  className="cl-select cl-select-xs"
                  value={route.source.type}
                  onChange={(e) =>
                    onChangeRoutes(
                      modRoutes.map((r) =>
                        r.id === route.id
                          ? {
                              ...r,
                              source:
                                e.target.value === "macro"
                                  ? { type: "macro", macroId: macros[0]?.id }
                                  : { type: "lfo", wave: r.source.wave || "sine", rateBeats: r.source.rateBeats || 4 },
                            }
                          : r
                      )
                    )
                  }
                >
                  <option value="lfo">LFO</option>
                  <option value="macro">Macro</option>
                </select>
                {route.source.type === "macro" ? (
                  <select
                    className="cl-select cl-select-xs"
                    value={route.source.macroId || ""}
                    onChange={(e) =>
                      onChangeRoutes(
                        modRoutes.map((r) =>
                          r.id === route.id
                            ? { ...r, source: { type: "macro", macroId: e.target.value } }
                            : r
                        )
                      )
                    }
                  >
                    <option value="">Select…</option>
                    {macros.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <>
                    <select
                      className="cl-select cl-select-xs"
                      value={route.source.wave || "sine"}
                      onChange={(e) =>
                        onChangeRoutes(
                          modRoutes.map((r) =>
                            r.id === route.id
                              ? { ...r, source: { ...r.source, wave: e.target.value as any } }
                              : r
                          )
                        )
                      }
                    >
                      {["sine", "triangle", "saw", "square", "pump"].map((wave) => (
                        <option key={wave} value={wave}>
                          {wave}
                        </option>
                      ))}
                    </select>
                    <EditableNumber
                      value={route.source.rateBeats || 4}
                      min={0.25}
                      max={64}
                      step={0.25}
                      suffix="beats"
                      ariaLabel="LFO rate"
                      onBeginEdit={onBeginEdit}
                      onChange={(v) =>
                        onChangeRoutes(
                          modRoutes.map((r) =>
                            r.id === route.id ? { ...r, source: { ...r.source, rateBeats: v } } : r
                          )
                        )
                      }
                    />
                  </>
                )}
                <span className="cl-auto-readout">→</span>
                <select
                  className="cl-select cl-select-xs"
                  value={route.targetTrackId}
                  onChange={(e) =>
                    onChangeRoutes(
                      modRoutes.map((r) =>
                        r.id === route.id ? { ...r, targetTrackId: e.target.value } : r
                      )
                    )
                  }
                >
                  {tracks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
                <select
                  className="cl-select cl-select-xs"
                  value={route.targetParam}
                  onChange={(e) =>
                    onChangeRoutes(
                      modRoutes.map((r) =>
                        r.id === route.id
                          ? { ...r, targetParam: e.target.value as AutomationParam }
                          : r
                      )
                    )
                  }
                >
                  {AUTOMATION_PARAM_LIST.map((param) => (
                    <option key={param} value={param}>
                      {AUTOMATION_PARAMS[param].label}
                    </option>
                  ))}
                </select>
                <select
                  className="cl-select cl-select-xs"
                  value={route.mode}
                  onChange={(e) =>
                    onChangeRoutes(
                      modRoutes.map((r) =>
                        r.id === route.id ? { ...r, mode: e.target.value as any } : r
                      )
                    )
                  }
                >
                  <option value="add">Add</option>
                  <option value="multiply">Mult</option>
                  <option value="replace">Replace</option>
                </select>
                <EditableNumber
                  value={route.amount}
                  min={0}
                  max={1}
                  step={0.05}
                  format={(v) => String(Math.round(v * 100))}
                  suffix="%"
                  ariaLabel="Route amount"
                  onBeginEdit={onBeginEdit}
                  onChange={(v) =>
                    onChangeRoutes(modRoutes.map((r) => (r.id === route.id ? { ...r, amount: v } : r)))
                  }
                />
                <button
                  className="cl-btn cl-btn-xs"
                  onClick={() => onChangeRoutes(modRoutes.filter((r) => r.id !== route.id))}
                >
                  ✕
                </button>
              </div>
            ))
          )}
          <button className="cl-btn cl-btn-xs cl-btn-primary" onClick={addRoute}>
            + Route
          </button>
        </div>
      </div>
    </div>
  );
};
