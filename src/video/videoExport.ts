import { TimeSignature } from "../types";
import { beatsPerBar, normalizeTimeSignature } from "../arrangement/meter";
import { TempoMap } from "../arrangement/tempoMap";
import { encodeMultichannelWav, getChannelLayout } from "../audio/multichannelWav";
import {
  beatToVideoSeconds,
  clampFps,
  clampVideoOffset,
  framesToTimecode,
  isDropFrameRate,
} from "./videoSync";

/**
 * Audio-for-video delivery package.
 *
 * CrateLab does not re-encode video (that needs a full NLE/codec pipeline).
 * This produces the professional deliverables an editor imports next to the
 * picture: a Broadcast-WAVE mix with a BWF time reference, cue markers at every
 * arrangement marker and a frame/timecode sync sheet (CSV + JSON). The picture
 * itself is untouched.
 */

export interface VideoMarkerLike {
  beat: number;
  name: string;
  kind?: "marker" | "section";
}

export interface VideoSyncPlanOptions {
  bpm: number;
  bars: number;
  timeSignature?: TimeSignature;
  markers?: VideoMarkerLike[];
  fps?: number;
  offsetSec?: number;
  dropFrame?: boolean;
  videoDurationSec?: number;
  videoName?: string;
  /** Project variable-tempo map. Constant projects omit it. */
  tempoMap?: TempoMap | null;
}

export interface VideoSyncPoint {
  name: string;
  kind: "marker" | "section";
  beat: number;
  videoSec: number;
  frame: number;
  timecode: string;
}

export interface VideoSyncPlan {
  bpm: number;
  fps: number;
  dropFrame: boolean;
  offsetSec: number;
  bars: number;
  timeSignature: string;
  totalBeats: number;
  durationSec: number;
  startFrame: number;
  endFrame: number;
  startTimecode: string;
  endTimecode: string;
  markers: VideoSyncPoint[];
  warnings: string[];
}

export function buildVideoSyncPlan(options: VideoSyncPlanOptions): VideoSyncPlan {
  const sig = normalizeTimeSignature(options.timeSignature);
  const bpm = Math.max(20, Math.min(300, options.bpm || 120));
  const fps = clampFps(options.fps ?? 30);
  const dropFrame = options.dropFrame ?? isDropFrameRate(fps);
  const bars = Math.max(1, Math.round(options.bars || 1));
  const totalBeats = bars * beatsPerBar(sig);
  const offsetSec = clampVideoOffset(options.offsetSec ?? 0);
  const timing = {
    bpm,
    offsetSec,
    tempoMap: options.tempoMap ?? null,
    totalBeats,
  };
  const durationSec = beatToVideoSeconds(totalBeats, timing);
  const warnings: string[] = [];

  const markers: VideoSyncPoint[] = (options.markers || [])
    .filter((marker) => Number.isFinite(marker.beat) && marker.beat >= 0)
    .map((marker) => {
      const videoSec = beatToVideoSeconds(marker.beat, timing);
      const frame = Math.round(videoSec * fps);
      return {
        name: marker.name || "Marker",
        kind: marker.kind || "marker",
        beat: marker.beat,
        videoSec,
        frame,
        timecode: framesToTimecode(frame, fps, dropFrame),
      };
    })
    .sort((a, b) => a.frame - b.frame);

  if (offsetSec < 0) {
    warnings.push(
      `Video starts ${Math.abs(offsetSec).toFixed(3)}s before the song; markers before video 0:00 are clamped when cued.`
    );
  }
  if (options.videoDurationSec && options.videoDurationSec > 0 && durationSec > options.videoDurationSec) {
    warnings.push(
      `Song is ${(durationSec - options.videoDurationSec).toFixed(2)}s longer than the video; the last frames run past picture.`
    );
  }
  if (markers.some((marker) => marker.frame < 0)) {
    warnings.push("Some markers fall before the first video frame and are omitted from BWF cue points.");
  }

  return {
    bpm,
    fps,
    dropFrame,
    offsetSec,
    bars,
    timeSignature: `${sig.numerator}/${sig.denominator}`,
    totalBeats,
    durationSec,
    startFrame: Math.round(offsetSec * fps),
    endFrame: Math.round(durationSec * fps),
    startTimecode: framesToTimecode(Math.round(offsetSec * fps), fps, dropFrame),
    endTimecode: framesToTimecode(Math.round(durationSec * fps), fps, dropFrame),
    markers,
    warnings,
  };
}

function csvEscape(value: string): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** CMX-style marker sheet (header row + one row per marker). */
export function videoSyncCsv(plan: VideoSyncPlan): string {
  const rows = [
    ["Name", "Kind", "Beat", "Video Seconds", "Frame", "Timecode"],
    ...plan.markers.map((marker) => [
      marker.name,
      marker.kind,
      marker.beat.toFixed(4),
      marker.videoSec.toFixed(4),
      String(marker.frame),
      marker.timecode,
    ]),
  ];
  return `${rows.map((row) => row.map(csvEscape).join(",")).join("\n")}\n`;
}

export function videoSyncJson(plan: VideoSyncPlan): string {
  return JSON.stringify(plan, null, 2);
}

export interface VideoAudioWavOptions {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  plan: VideoSyncPlan;
  bitDepth?: 16 | 24 | 32;
  /** Samples-since-midnight origin for the BWF time reference. */
  timeReferenceSec?: number;
  description?: string;
}

/**
 * Encodes the stereo mix as Broadcast WAVE: 48 kHz-capable PCM, BWF `bext`
 * time reference matching the video offset, and cue points at every marker.
 */
export function buildVideoAudioWav(options: VideoAudioWavOptions): Uint8Array {
  const { plan } = options;
  const sampleRate = Math.max(8000, Math.round(options.sampleRate || 48000));
  const timeReferenceSec =
    options.timeReferenceSec !== undefined
      ? Math.max(0, options.timeReferenceSec)
      : Math.max(0, plan.offsetSec);
  // Cue points are sample offsets from the first audio sample, not from video
  // time zero. Shift by the BWF time reference (the video-time position of
  // that first sample), so a marker at song beat 0 lands at sample 0.
  const markers = plan.markers
    .filter((marker) => marker.frame >= 0)
    .map((marker) => ({
      name: marker.name,
      sample: Math.round((marker.videoSec - timeReferenceSec) * sampleRate),
    }))
    .filter((marker) => marker.sample >= 0);
  return encodeMultichannelWav({
    channels: [options.left, options.right],
    sampleRate,
    layout: getChannelLayout("stereo"),
    bitDepth: options.bitDepth ?? 24,
    metadata: {
      description: options.description || "CrateLab audio-for-video mix",
      originator: "CrateLab",
      originatorReference: `cratelab-video-${plan.bpm}bpm`,
      timeReferenceSamples: Math.round(timeReferenceSec * sampleRate),
      markers,
      comment: `Video sync ${plan.startTimecode} → ${plan.endTimecode} @ ${plan.fps} fps${
        plan.dropFrame ? " drop-frame" : ""
      }; offset ${plan.offsetSec.toFixed(3)}s.`,
    },
  });
}

export interface VideoExportPackageOptions extends VideoAudioWavOptions {
  fileNameBase?: string;
}

export interface VideoExportPackage {
  wav: Uint8Array;
  plan: VideoSyncPlan;
  csv: string;
  json: string;
  fileNameBase: string;
  warnings: string[];
}

/** Builds the complete audio-for-video deliverable in one call. */
export function buildVideoExportPackage(options: VideoExportPackageOptions): VideoExportPackage {
  const plan = options.plan;
  const wav = buildVideoAudioWav(options);
  const base =
    (options.fileNameBase || "cratelab_video")
      .replace(/[^a-z0-9]+/gi, "_")
      .replace(/^_+|_+$/g, "") || "cratelab_video";
  return {
    wav,
    plan,
    csv: videoSyncCsv(plan),
    json: videoSyncJson(plan),
    fileNameBase: base,
    warnings: [...plan.warnings],
  };
}
