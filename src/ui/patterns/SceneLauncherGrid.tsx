import React, { useMemo, useState } from "react";
import {
  DawTrack,
  FollowActionConfig,
  FollowActionKind,
  LauncherActiveSlot,
  LauncherScene,
} from "../../types";

/**
 * Scene/clip launcher grid: rows are tracks, columns are scenes. Launch buttons
 * queue quantized slots; the transport reports active/pending state back.
 */

interface SceneLauncherGridProps {
  tracks: DawTrack[];
  scenes: LauncherScene[];
  activeSlots: LauncherActiveSlot[];
  pending: Array<{ kind: string; trackId?: string; targetBeat: number }>;
  quantizeBeats: number;
  performanceMode: boolean;
  beatsPerBar: number;
  currentBeat: number;
  onLaunchScene: (sceneId: string) => void;
  onLaunchSlot: (trackId: string, sceneId: string) => void;
  onStopTrack: (trackId: string) => void;
  onStopAll: () => void;
  onAddScene: () => void;
  onRenameScene: (sceneId: string, name: string) => void;
  onDeleteScene: (sceneId: string) => void;
  onSetSlotPattern: (trackId: string, sceneId: string, patternId: string | null) => void;
  onSetFollow: (
    trackId: string,
    sceneId: string,
    follow: FollowActionConfig | undefined
  ) => void;
  onSetQuantize: (beats: number) => void;
  onTogglePerformanceMode: () => void;
  onCaptureScene: () => void;
}

const QUANTIZE_OPTIONS: Array<{ label: string; beats: number }> = [
  { label: "1/16", beats: 0.25 },
  { label: "1/8", beats: 0.5 },
  { label: "1/4", beats: 1 },
  { label: "1/2", beats: 2 },
];

const FOLLOW_OPTIONS: Array<{ value: FollowActionKind; label: string }> = [
  { value: "none", label: "No follow" },
  { value: "next", label: "Next scene" },
  { value: "previous", label: "Previous scene" },
  { value: "random", label: "Random scene" },
  { value: "stop", label: "Stop" },
];

function patternOptions(track: DawTrack): Array<{ id: string; name: string }> {
  return (track.patterns || []).map((pattern) => ({ id: pattern.id, name: pattern.name }));
}

function followFor(scene: LauncherScene, trackId: string): FollowActionConfig | undefined {
  return scene.slots?.[trackId]?.follow;
}

export const SceneLauncherGrid: React.FC<SceneLauncherGridProps> = ({
  tracks,
  scenes,
  activeSlots,
  pending,
  quantizeBeats,
  performanceMode,
  beatsPerBar,
  currentBeat,
  onLaunchScene,
  onLaunchSlot,
  onStopTrack,
  onStopAll,
  onAddScene,
  onRenameScene,
  onDeleteScene,
  onSetSlotPattern,
  onSetFollow,
  onSetQuantize,
  onTogglePerformanceMode,
  onCaptureScene,
}) => {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const activeByTrack = useMemo(
    () => new Map(activeSlots.map((slot) => [slot.trackId, slot] as const)),
    [activeSlots]
  );
  const pendingTracks = useMemo(() => {
    const map = new Map<string, { kind: string; targetBeat: number }[]>();
    for (const entry of pending) {
      if (!entry.trackId) continue;
      const list = map.get(entry.trackId);
      if (list) list.push(entry);
      else map.set(entry.trackId, [entry]);
    }
    return map;
  }, [pending]);

  const quantizeOptions = [
    ...QUANTIZE_OPTIONS,
    { label: "1 bar", beats: beatsPerBar },
    { label: "2 bars", beats: beatsPerBar * 2 },
    { label: "4 bars", beats: beatsPerBar * 4 },
  ];
  const quantizeValue = quantizeOptions.some((option) => option.beats === quantizeBeats)
    ? quantizeBeats
    : Math.round(quantizeBeats * 4) / 4;

  const commitRename = (scene: LauncherScene) => {
    onRenameScene(scene.id, renameValue);
    setRenamingId(null);
  };

  if (tracks.length === 0) {
    return (
      <section className="cl-scene-launcher" aria-label="Scene launcher">
        <header className="cl-scene-launcher-head">
          <h4>Scene Launcher</h4>
        </header>
        <p className="cl-scene-empty">Add an instrument track to build scenes.</p>
      </section>
    );
  }

  return (
    <section className="cl-scene-launcher" aria-label="Scene launcher">
      <header className="cl-scene-launcher-head">
        <div>
          <h4>Scene Launcher</h4>
          <p className="cl-scene-launcher-sub">
            {performanceMode
              ? "Performance mode: only launched scenes sound"
              : "Launched slots override the arrangement per track"}{" "}
            · beat {currentBeat.toFixed(1)}
          </p>
        </div>
        <div className="cl-scene-launcher-actions">
          <label>
            <span>Quantize</span>
            <select
              value={quantizeValue}
              onChange={(e) => onSetQuantize(Number(e.target.value))}
              data-testid="launcher-quantize"
            >
              {quantizeOptions.map((option) => (
                <option key={option.label} value={option.beats}>
                  {option.label}
                </option>
              ))}
              {!quantizeOptions.some((option) => option.beats === quantizeValue) && (
                <option value={quantizeValue}>{quantizeValue}b</option>
              )}
            </select>
          </label>
          <button
            type="button"
            className={`cl-btn cl-btn-xs ${performanceMode ? "active" : ""}`}
            onClick={onTogglePerformanceMode}
            aria-pressed={performanceMode}
            data-testid="launcher-performance-mode"
          >
            {performanceMode ? "Performance: On" : "Performance: Off"}
          </button>
          <button type="button" className="cl-btn cl-btn-xs" onClick={onCaptureScene}>
            Capture scene
          </button>
          <button type="button" className="cl-btn cl-btn-xs" onClick={onAddScene}>
            + Scene
          </button>
          <button
            type="button"
            className="cl-btn cl-btn-xs cl-btn-danger"
            onClick={onStopAll}
            data-testid="launcher-stop-all"
          >
            Stop all
          </button>
        </div>
      </header>

      <div className="cl-scene-grid-wrap">
        <table className="cl-scene-grid">
          <thead>
            <tr>
              <th className="cl-scene-track-head">Track</th>
              {scenes.map((scene) => (
                <th key={scene.id} style={{ borderTopColor: scene.color }}>
                  {renamingId === scene.id ? (
                    <input
                      autoFocus
                      className="cl-scene-name-input"
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onBlur={() => commitRename(scene)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitRename(scene);
                        if (e.key === "Escape") setRenamingId(null);
                      }}
                      aria-label="Scene name"
                    />
                  ) : (
                    <button
                      type="button"
                      className="cl-scene-name"
                      onClick={() => onLaunchScene(scene.id)}
                      title="Launch scene"
                      data-testid={`scene-launch-${scene.id}`}
                    >
                      {scene.name}
                    </button>
                  )}
                  <span className="cl-scene-head-actions">
                    <button
                      type="button"
                      className="cl-btn cl-btn-xs"
                      onClick={() => {
                        setRenamingId(scene.id);
                        setRenameValue(scene.name);
                      }}
                      aria-label={`Rename ${scene.name}`}
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      className="cl-btn cl-btn-xs cl-btn-danger"
                      onClick={() => onDeleteScene(scene.id)}
                      aria-label={`Delete ${scene.name}`}
                    >
                      ×
                    </button>
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tracks.map((track) => {
              const active = activeByTrack.get(track.id);
              const trackPending = pendingTracks.get(track.id) || [];
              return (
                <tr key={track.id}>
                  <th scope="row" className={`cl-scene-track ${active ? "active" : ""}`}>
                    <span className="cl-scene-track-name">{track.name}</span>
                    <span className="cl-scene-track-type">{track.type}</span>
                    {active ? (
                      <button
                        type="button"
                        className="cl-btn cl-btn-xs cl-btn-danger"
                        onClick={() => onStopTrack(track.id)}
                      >
                        Stop
                      </button>
                    ) : (
                      <span className="cl-scene-idle">idle</span>
                    )}
                  </th>
                  {scenes.map((scene) => {
                    const cell = scene.slots?.[track.id];
                    const options = patternOptions(track);
                    const isActive =
                      active?.sceneId === scene.id && active?.patternId === cell?.patternId;
                    const isPending = trackPending.some(
                      (entry) => entry.kind === "launch" || entry.kind === "stop"
                    );
                    const follow = followFor(scene, track.id);
                    return (
                      <td
                        key={`${track.id}:${scene.id}`}
                        className={`cl-scene-cell ${isActive ? "active" : ""} ${
                          isPending ? "pending" : ""
                        } ${!cell?.patternId ? "empty" : ""}`}
                      >
                        <div className="cl-scene-cell-top">
                          <select
                            value={cell?.patternId || ""}
                            onChange={(e) =>
                              onSetSlotPattern(track.id, scene.id, e.target.value || null)
                            }
                            aria-label={`${track.name} pattern in ${scene.name}`}
                          >
                            <option value="">— empty —</option>
                            {options.map((option) => (
                              <option key={option.id} value={option.id}>
                                {option.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className={`cl-scene-launch ${isActive ? "active" : ""}`}
                            disabled={!cell?.patternId}
                            onClick={() => onLaunchSlot(track.id, scene.id)}
                            aria-label={`Launch ${track.name} in ${scene.name}`}
                            data-testid={`scene-slot-${scene.id}-${track.id}`}
                          >
                            {isActive ? "■" : "▶"}
                          </button>
                        </div>
                        <div className="cl-scene-follow">
                          <select
                            value={follow?.action || "none"}
                            onChange={(e) => {
                              const action = e.target.value as FollowActionKind;
                              onSetFollow(
                                track.id,
                                scene.id,
                                action === "none"
                                  ? undefined
                                  : {
                                      action,
                                      afterBars: follow?.afterBars || 4,
                                    }
                              );
                            }}
                            aria-label={`${track.name} follow action in ${scene.name}`}
                          >
                            {FOLLOW_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                          {follow && follow.action !== "none" && (
                            <input
                              type="number"
                              min={1}
                              max={64}
                              value={follow.afterBars}
                              onChange={(e) =>
                                onSetFollow(track.id, scene.id, {
                                  ...follow,
                                  afterBars: Math.max(1, Math.min(64, Number(e.target.value) || 1)),
                                })
                              }
                              aria-label={`${track.name} follow bars in ${scene.name}`}
                            />
                          )}
                        </div>
                        {isPending && (
                          <span className="cl-scene-pending">
                            queued {trackPending[0]?.targetBeat.toFixed(2)}b
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
};
