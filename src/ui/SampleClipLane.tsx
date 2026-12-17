import React, { useMemo, useRef, useState } from "react";
import { EditableNumber } from "./EditableNumber";
import type { DawTrack, SampleClip } from "../types";
import type { ProjectAsset } from "../samples/assetContract";
import { projectAssets } from "../samples/assetRegistry";
import { hasSampleDrag, readSampleDrop, SampleDropPayload } from "../samples/clipDrag";
import { beatsForAsset, resolveClipPlay, snapBeat } from "../samples/clipScheduler";
import { clamp, clipDurationBeats, MIN_CLIP_BEATS, secondsPerBeat } from "../samples/clipModel";

const SNAP_BEATS = 0.25;

function fmtSec(sec: number): string {
  return `${sec < 1 ? Math.round(sec * 1000) + " ms" : sec.toFixed(2) + " s"}`;
}

export interface SampleClipLaneProps {
  track: DawTrack;
  clips: SampleClip[];
  assets: ProjectAsset[];
  totalBeats: number;
  bpm: number;
  playbackSpeed: number;
  selectedClipId: string | null;
  onSelectClip: (clipId: string | null) => void;
  onUpdateClip: (trackId: string, clipId: string, patch: Partial<SampleClip>) => void;
  onRemoveClip: (trackId: string, clipId: string) => void;
  onDropSample: (trackId: string, payload: SampleDropPayload, beatStart: number) => void;
}

/**
 * Arrangement row of independent sample clips for one sampler track.
 *
 * Every clip resolves its own asset buffer, so two sampler tracks can show (and
 * play) completely different waveforms at the same time. Interactions:
 *   - drag body        move
 *   - drag either edge trim (left edge also shifts the source offset)
 *   - drag corner fades
 *   - drop a library asset / audio file anywhere on the lane to add a clip
 */
interface SampleClipViewProps {
  clip: SampleClip;
  asset: ProjectAsset | undefined;
  trackId: string;
  trackColor: string;
  selected: boolean;
  totalBeats: number;
  spb: number;
  playbackSpeed: number;
  laneRef: React.RefObject<HTMLDivElement | null>;
  onSelectClip: (clipId: string | null) => void;
  onUpdateClip: (trackId: string, clipId: string, patch: Partial<SampleClip>) => void;
  onRemoveClip: (trackId: string, clipId: string) => void;
}

/**
 * One clip on a sampler lane. Memoized so selecting a clip, moving the
 * playhead or editing a sibling clip does not re-run `getPeaks` or rebuild the
 * waveform polyline for every other clip in the arrangement.
 */
const SampleClipView = React.memo(function SampleClipView({
  clip,
  asset,
  trackId,
  trackColor,
  selected,
  totalBeats,
  spb,
  playbackSpeed,
  laneRef,
  onSelectClip,
  onUpdateClip,
  onRemoveClip,
}: SampleClipViewProps) {
  const leftPct = (clip.startBeat / totalBeats) * 100;
  const widthPct = Math.max(0.6, (clipDurationBeats(clip) / totalBeats) * 100);
  const color = clip.color || trackColor;
  const durationSec = Math.max(0.01, clipDurationBeats(clip) * spb);
  const fadeInPct = Math.min(50, (clip.fadeInSec / durationSec) * 100);
  const fadeOutPct = Math.min(50, (clip.fadeOutSec / durationSec) * 100);
  const gainOpacity = 0.45 + 0.5 * Math.min(1, clip.gain);

  // Peaks + polyline are derived only from the clip's asset (and its load
  // state), never from playhead / selection renders.
  const wavePoints = useMemo(() => {
    const peaks = projectAssets.getPeaks(clip.assetId, 72);
    if (peaks.length === 0) return "";
    if (peaks.length === 1) {
      return `0,${10 - peaks[0] * 9} 100,${10 - peaks[0] * 9} 100,${10 + peaks[0] * 9} 0,${10 + peaks[0] * 9}`;
    }
    const last = peaks.length - 1;
    const parts: string[] = new Array(peaks.length * 2);
    for (let i = 0; i < peaks.length; i++) {
      parts[i] = `${(i / last) * 100},${10 - peaks[i] * 9}`;
    }
    for (let i = 0; i < peaks.length; i++) {
      const p = peaks[last - i];
      parts[peaks.length + i] = `${100 - (i / last) * 100},${10 + p * 9}`;
    }
    return parts.join(" ");
  }, [clip.assetId, asset]);

  const startDrag = (
    e: React.MouseEvent,
    mode: "move" | "trimStart" | "trimEnd" | "fadeIn" | "fadeOut" | "gain"
  ) => {
    e.stopPropagation();
    e.preventDefault();
    onSelectClip(clip.id);
    const startX = e.clientX;
    const startY = e.clientY;
    const laneWidth = laneRef.current?.getBoundingClientRect().width || 1;
    const pxToBeats = totalBeats / laneWidth;
    const pxToSec = pxToBeats * spb;
    const orig = { ...clip };
    let moved = false;

    const onMove = (me: MouseEvent) => {
      const dx = me.clientX - startX;
      if (Math.abs(dx) > 2) moved = true;
      if (!moved) return;
      const dBeats = dx * pxToBeats;
      const dSec = dx * pxToSec;
      const rate = Math.pow(2, (orig.pitchSemitones || 0) / 12) * playbackSpeed;

      if (mode === "move") {
        const span = orig.endBeat - orig.startBeat;
        const nextStart = clamp(
          snapBeat(orig.startBeat + dBeats, SNAP_BEATS),
          0,
          Math.max(0, totalBeats - span)
        );
        onUpdateClip(trackId, clip.id, {
          startBeat: nextStart,
          endBeat: nextStart + span,
        });
      } else if (mode === "trimStart") {
        const nextStart = clamp(orig.startBeat + dBeats, 0, orig.endBeat - MIN_CLIP_BEATS);
        const deltaSec = (nextStart - orig.startBeat) * spb;
        onUpdateClip(trackId, clip.id, {
          startBeat: nextStart,
          offsetSec: Math.max(0, orig.offsetSec + deltaSec * rate),
        });
      } else if (mode === "trimEnd") {
        const nextEnd = clamp(orig.endBeat + dBeats, orig.startBeat + MIN_CLIP_BEATS, totalBeats);
        onUpdateClip(trackId, clip.id, { endBeat: nextEnd });
      } else if (mode === "gain") {
        onUpdateClip(trackId, clip.id, {
          gain: clamp(orig.gain - (me.clientY - startY) / 80, 0, 2),
        });
      } else if (mode === "fadeIn") {
        const nextFade = clamp(orig.fadeInSec + dSec, 0, Math.max(0, durationSec - orig.fadeOutSec));
        onUpdateClip(trackId, clip.id, { fadeInSec: nextFade });
      } else {
        const nextFade = clamp(orig.fadeOutSec - dSec, 0, Math.max(0, durationSec - orig.fadeInSec));
        onUpdateClip(trackId, clip.id, { fadeOutSec: nextFade });
      }
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return (
    <div
      className={`cl-sample-clip ${selected ? "selected" : ""} ${clip.loop ? "looping" : ""} ${
        clip.reverse ? "reversed" : ""
      }`}
      style={{
        left: `${leftPct}%`,
        width: `${widthPct}%`,
        borderColor: color,
        background: `linear-gradient(180deg, ${color}2e, ${color}12)`,
      }}
      title={`${clip.name || asset?.name || clip.assetId} · ${clipDurationBeats(clip).toFixed(
        2
      )} beats · gain ${Math.round(clip.gain * 100)}% · offset ${clip.offsetSec.toFixed(
        3
      )}s${clip.loop ? " · loop" : ""}${clip.reverse ? " · reverse" : ""}\nDrag to move · Alt+drag for gain · edges trim · corners fade`}
      onMouseDown={(e) => startDrag(e, e.altKey ? "gain" : "move")}
      onClick={(e) => {
        e.stopPropagation();
        onSelectClip(clip.id);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onSelectClip(clip.id);
      }}
    >
      {wavePoints && (
        <svg className="cl-sample-clip-wave" viewBox="0 0 100 20" preserveAspectRatio="none">
          <polyline points={wavePoints} fill={color} opacity={gainOpacity} stroke="none" />
        </svg>
      )}

      <span className="cl-sample-clip-name" style={{ color }}>
        {clip.name || asset?.name || clip.assetId}
        {Math.abs(clip.gain - 1) > 0.005 ? ` · ${Math.round(clip.gain * 100)}%` : ""}
      </span>

      {clip.fadeInSec > 0.001 && (
        <div
          className="cl-clip-fade fade-in"
          style={{ width: `${fadeInPct}%` }}
          title={`Fade in ${fmtSec(clip.fadeInSec)}`}
          onMouseDown={(e) => startDrag(e, "fadeIn")}
        />
      )}
      {!clip.fadeInSec && (
        <div
          className="cl-clip-fade-grip in"
          title="Drag right to fade in"
          onMouseDown={(e) => startDrag(e, "fadeIn")}
        />
      )}

      {clip.fadeOutSec > 0.001 && (
        <div
          className="cl-clip-fade fade-out"
          style={{ width: `${fadeOutPct}%` }}
          title={`Fade out ${fmtSec(clip.fadeOutSec)}`}
          onMouseDown={(e) => startDrag(e, "fadeOut")}
        />
      )}
      {!clip.fadeOutSec && (
        <div
          className="cl-clip-fade-grip out"
          title="Drag left to fade out"
          onMouseDown={(e) => startDrag(e, "fadeOut")}
        />
      )}

      <div
        className="cl-clip-edge left"
        title="Trim clip start (shifts sample offset)"
        onMouseDown={(e) => startDrag(e, "trimStart")}
      />
      <div
        className="cl-clip-edge right"
        title="Trim clip end"
        onMouseDown={(e) => startDrag(e, "trimEnd")}
      />
      {clip.pitchSemitones ? (
        <span className="cl-clip-badge">
          {clip.pitchSemitones > 0 ? `+${clip.pitchSemitones}` : clip.pitchSemitones}
        </span>
      ) : null}
      {selected && (
        <button
          className="cl-clip-delete"
          title="Delete clip"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onRemoveClip(trackId, clip.id);
          }}
        >
          ×
        </button>
      )}
    </div>
  );
});

const SampleClipLaneInner: React.FC<SampleClipLaneProps> = ({
  track,
  clips,
  assets,
  totalBeats,
  bpm,
  playbackSpeed,
  selectedClipId,
  onSelectClip,
  onUpdateClip,
  onRemoveClip,
  onDropSample,
}) => {
  const laneRef = useRef<HTMLDivElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const spb = secondsPerBeat(bpm);
  const assetMap = useMemo(() => new Map(assets.map((a) => [a.assetId, a])), [assets]);

  const beatAtClientX = (clientX: number): number => {
    const el = laneRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const rel = Math.max(0, Math.min(0.999, (clientX - rect.left) / rect.width));
    return snapBeat(rel * totalBeats, SNAP_BEATS);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const payload = readSampleDrop(e.dataTransfer);
    if (!payload) return;
    onDropSample(track.id, payload, beatAtClientX(e.clientX));
  };

  return (
    <div
      ref={laneRef}
      className={`cl-sample-clip-lane ${dragOver ? "drop-active" : ""}`}
      onDragOver={(e) => {
        if (!hasSampleDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "copy";
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDragOver(false);
      }}
      onDrop={handleDrop}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest(".cl-sample-clip")) return;
        onSelectClip(null);
      }}
      title="Drop a sample here to add a clip · clips reference independent asset buffers"
    >
      {clips.length === 0 && (
        <span className="cl-sample-lane-hint">
          Drop a sample from the library · {assetMap.get(track.assetId || "")?.name || "Legacy Main"}
        </span>
      )}
      {clips.map((clip) => (
        <SampleClipView
          key={clip.id}
          clip={clip}
          asset={assetMap.get(clip.assetId)}
          trackId={track.id}
          trackColor={track.color}
          selected={selectedClipId === clip.id}
          totalBeats={totalBeats}
          spb={spb}
          playbackSpeed={playbackSpeed}
          laneRef={laneRef}
          onSelectClip={onSelectClip}
          onUpdateClip={onUpdateClip}
          onRemoveClip={onRemoveClip}
        />
      ))}
    </div>
  );
};

export const SampleClipLane = React.memo(SampleClipLaneInner);

export interface SampleClipInspectorProps {
  track: DawTrack;
  clip: SampleClip;
  assets: ProjectAsset[];
  bpm: number;
  playbackSpeed: number;
  totalBeats: number;
  onChange: (patch: Partial<SampleClip>) => void;
  onDelete: () => void;
  onAssignTrackAsset: (assetId: string) => void;
}

/**
 * Detail editor for the selected clip: asset, gain, fades, offset, transpose,
 * loop/reverse, exact length. All edits go through the same sanitising update
 * path as drag interactions, so session/MCP/undo stay consistent.
 */
export const SampleClipInspector: React.FC<SampleClipInspectorProps> = ({
  track,
  clip,
  assets,
  bpm,
  playbackSpeed,
  totalBeats,
  onChange,
  onDelete,
  onAssignTrackAsset,
}) => {
  const spb = secondsPerBeat(bpm);
  const asset = assets.find((a) => a.assetId === clip.assetId);
  const assetDuration = Math.max(0.01, asset?.durationSec ?? 0);
  const durBeats = clipDurationBeats(clip);
  const play = resolveClipPlay(clip, {
    bpm,
    playbackSpeed,
    assetDurationSec: assetDuration || 0.01,
  });

  return (
    <div className="cl-sample-inspector">
      <div className="cl-sample-inspector-row">
        <span className="cl-mini-label">CLIP</span>
        <select
          className="cl-select cl-select-xs"
          value={clip.assetId}
          title="Sample asset this clip plays"
          onChange={(e) => onChange({ assetId: e.target.value })}
        >
          {!asset && <option value={clip.assetId}>{clip.assetId} (missing)</option>}
          {assets.map((a) => (
            <option key={a.assetId} value={a.assetId}>
              {a.name}
              {a.durationSec ? ` · ${a.durationSec.toFixed(2)}s` : ""}
              {projectAssets.hasAudio(a.assetId) ? "" : " · not loaded"}
            </option>
          ))}
        </select>
        <button
          className="cl-btn cl-btn-xs"
          title="Make this clip's asset the track's default sample (used by chop events)"
          onClick={() => onAssignTrackAsset(clip.assetId)}
        >
          Set track sample
        </button>
        <button
          className="cl-btn cl-btn-xs"
          title="Trim the clip to the remaining sample length"
          onClick={() =>
            onChange({
              endBeat: Math.min(
                totalBeats,
                clip.startBeat +
                  beatsForAsset(
                    Math.max(0.01, assetDuration - clip.offsetSec),
                    bpm,
                    playbackSpeed * Math.pow(2, (clip.pitchSemitones || 0) / 12)
                  )
              ),
            })
          }
        >
          Fit length
        </button>
        <button className="cl-btn cl-btn-xs" onClick={onDelete} title="Remove this clip">
          Delete
        </button>
      </div>

      <div className="cl-sample-inspector-grid">
        <label className="cl-sample-field">
          <span>
            Gain{" "}
            <EditableNumber
              value={clip.gain}
              min={0}
              max={2}
              step={0.01}
              format={(v) => `${Math.round(v * 100)}%`}
              ariaLabel="Clip gain percentage"
              onChange={(v) => onChange({ gain: v })}
            />
          </span>
          <input
            type="range"
            className="cl-vol-slider"
            min={0}
            max={2}
            step={0.01}
            value={clip.gain}
            onChange={(e) => onChange({ gain: Number(e.target.value) })}
          />
        </label>
        <label className="cl-sample-field">
          <span>
            Fade in{" "}
            <EditableNumber
              value={clip.fadeInSec}
              min={0}
              max={Math.max(0.01, durBeats * spb - clip.fadeOutSec)}
              step={0.005}
              format={fmtSec}
              ariaLabel="Clip fade-in"
              onChange={(v) => onChange({ fadeInSec: v })}
            />
          </span>
          <input
            type="range"
            className="cl-vol-slider"
            min={0}
            max={Math.max(0.01, durBeats * spb - clip.fadeOutSec)}
            step={0.005}
            value={clip.fadeInSec}
            onChange={(e) => onChange({ fadeInSec: Number(e.target.value) })}
          />
        </label>
        <label className="cl-sample-field">
          <span>
            Fade out{" "}
            <EditableNumber
              value={clip.fadeOutSec}
              min={0}
              max={Math.max(0.01, durBeats * spb - clip.fadeInSec)}
              step={0.005}
              format={fmtSec}
              ariaLabel="Clip fade-out"
              onChange={(v) => onChange({ fadeOutSec: v })}
            />
          </span>
          <input
            type="range"
            className="cl-vol-slider"
            min={0}
            max={Math.max(0.01, durBeats * spb - clip.fadeInSec)}
            step={0.005}
            value={clip.fadeOutSec}
            onChange={(e) => onChange({ fadeOutSec: Number(e.target.value) })}
          />
        </label>
        <label className="cl-sample-field">
          <span>
            Offset{" "}
            <EditableNumber
              value={Math.min(clip.offsetSec, Math.max(0.01, assetDuration - 0.01))}
              min={0}
              max={Math.max(0.01, assetDuration - 0.01)}
              step={0.001}
              format={(v) => `${v.toFixed(3)} s`}
              ariaLabel="Clip start offset in seconds"
              onChange={(v) => onChange({ offsetSec: v })}
            />{" "}
            / {assetDuration.toFixed(2)}s
          </span>
          <input
            type="range"
            className="cl-vol-slider"
            min={0}
            max={Math.max(0.01, assetDuration - 0.01)}
            step={0.001}
            value={Math.min(clip.offsetSec, Math.max(0.01, assetDuration - 0.01))}
            onChange={(e) => onChange({ offsetSec: Number(e.target.value) })}
          />
        </label>
        <label className="cl-sample-field">
          <span>
            Transpose{" "}
            <EditableNumber
              value={clip.pitchSemitones || 0}
              min={-24}
              max={24}
              step={1}
              format={(v) => `${Math.round(v)} st`}
              ariaLabel="Clip transpose in semitones"
              onChange={(v) => onChange({ pitchSemitones: Math.round(v) })}
            />
          </span>
          <input
            type="range"
            className="cl-vol-slider"
            min={-24}
            max={24}
            step={1}
            value={clip.pitchSemitones || 0}
            onChange={(e) => onChange({ pitchSemitones: Number(e.target.value) })}
          />
        </label>
        <label className="cl-sample-field">
          <span>Length {durBeats.toFixed(2)} beats</span>
          <input
            type="number"
            className="cl-input cl-input-xs"
            min={MIN_CLIP_BEATS}
            max={128}
            step={0.25}
            value={Number(durBeats.toFixed(2))}
            onChange={(e) => {
              const next = Number(e.target.value);
              if (!Number.isFinite(next) || next < MIN_CLIP_BEATS) return;
              onChange({ endBeat: clip.startBeat + next });
            }}
          />
        </label>
        <label className="cl-sample-toggle">
          <input
            type="checkbox"
            checked={Boolean(clip.loop)}
            onChange={(e) => onChange({ loop: e.target.checked })}
          />
          Loop source
        </label>
        <label className="cl-sample-toggle">
          <input
            type="checkbox"
            checked={Boolean(clip.reverse)}
            onChange={(e) => onChange({ reverse: e.target.checked })}
          />
          Reverse
        </label>
        <label className="cl-sample-field">
          <span>Name</span>
          <input
            className="cl-input cl-input-xs"
            value={clip.name ?? ""}
            placeholder={asset?.name || clip.assetId}
            onChange={(e) => onChange({ name: e.target.value || undefined })}
          />
        </label>
      </div>
      <div className="cl-sample-inspector-foot">
        <span>
          Plays {play ? play.durationSec.toFixed(3) : "0.000"}s · rate{" "}
          {play ? play.playbackRate.toFixed(3) : "1.000"}× · asset{" "}
          {asset ? (projectAssets.hasAudio(clip.assetId) ? "decoded" : "metadata only") : "missing"}
        </span>
        <span>
          Track sample: {assets.find((a) => a.assetId === track.assetId)?.name || "Legacy Main"}
        </span>
      </div>
    </div>
  );
};
