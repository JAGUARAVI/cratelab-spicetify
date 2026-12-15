/**
 * Base64 WAV transfer helpers for project JSON export/import.
 *
 * IndexedDB sessions store decoded asset audio as raw `ArrayBuffer`s; JSON
 * exports need a text-safe representation so an exported `.cratelab.json`
 * containing multiple sample clips restores its audio on another machine.
 */

import { encodeWav } from "../audio/WavExporter";

const CHUNK = 0x2000;

export function arrayBufferToBase64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < view.length; i += CHUNK) {
    const slice = view.subarray(i, Math.min(view.length, i + CHUNK));
    binary += String.fromCharCode.apply(null, Array.from(slice) as unknown as number[]);
  }
  return btoa(binary);
}

export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const clean = base64.includes(",") ? base64.slice(base64.indexOf(",") + 1) : base64;
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/** Encodes an AudioBuffer as a base64 16-bit WAV (project export payload). */
export async function audioBufferToWavBase64(buffer: AudioBuffer): Promise<string> {
  const wav = await encodeWav(buffer).arrayBuffer();
  return arrayBufferToBase64(wav);
}

/** Decodes a base64 WAV from an imported project. */
export async function decodeWavBase64(
  ctx: BaseAudioContext,
  base64: string
): Promise<AudioBuffer> {
  const bytes = base64ToArrayBuffer(base64);
  return ctx.decodeAudioData(bytes.slice(0));
}
