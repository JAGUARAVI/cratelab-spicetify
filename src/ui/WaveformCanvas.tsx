import React, { useEffect, useRef, useState } from "react";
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
  const [zoom, setZoom] = useState(1);
  const [scrollOffset, setScrollOffset] = useState(0); // 0 to 1
  const [isDragOver, setIsDragOver] = useState(false);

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

    const drawFrame = () => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) return;

      const dpr = window.devicePixelRatio || 1;
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
      }

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);

      // Lucid translucent acrylic background
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = "rgba(10, 12, 18, 0.42)";
      ctx.fillRect(0, 0, width, height);

      if (!buffer) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
        ctx.font = "500 13px 'Inter', 'Segoe UI Variable', system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(
          "Drop an audio file here, capture from Spotify, or load the demo loop",
          width / 2,
          height / 2
        );
        ctx.restore();
        return;
      }

      const totalDur = buffer.duration;
      const visibleDur = totalDur / zoom;
      const viewStart = Math.max(0, Math.min(totalDur - visibleDur, scrollOffset * totalDur));
      const viewEnd = viewStart + visibleDur;

      const timeToX = (t: number) => ((t - viewStart) / visibleDur) * width;

      // Subtle beat grid
      if (bpm > 30) {
        const beatSec = 60 / bpm;
        const firstBeat = Math.floor(viewStart / beatSec);
        ctx.lineWidth = 1;
        for (let b = firstBeat; b * beatSec <= viewEnd; b++) {
          const x = timeToX(b * beatSec);
          ctx.strokeStyle = b % 4 === 0 ? "rgba(255,255,255,0.1)" : "rgba(255,255,255,0.035)";
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, height);
          ctx.stroke();
        }
      }

      // Draw slice regions
      for (const s of slices) {
        if (s.end < viewStart || s.start > viewEnd) continue;
        const x1 = Math.max(0, timeToX(s.start));
        const x2 = Math.min(width, timeToX(s.end));
        const isSelected = s.id === selectedSliceId;
        const isActive = activeSliceIds.has(s.id);

        ctx.fillStyle = isActive
          ? "rgba(255, 255, 255, 0.16)"
          : isSelected
          ? "rgba(255, 255, 255, 0.08)"
          : "rgba(255, 255, 255, 0.02)";
        ctx.fillRect(x1, 0, Math.max(1, x2 - x1), height);

        // Slice start marker line
        ctx.strokeStyle = isSelected ? "rgba(255,255,255,0.85)" : "rgba(255,255,255,0.24)";
        ctx.lineWidth = isSelected ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(x1, 0);
        ctx.lineTo(x1, height);
        ctx.stroke();

        // Subtle minimal top key tag
        const badgeText = s.keyBinding ? s.keyBinding.toUpperCase() : `${s.index + 1}`;
        ctx.fillStyle = isActive ? "#ffffff" : isSelected ? "rgba(255,255,255,0.85)" : "rgba(255,255,255,0.14)";
        ctx.beginPath();
        ctx.roundRect(x1 + 3, 4, 19, 16, 4);
        ctx.fill();
        ctx.fillStyle = isActive || isSelected ? "#0b0d12" : "rgba(255,255,255,0.78)";
        ctx.font = "600 10px 'Inter', monospace";
        ctx.textAlign = "center";
        ctx.fillText(badgeText, x1 + 12.5, 15.5);
      }

      // Center line
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      ctx.stroke();

      // Crisp studio monochrome waveform peaks
      const data = buffer.getChannelData(0);
      const startSample = Math.floor(viewStart * buffer.sampleRate);
      const endSample = Math.min(data.length, Math.floor(viewEnd * buffer.sampleRate));
      const samplesPerPx = Math.max(1, (endSample - startSample) / width);
      const midY = height / 2;
      const amp = (height - 26) * 0.45;

      ctx.beginPath();
      ctx.strokeStyle = "rgba(226, 232, 240, 0.84)";
      ctx.lineWidth = 1.15;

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
        ctx.moveTo(x + 0.5, midY - max * amp);
        ctx.lineTo(x + 0.5, midY - min * amp);
      }
      ctx.stroke();

      // Clean live playhead
      const playSec = audioEngine.getCurrentPlayheadSec();
      if (playSec !== null && playSec >= viewStart && playSec <= viewEnd) {
        const px = timeToX(playSec);
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, height);
        ctx.stroke();
      }

      ctx.restore();
    };

    // Animate at ~30 fps only while audio is actually playing. When idle, poll
    // infrequently instead of running a full-canvas redraw at 60 fps forever.
    const tick = (ts: number) => {
      if (disposed) return;
      const active = audioEngine.isPreviewing() || activeSliceIds.size > 0;
      if (active && ts - lastDraw < 32) {
        rafId = requestAnimationFrame(tick);
        return;
      }
      lastDraw = ts;
      drawFrame();
      if (active) {
        rafId = requestAnimationFrame(tick);
      } else {
        idleTimer = window.setTimeout(() => tick(performance.now()), 250);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      window.clearTimeout(idleTimer);
    };
  }, [buffer, slices, selectedSliceId, activeSliceIds, bpm, zoom, scrollOffset]);

  const xToTime = (clientX: number): number => {
    if (!buffer || !containerRef.current) return 0;
    const rect = containerRef.current.getBoundingClientRect();
    const relX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const visibleDur = buffer.duration / zoom;
    const viewStart = Math.max(0, Math.min(buffer.duration - visibleDur, scrollOffset * buffer.duration));
    return viewStart + relX * visibleDur;
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (!buffer) return;
    const t = xToTime(e.clientX);
    const hitTolerance = (buffer.duration / zoom) * 0.012;

    // Check if grabbing a slice edge
    for (const s of slices) {
      if (Math.abs(t - s.start) < hitTolerance) {
        dragRef.current = { sliceId: s.id, edge: "start" };
        onSelectSlice(s.id);
        return;
      }
      if (Math.abs(t - s.end) < hitTolerance) {
        dragRef.current = { sliceId: s.id, edge: "end" };
        onSelectSlice(s.id);
        return;
      }
    }

    // Otherwise select and trigger the clicked slice
    const clicked = slices.find((s) => t >= s.start && t <= s.end);
    if (clicked) {
      onSelectSlice(clicked.id);
      onTriggerSlice(clicked);
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragRef.current || !buffer) return;
    const t = Math.max(0, Math.min(buffer.duration, xToTime(e.clientX)));
    const slice = slices.find((s) => s.id === dragRef.current?.sliceId);
    if (!slice) return;
    if (dragRef.current.edge === "start") {
      onUpdateSliceBounds(slice.id, Math.min(t, slice.end - 0.03), slice.end);
    } else {
      onUpdateSliceBounds(slice.id, slice.start, Math.max(t, slice.start + 0.03));
    }
  };

  const handleMouseUp = () => {
    dragRef.current = null;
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
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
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
            </>
          )}
        </div>
      </div>
    </div>
  );
};
