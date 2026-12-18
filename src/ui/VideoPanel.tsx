import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Marker, TimeSignature } from "../types";
import { beatsPerBar, normalizeTimeSignature } from "../arrangement/meter";
import { TempoMap } from "../arrangement/tempoMap";
import {
  STANDARD_FRAME_RATES,
  VideoSyncEngine,
  beatToVideoSeconds,
  clampVideoOffset,
  framesToTimecode,
  isDropFrameRate,
  secondsToTimecode,
  snapFrameRate,
  videoSecondsToBeat,
} from "../video/videoSync";
import {
  VideoClip,
  VideoStorageError,
  loadVideoBlob,
  videoDurationLabel,
  videoResolutionLabel,
} from "../video/videoModel";
import { usePlayhead } from "./playheadStore";

/**
 * Video dock: local picture import, frame-accurate transport sync, offset
 * nudging and the audio-for-video delivery hook. The picture is preview only;
 * export writes a BWF mix + frame/timecode cue sheet (no video re-encode).
 */

export interface VideoPanelProps {
  video: VideoClip | null;
  currentBeat: number;
  isPlaying: boolean;
  bpm: number;
  bars: number;
  timeSignature: TimeSignature;
  /** Project variable-tempo map; omitted/constant keeps fixed-BPM sync. */
  tempoMap?: TempoMap | null;
  markers: Marker[];
  onImportFile: (file: File) => Promise<void> | void;
  onUpdateVideo: (patch: Partial<VideoClip>) => void;
  onRemoveVideo: () => void;
  onExportAudio: () => Promise<unknown> | unknown;
  onSeekBeat: (beat: number) => void;
  onStatus?: (message: string) => void;
  /** Override for tests: resolve a stored blob URL. */
  resolveVideoUrl?: (clip: VideoClip) => Promise<string | null>;
}

export const VideoPanel: React.FC<VideoPanelProps> = ({
  video,
  currentBeat,
  isPlaying,
  bpm,
  bars,
  timeSignature,
  tempoMap,
  markers,
  onImportFile,
  onUpdateVideo,
  onRemoveVideo,
  onExportAudio,
  onSeekBeat,
  onStatus,
  resolveVideoUrl,
}) => {
  const live = usePlayhead();
  const beat = isPlaying || live.beat !== 0 ? live.beat : currentBeat;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const engineRef = useRef<VideoSyncEngine | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [showPicture, setShowPicture] = useState(true);
  const [customFps, setCustomFps] = useState<string>("");

  const sig = normalizeTimeSignature(timeSignature);
  const fps = video?.fps || 30;
  const offsetSec = video?.offsetSec || 0;
  const totalBeats = Math.max(1, bars * beatsPerBar(sig));
  const timing = useMemo(
    () => ({ bpm, offsetSec, tempoMap: tempoMap ?? null, totalBeats }),
    [bpm, offsetSec, tempoMap, totalBeats]
  );
  const songDuration = beatToVideoSeconds(totalBeats, timing);
  const timelineDuration = Math.max(1, songDuration, video?.durationSec || 0);
  const playheadSec = beatToVideoSeconds(beat, timing);
  const playheadFrame = Math.round(playheadSec * fps);
  const playheadTimecode = framesToTimecode(playheadFrame, fps, isDropFrameRate(fps));

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setUrl(null);
    setError(null);
    if (!video) return () => {};
    setLoading(true);
    const load = resolveVideoUrl
      ? resolveVideoUrl(video)
      : loadVideoBlob(video.id).then((blob) => (blob ? URL.createObjectURL(blob) : null));
    load
      .then((resolved) => {
        if (cancelled) return;
        if (!resolved) {
          setError("The stored video blob is missing. Re-import the file.");
          return;
        }
        objectUrl = resolved;
        setUrl(resolved);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          err instanceof VideoStorageError
            ? err.message
            : `Could not load the video: ${String((err as Error)?.message || err)}`
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // resolveVideoUrl is a test-only override and intentionally excluded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video?.id]);

  useEffect(() => {
    const engine = new VideoSyncEngine({
      fps,
      bpm,
      offsetSec,
      tempoMap: tempoMap ?? null,
      totalBeats,
      onError: (message) => {
        setError(message);
        onStatus?.(message);
      },
    });
    engineRef.current = engine;
    engine.start();
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
    // Created once; setters below keep it current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    engineRef.current?.setBpm(bpm);
    engineRef.current?.setFps(fps);
    engineRef.current?.setOffset(offsetSec);
    engineRef.current?.setTempoMap(tempoMap ?? null, totalBeats);
  }, [bpm, fps, offsetSec, tempoMap, totalBeats]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (videoRef.current) engine.attach(videoRef.current);
    else engine.attach(null);
  }, [url, showPicture]);

  useEffect(() => {
    engineRef.current?.updateTransport(beat, isPlaying);
  }, [beat, isPlaying]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = Boolean(video?.muted);
    el.volume = Math.max(0, Math.min(1, video?.volume ?? 1));
  }, [url, video?.muted, video?.volume]);

  useEffect(() => {
    setCustomFps(video && !STANDARD_FRAME_RATES.some((rate) => Math.abs(rate - fps) < 0.01) ? String(fps) : "");
  }, [video?.id, fps]);

  const updateOffset = useCallback(
    (next: number) => {
      if (!video) return;
      onUpdateVideo({ offsetSec: clampVideoOffset(next, video.durationSec) });
    },
    [onUpdateVideo, video]
  );

  const seekToBeat = useCallback(
    (target: number) => {
      const clamped = Math.max(0, Math.min(totalBeats - 0.01, target));
      const el = videoRef.current;
      const seconds = beatToVideoSeconds(clamped, timing);
      if (el && Math.abs(el.currentTime - seconds) > 0.001) {
        try {
          el.currentTime = Math.max(0, seconds);
        } catch {}
      }
      return clamped;
    },
    [timing, totalBeats]
  );

  const markerPoints = useMemo(
    () =>
      markers
        .map((marker) => {
          const seconds = beatToVideoSeconds(marker.beat, timing);
          return {
            id: marker.id,
            name: marker.name,
            kind: marker.kind,
            seconds,
            left: Math.max(0, Math.min(100, (seconds / timelineDuration) * 100)),
          };
        })
        .sort((a, b) => a.seconds - b.seconds),
    [markers, timing, timelineDuration]
  );

  const handleExport = useCallback(async () => {
    if (!video) return;
    setExporting(true);
    setError(null);
    try {
      await onExportAudio();
    } catch (err) {
      setError(String((err as Error)?.message || err));
    } finally {
      setExporting(false);
    }
  }, [onExportAudio, video]);

  const frameStep = 1 / Math.max(1, fps);
  const tickCount = Math.min(40, Math.max(2, Math.ceil(timelineDuration / 5) + 1));

  return (
    <div className="cl-video-panel">
      <div className="cl-video-toolbar">
        <div className="cl-pr-group">
          <button className="cl-btn cl-btn-sm cl-btn-primary" onClick={() => inputRef.current?.click()}>
            {video ? "Replace video…" : "Import video…"}
          </button>
          <input
            ref={inputRef}
            type="file"
            accept="video/*"
            hidden
            data-testid="video-file-input"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) {
                setError(null);
                Promise.resolve(onImportFile(file)).catch((err) =>
                  setError(String((err as Error)?.message || err))
                );
              }
              event.currentTarget.value = "";
            }}
          />
          {video && (
            <>
              <button className="cl-btn cl-btn-sm" onClick={() => setShowPicture((value) => !value)}>
                {showPicture ? "Hide picture" : "Show picture"}
              </button>
              <button className="cl-btn cl-btn-sm" onClick={onRemoveVideo}>
                Remove
              </button>
            </>
          )}
        </div>
        {video && (
          <div className="cl-pr-group">
            <span className="cl-strip-label">Offset</span>
            <button className="cl-btn cl-btn-xs" onClick={() => updateOffset(offsetSec - frameStep)} title="Move video earlier by one frame">
              −1f
            </button>
            <button className="cl-btn cl-btn-xs" onClick={() => updateOffset(offsetSec + frameStep)} title="Move video later by one frame">
              +1f
            </button>
            <button className="cl-btn cl-btn-xs" onClick={() => updateOffset(offsetSec - 1)} title="Move video earlier by one second">
              −1s
            </button>
            <button className="cl-btn cl-btn-xs" onClick={() => updateOffset(offsetSec + 1)} title="Move video later by one second">
              +1s
            </button>
            <input
              className="cl-score-num"
              type="number"
              step={frameStep}
              value={Math.round(offsetSec * 1000) / 1000}
              onChange={(event) => updateOffset(Number(event.target.value))}
              aria-label="Video offset in seconds"
              title="Video offset in seconds (positive = video starts later)"
            />
            <button className="cl-btn cl-btn-xs" onClick={() => updateOffset(0)}>
              Reset
            </button>
            <span className="cl-strip-label">FPS</span>
            <select
              className="cl-select cl-select-xs"
              value={customFps ? "custom" : String(fps)}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "custom") {
                  setCustomFps(String(fps));
                  return;
                }
                setCustomFps("");
                onUpdateVideo({ fps: Number(value) });
              }}
              aria-label="Video frame rate"
            >
              {STANDARD_FRAME_RATES.map((rate) => (
                <option key={rate} value={rate}>
                  {rate}
                </option>
              ))}
              <option value="custom">Custom…</option>
            </select>
            {customFps !== "" && (
              <input
                className="cl-score-num"
                type="number"
                min={1}
                max={240}
                step={0.001}
                value={customFps}
                onChange={(event) => {
                  setCustomFps(event.target.value);
                  const value = Number(event.target.value);
                  if (Number.isFinite(value) && value > 0) onUpdateVideo({ fps: snapFrameRate(value) });
                }}
                aria-label="Custom video frame rate"
              />
            )}
            <label className="cl-video-inline">
              <input
                type="checkbox"
                checked={isDropFrameRate(fps)}
                disabled
                readOnly
              />
              DF
            </label>
          </div>
        )}
        <div className="cl-pr-group">
          <button
            className="cl-btn cl-btn-sm cl-btn-primary"
            onClick={() => void handleExport()}
            disabled={!video || exporting}
            title="Export a Broadcast-WAVE mix + frame-accurate cue sheet for the picture"
          >
            {exporting ? "Exporting…" : "Export audio for video"}
          </button>
        </div>
      </div>

      {!video && (
        <div className="cl-video-empty">
          <div>
            <h3>Import a video to score against picture</h3>
            <p>
              MP4/WebM/MOV supported by the browser decode here. Video stays local; nothing is uploaded. Sync uses
              the project tempo and a per-clip offset, with frame-exact seek on transport jumps.
            </p>
            <button className="cl-btn cl-btn-primary" onClick={() => inputRef.current?.click()}>
              Choose video file
            </button>
          </div>
        </div>
      )}

      {video && (
        <>
          <div className="cl-video-meta">
            <span>
              <strong>{video.name}</strong> · {video.fileName}
            </span>
            <span>
              {videoResolutionLabel(video)} · {videoDurationLabel(video)} · {fps.toFixed(fps % 1 ? 3 : 0)} fps ·{" "}
              {isDropFrameRate(fps) ? "drop-frame" : "non-drop"} · offset {offsetSec >= 0 ? "+" : ""}
              {offsetSec.toFixed(3)}s · {video.hasAudio ? "picture audio" : "no picture audio detected"}
            </span>
            <span className="cl-video-readout">
              frame {playheadFrame} · {playheadTimecode}
            </span>
            <span className="cl-video-local">Local only</span>
          </div>

          {loading && <div className="cl-video-loading">Loading video…</div>}
          {url && showPicture && (
            <div className="cl-video-preview">
              <video
                ref={videoRef}
                src={url}
                playsInline
                muted={Boolean(video.muted)}
                preload="auto"
                aria-label={`Video preview: ${video.name}`}
                data-testid="video-preview"
              />
            </div>
          )}
          {url && !showPicture && <video ref={videoRef} src={url} playsInline muted preload="auto" hidden />}
          {!url && !loading && <video ref={videoRef} hidden />}

          <div
            className="cl-video-timeline"
            role="slider"
            tabIndex={0}
            aria-label="Video timeline; click or use arrow keys to scrub"
            aria-valuemin={0}
            aria-valuemax={Math.round(timelineDuration * 1000)}
            aria-valuenow={Math.round(Math.max(0, playheadSec) * 1000)}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                event.preventDefault();
                const delta = event.key === "ArrowRight" ? frameStep : -frameStep;
                const next = videoSecondsToBeat(playheadSec + delta, timing);
                seekToBeat(next);
                onSeekBeat(next);
              }
            }}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              if (rect.width <= 0) return;
              const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
              const seconds = ratio * timelineDuration;
              const nextBeat = videoSecondsToBeat(seconds, timing);
              seekToBeat(nextBeat);
              onSeekBeat(Math.max(0, Math.min(totalBeats - 0.01, nextBeat)));
            }}
          >
            <div className="cl-video-timeline-ticks">
              {Array.from({ length: tickCount }, (_, index) => {
                const seconds = (index / (tickCount - 1)) * timelineDuration;
                return (
                  <span
                    key={index}
                    className="cl-video-tick"
                    style={{ left: `${(index / (tickCount - 1)) * 100}%` }}
                  >
                    {secondsToTimecode(seconds, fps)}
                  </span>
                );
              })}
            </div>
            <div className="cl-video-clip" style={{ opacity: video.muted ? 0.4 : 1 }}>
              {markerPoints.map((marker) => (
                <span
                  key={marker.id}
                  className={`cl-video-marker ${marker.kind === "section" ? "section" : ""}`}
                  style={{ left: `${marker.left}%` }}
                  title={`${marker.name} · ${framesToTimecode(Math.round(marker.seconds * fps), fps, isDropFrameRate(fps))}`}
                >
                  {marker.name}
                </span>
              ))}
            </div>
            <div
              className="cl-video-playhead"
              style={{ left: `${Math.max(0, Math.min(100, (playheadSec / timelineDuration) * 100))}%` }}
            />
          </div>

          <div className="cl-video-controls">
            <label className="cl-video-inline">
              <input
                type="checkbox"
                checked={!video.muted}
                onChange={(event) => onUpdateVideo({ muted: !event.target.checked })}
              />
              Picture audio
            </label>
            <label className="cl-video-inline">
              Volume
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={video.volume}
                onChange={(event) => onUpdateVideo({ volume: Number(event.target.value) })}
                aria-label="Video volume"
              />
            </label>
            <span className="cl-video-hint">
              Sync: {isPlaying ? "following transport" : "paused"} · drift corrected at rAF, hard-seek above 2 frames.
            </span>
          </div>
        </>
      )}

      {error && <div className="cl-video-error" role="alert">{error}</div>}

      <p className="cl-video-note">
        Playback is picture preview. <strong>Export audio for video</strong> writes a 24-bit Broadcast-WAVE mix with
        BWF time reference and cue points plus a CSV/JSON frame sheet. CrateLab does not re-encode the video file;
        bring the WAV and cue sheet into your NLE.
      </p>
    </div>
  );
};

