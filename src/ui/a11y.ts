/**
 * Screen-reader announcements for state changes that are only visual today
 * (save, bounce, capture, session load, errors). A single hidden live region is
 * reused so repeated messages are announced once each.
 */

let politeRegion: HTMLElement | null = null;
let assertiveRegion: HTMLElement | null = null;

const REGION_STYLE =
  "position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0;";

function ensureRegion(kind: "polite" | "assertive"): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const existing = document.getElementById(`cl-live-${kind}`);
  if (existing) return existing;
  const el = document.createElement("div");
  el.id = `cl-live-${kind}`;
  el.setAttribute("role", kind === "assertive" ? "alert" : "status");
  el.setAttribute("aria-live", kind);
  el.setAttribute("aria-atomic", "true");
  el.setAttribute("data-cratelab-live", "true");
  el.style.cssText = REGION_STYLE;
  document.body.appendChild(el);
  return el;
}

/** Announce a message to assistive tech. Returns the region element. */
export function announce(message: string, assertive = false): void {
  if (!message) return;
  if (assertive) {
    assertiveRegion = assertiveRegion || ensureRegion("assertive");
    politeRegion = politeRegion || ensureRegion("polite");
    if (assertiveRegion) assertiveRegion.textContent = nextText(assertiveRegion, message);
    // Clear the polite region so it does not repeat stale content on focus.
    if (politeRegion) politeRegion.textContent = "";
    return;
  }
  politeRegion = politeRegion || ensureRegion("polite");
  if (politeRegion) politeRegion.textContent = nextText(politeRegion, message);
}

/**
 * Repeating the exact same string does not fire a change event, so identical
 * consecutive messages would be silent. Alternate with a zero-width space.
 */
function nextText(region: HTMLElement, message: string): string {
  return region.textContent === message ? `${message}\u200b` : message;
}

const ERROR_PATTERN =
  /\b(fail(ed|ure)?|error|offline|empty|not running|could not|couldn't|unavailable|denied|invalid)\b/i;

export function looksLikeError(message: string): boolean {
  return ERROR_PATTERN.test(message);
}
