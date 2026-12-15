/**
 * Drag & drop bridge between the sample library and the arrangement.
 *
 * Workstream A's browser writes `application/x-cratelab-asset` as JSON. To stay
 * tolerant of an older/simpler library (or a plain browser tab dragging text),
 * we also accept:
 *   - a plain-text asset id
 *   - a real audio `File` dragged from the OS
 */

import { ASSET_DRAG_MIME, ASSET_DRAG_TEXT_MIME, AssetDragPayload } from "../library/types";

export interface SampleDropPayload {
  assetId?: string;
  name?: string;
  durationSec?: number;
  packId?: string;
  /** Present when the user dropped a file from the OS instead of a library card. */
  file?: File;
}

function parseJson(raw: string): AssetDragPayload | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (data && typeof data === "object") return data as AssetDragPayload;
  } catch {
    // Not JSON: treat as a raw id below.
  }
  return null;
}

function cratelabTypes(dt: DataTransfer): string[] {
  return Array.from(dt.types || []).filter(
    (type) => type === ASSET_DRAG_MIME || type.startsWith("application/x-cratelab")
  );
}

export function hasSampleDrag(dt: DataTransfer | null): boolean {
  if (!dt) return false;
  const types = Array.from(dt.types || []);
  return (
    cratelabTypes(dt).length > 0 ||
    types.includes("Files") ||
    types.includes(ASSET_DRAG_TEXT_MIME)
  );
}

export function readSampleDrop(dt: DataTransfer | null): SampleDropPayload | null {
  if (!dt) return null;

  // Tolerate any CrateLab-namespaced MIME the library browser may choose.
  for (const type of cratelabTypes(dt)) {
    const json = parseJson(dt.getData(type));
    if (!json) continue;
    const assetId = json.assetId || json.id;
    if (assetId) {
      return {
        assetId,
        name: json.name,
        durationSec: json.durationSec,
        packId: json.packId,
      };
    }
  }

  const text = (dt.getData(ASSET_DRAG_TEXT_MIME) || "").trim();
  if (text && text.length < 256 && !text.includes("\n")) {
    // A pasted URL is not an asset id; library ids never contain whitespace.
    if (!/^https?:\/\//i.test(text) && !text.includes(" ")) {
      return { assetId: text };
    }
  }

  const file = dt.files && dt.files.length > 0 ? dt.files[0] : undefined;
  if (file) {
    const looksAudio =
      file.type.startsWith("audio/") ||
      /\.(wav|mp3|flac|ogg|m4a|aiff?|opus)$/i.test(file.name);
    if (looksAudio) {
      return { name: file.name.replace(/\.[^.]+$/, ""), file };
    }
  }

  return null;
}

/** Text summary for status toasts and tooltips. */
export function describeDrop(payload: SampleDropPayload | null): string {
  if (!payload) return "sample";
  if (payload.name) return payload.name;
  if (payload.assetId) return payload.assetId;
  return "sample";
}
