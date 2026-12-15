import { TrackMetadata } from "../types";

const PITCH_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
export const BRIDGE_URL = "http://127.0.0.1:47891";

export function isSpicetifyAvailable(): boolean {
  return typeof window !== "undefined" && Boolean(window.Spicetify?.Player);
}

export async function getCurrentSpotifyTrack(): Promise<TrackMetadata | null> {
  const sp = window.Spicetify;
  if (!sp?.Player?.data?.item) return null;

  const item = sp.Player.data.item;
  const artist = item.artists?.map((a) => a.name).join(", ") || "Unknown Artist";
  const coverUrl = item.album?.images?.[0]?.url;
  const durationSec = (item.duration?.milliseconds || sp.Player.getDuration() || 180000) / 1000;

  let bpm = 120;
  let key = "C Minor";
  let beats: number[] = [];
  let bars: number[] = [];

  try {
    const analysis = await sp.getAudioData(item.uri);
    if (analysis?.track) {
      if (analysis.track.tempo) bpm = Math.round(analysis.track.tempo);
      if (typeof analysis.track.key === "number" && analysis.track.key >= 0) {
        const root = PITCH_NAMES[analysis.track.key % 12];
        const mode = analysis.track.mode === 1 ? "Major" : "Minor";
        key = `${root} ${mode}`;
      }
    }
    if (analysis?.beats) beats = analysis.beats.map((b) => b.start);
    if (analysis?.bars) bars = analysis.bars.map((b) => b.start);
  } catch {
    // Graceful fallback
  }

  return {
    uri: item.uri,
    name: item.name,
    artist,
    coverUrl,
    bpm,
    key,
    durationSec,
    beats,
    bars,
  };
}

/**
 * Search Spotify tracks directly inside Spotify Desktop via Spicetify.CosmosAsync.
 */
export async function searchSpotifyTracks(query: string, limit = 8) {
  const sp = window.Spicetify;
  if (!sp?.CosmosAsync) {
    throw new Error("Spicetify.CosmosAsync is only available when running inside Spotify Desktop.");
  }
  const encoded = encodeURIComponent(query);
  const clamped = Math.max(1, Math.min(20, limit));
  const data = await sp.CosmosAsync.get(
    `https://api.spotify.com/v1/search?q=${encoded}&type=track&limit=${clamped}`
  );
  const items = data?.tracks?.items || [];
  return items.map((t: any) => ({
    uri: t.uri,
    name: t.name,
    artist: (t.artists || []).map((a: any) => a.name).join(", "),
    album: t.album?.name || "",
    durationSec: Number(((t.duration_ms || 0) / 1000).toFixed(1)),
    popularity: t.popularity ?? 0,
  }));
}

/**
 * Play any Spotify track URI and optionally seek to a specific second.
 */
export async function playSpotifyUri(uri: string, seekSeconds?: number) {
  const sp = window.Spicetify;
  if (!sp?.Player?.playUri) {
    throw new Error("Spicetify.Player.playUri is only available inside Spotify Desktop.");
  }
  await sp.Player.playUri(uri);
  if (typeof seekSeconds === "number" && seekSeconds > 0) {
    await new Promise((r) => setTimeout(r, 450));
    sp.Player.seek(Math.floor(seekSeconds * 1000));
  }
}

/**
 * Transport controls for Spotify Desktop playback.
 */
export function controlSpotifyPlayback(
  action: "play" | "pause" | "toggle" | "next" | "previous" | "seek" | "volume",
  value?: number
) {
  const sp = window.Spicetify;
  if (!sp?.Player) throw new Error("Spicetify.Player not available.");
  switch (action) {
    case "play":
      sp.Player.play();
      break;
    case "pause":
      sp.Player.pause();
      break;
    case "toggle":
      sp.Player.togglePlay();
      break;
    case "next":
      sp.Player.next();
      break;
    case "previous":
      sp.Player.back();
      break;
    case "seek":
      if (typeof value === "number") sp.Player.seek(Math.max(0, Math.floor(value * 1000)));
      break;
    case "volume":
      if (typeof value === "number") sp.Player.setVolume(Math.max(0, Math.min(1, value)));
      break;
  }
}

/**
 * Returns Spotify's musical section map (BPM, Key, Mode, and song sections with timestamps & loudness)
 * so an AI agent can pick the best melodic/vocal section to sample.
 */
export async function getSpotifyTrackSections(uri?: string) {
  const sp = window.Spicetify;
  if (!sp?.getAudioData) {
    throw new Error("Spicetify.getAudioData not available.");
  }
  const analysis = await sp.getAudioData(uri);
  const track = analysis?.track || {};
  const keyName =
    typeof track.key === "number" && track.key >= 0
      ? `${PITCH_NAMES[track.key % 12]} ${track.mode === 1 ? "Major" : "Minor"}`
      : "Unknown";
  return {
    bpm: track.tempo ? Math.round(track.tempo) : null,
    key: keyName,
    timeSignature: track.time_signature || 4,
    durationSec: track.duration ? Number(track.duration.toFixed(1)) : null,
    sections: (analysis?.sections || []).map((sec, idx) => ({
      index: idx,
      startSec: Number(sec.start.toFixed(2)),
      durationSec: Number(sec.duration.toFixed(2)),
      loudnessDb: sec.loudness !== undefined ? Number(sec.loudness.toFixed(1)) : null,
      tempo: sec.tempo ? Math.round(sec.tempo) : null,
    })),
  };
}

export function seekSpotify(seconds: number) {
  const sp = window.Spicetify;
  if (!sp?.Player) return;
  sp.Player.seek(Math.max(0, Math.floor(seconds * 1000)));
  if (!sp.Player.isPlaying()) {
    sp.Player.play();
  }
}

export function getSpotifyProgressSec(): number {
  const sp = window.Spicetify;
  if (!sp?.Player) return 0;
  return (sp.Player.getProgress() || 0) / 1000;
}

export async function checkCaptureBridge(): Promise<{
  online: boolean;
  backend?: string;
  source?: string;
}> {
  try {
    const res = await fetch(`${BRIDGE_URL}/health`, { method: "GET" });
    if (!res.ok) return { online: false };
    const data = await res.json();
    return { online: true, backend: data.backend, source: data.source };
  } catch {
    return { online: false };
  }
}

export async function startBridgeCapture(): Promise<boolean> {
  try {
    const res = await fetch(`${BRIDGE_URL}/start`, { method: "POST" });
    return res.ok;
  } catch {
    return false;
  }
}

export async function stopBridgeCapture(): Promise<ArrayBuffer | null> {
  try {
    const res = await fetch(`${BRIDGE_URL}/stop`, { method: "POST" });
    if (!res.ok) return null;
    return await res.arrayBuffer();
  } catch {
    return null;
  }
}

/**
 * Saves a rendered WAV Blob to disk via the local CrateLab Hub so AI agents
 * (especially multimodal agents) can inspect or deliver the actual WAV file.
 */
export async function saveWavViaBridge(blob: Blob, filename: string): Promise<string | null> {
  try {
    const res = await fetch(
      `${BRIDGE_URL}/agent/save-wav?filename=${encodeURIComponent(filename)}`,
      {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: blob,
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    return data.path || null;
  } catch {
    return null;
  }
}

/**
 * Runs frontier GPU AI stem separation (BS-RoFormer 12.97 dB SDR) on the local Hub
 * and returns the isolated Vocals or Instrumental WAV ArrayBuffer.
 */
export async function isolateStemsViaBridge(
  wavBlob: Blob,
  mode: "vocals" | "instrumental" = "vocals"
): Promise<ArrayBuffer> {
  const res = await fetch(`${BRIDGE_URL}/ai/separate?mode=${encodeURIComponent(mode)}`, {
    method: "POST",
    headers: { "Content-Type": "audio/wav" },
    body: wavBlob,
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const err = await res.json();
      if (err?.error) msg = err.error;
    } catch {}
    throw new Error(`AI Stem Separation failed: ${msg}`);
  }
  return await res.arrayBuffer();
}
