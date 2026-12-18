export type InstrumentErrorCode =
  | "unknown-instrument"
  | "unknown-preset"
  | "unsupported-engine"
  | "content-not-loaded"
  | "content-not-found"
  | "content-decode-failed"
  | "content-budget-exceeded"
  | "invalid-zone"
  | "invalid-fm-algorithm"
  | "audio-context-unavailable";

export class InstrumentError extends Error {
  readonly code: InstrumentErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: InstrumentErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "InstrumentError";
    this.code = code;
    this.details = details;
  }
}

export function isInstrumentError(error: unknown): error is InstrumentError {
  return error instanceof InstrumentError;
}

export function formatInstrumentError(error: unknown): string {
  if (isInstrumentError(error)) {
    const where = error.details?.instrumentId ? ` (${String(error.details.instrumentId)})` : "";
    return `${error.message}${where} [${error.code}]`;
  }
  return error instanceof Error ? error.message : String(error);
}
