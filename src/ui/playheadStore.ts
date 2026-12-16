import { useSyncExternalStore } from "react";

/**
 * Tiny external store for the DAW transport playhead.
 *
 * The transport emits beats at ~30 fps. Keeping that value in AppShell state
 * re-rendered the whole studio shell (and every panel inside it) 30 times a
 * second, which was the largest source of UI lag during live playback.
 *
 * Instead AppShell writes to this store and only the tiny playhead leaves
 * (cursors, bar:beat readouts, the active step cell) subscribe. The public
 * component APIs are unchanged: every component still accepts an explicit
 * `currentBeat` / `currentStep16` prop (tests and controlled usage), and falls
 * back to this store when the prop is omitted.
 */
export interface PlayheadSnapshot {
  beat: number;
  step16: number;
}

const INITIAL: PlayheadSnapshot = { beat: 0, step16: 0 };

let snapshot: PlayheadSnapshot = INITIAL;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export const playheadStore = {
  getSnapshot: (): PlayheadSnapshot => snapshot,
  /** SSR reads the current value so render smoke tests stay deterministic. */
  getServerSnapshot: (): PlayheadSnapshot => snapshot,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  set(beat: number, step16: number): void {
    if (snapshot.beat === beat && snapshot.step16 === step16) return;
    snapshot = { beat, step16 };
    emit();
  },
  reset(): void {
    if (snapshot.beat === 0 && snapshot.step16 === 0) return;
    snapshot = INITIAL;
    emit();
  },
};

/** Subscribe to the live playhead (only use inside lightweight leaf components). */
export function usePlayhead(): PlayheadSnapshot {
  return useSyncExternalStore(
    playheadStore.subscribe,
    playheadStore.getSnapshot,
    playheadStore.getServerSnapshot
  );
}

/**
 * Controlled/uncontrolled helper: returns the explicit props when supplied,
 * otherwise subscribes to the shared playhead store.
 */
export function usePlayheadValue(
  beatProp?: number,
  step16Prop?: number
): PlayheadSnapshot {
  const live = usePlayhead();
  if (beatProp !== undefined && step16Prop !== undefined) {
    return { beat: beatProp, step16: step16Prop };
  }
  return live;
}

/** Current beat outside React (event handlers, drag math). */
export function readPlayheadBeat(beatProp?: number): number {
  return beatProp ?? playheadStore.getSnapshot().beat;
}
