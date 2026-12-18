import { BRIDGE_URL } from "../bridge/spotifyBridge";

/**
 * Persist a file next to bounced WAVs through the local CrateLab Hub.
 * The hub's `/agent/save-wav` endpoint writes arbitrary bytes into the renders
 * folder, which is exactly what an export needs. Returns null when the hub is
 * not running (the browser download still succeeds).
 */
export async function saveFileViaBridge(
  bytes: Uint8Array,
  filename: string,
  mime = "application/octet-stream"
): Promise<string | null> {
  try {
    const res = await fetch(
      `${BRIDGE_URL}/agent/save-wav?filename=${encodeURIComponent(filename)}`,
      {
        method: "POST",
        headers: { "Content-Type": mime },
        body: new Blob([bytes as unknown as BlobPart], { type: mime }),
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    return data.path || null;
  } catch {
    return null;
  }
}

export async function saveMidiViaBridge(bytes: Uint8Array, filename: string): Promise<string | null> {
  return saveFileViaBridge(bytes, filename, "audio/midi");
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.includes(",") ? base64.slice(base64.indexOf(",") + 1) : base64;
  const binary = atob(clean.trim());
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
