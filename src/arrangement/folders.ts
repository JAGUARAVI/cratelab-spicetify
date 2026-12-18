/**
 * Arrangement folder rows and mute/solo propagation.
 *
 * Folders are presentation + audition state; tracks stay a flat array so every
 * existing scheduler, mixer and session path keeps working. `buildTrackRows`
 * interleaves folder headers at the first child and hides children of collapsed
 * folders, and `getAudibleTracks`/`isTrackEffectively*` propagate folder mute
 * and solo without mutating child track flags.
 */

import type { DawTrack, TrackFolder } from "../types";
import {
  folderChain,
  getAudibleTracks,
  isFolderCollapsed,
  isTrackEffectivelyMuted,
  isTrackEffectivelySolo,
} from "./takes";

export type TrackRow =
  | { kind: "folder"; folder: TrackFolder; depth: number }
  | { kind: "track"; track: DawTrack; depth: number };

function chainRootFirst(folderId: string | null | undefined, folders: TrackFolder[]): TrackFolder[] {
  return folderChain(folderId, folders).reverse();
}

/**
 * Flat render order for the arrangement track stack. A folder header appears
 * once, before its first child. Collapsed folders hide every descendant track,
 * and empty folders still render so projects cannot lose them from the UI.
 */
export function buildTrackRows(
  tracks: readonly DawTrack[],
  folders: readonly TrackFolder[] = []
): TrackRow[] {
  const list = folders as TrackFolder[];
  const rows: TrackRow[] = [];
  const emitted = new Set<string>();

  for (const track of tracks) {
    const chain = chainRootFirst(track.folderId, list);
    let hidden = false;
    for (let depth = 0; depth < chain.length; depth++) {
      const folder = chain[depth];
      const ancestorCollapsed = chain.slice(0, depth).some((parent) => parent.collapsed);
      if (ancestorCollapsed) {
        hidden = true;
        break;
      }
      if (!emitted.has(folder.id)) {
        rows.push({ kind: "folder", folder, depth });
        emitted.add(folder.id);
      }
    }
    if (hidden || chain.some((folder) => folder.collapsed)) continue;
    rows.push({ kind: "track", track, depth: chain.length });
  }

  // Folders without any tracks (or whose tracks were removed) still appear.
  const emitEmpty = (folder: TrackFolder, depth: number) => {
    if (emitted.has(folder.id)) return;
    const parentCollapsed = chainRootFirst(folder.parentId, list).some((parent) => parent.collapsed);
    if (parentCollapsed) return;
    rows.push({ kind: "folder", folder, depth });
    emitted.add(folder.id);
    for (const child of list.filter((entry) => entry.parentId === folder.id)) {
      emitEmpty(child, depth + 1);
    }
  };
  for (const folder of list) {
    if (!folder.parentId) emitEmpty(folder, 0);
  }

  return rows;
}

export function folderTrackCount(
  tracks: readonly DawTrack[],
  folders: readonly TrackFolder[],
  folderId: string
): number {
  return tracks.filter((track) => folderChain(track.folderId, folders as TrackFolder[]).some((folder) => folder.id === folderId))
    .length;
}

/** Mute/solo propagation helpers re-exported for scheduler/mixer call sites. */
export {
  getAudibleTracks,
  isFolderCollapsed,
  isTrackEffectivelyMuted,
  isTrackEffectivelySolo,
};
