/**
 * Structured agent errors. The hub/agent bridge serializes `code`, `feature`
 * and `hint` so MCP clients can distinguish "feature not merged in this build"
 * from a genuine failure without parsing prose.
 */

export class AgentFeatureUnavailableError extends Error {
  readonly code = "FEATURE_UNAVAILABLE";
  readonly feature: string;
  readonly hint?: string;
  readonly details?: Record<string, unknown>;

  constructor(feature: string, message: string, hint?: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "AgentFeatureUnavailableError";
    this.feature = feature;
    this.hint = hint;
    this.details = details;
  }
}

export class AgentValidationError extends Error {
  readonly code = "INVALID_ARGUMENT";
  readonly details?: Record<string, unknown>;

  constructor(message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "AgentValidationError";
    this.details = details;
  }
}

export function featureUnavailable(feature: string, hint?: string, details?: Record<string, unknown>): never {
  throw new AgentFeatureUnavailableError(
    feature,
    `${feature} is not available in this build. No project state was changed.`,
    hint,
    details
  );
}

export function invalidArg(message: string, details?: Record<string, unknown>): never {
  throw new AgentValidationError(message, details);
}
