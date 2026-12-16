/**
 * ReadyMap — a compact, beat-proportional cache map for the render engine.
 *
 * One absolutely-positioned div per render chunk (no canvas), so the map
 * survives SSR, scales to the panel width, and exposes each chunk as a list
 * item with a descriptive tooltip. State colours come from CSS classes; the
 * component itself is entirely prop-driven.
 */

import React from "react";
import type { RenderChunkState, RenderStatusUi, RenderLoopRegionUi } from "./renderUiTypes";

export interface ReadyMapProps {
  status: RenderStatusUi;
  height?: number;
  showLabels?: boolean;
  loopRegion?: RenderLoopRegionUi;
}

const STATE_LABEL: Record<RenderChunkState, string> = {
  ready: "Ready",
  rendering: "Rendering",
  stale: "Stale",
  empty: "Empty",
};

const STATE_ORDER: RenderChunkState[] = ["ready", "rendering", "stale", "empty"];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function safeNumber(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function formatBeat(value: number): string {
  if (Math.abs(value - Math.round(value)) < 0.005) return String(Math.round(value));
  return value.toFixed(2).replace(/\.?0+$/, "");
}

function formatBarRange(startBeat: number, endBeat: number, beatsPerBar: number): string {
  const first = Math.floor(clamp(startBeat, 0, Number.MAX_SAFE_INTEGER) / beatsPerBar) + 1;
  const last = Math.max(first, Math.ceil(clamp(endBeat, 0, Number.MAX_SAFE_INTEGER) / beatsPerBar));
  return first === last ? `Bar ${first}` : `Bars ${first}–${last}`;
}

function pluralize(count: number, singular: string, plural: string): string {
  return count === 1 ? singular : plural;
}

export const ReadyMap: React.FC<ReadyMapProps> = ({
  status,
  height = 20,
  showLabels = true,
  loopRegion,
}) => {
  const totalBeats = Math.max(0, safeNumber(status.totalBeats, 0));
  // Keep the rail proportional, but never divide by an empty arrangement.
  const spanBeats = totalBeats > 0 ? totalBeats : 1;
  const beatsPerBar = Math.max(0.25, safeNumber(status.beatsPerBar, 4));
  const totalBars = Math.max(0, Math.ceil(totalBeats / beatsPerBar));
  const chunks = Array.isArray(status.chunks) ? status.chunks : [];

  const counts: Record<RenderChunkState, number> = {
    ready: 0,
    rendering: 0,
    stale: 0,
    empty: 0,
  };
  for (const chunk of chunks) {
    if (counts[chunk.state] != null) counts[chunk.state] += 1;
  }

  const loop =
    loopRegion && loopRegion.enabled
      ? {
          start: clamp(safeNumber(loopRegion.startBeat, 0), 0, totalBeats),
          end: clamp(safeNumber(loopRegion.endBeat, 0), 0, totalBeats),
        }
      : null;
  const loopVisible = Boolean(loop && loop.end > loop.start);

  const readySummary = `${counts.ready} of ${chunks.length} ${pluralize(
    chunks.length,
    "section",
    "sections"
  )} ready`;
  const stateSummary = STATE_ORDER.filter((state) => counts[state] > 0)
    .map((state) => `${counts[state]} ${STATE_LABEL[state].toLowerCase()}`)
    .join(", ");
  const loopSummary = loopVisible && loop
    ? ` Loop ${formatBarRange(loop.start, loop.end, beatsPerBar)}.`
    : "";
  const ariaLabel = `Render map: ${readySummary}${stateSummary ? ` (${stateSummary})` : ""}. ${totalBars} ${pluralize(
    totalBars,
    "bar",
    "bars"
  )}.${loopSummary}`;

  const railHeight = clamp(safeNumber(height, 20), 10, 80);
  const railStyle = {
    height: `${railHeight}px`,
    "--cl-ready-bars": String(Math.max(1, totalBars)),
  } as React.CSSProperties;

  return (
    <div className="cl-ready-map" data-rendering={status.rendering ? "true" : "false"}>
      <div className="cl-ready-rail" role="list" aria-label={ariaLabel} style={railStyle}>
        {chunks.map((chunk, index) => {
          const start = clamp(safeNumber(chunk.startBeat, 0), 0, totalBeats);
          const end = clamp(safeNumber(chunk.endBeat, start), start, totalBeats);
          const left = (start / spanBeats) * 100;
          const width = Math.max(0, ((end - start) / spanBeats) * 100);
          const label = STATE_LABEL[chunk.state] || "Unknown";
          const range = formatBarRange(start, end, beatsPerBar);
          const title = `${range} · ${label} · beats ${formatBeat(start)}–${formatBeat(end)}`;
          return (
            <div
              key={`${chunk.id}-${index}`}
              className={`cl-ready-seg is-${chunk.state}`}
              role="listitem"
              aria-label={title}
              title={title}
              style={{ left: `${left}%`, width: `${width}%` }}
            >
              {showLabels && width >= 9 ? (
                <span className="cl-ready-seg-label" aria-hidden="true">
                  {label}
                </span>
              ) : null}
            </div>
          );
        })}

        {loopVisible && loop ? (
          <div
            className="cl-ready-loop"
            aria-hidden="true"
            style={{
              left: `${(loop.start / spanBeats) * 100}%`,
              width: `${((loop.end - loop.start) / spanBeats) * 100}%`,
            }}
          >
            {showLabels ? <span className="cl-ready-loop-label">Loop</span> : null}
          </div>
        ) : null}

        {chunks.length === 0 ? (
          <span className="cl-ready-empty-msg" aria-hidden="true">
            No sections rendered
          </span>
        ) : null}
      </div>

      {showLabels ? (
        <div className="cl-ready-legend">
          {STATE_ORDER.map((state) => (
            <span className={`cl-ready-legend-item is-${state}`} key={state}>
              <span className={`cl-ready-dot is-${state}`} aria-hidden="true" />
              {`${STATE_LABEL[state]} ${counts[state]}`}
            </span>
          ))}
          <span className="cl-ready-legend-spacer" aria-hidden="true" />
          <span className="cl-ready-legend-total">
            {`${totalBars} ${pluralize(totalBars, "bar", "bars")} · ${status.quality} · ${
              status.chunkBars
            }-bar chunks`}
          </span>
        </div>
      ) : null}
    </div>
  );
};
