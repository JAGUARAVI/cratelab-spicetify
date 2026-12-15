/**
 * Overlay lock: while a modal surface (command palette, shortcut sheet, tour,
 * help drawer with a confirmation) is open, the global performance keyboard
 * handler must not trigger slice pads. This is a tiny counter rather than React
 * context so the capture-phase handler can check it synchronously in O(1).
 */

import { useEffect } from "react";

let openCount = 0;

export function openOverlay(): void {
  openCount += 1;
}

export function closeOverlay(): void {
  openCount = Math.max(0, openCount - 1);
}

export function isOverlayOpen(): boolean {
  return openCount > 0;
}

/** Declaratively hold the overlay lock for as long as `active` is true. */
export function useOverlayLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    openOverlay();
    return () => closeOverlay();
  }, [active]);
}
