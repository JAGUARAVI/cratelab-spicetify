import { DrumLaneId, DrumStepGrid, SynthPatch, SynthVoiceType } from "../types";
import { SynthPitchMod, triggerProSynthVoice } from "./ProSynthEngine";

export const DRUM_LANES: Array<{ id: DrumLaneId; label: string }> = [
  { id: "kick", label: "Kick" },
  { id: "sub808", label: "808 Sub" },
  { id: "snare", label: "Snare" },
  { id: "hatClosed", label: "Closed Hat" },
  { id: "hatOpen", label: "Open Hat" },
  { id: "perc", label: "Perc" },
];

export function createEmptyDrumGrid(): DrumStepGrid {
  return {
    kick: Array(16).fill(false),
    sub808: Array(16).fill(false),
    snare: Array(16).fill(false),
    hatClosed: Array(16).fill(false),
    hatOpen: Array(16).fill(false),
    perc: Array(16).fill(false),
  };
}

export function getDrumPresetGrid(preset: "graduation" | "dontoliver" | "boombap" | "empty"): DrumStepGrid {
  const g = createEmptyDrumGrid();
  const set = (lane: DrumLaneId, steps: number[]) => {
    for (const s of steps) if (s >= 0 && s < 16) g[lane][s] = true;
  };
  if (preset === "graduation") {
    set("kick", [0, 7, 10]);
    set("snare", [4, 12]);
    set("hatClosed", [0, 2, 4, 6, 8, 10, 12, 14]);
    set("hatOpen", [14]);
    set("perc", [3, 11]);
  } else if (preset === "dontoliver") {
    set("kick", [0, 6, 10]);
    set("sub808", [0, 6, 10]);
    set("snare", [8]);
    set("hatClosed", [0, 2, 4, 6, 8, 10, 11, 12, 14, 15]);
    set("hatOpen", [4, 12]);
    set("perc", [13]);
  } else if (preset === "boombap") {
    set("kick", [0, 3, 10]);
    set("snare", [4, 12]);
    set("hatClosed", [0, 2, 4, 6, 8, 10, 12, 14]);
    set("perc", [7, 15]);
  }
  return g;
}

export const drumSampleBank: Partial<Record<DrumLaneId, AudioBuffer>> = {};
export const drumSampleNames: Partial<Record<DrumLaneId, string>> = {};
export const customDrumKits: Record<
  string,
  { buffers: Partial<Record<DrumLaneId, AudioBuffer>>; names: Partial<Record<DrumLaneId, string>> }
> = {};
let activeDrumKitName = "synth";

export function getActiveDrumKitName(): string {
  return activeDrumKitName;
}

export function getCustomDrumKitNames(): string[] {
  return Object.keys(customDrumKits);
}

/**
 * Registers an already-decoded kit (used by the sample library) and switches
 * the live drum bank to it. Kept separate from file import so the library can
 * load built-in kit assets without going through the hub.
 */
export function registerCustomDrumKit(
  kitName: string,
  buffers: Partial<Record<DrumLaneId, AudioBuffer>>,
  names: Partial<Record<DrumLaneId, string>>
): string {
  const safeName = kitName.trim() || `User Kit ${Object.keys(customDrumKits).length + 1}`;
  customDrumKits[safeName] = { buffers, names };
  clearDrumSampleBank();
  for (const lane of DRUM_LANES) {
    if (buffers[lane.id]) {
      drumSampleBank[lane.id] = buffers[lane.id];
      drumSampleNames[lane.id] = names[lane.id] || `${safeName}/${lane.id}.wav`;
    }
  }
  activeDrumKitName = safeName;
  return safeName;
}

/** Replaces a single drum lane with a library asset (custom kit mode). */
export function setDrumLaneSample(lane: DrumLaneId, buffer: AudioBuffer, name: string): void {
  drumSampleBank[lane] = buffer;
  drumSampleNames[lane] = name;
  activeDrumKitName = "custom";
}

export function clearDrumSampleBank() {
  for (const lane of DRUM_LANES) {
    delete drumSampleBank[lane.id];
    delete drumSampleNames[lane.id];
  }
  activeDrumKitName = "synth";
}

export async function loadDrumKitFromHub(
  ctx: BaseAudioContext,
  bridgeUrl: string,
  kitName: string
): Promise<number> {
  if (kitName === "synth") {
    clearDrumSampleBank();
    return 0;
  }
  if (customDrumKits[kitName]) {
    clearDrumSampleBank();
    const kit = customDrumKits[kitName];
    let loaded = 0;
    for (const lane of DRUM_LANES) {
      if (kit.buffers[lane.id]) {
        drumSampleBank[lane.id] = kit.buffers[lane.id];
        drumSampleNames[lane.id] = kit.names[lane.id] || `${kitName}/${lane.id}`;
        loaded++;
      }
    }
    activeDrumKitName = kitName;
    return loaded;
  }
  let loaded = 0;
  await Promise.all(
    DRUM_LANES.map(async (lane) => {
      try {
        const res = await fetch(`${bridgeUrl}/kits/${encodeURIComponent(kitName)}/${lane.id}.wav`);
        if (!res.ok) return;
        const arr = await res.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arr);
        drumSampleBank[lane.id] = decoded;
        drumSampleNames[lane.id] = `${kitName}/${lane.id}.wav`;
        loaded++;
      } catch {}
    })
  );
  if (loaded > 0) activeDrumKitName = kitName;
  return loaded;
}

export async function loadCustomDrumSample(
  ctx: BaseAudioContext,
  lane: DrumLaneId,
  file: File
): Promise<string> {
  const arr = await file.arrayBuffer();
  const decoded = await ctx.decodeAudioData(arr);
  drumSampleBank[lane] = decoded;
  drumSampleNames[lane] = file.name;
  activeDrumKitName = "custom";
  return file.name;
}

function guessDrumLaneFromFilename(name: string): DrumLaneId | null {
  const n = name.toLowerCase();
  if (/(808|sub|bass)/.test(n)) return "sub808";
  if (/(kick|bd|kck)/.test(n)) return "kick";
  if (/(snare|sd|snr|clap|clp)/.test(n)) return "snare";
  if (/(open.*hat|oh|hat.*open|ohat)/.test(n)) return "hatOpen";
  if (/(hat|hh|ch|hihat|closed)/.test(n)) return "hatClosed";
  if (/(perc|rim|tom|shaker|cowbell|conga|bongo|snap)/.test(n)) return "perc";
  return null;
}

/**
 * Import a whole folder or multi-selection of user audio files (WAV/MP3/OGG/FLAC)
 * as a named Custom Drum Kit, auto-mapping filenames to the 6 drum lanes.
 */
export async function importCustomDrumKitFiles(
  ctx: BaseAudioContext,
  files: FileList | File[],
  kitName?: string
): Promise<{ kitName: string; loaded: number; mapped: Partial<Record<DrumLaneId, string>> }> {
  const audioFiles = Array.from(files).filter((f) => /\.(wav|mp3|ogg|flac|m4a|aiff?)$/i.test(f.name));
  const resolvedName =
    kitName?.trim() ||
    (audioFiles[0] && (audioFiles[0] as any).webkitRelativePath
      ? String((audioFiles[0] as any).webkitRelativePath).split("/")[0]
      : `User Kit ${Object.keys(customDrumKits).length + 1}`);

  const buffers: Partial<Record<DrumLaneId, AudioBuffer>> = {};
  const names: Partial<Record<DrumLaneId, string>> = {};
  const unassigned: File[] = [];

  for (const file of audioFiles) {
    const lane = guessDrumLaneFromFilename(file.name);
    if (lane && !buffers[lane]) {
      try {
        buffers[lane] = await ctx.decodeAudioData(await file.arrayBuffer());
        names[lane] = file.name;
      } catch {}
    } else {
      unassigned.push(file);
    }
  }

  // Fill any remaining empty lanes from unassigned files in order
  for (const lane of DRUM_LANES) {
    if (!buffers[lane.id] && unassigned.length > 0) {
      const f = unassigned.shift()!;
      try {
        buffers[lane.id] = await ctx.decodeAudioData(await f.arrayBuffer());
        names[lane.id] = f.name;
      } catch {}
    }
  }

  const loaded = Object.keys(buffers).length;
  if (loaded > 0) {
    customDrumKits[resolvedName] = { buffers, names };
    clearDrumSampleBank();
    for (const lane of DRUM_LANES) {
      if (buffers[lane.id]) {
        drumSampleBank[lane.id] = buffers[lane.id];
        drumSampleNames[lane.id] = names[lane.id];
      }
    }
    activeDrumKitName = resolvedName;
  }
  return { kitName: resolvedName, loaded, mapped: names };
}

export function triggerDrumVoice(
  ctx: BaseAudioContext,
  dest: AudioNode,
  lane: DrumLaneId,
  t: number,
  velocity = 0.85
) {
  const v = Math.max(0.05, Math.min(1, velocity));

  // Play real loaded WAV one-shot sample if available
  const sampleBuf = drumSampleBank[lane];
  if (sampleBuf) {
    const src = ctx.createBufferSource();
    src.buffer = sampleBuf;
    const g = ctx.createGain();
    g.gain.setValueAtTime(v * 0.95, t);
    src.connect(g).connect(dest);
    src.onended = () => {
      try { src.disconnect(); g.disconnect(); } catch {}
    };
    src.start(t);
    return;
  }

  if (lane === "kick") {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(155, t);
    osc.frequency.exponentialRampToValueAtTime(44, t + 0.075);
    g.gain.setValueAtTime(0.9 * v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    osc.connect(g).connect(dest);
    osc.onended = () => {
      try { osc.disconnect(); g.disconnect(); } catch {}
    };
    osc.start(t);
    osc.stop(t + 0.26);
  } else if (lane === "sub808") {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(110, t);
    osc.frequency.exponentialRampToValueAtTime(43.65, t + 0.09); // F1 sub
    g.gain.setValueAtTime(0.85 * v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.62);
    osc.connect(g).connect(dest);
    osc.onended = () => {
      try { osc.disconnect(); g.disconnect(); } catch {}
    };
    osc.start(t);
    osc.stop(t + 0.65);
  } else if (lane === "snare") {
    const len = Math.floor(ctx.sampleRate * 0.19);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;

    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 950;

    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.55 * v, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.17);
    src.connect(hp).connect(ng).connect(dest);
    src.start(t);

    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.frequency.setValueAtTime(190, t);
    osc.frequency.exponentialRampToValueAtTime(92, t + 0.06);
    og.gain.setValueAtTime(0.38 * v, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    osc.connect(og).connect(dest);
    osc.start(t);
    osc.stop(t + 0.1);
    // Noise tail outlives the body oscillator, so free the whole chain when it ends.
    src.onended = () => {
      try {
        src.disconnect();
        hp.disconnect();
        ng.disconnect();
        osc.disconnect();
        og.disconnect();
      } catch {}
    };
  } else if (lane === "hatClosed" || lane === "hatOpen") {
    const dur = lane === "hatOpen" ? 0.24 : 0.045;
    const len = Math.floor(ctx.sampleRate * (dur + 0.02));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;

    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = lane === "hatOpen" ? 6500 : 7800;

    const g = ctx.createGain();
    g.gain.setValueAtTime((lane === "hatOpen" ? 0.24 : 0.2) * v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(hp).connect(g).connect(dest);
    src.onended = () => {
      try { src.disconnect(); hp.disconnect(); g.disconnect(); } catch {}
    };
    src.start(t);
  } else if (lane === "perc") {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(640, t);
    osc.frequency.exponentialRampToValueAtTime(240, t + 0.05);
    g.gain.setValueAtTime(0.32 * v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    osc.connect(g).connect(dest);
    osc.onended = () => {
      try { osc.disconnect(); g.disconnect(); } catch {}
    };
    osc.start(t);
    osc.stop(t + 0.09);
  }
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function triggerSynthVoice(
  ctx: BaseAudioContext,
  dest: AudioNode,
  midi: number,
  voice: SynthVoiceType,
  durationSec: number,
  t: number,
  velocity = 0.7,
  customPatch?: Partial<SynthPatch>,
  trackKey = "default",
  pitchMod?: SynthPitchMod
) {
  triggerProSynthVoice(ctx, dest, midi, voice, durationSec, t, velocity, customPatch, trackKey, pitchMod);
}
