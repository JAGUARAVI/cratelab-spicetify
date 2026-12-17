/**
 * Feature flag for the neural Auto-Tune research path.
 *
 * The shipping Auto-Tune feature is the DSP engine in `src/autotune/live.ts`
 * and `src/autotune/psola.ts`. This path is opt-in and OFF by default:
 *
 *   1. compile/runtime override: `globalThis.__CRATELAB_NEURAL_AUTOTUNE__ = true`
 *   2. instrumented browser URL: `?cratelabNeuralAutotune=1`
 *   3. browser preference: `localStorage["cratelab.neural-autotune.enabled"] = "1"`
 *
 * No model, worker or runtime is imported until a caller has checked this
 * flag and explicitly loaded the neural modules. That keeps the production
 * bundle free of ONNX Runtime and model weights.
 */

export const NEURAL_AUTOTUNE_FLAG_KEY = "cratelab.neural-autotune.enabled";
export const NEURAL_AUTOTUNE_NONCOMMERCIAL_FLAG_KEY =
  "cratelab.neural-autotune.allow-noncommercial";

export interface NeuralFlagEnvironment {
  global?: Record<string, unknown>;
  search?: string;
  storage?: { getItem(key: string): string | null } | null;
}

function envFromHost(): NeuralFlagEnvironment {
  const host = globalThis as unknown as {
    __CRATELAB_NEURAL_AUTOTUNE__?: unknown;
    location?: { search?: string };
    localStorage?: { getItem(key: string): string | null };
  };
  return {
    global: host as unknown as Record<string, unknown>,
    search: host.location?.search,
    storage:
      host.localStorage && typeof host.localStorage.getItem === "function"
        ? host.localStorage
        : null,
  };
}

function truthy(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value !== "string") return false;
  const normalised = value.trim().toLowerCase();
  return normalised === "1" || normalised === "true" || normalised === "on" || normalised === "yes";
}

/**
 * Reads the opt-in flag. Default OFF for every environment, including tests and
 * the Spicetify build. Callers may pass an explicit environment for
 * deterministic tests.
 */
export function isNeuralAutotuneEnabled(env: NeuralFlagEnvironment = envFromHost()): boolean {
  if (truthy(env.global?.__CRATELAB_NEURAL_AUTOTUNE__)) return true;

  if (typeof env.search === "string" && env.search.length > 0) {
    try {
      const params = new URLSearchParams(env.search);
      const value = params.get("cratelabNeuralAutotune");
      if (value !== null && truthy(value)) return true;
    } catch {
      // Ignore malformed query strings; never enable because of them.
    }
  }

  try {
    if (env.storage && truthy(env.storage.getItem(NEURAL_AUTOTUNE_FLAG_KEY))) return true;
  } catch {
    // localStorage can throw in private/partitioned contexts.
  }
  return false;
}

/**
 * Enables/disables the research path in the current browser. The caller is
 * responsible for reloading any analysis surface that cached the old flag.
 */
export function setNeuralAutotuneEnabled(enabled: boolean): boolean {
  const host = globalThis as unknown as {
    __CRATELAB_NEURAL_AUTOTUNE__?: boolean;
    localStorage?: { setItem(key: string, value: string): void; removeItem(key: string): void };
  };
  if (enabled) host.__CRATELAB_NEURAL_AUTOTUNE__ = true;
  else {
    try {
      delete host.__CRATELAB_NEURAL_AUTOTUNE__;
    } catch {
      host.__CRATELAB_NEURAL_AUTOTUNE__ = false;
    }
  }
  try {
    if (host.localStorage) {
      if (enabled) host.localStorage.setItem(NEURAL_AUTOTUNE_FLAG_KEY, "1");
      else host.localStorage.removeItem(NEURAL_AUTOTUNE_FLAG_KEY);
    }
  } catch {
    // Preference storage is best-effort; the in-memory flag still changed.
  }
  return enabled;
}

/**
 * Non-commercial models (PC-NSF-HiFiGAN) require a second explicit opt-in even
 * when the research flag is on. The Apache-2.0 Chiaki vocoder does not.
 */
export function isNonCommercialNeuralModelAllowed(
  env: NeuralFlagEnvironment = envFromHost()
): boolean {
  if (truthy(env.global?.__CRATELAB_NEURAL_AUTOTUNE_ALLOW_NONCOMMERCIAL__)) return true;
  try {
    if (env.storage && truthy(env.storage.getItem(NEURAL_AUTOTUNE_NONCOMMERCIAL_FLAG_KEY))) {
      return true;
    }
  } catch {
    // Ignore storage failures.
  }
  if (typeof env.search === "string" && env.search.length > 0) {
    try {
      const params = new URLSearchParams(env.search);
      const value = params.get("cratelabNeuralNonCommercial");
      if (value !== null && truthy(value)) return true;
    } catch {
      // Ignore malformed query strings.
    }
  }
  return false;
}

/** Availability descriptor for UI/tools without importing a runtime. */
export interface NeuralAutotuneAvailability {
  enabled: boolean;
  nonCommercialModelsAllowed: boolean;
  reason: string;
}

export function neuralAutotuneAvailability(
  env: NeuralFlagEnvironment = envFromHost()
): NeuralAutotuneAvailability {
  const enabled = isNeuralAutotuneEnabled(env);
  const nonCommercialModelsAllowed = isNonCommercialNeuralModelAllowed(env);
  return {
    enabled,
    nonCommercialModelsAllowed,
    reason: enabled
      ? "Neural Auto-Tune research flag is ON (explicit opt-in)."
      : "Neural Auto-Tune research flag is OFF; the shipping DSP Auto-Tune path is active.",
  };
}
