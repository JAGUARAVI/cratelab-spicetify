import React, { useEffect, useRef } from "react";
import { playheadStore, usePlayheadValue } from "./playheadStore";

function beatPct(beat: number, totalBeats: number): number {
  return totalBeats > 0 ? Math.max(0, Math.min(100, (beat / totalBeats) * 100)) : 0;
}

/**
 * Playhead cursor line. In uncontrolled mode (no `beat` prop) it subscribes to
 * the external playhead store and mutates its own `style.left` directly, so a
 * 30 fps transport tick costs one style write instead of a React re-render of
 * the arrangement / lanes.
 */
export const PlayheadCursor: React.FC<{
  totalBeats: number;
  className: string;
  beat?: number;
  title?: string;
}> = React.memo(({ totalBeats, className, beat, title }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const uncontrolled = beat === undefined;
  const initialPct = beatPct(
    uncontrolled ? playheadStore.getSnapshot().beat : (beat as number),
    totalBeats
  );

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!uncontrolled) {
      el.style.left = `${beatPct(beat as number, totalBeats)}%`;
      return;
    }
    const apply = () => {
      const node = ref.current;
      if (node) node.style.left = `${beatPct(playheadStore.getSnapshot().beat, totalBeats)}%`;
    };
    apply();
    return playheadStore.subscribe(apply);
  }, [uncontrolled, beat, totalBeats]);

  return (
    <div
      ref={ref}
      className={className}
      style={{ left: `${initialPct}%` }}
      title={title}
    />
  );
});

/**
 * Bar : Beat transport readout. Only this tiny span re-renders on playhead
 * ticks when uncontrolled.
 */
export const TransportPosition: React.FC<{
  perBar: number;
  beat?: number;
  className?: string;
  title?: string;
}> = React.memo(({ perBar, beat, className, title }) => {
  const live = usePlayheadValue(beat, beat === undefined ? undefined : 0);
  const current = live.beat;
  const bar = Math.floor(current / perBar) + 1;
  const beatInBar = Math.floor(current % perBar) + 1;
  return (
    <span className={className} title={title}>{`${bar}:${beatInBar}`}</span>
  );
});

/**
 * Live numeric readout derived from the playhead (e.g. automation "now"
 * values). Re-renders only this leaf; `format` results are cached by value so
 * the DOM text only changes when the displayed string changes.
 */
export const PlayheadValue: React.FC<{
  beat?: number;
  format: (beat: number) => string;
  className?: string;
  title?: string;
}> = React.memo(({ beat, format, className, title }) => {
  const live = usePlayheadValue(beat, beat === undefined ? undefined : 0);
  return (
    <span className={className} title={title}>
      {format(live.beat)}
    </span>
  );
});
