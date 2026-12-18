/** Typed reports emitted by creative FX processors to the UI/agent layer. */

export interface PitchReport {
  type: "pitch";
  detectedHz: number;
  targetHz: number;
  /** Cents between the detected and target scale note (target - detected). */
  correctionCents: number;
  /** Cents actually applied after strength/tolerance/smoothing. */
  appliedCents: number;
  note: string;
  confidence: number;
  /** Wall-clock timestamp of the report (ms). */
  at: number;
}
