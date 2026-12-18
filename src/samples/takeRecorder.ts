/**
 * Browser microphone/input capture into an editable take.
 *
 * This is intentionally thin: it owns the `getUserMedia` + `MediaRecorder`
 * lifecycle and decodes the result with Web Audio. Placement on the beat
 * timeline, asset registration and undo are owned by the studio shell so the
 * recorder never needs to know about tracks or sessions.
 *
 * Spotify's renderer supports `MediaRecorder`/`getUserMedia` on current
 * Chromium builds. When a browser blocks them the class fails closed with a
 * typed error and the UI reports "feature unavailable" instead of fabricating
 * a take.
 */

export class TakeRecordingUnavailableError extends Error {
  readonly code = "FEATURE_UNAVAILABLE";
  constructor(message: string) {
    super(message);
    this.name = "TakeRecordingUnavailableError";
  }
}

export interface RecordedTake {
  buffer: AudioBuffer;
  mimeType: string;
  /** Wall-clock recording length in seconds. */
  durationSec: number;
}

function mediaDevices(): MediaDevices | null {
  if (typeof navigator === "undefined") return null;
  return navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function"
    ? navigator.mediaDevices
    : null;
}

function recorderCtor(): typeof MediaRecorder | null {
  if (typeof MediaRecorder === "undefined") return null;
  return MediaRecorder;
}

/** True when the browser exposes the full capture path this recorder needs. */
export function takeRecordingSupported(): boolean {
  return Boolean(
    mediaDevices() &&
      recorderCtor() &&
      typeof AudioContext !== "undefined" &&
      typeof AudioContext.prototype.decodeAudioData === "function"
  );
}

function preferredMimeType(Ctor: typeof MediaRecorder): string | undefined {
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/mp4",
  ];
  for (const type of candidates) {
    try {
      if (Ctor.isTypeSupported(type)) return type;
    } catch {
      // isTypeSupported can throw on some embedded browsers.
    }
  }
  return undefined;
}

export class TakeRecorder {
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private mimeType = "audio/webm";
  private startedAt = 0;

  get recording(): boolean {
    return this.recorder !== null && this.recorder.state === "recording";
  }

  /** Requests input and starts buffering. Throws a typed error on failure. */
  async start(): Promise<void> {
    if (this.recording) return;
    if (!takeRecordingSupported()) {
      throw new TakeRecordingUnavailableError(
        "Microphone recording is unavailable: this browser does not expose getUserMedia + MediaRecorder."
      );
    }
    const devices = mediaDevices()!;
    const Ctor = recorderCtor()!;
    let stream: MediaStream;
    try {
      stream = await devices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    } catch (error) {
      throw new TakeRecordingUnavailableError(
        `Microphone input was blocked or no input device is available (${String(
          (error as Error)?.message || error
        )}).`
      );
    }
    const mimeType = preferredMimeType(Ctor);
    const recorder = mimeType
      ? new Ctor(stream, { mimeType })
      : new Ctor(stream);
    this.stream = stream;
    this.recorder = recorder;
    this.mimeType = recorder.mimeType || mimeType || "audio/webm";
    this.chunks = [];
    this.startedAt = Date.now();
    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) this.chunks.push(event.data);
    };
    recorder.start(100);
  }

  /**
   * Stops input, decodes the captured audio and returns it. `ctx` should be the
   * studio AudioContext so the take's sample rate matches the project; when
   * omitted a temporary context is created and closed.
   */
  async stop(ctx?: BaseAudioContext): Promise<RecordedTake> {
    const recorder = this.recorder;
    if (!recorder) {
      throw new TakeRecordingUnavailableError("No take recording is in progress.");
    }
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });
    try {
      if (recorder.state !== "inactive") recorder.stop();
    } catch {
      // Already stopped by the browser.
    }
    await stopped;
    const mimeType = this.mimeType;
    const chunks = this.chunks.slice();
    const durationMs = Date.now() - this.startedAt;
    this.cleanupRecorder();
    if (chunks.length === 0) {
      throw new Error("Recording produced no audio (the input may be muted).");
    }
    const blob = new Blob(chunks, { type: mimeType });
    const bytes = await blob.arrayBuffer();
    const temporary = ctx ? null : new AudioContext();
    try {
      const buffer = await (ctx || temporary!).decodeAudioData(bytes.slice(0));
      if (buffer.duration <= 0.01) {
        throw new Error("Recording was too short to place as a take.");
      }
      return { buffer, mimeType, durationSec: buffer.duration };
    } finally {
      if (temporary) {
        try {
          await temporary.close();
        } catch {}
      }
    }
    // durationMs is intentionally not used for placement; the decoded buffer is
    // authoritative so codec priming/padding cannot shift the take.
  }

  /** Aborts without decoding (e.g. the user cancels recording). */
  cancel(): void {
    try {
      if (this.recorder && this.recorder.state !== "inactive") this.recorder.stop();
    } catch {}
    this.chunks = [];
    this.cleanupRecorder();
  }

  private cleanupRecorder(): void {
    if (this.stream) {
      try {
        this.stream.getTracks().forEach((track) => track.stop());
      } catch {}
    }
    this.stream = null;
    this.recorder = null;
  }
}
