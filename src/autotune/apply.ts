/**
 * Small, testable bridge between a completed studio render and the project
 * arrangement. Keeping the asset swap pure means the AppShell can push its
 * normal undo snapshot first and then apply this transform; restoring the
 * snapshot restores the previous asset id without destroying the new buffer.
 */

export interface AutotuneAssetTrack {
  id: string;
  assetId?: string;
  noSample?: boolean;
}

/** Points one sampler track at a corrected asset, preserving slices/clips. */
export function applyCorrectedAssetToTrack<T extends AutotuneAssetTrack>(
  tracks: readonly T[],
  trackId: string,
  assetId: string
): T[] {
  if (!assetId) return tracks.slice();
  return tracks.map((track) =>
    track.id === trackId ? { ...track, assetId, noSample: false } : track
  );
}

/** Human-readable asset label shown in the sampler track bar and asset list. */
export function autotuneAssetLabel(
  baseName: string,
  scope: "slice" | "sample",
  sliceName?: string
): string {
  const base = (baseName || "Sample").trim() || "Sample";
  if (scope === "slice" && sliceName && sliceName.trim()) {
    return `${base} · Auto-Tune (${sliceName.trim()})`;
  }
  return `${base} · Auto-Tune`;
}
