/**
 * RenderStatusBar — transport-adjacent controls for the render cache.
 *
 * Everything shown is derived from `status`; the component only emits intent
 * through callbacks. The render action is split into a primary "Render full"
 * pass and a secondary "Render sections" pass (useful for stale chunks), with
 * Cancel taking over while a job is running.
 */

import React from "react";
import type { RenderStatusUi } from "./renderUiTypes";

export type {
  RenderChunkState,
  RenderChunkUi,
  RenderStatusUi,
  TrackFreezeUi,
  RenderLoopRegionUi,
} from "./renderUiTypes";

export interface RenderStatusBarProps {
  status: RenderStatusUi;
  onRender: (opts?: { mode?: "full" | "sections" }) => void;
  onCancel: () => void;
  onClearCache: () => void;
  onTogglePerformanceMode: () => void;
  onQualityChange: (q: "draft" | "studio") => void;
  onChunkBarsChange: (n: number) => void;
  onToggleAutoRender?: () => void;
  disabled?: boolean;
}

const CHUNK_BAR_OPTIONS = [1, 2, 4, 8, 16] as const;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

function formatTimestamp(timestamp?: number): string {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return "Never";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Never";
  return date.toLocaleString();
}

export const RenderStatusBar: React.FC<RenderStatusBarProps> = ({
  status,
  onRender,
  onCancel,
  onClearCache,
  onTogglePerformanceMode,
  onQualityChange,
  onChunkBarsChange,
  onToggleAutoRender,
  disabled = false,
}) => {
  const qualityId = React.useId();
  const chunkId = React.useId();

  const chunks = Array.isArray(status.chunks) ? status.chunks : [];
  const readyCount = chunks.reduce((total, chunk) => total + (chunk.state === "ready" ? 1 : 0), 0);
  const progress = clamp01(status.progress);
  const progressPercent = Math.round(progress * 100);
  const cacheBytes = Number.isFinite(status.cacheBytes) ? Math.max(0, status.cacheBytes) : 0;

  const statusText = status.rendering
    ? `Rendering ${progressPercent}% · ${readyCount}/${chunks.length} sections ready`
    : status.performanceMode
      ? `Performance mode · ${readyCount}/${chunks.length} sections cached`
      : `Live engine · ${readyCount}/${chunks.length} sections cached`;

  return (
    <section className="cl-render-status" aria-label="Render and cache status">
      <div className="cl-render-row cl-render-main-row">
        <div className="cl-render-mode">
          <span className="cl-render-label">Playback</span>
          <div className="cl-segmented" role="group" aria-label="Playback mode">
            <button
              type="button"
              className={!status.performanceMode ? "active" : ""}
              aria-pressed={!status.performanceMode}
              onClick={() => {
                if (status.performanceMode) onTogglePerformanceMode();
              }}
              disabled={disabled}
              title="Play through the live engine"
            >
              Live
            </button>
            <button
              type="button"
              className={status.performanceMode ? "active" : ""}
              aria-pressed={status.performanceMode}
              onClick={() => {
                if (!status.performanceMode) onTogglePerformanceMode();
              }}
              disabled={disabled}
              title="Play the cached render instead of the live engine"
            >
              Performance
            </button>
          </div>
        </div>

        <div className="cl-render-actions">
          <button
            type="button"
            className="cl-btn cl-btn-primary cl-render-primary"
            onClick={() => onRender({ mode: "full" })}
            disabled={disabled || status.rendering}
            title="Render the whole arrangement to the cache"
          >
            Render full
          </button>
          <button
            type="button"
            className="cl-btn"
            onClick={() => onRender({ mode: "sections" })}
            disabled={disabled || status.rendering}
            title="Render only missing or stale sections"
          >
            Render sections
          </button>
          {status.rendering ? (
            <button
              type="button"
              className="cl-btn cl-btn-ghost-danger cl-render-cancel"
              onClick={onCancel}
              disabled={disabled}
              title="Cancel the current render"
            >
              Cancel
            </button>
          ) : null}
        </div>

        <div className="cl-render-progress-wrap">
          {status.rendering ? (
            <div
              className="cl-render-progress"
              role="progressbar"
              aria-label="Render progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent}
              aria-valuetext={`${progressPercent}%`}
            >
              <div className="cl-render-progress-fill" style={{ width: `${progressPercent}%` }} />
            </div>
          ) : null}
          <span className="cl-render-status-text" role="status" aria-live="polite">
            {statusText}
          </span>
        </div>
      </div>

      <div className="cl-render-row cl-render-options-row">
        <label className="cl-render-field" htmlFor={qualityId}>
          <span>Quality</span>
          <select
            id={qualityId}
            className="cl-select cl-render-select"
            value={status.quality}
            onChange={(event) => onQualityChange(event.target.value as "draft" | "studio")}
            disabled={disabled}
            title="Draft renders faster; Studio renders at full quality"
          >
            <option value="draft">Draft</option>
            <option value="studio">Studio</option>
          </select>
        </label>

        <label className="cl-render-field" htmlFor={chunkId}>
          <span>Chunk</span>
          <select
            id={chunkId}
            className="cl-select cl-render-select"
            value={status.chunkBars}
            onChange={(event) => onChunkBarsChange(Number(event.target.value))}
            disabled={disabled}
            title="Cache resolution — larger chunks render fewer boundaries"
          >
            {CHUNK_BAR_OPTIONS.map((bars) => (
              <option key={bars} value={bars}>
                {bars} {bars === 1 ? "bar" : "bars"}
              </option>
            ))}
          </select>
        </label>

        <span className="cl-render-cache" title={`${cacheBytes.toLocaleString()} bytes on disk`}>
          Cache <strong>{formatBytes(cacheBytes)}</strong>
        </span>

        <span className="cl-render-last-render" title="Local time of the last successful render">
          Last render <strong>{formatTimestamp(status.lastRenderedAt)}</strong>
        </span>

        {onToggleAutoRender ? (
          <button
            type="button"
            className={`cl-btn cl-btn-sm cl-render-auto ${status.autoRender ? "is-active" : ""}`}
            aria-pressed={status.autoRender}
            onClick={onToggleAutoRender}
            disabled={disabled}
            title="Automatically render ahead of playback with adaptive lookahead (1 → 2 → 4 chunks while rendering faster than playback) and switch to cached playback when ready"
          >
            Auto
          </button>
        ) : null}

        <button
          type="button"
          className="cl-btn cl-btn-sm cl-btn-ghost-danger"
          onClick={onClearCache}
          disabled={disabled || status.rendering || cacheBytes <= 0}
          title="Delete all cached render audio"
        >
          Clear cache
        </button>
      </div>

      {status.error ? (
        <div className="cl-render-error" role="alert">
          {status.error}
        </div>
      ) : null}
    </section>
  );
};
