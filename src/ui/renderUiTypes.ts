/**
 * Shared view-model types for the render/cache status surfaces.
 *
 * These are deliberately presentational: no audio engine or persistence imports
 * live here, so ReadyMap, RenderStatusBar and SessionMenu can be rendered (and
 * server-render tested) from plain props.
 */

export type RenderChunkState = "ready" | "rendering" | "stale" | "empty";

export interface RenderChunkUi {
  id: string;
  startBeat: number;
  endBeat: number;
  state: RenderChunkState;
}

export interface RenderStatusUi {
  /** true when playback uses cached audio */
  performanceMode: boolean;
  /** true when the background auto-render cache is enabled */
  autoRender: boolean;
  rendering: boolean;
  /** 0..1 */
  progress: number;
  totalBeats: number;
  beatsPerBar: number;
  chunkBars: number;
  quality: "draft" | "studio";
  chunks: RenderChunkUi[];
  cacheBytes: number;
  lastRenderedAt?: number;
  error?: string;
}

export interface TrackFreezeUi {
  trackId: string;
  state: "live" | "rendering" | "frozen" | "stale";
  renderedAt?: number;
  detail?: string;
}

export interface RenderLoopRegionUi {
  enabled: boolean;
  startBeat: number;
  endBeat: number;
}
