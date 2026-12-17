/**
 * Persistent render-cache client.
 *
 * Cache buffers are stored on the local hub filesystem next to persistent
 * sessions, keyed by the same content id as the in-memory cache. That id embeds
 * the section fingerprint, so loading an entry from disk is only valid when the
 * current project's fingerprint for that exact range (and sample rate) matches.
 */

import { getSessionStorageApiBaseUrl } from "../store/persistence";
import type { RenderCacheEntry, RenderCacheKind } from "./RenderCache";
import { decodeFloat32Wav, encodeFloat32Wav } from "./renderCacheWav";

export interface PersistedRenderCacheMeta {
  version?: number;
  id: string;
  kind: RenderCacheKind;
  fingerprint: string;
  startBeat: number;
  endBeat: number;
  bpm: number;
  sampleRate: number;
  channels: number;
  durationSec: number;
  bytes: number;
  audioBytes?: number;
  label?: string;
  trackId?: string;
  busId?: string;
  createdAt: number;
  lastUsedAt: number;
}

function apiBase(): string {
  return getSessionStorageApiBaseUrl().replace(/\/+$/, "");
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function sanitizeMeta(raw: any): PersistedRenderCacheMeta | null {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" ? raw.id : "";
  const fingerprint = typeof raw.fingerprint === "string" ? raw.fingerprint : "";
  if (!id || !fingerprint) return null;
  const kind: RenderCacheKind =
    raw.kind === "track" || raw.kind === "section" ? raw.kind : "performance";
  return {
    ...(typeof raw.version === "number" ? { version: raw.version } : {}),
    id,
    kind,
    fingerprint,
    startBeat: finiteNumber(raw.startBeat),
    endBeat: finiteNumber(raw.endBeat),
    bpm: finiteNumber(raw.bpm, 120),
    sampleRate: finiteNumber(raw.sampleRate, 48000),
    channels: Math.max(1, Math.floor(finiteNumber(raw.channels, 1))),
    durationSec: finiteNumber(raw.durationSec),
    bytes: finiteNumber(raw.bytes),
    ...(typeof raw.audioBytes === "number" ? { audioBytes: raw.audioBytes } : {}),
    ...(typeof raw.label === "string" ? { label: raw.label } : {}),
    ...(typeof raw.trackId === "string" ? { trackId: raw.trackId } : {}),
    ...(typeof raw.busId === "string" ? { busId: raw.busId } : {}),
    createdAt: finiteNumber(raw.createdAt, Date.now()),
    lastUsedAt: finiteNumber(raw.lastUsedAt, Date.now()),
  };
}

/** Lists cache metadata on the hub without downloading any audio. */
export async function listPersistedRenderCacheEntries(): Promise<PersistedRenderCacheMeta[]> {
  try {
    const res = await fetch(`${apiBase()}/render-cache`, { cache: "no-store" });
    if (!res.ok) return [];
    const payload = await res.json();
    const entries = Array.isArray(payload?.entries) ? payload.entries : [];
    return entries
      .map(sanitizeMeta)
      .filter((entry: PersistedRenderCacheMeta | null): entry is PersistedRenderCacheMeta => !!entry);
  } catch {
    return [];
  }
}

function parsedToAudioBuffer(parsed: ReturnType<typeof decodeFloat32Wav>): AudioBuffer | null {
  if (!parsed) return null;
  if (typeof AudioBuffer === "undefined") return null;
  try {
    const buffer = new AudioBuffer({
      length: parsed.length,
      numberOfChannels: parsed.numberOfChannels,
      sampleRate: parsed.sampleRate,
    });
    for (let c = 0; c < parsed.numberOfChannels; c++) {
      buffer.copyToChannel(parsed.channels[c] as unknown as Float32Array<ArrayBuffer>, c);
    }
    return buffer;
  } catch {
    return null;
  }
}

/** Downloads and decodes one persisted cache entry at its original sample rate. */
export async function fetchPersistedRenderCacheEntry(
  meta: PersistedRenderCacheMeta
): Promise<RenderCacheEntry | null> {
  try {
    const res = await fetch(`${apiBase()}/render-cache/${encodeURIComponent(meta.id)}/audio`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    const wav = await res.arrayBuffer();
    const parsed = decodeFloat32Wav(wav);
    if (!parsed) return null;
    if (
      parsed.numberOfChannels !== meta.channels ||
      Math.abs(parsed.sampleRate - meta.sampleRate) > 0.5
    ) {
      return null;
    }
    const buffer = parsedToAudioBuffer(parsed);
    if (!buffer) return null;
    return {
      id: meta.id,
      kind: meta.kind,
      fingerprint: meta.fingerprint,
      startBeat: meta.startBeat,
      endBeat: meta.endBeat,
      bpm: meta.bpm,
      sampleRate: meta.sampleRate,
      ...(meta.label ? { label: meta.label } : {}),
      ...(meta.trackId ? { trackId: meta.trackId } : {}),
      ...(meta.busId ? { busId: meta.busId } : {}),
      buffer,
      channels: buffer.numberOfChannels,
      durationSec: buffer.duration,
      bytes: buffer.length * buffer.numberOfChannels * 4,
      createdAt: meta.createdAt || Date.now(),
      lastUsedAt: meta.lastUsedAt || Date.now(),
    };
  } catch {
    return null;
  }
}

// Serialize disk mutations so a quick render/edit/clear cannot reorder writes.
let mutationChain: Promise<unknown> = Promise.resolve();
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = mutationChain.then(task, task);
  mutationChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/** Persists one rendered buffer as float32 WAV + metadata on the hub. */
export function persistRenderCacheEntry(entry: RenderCacheEntry): Promise<boolean> {
  return enqueue(async () => {
    try {
      const wav = encodeFloat32Wav(entry.buffer);
      const meta = {
        version: 1,
        id: entry.id,
        kind: entry.kind,
        fingerprint: entry.fingerprint,
        startBeat: entry.startBeat,
        endBeat: entry.endBeat,
        bpm: entry.bpm,
        sampleRate: entry.sampleRate,
        channels: entry.channels,
        durationSec: entry.durationSec,
        bytes: entry.bytes,
        ...(entry.label ? { label: entry.label } : {}),
        ...(entry.trackId ? { trackId: entry.trackId } : {}),
        ...(entry.busId ? { busId: entry.busId } : {}),
        createdAt: entry.createdAt,
        lastUsedAt: entry.lastUsedAt,
      };
      const res = await fetch(`${apiBase()}/render-cache/${encodeURIComponent(entry.id)}`, {
        method: "PUT",
        headers: {
          "Content-Type": "audio/wav",
          "X-Cratelab-Cache-Meta": encodeURIComponent(JSON.stringify(meta)),
        },
        body: wav,
      });
      return res.ok;
    } catch {
      return false;
    }
  });
}

export function deletePersistedRenderCacheEntry(id: string): Promise<boolean> {
  return enqueue(async () => {
    try {
      const res = await fetch(`${apiBase()}/render-cache/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      return res.ok;
    } catch {
      return false;
    }
  });
}

export function clearPersistedRenderCache(): Promise<boolean> {
  return enqueue(async () => {
    try {
      const res = await fetch(`${apiBase()}/render-cache`, { method: "DELETE" });
      return res.ok;
    } catch {
      return false;
    }
  });
}
