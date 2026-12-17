import React, { useEffect, useRef, useState } from "react";
import { EditableNumber } from "./EditableNumber";
import { announce } from "./a11y";
import { audioEngine } from "../audio/AudioEngine";
import { Slice } from "../types";

interface WaveformCanvasProps {
  buffer: AudioBuffer | null;
  slices: Slice[];
  selectedSliceId: string | null;
  activeSliceIds: Set<string>;
  bpm: number;
  onSelectSlice: (id: string) => void;
  onTriggerSlice: (slice: Slice) => void;
  onUpdateSliceBounds: (id: string, start: number, end: number) => void;
  onInsertSliceAt: (timeSec: number) => void;
  onFileDrop: (file: File) => void;
}

export const WaveformCanvas: React.FC<WaveformCanvasProps> = ({
  buffer,
  slices,
  selectedSliceId,
  activeSliceIds,
  bpm,
  onSelectSlice,
  onTriggerSlice,
  onUpdateSliceBounds,
  onInsertSliceAt,
  onFileDrop,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  // Offscreen cache for the expensive static layer (grid + slice regions +
  // full waveform peak scan). Only the playhead / active highlight is redrawn
  // per frame, so a playing track no longer re-scans the sample buffer 30x/s.
  const staticCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const staticDepsRef = useRef<{
    buffer: AudioBuffer | null;
    slices: Slice[];
    selectedSliceId: string | null;
    bpm: number;
    zoom: number;
    scrollOffset: number;
    width: number;
    height: number;
    dpr: number;
  } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [scrollOffset, setScrollOffset] = useState(0); // 0 to 1
  const [isDragOver, setIsDragOver] = useState(false);
  const [hoverSliceId, setHoverSliceId] = useState<string | null>(null);

  const dragRef = useRef<{
    sliceId: string;
    edge: "start" | "end";
  } | null>(null);

  // Draw waveform + slices + animated playhead
  useEffect(() => {
    let rafId = 0;
    let idleTimer = 0;
    let lastDraw = 0;
    let disposed = false;

    const drawStaticLayer = (
      sctx: CanvasRenderingContext2D,
      width: number,
      height: number,
      viewStart: number,
      viewEnd: number,
      visibleDur: number
    ) => {
      const timeToX = (t: number) => ((t - viewStart) / visibleDur) * width;

      sctx.clearRect(0, 0, width, height);
      sctx.fillStyle = "rgba(10, 12, 18, 0.42)";
      sctx.fillRect(0, 0, width, height);

      if (!buffer) {
        sctx.fillStyle = "rgba(255, 255, 255, 0.45)";
        sctx.font = "500 13px 'Inter', 'Segoe UI Variable', system-ui, sans-serif";
        sctx.textAlign = "center";
        sctx.fillText(
          "Drop an audio file here, capture from Spotify, or load the demo loop",
          width / 2,
          height / 2
        );
        return;
      }

      // Subtle beat grid
      if (bpm > 30) {
        const beatSec = 60 / bpm;
        const firstBeat = Math.floor(viewStart / beatSec);
        sctx.lineWidth = 1;
        for (let b = firstBeat; b * beatSec <= viewEnd; b++) {
          const x = timeToX(b * beatSec);
          sctx.strokeStyle = b % 4 === 0 ? "rgba(255,255,255,0.1)" : "rgba(255,255,255,0.035)";
          sctx.beginPath();
          sctx.moveTo(x, 0);
          sctx.lineTo(x, height);
          sctx.stroke();
        }
      }

      // Draw slice regions (base state; active highlight is a cheap overlay)
      for (const s of slices) {
        if (s.end < viewStart || s.start > viewEnd) continue;
        const x1 = Math.max(0, timeToX(s.start));
        const x2 = Math.min(width, timeToX(s.end));
        const isSelected = s.id === selectedSliceId;

        sctx.fillStyle = isSelected ? "rgba(255, 255, 255, 0.08)" : "rgba(255, 255, 255, 0.02)";
        sctx.fillRect(x1, 0, Math.max(1, x2 - x1), height);

        // Slice start marker line
        sctx.strokeStyle = isSelected ? "rgba(255,255,255,0.85)" : "rgba(255,255,255,0.24)";
        sctx.lineWidth = isSelected ? 1.5 : 1;
        sctx.beginPath();
        sctx.moveTo(x1, 0);
        sctx.lineTo(x1, height);
        sctx.stroke();

        // With many slices, badges overlap into noise. Only show the key/badge
        // for the selected, active, or hovered slice unless the lane is sparse.
        const showBadge = slices.length <= 14 || isSelected || s.id === hoverSliceId;
        if (showBadge) {
          const badgeText = s.keyBinding ? s.keyBinding.toUpperCase() : `${s.ordinal ?? s.index + 1}`;
          sctx.fillStyle = isSelected ? "rgba(255,255,255,0.85)" : "rgba(255,255,255,0.14)";
          sctx.beginPath();
          sctx.roundRect(x1 + 3, 4, 19, 16, 4);
          sctx.fill();
          sctx.fillStyle = isSelected ? "#0b0d12" : "rgba(255,255,255,0.78)";
          sctx.font = "600 10px 'Inter', monospace";
          sctx.textAlign = "center";
          sctx.fillText(badgeText, x1 + 12.5, 15.5);
        } else {
          sctx.fillStyle = "rgba(255,255,255,0.28)";
          sctx.fillRect(x1 + 1, 6, 1, 10);
        }

        // Visible drag grips for the selected slice's start/end.
        if (isSelected) {
          sctx.fillStyle = "#ffffff";
          sctx.fillRect(x1 - 1.5, height / 2 - 9, 3, 18);
          sctx.fillRect(x2 - 1.5, height / 2 - 9, 3, 18);
        }
      }

      // Center line
      sctx.strokeStyle = "rgba(255,255,255,0.06)";
      sctx.lineWidth = 1;
      sctx.beginPath();
      sctx.moveTo(0, height / 2);
      sctx.lineTo(width, height / 2);
      sctx.stroke();

      // Crisp studio monochrome waveform peaks
      const data = buffer.getChannelData(0);
      const startSample = Math.floor(viewStart * buffer.sampleRate);
      const endSample = Math.min(data.length, Math.floor(viewEnd * buffer.sampleRate));
      const samplesPerPx = Math.max(1, (endSample - startSample) / width);
      const midY = height / 2;
      const amp = (height - 26) * 0.45;

      sctx.beginPath();
      sctx.strokeStyle = "rgba(226, 232, 240, 0.84)";
      sctx.lineWidth = 1.15;

      for (let x = 0; x < width; x++) {
        const s0 = Math.floor(startSample + x * samplesPerPx);
        const s1 = Math.min(data.length, Math.floor(s0 + samplesPerPx));
        let min = 1;
        let max = -1;
        const step = Math.max(1, Math.floor((s1 - s0) / 12));
        for (let i = s0; i < s1; i += step) {
          const v = data[i];
          if (v < min) min = v;
          if (v > max) max = v;
        }
        if (min > max) {
          min = 0;
          max = 0;
        }
        sctx.moveTo(x + 0.5, midY - max * amp);
        sctx.lineTo(x + 0.5, midY - min * amp);
      }
      sctx.stroke();
    };

    const drawFrame = () => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) return;

      // Cap DPR at 2: 3x canvases quadruple fill cost for no visible gain here.
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (width < 2 || height < 2) return;
      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
        staticDepsRef.current = null;
      }

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const totalDur = buffer ? buffer.duration : 0;
      const visibleDur = totalDur > 0 ? totalDur / zoom : 1;
      const viewStart = totalDur > 0 ? Math.max(0, Math.min(totalDur - visibleDur, scrollOffset * totalDur)) : 0;
      const viewEnd = viewStart + visibleDur;

      const prev = staticDepsRef.current;
      const needsStatic =
        !prev ||
        prev.buffer !== buffer ||
        prev.slices !== slices ||
        prev.selectedSliceId !== selectedSliceId ||
        prev.bpm !== bpm ||
        prev.zoom !== zoom ||
        prev.scrollOffset !== scrollOffset ||
        prev.width !== width ||
        prev.height !== height ||
        prev.dpr !== dpr;

      if (needsStatic) {
        let off = staticCanvasRef.current;
        if (!off) {
          off = document.createElement("canvas");
          staticCanvasRef.current = off;
        }
        off.width = Math.floor(width * dpr);
        off.height = Math.floor(height * dpr);
        const sctx = off.getContext("2d");
        if (!sctx) return;
        sctx.save();
        sctx.scale(dpr, dpr);
        drawStaticLayer(sctx, width, height, viewStart, viewEnd, visibleDur);
        sctx.restore();
        staticDepsRef.current = { buffer, slices, selectedSliceId, bpm, zoom, scrollOffset, width, height, dpr };
      }

      const off = staticCanvasRef.current;
      if (!off) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.drawImage(off, 0, 0, width, height);
      ctx.restore();

      if (!buffer) return;

      const timeToX = (t: number) => ((t - viewStart) / visibleDur) * width;

      // Cheap active-slice highlight overlay (no buffer scan)
      if (activeSliceIds.size > 0) {
        ctx.save();
        ctx.scale(dpr, dpr);
        for (const s of slices) {
          if (!activeSliceIds.has(s.id)) continue;
          if (s.end < viewStart || s.start > viewEnd) continue;
          const x1 = Math.max(0, timeToX(s.start));
          const x2 = Math.min(width, timeToX(s.end));
          ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
          ctx.fillRect(x1, 0, Math.max(1, x2 - x1), height);
          const badgeText = s.keyBinding ? s.keyBinding.toUpperCase() : `${s.index + 1}`;
          ctx.fillStyle = "#ffffff";
          ctx.beginPath();
          ctx.roundRect(x1 + 3, 4, 19, 16, 4);
          ctx.fill();
          ctx.fillStyle = "#0b0d12";
          ctx.font = "600 10px 'Inter', monospace";
          ctx.textAlign = "center";
          ctx.fillText(badgeText, x1 + 12.5, 15.5);
        }
        ctx.restore();
      }

      // Clean live playhead
      const playSec = audioEngine.getCurrentPlayheadSec();
      if (playSec !== null && playSec >= viewStart && playSec <= viewEnd) {
        ctx.save();
        ctx.scale(dpr, dpr);
        const px = timeToX(playSec);
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, height);
        ctx.stroke();
        ctx.restore();
      }
    };

    // Animate at ~30 fps only while audio is actually playing. When idle, poll
    // infrequently instead of running a full redraw at 60 fps forever. The
    // static layer is cached, so a "full redraw" is now a single drawImage.
    let idlePlaySec: number | null = null;
    let drewOnce = false;
    let wasActive = false;
    const tick = (ts: number) => {
      if (disposed) return;
      // Hidden tabs/windows: don't burn CPU; poll slowly for the next
      // visibility change (rAF is already suspended by the browser).
      if (document.hidden) {
        idleTimer = window.setTimeout(() => tick(performance.now()), 1000);
        return;
      }
      const active = audioEngine.isPreviewing() || activeSliceIds.size > 0;
      if (active && ts - lastDraw < 32) {
        rafId = requestAnimationFrame(tick);
        return;
      }
      // Idle: only repaint when the audio playhead actually moved (or right
      // after the last animated frame, to clear the final playhead position).
      if (active) {
        wasActive = true;
      } else if (drewOnce && !wasActive) {
        const playSec = audioEngine.getCurrentPlayheadSec();
        if (playSec === idlePlaySec) {
          idleTimer = window.setTimeout(() => tick(performance.now()), 250);
          return;
        }
        idlePlaySec = playSec;
      } else if (!active) {
        wasActive = false;
        idlePlaySec = audioEngine.getCurrentPlayheadSec();
      }
      lastDraw = ts;
      drewOnce = true;
      drawFrame();
      if (active) {
        rafId = requestAnimationFrame(tick);
      } else {
        idleTimer = window.setTimeout(() => tick(performance.now()), 250);
      }
    };

    rafId = requestAnimationFrame(tick);
    const onVisibility = () => {
      if (!document.hidden && !disposed) {
        window.clearTimeout(idleTimer);
        cancelAnimationFrame(rafId);
        lastDraw = 0;
        rafId = requestAnimationFrame(tick);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      window.clearTimeout(idleTimer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [buffer, slices, selectedSliceId, activeSliceIds, hoverSliceId, bpm, zoom, scrollOffset]);

  const xToTime = (clientX: number): number => {
    if (!buffer || !containerRef.current) return 0;
    const rect = containerRef.current.getBoundingClientRect();
    const relX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const visibleDur = buffer.duration / zoom;
    const viewStart = Math.max(0, Math.min(buffer.duration - visibleDur, scrollOffset * buffer.duration));
    return viewStart + relX * visibleDur;
  };

  const nearestEdge = (t: number): { slice: Slice; edge: "start" | "end" } | null => {
    if (!buffer || !containerRef.current) return null;
    const rect = containerRef.current.getBoundingClientRect();
    const pxPerSec = rect.width / (buffer.duration / zoom);
    const tolSec = 7 / Math.max(0.0001, pxPerSec);
    let best: { slice: Slice; edge: "start" | "end"; dist: number } | null = null;
    for (const s of slices) {
      const ds = Math.abs(t - s.start);
      if (ds <= tolSec && (!best || ds < best.dist)) best = { slice: s, edge: "start", dist: ds };
      const de = Math.abs(t - s.end);
      if (de <= tolSec && (!best || de < best.dist)) best = { slice: s, edge: "end", dist: de };
    }
    return best ? { slice: best.slice, edge: best.edge } : null;
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (!buffer) return;
    const t = xToTime(e.clientX);
    const near = nearestEdge(t);
    if (near) {
      dragRef.current = { sliceId: near.slice.id, edge: near.edge };
      onSelectSlice(near.slice.id);
      return;
    }

    // Otherwise select and trigger the clicked slice
    const clicked = slices.find((s) => t >= s.start && t <= s.end);
    if (clicked) {
      onSelectSlice(clicked.id);
      onTriggerSlice(clicked);
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!buffer) return;
    if (dragRef.current) {
      const t = Math.max(0, Math.min(buffer.duration, xToTime(e.clientX)));
      const slice = slices.find((s) => s.id === dragRef.current?.sliceId);
      if (!slice) return;
      if (dragRef.current.edge === "start") {
        onUpdateSliceBounds(slice.id, Math.min(t, slice.end - 0.03), slice.end);
      } else {
        onUpdateSliceBounds(slice.id, slice.start, Math.max(t, slice.start + 0.03));
      }
      return;
    }
    const t = xToTime(e.clientX);
    const near = nearestEdge(t);
    const hovered = near?.slice.id ?? slices.find((s) => t >= s.start && t <= s.end)?.id ?? null;
    setHoverSliceId((prev) => (prev === hovered ? prev : hovered));
    if (containerRef.current) {
      containerRef.current.style.cursor = near ? "ew-resize" : "default";
    }
  };

  const handleMouseUp = () => {
    dragRef.current = null;
  };

  const handleMouseLeave = () => {
    dragRef.current = null;
    setHoverSliceId(null);
    if (containerRef.current) containerRef.current.style.cursor = "default";
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    if (!buffer) return;
    onInsertSliceAt(xToTime(e.clientX));
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (!buffer) return;
    e.preventDefault();
    if (e.shiftKey) {
      setScrollOffset((prev) => Math.max(0, Math.min(1 - 1 / zoom, prev + e.deltaY * 0.0005)));
    } else {
      setZoom((prev) => Math.max(1, Math.min(16, prev * (e.deltaY < 0 ? 1.18 : 0.85))));
    }
  };

  const selectedIndex = Math.max(
    0,
    slices.findIndex((s) => s.id === selectedSliceId)
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (slices.length === 0) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const delta = e.key === "ArrowRight" ? 1 : -1;
      const next = (selectedIndex + delta + slices.length) % slices.length;
      onSelectSlice(slices[next].id);
      announce(`Chop ${next + 1} of ${slices.length}: ${slices[next].name}`);
      return;
    }
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const next = e.key === "Home" ? 0 : slices.length - 1;
      onSelectSlice(slices[next].id);
      announce(`Chop ${next + 1} of ${slices.length}: ${slices[next].name}`);
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const slice = slices[selectedIndex];
      if (slice) onTriggerSlice(slice);
    }
  };

  return (
    <div
      className={`cl-waveform-wrap ${isDragOver ? "cl-drag-over" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        const file = e.dataTransfer.files?.[0];
        if (file) onFileDrop(file);
      }}
    >
      <div
        ref={containerRef}
        className="cl-waveform-canvas-box"
        role="group"
        tabIndex={0}
        aria-label={
          slices.length > 0
            ? `Waveform with ${slices.length} chops. Use left and right arrows to select a chop, Enter to play it.`
            : "Waveform. Load or capture audio to begin chopping."
        }
        onKeyDown={handleKeyDown}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseLeave}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
        title="Click slice to play • Drag borders to trim • Double-click to add chop • Scroll to zoom"
      >
        <canvas ref={canvasRef} className="cl-waveform-canvas" />
      </div>

      <div className="cl-waveform-footer">
        <span className="cl-hint">
          Double-click waveform to chop • Drag markers to trim • Scroll to zoom ({zoom.toFixed(1)}x)
        </span>
        <div className="cl-zoom-controls">
          <label>Zoom</label>
          <input
            type="range"
            min={1}
            max={16}
            step={0.2}
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
          />
          <EditableNumber
            value={zoom}
            min={1}
            max={16}
            step={0.2}
            format={(v) => `${v.toFixed(1)}x`}
            scale={1}
            suffix="x"
            ariaLabel="Waveform zoom"
            onChange={setZoom}
          />
          {zoom > 1.05 && (
            <>
              <label>Pan</label>
              <input
                type="range"
                min={0}
                max={Math.max(0, 1 - 1 / zoom)}
                step={0.005}
                value={scrollOffset}
                onChange={(e) => setScrollOffset(Number(e.target.value))}
              />
              <EditableNumber
                value={scrollOffset}
                min={0}
                max={Math.max(0, 1 - 1 / zoom)}
                step={0.005}
                scale={100}
                suffix="%"
                ariaLabel="Waveform pan percentage"
                onChange={setScrollOffset}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
};
