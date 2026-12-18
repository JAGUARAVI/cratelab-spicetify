import React from "react";
import {
  AutomationLane,
  DawTrack,
  FollowActionConfig,
  LauncherScene,
  PatternClip,
} from "../../types";
import { LauncherRuntimeSnapshot } from "../../patterns/launcher";
import { usePlayhead } from "../playheadStore";
import { PatternRack } from "./PatternRack";
import { PatternClipEditor } from "./PatternClipEditor";
import { SceneLauncherGrid } from "./SceneLauncherGrid";

export interface PatternsWorkspaceProps {
  tracks: DawTrack[];
  selectedTrackId: string;
  selectedPatternId: string | null;
  bars: number;
  bpm: number;
  beatsPerBar: number;
  scenes: LauncherScene[];
  launcher: LauncherRuntimeSnapshot;
  quantizeBeats: number;
  performanceMode: boolean;
  onSelectTrack: (trackId: string) => void;
  onSelectPattern: (trackId: string, patternId: string) => void;
  onCreatePattern: (trackId: string, fromTrack: boolean) => void;
  onDuplicatePattern: (trackId: string, patternId: string) => void;
  onRenamePattern: (trackId: string, patternId: string, name: string) => void;
  onDeletePattern: (trackId: string, patternId: string) => void;
  onConvertTrack: (trackId: string, patternId: string) => void;
  onAddClip: (trackId: string, patternId: string, startBeat: number) => void;
  onUpdateClip: (trackId: string, clipId: string, patch: Partial<PatternClip>) => void;
  onRemoveClip: (trackId: string, clipId: string) => void;
  onSetClipAutomation: (
    trackId: string,
    clipId: string,
    lanes: AutomationLane[] | null
  ) => void;
  onUpdatePatternAutomation: (
    trackId: string,
    patternId: string,
    lanes: AutomationLane[]
  ) => void;
  onBeginEdit: () => void;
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

/**
 * Composes the pattern library, clip editor and launcher. It subscribes to the
 * playhead here (not in AppShell) so only this workspace re-renders during
 * playback.
 */
export const PatternsWorkspace: React.FC<PatternsWorkspaceProps> = (props) => {
  const playhead = usePlayhead();
  const track = props.tracks.find((entry) => entry.id === props.selectedTrackId) || null;
  const selectedPatternId =
    (track &&
      (props.selectedPatternId || track.activePatternId || track.patterns?.[0]?.id)) ||
    null;

  return (
    <div className="cl-patterns-view" data-testid="patterns-workspace">
      <PatternRack
        tracks={props.tracks}
        selectedTrackId={props.selectedTrackId}
        selectedPatternId={selectedPatternId}
        onSelectTrack={props.onSelectTrack}
        onSelectPattern={props.onSelectPattern}
        onCreatePattern={props.onCreatePattern}
        onDuplicatePattern={props.onDuplicatePattern}
        onRenamePattern={props.onRenamePattern}
        onDeletePattern={props.onDeletePattern}
        onConvertTrack={props.onConvertTrack}
        beatsPerBar={props.beatsPerBar}
      />
      <PatternClipEditor
        track={track}
        patterns={track?.patterns || []}
        selectedPatternId={selectedPatternId}
        currentBeat={playhead.beat}
        bars={props.bars}
        beatsPerBar={props.beatsPerBar}
        onSelectPattern={(patternId) => props.onSelectPattern(track?.id || "", patternId)}
        onAddClip={props.onAddClip}
        onUpdateClip={props.onUpdateClip}
        onRemoveClip={props.onRemoveClip}
        onSetClipAutomation={props.onSetClipAutomation}
        onUpdatePatternAutomation={props.onUpdatePatternAutomation}
        onBeginEdit={props.onBeginEdit}
      />
      <SceneLauncherGrid
        tracks={props.tracks}
        scenes={props.scenes}
        activeSlots={props.launcher.active}
        pending={props.launcher.pending}
        quantizeBeats={props.quantizeBeats}
        performanceMode={props.performanceMode}
        beatsPerBar={props.beatsPerBar}
        currentBeat={playhead.beat}
        onLaunchScene={props.onLaunchScene}
        onLaunchSlot={props.onLaunchSlot}
        onStopTrack={props.onStopTrack}
        onStopAll={props.onStopAll}
        onAddScene={props.onAddScene}
        onRenameScene={props.onRenameScene}
        onDeleteScene={props.onDeleteScene}
        onSetSlotPattern={props.onSetSlotPattern}
        onSetFollow={props.onSetFollow}
        onSetQuantize={props.onSetQuantize}
        onTogglePerformanceMode={props.onTogglePerformanceMode}
        onCaptureScene={props.onCaptureScene}
      />
    </div>
  );
};
