import React, { useEffect, useRef, useState } from "react";
import { midiName } from "../arrangement/scales";
import type { AutotuneParams } from "../autotune/types";
import {
  AUTOTUNE_DETECTION_WINDOW,
  AutotunePitchTracker,
  PitchFrameSource,
  TunerFrame,
  TunerHistory,
  resolveSampleRate,
  tunerStatusLabel,
} from "../autotune/tuner";

const GAUGE_HEIGHT = 146;
const GRAPH_HEIGHT = 132;
const GRAPH_WINDOW_MS = 8000;
const DEFAULT_THROTTLE_MS = 50;

const COLORS = {
  bg: "#080a0f",
  grid: "rgba(255, 255, 255, 0.08)",
  gridStrong: "rgba(255, 255, 255, 0.18)",
  text: "rgba(255, 255, 255, 0.88)",
  dim: "rgba(255, 255, 255, 0.42)",
  accent: "#38bdf8",
  good: "#22c55e",
  warn: "#f59e0b",
  target: "#a3e635",
};

export interface AutotuneTunerProps {
  /** Real AnalyserNode (or a test source with the same time-domain API). */
  analyser?: PitchFrameSource | null;
  /** Optional microphone/input stream. Ignored when `analyser` is supplied. */
  stream?: MediaStream | null;
  sampleRate?: number;
  params: AutotuneParams;
  /** Pause the analysis loop (e.g. tab hidden or node bypassed). */
  active?: boolean;
  /** Minimum ms between detector reads. Default 50 (20 fps). */
  throttleMs?: number;
  className?: string;
  /** Called after each analysed frame; keep it cheap, it runs at throttleMs. */
  onFrame?: (frame: TunerFrame) => void;
  title?: string;
}

function fitCanvas(canvas: HTMLCanvasElement, cssHeight: number): CanvasRenderingContext2D | null {
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(220, Math.round(rect.width || canvas.parentElement?.clientWidth || 320));
  const dpr = Math.min(3, Math.max(1, (typeof window !== "undefined" && window.devicePixelRatio) || 1));
  const pixelWidth = Math.round(width * dpr);
  const pixelHeight = Math.round(cssHeight * dpr);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function signed(value: number, digits: number): string {
  const rounded = Number(value.toFixed(digits));
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(digits)}`;
}

function statusDetail(frame: TunerFrame | null): string {
  if (!frame) return "Waiting for audio";
  if (!frame.voiced) {
    if (frame.status === "unvoiced") return "Unpitched input (noise/consonant)";
    return "No signal";
  }
  if (frame.targetMidi === null) return "Outside correction range";
  if (frame.inTune) return "In tune";
  return `${frame.targetCents !== null && frame.targetCents > 0 ? "Up " : "Down "}${Math.abs(
    frame.targetCents ?? 0
  ).toFixed(0)}¢ → target`;
}

function drawGauge(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: TunerFrame | null
): void {
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);

  const pad = 14;
  const axisY = height * 0.64;
  const left = pad;
  const right = width - pad;
  const center = (left + right) / 2;
  const xFor = (cents: number) => center + (cents / 50) * (right - center);

  // In-tune window
  ctx.fillStyle = "rgba(34, 197, 94, 0.12)";
  ctx.fillRect(xFor(-5), axisY - 32, xFor(5) - xFor(-5), 44);
  ctx.strokeStyle = "rgba(34, 197, 94, 0.35)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(xFor(-5), axisY - 32);
  ctx.lineTo(xFor(-5), axisY + 12);
  ctx.moveTo(xFor(5), axisY - 32);
  ctx.lineTo(xFor(5), axisY + 12);
  ctx.stroke();

  // Ticks
  for (let cents = -50; cents <= 50; cents += 5) {
    const x = xFor(cents);
    const major = cents % 25 === 0;
    ctx.strokeStyle = major ? COLORS.gridStrong : COLORS.grid;
    ctx.lineWidth = major ? 1.4 : 1;
    ctx.beginPath();
    ctx.moveTo(x, axisY + (major ? -11 : -6));
    ctx.lineTo(x, axisY + (major ? 11 : 6));
    ctx.stroke();
    if (major) {
      ctx.fillStyle = COLORS.dim;
      ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.fillText(cents === 0 ? "0" : `${cents > 0 ? "+" : ""}${cents}`, x, axisY + 24);
    }
  }

  ctx.strokeStyle = COLORS.gridStrong;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(left, axisY);
  ctx.lineTo(right, axisY);
  ctx.stroke();

  if (frame?.voiced) {
    const x = xFor(Math.max(-50, Math.min(50, frame.cents)));
    const good = frame.inTune;
    ctx.fillStyle = good ? COLORS.good : COLORS.accent;
    ctx.shadowColor = good ? COLORS.good : COLORS.accent;
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.moveTo(x, axisY - 8);
    ctx.lineTo(x - 7, axisY - 26);
    ctx.lineTo(x + 7, axisY - 26);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(x - 1.2, axisY - 30, 2.4, 22);
    ctx.shadowBlur = 0;

    ctx.fillStyle = good ? COLORS.good : COLORS.text;
    ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.fillText(`${signed(frame.cents, 1)}¢`, x, axisY - 38);
  } else {
    ctx.fillStyle = COLORS.dim;
    ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.fillText(frame ? tunerStatusLabel(frame.status) : "Waiting for audio", center, axisY - 40);
  }

  ctx.fillStyle = COLORS.dim;
  ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "left";
  ctx.fillText("-50¢", left, height - 8);
  ctx.textAlign = "right";
  ctx.fillText("+50¢", right, height - 8);
  ctx.textAlign = "center";
  ctx.fillText("nearest note", center, height - 8);
}

interface GraphRange {
  top: number;
  bottom: number;
}

function graphRange(points: ReturnType<TunerHistory["pointsSince"]>): GraphRange {
  let last: number | null = null;
  for (let i = points.length - 1; i >= 0; i--) {
    if (points[i].midi !== null) {
      last = points[i].midi as number;
      break;
    }
  }
  const center = last ?? 69;
  return { top: Math.ceil(center + 7), bottom: Math.floor(center - 7) };
}

function drawGraph(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  history: TunerHistory,
  now: number
): void {
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);

  const padTop = 10;
  const padBottom = 8;
  const plotHeight = height - padTop - padBottom;
  const points = history.pointsSince(now);
  const range = graphRange(points);
  const span = Math.max(1, range.top - range.bottom);
  const yFor = (midi: number) => padTop + ((range.top - midi) / span) * plotHeight;
  const xFor = (timestamp: number) =>
    width - ((now - timestamp) / GRAPH_WINDOW_MS) * width;

  // Semitone grid, labelled every two semitones.
  ctx.textAlign = "left";
  ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
  for (let midi = range.bottom; midi <= range.top; midi++) {
    const y = yFor(midi);
    const isC = ((midi % 12) + 12) % 12 === 0;
    ctx.strokeStyle = isC ? COLORS.gridStrong : COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
    if (midi % 2 === 0) {
      ctx.fillStyle = isC ? COLORS.text : COLORS.dim;
      ctx.fillText(midiName(midi), 3, y - 2);
    }
  }

  // Target line: step segments where a target exists.
  let targetSegmentStart: { x: number; y: number } | null = null;
  ctx.strokeStyle = COLORS.target;
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  for (const point of points) {
    if (point.targetMidi === null) {
      if (targetSegmentStart) {
        ctx.stroke();
        ctx.beginPath();
        targetSegmentStart = null;
      }
      continue;
    }
    const x = xFor(point.timestamp);
    const y = yFor(point.targetMidi);
    if (!targetSegmentStart) {
      targetSegmentStart = { x, y };
      ctx.moveTo(x, y);
    } else if (targetSegmentStart.y !== y) {
      // Vertical step at the note change.
      ctx.lineTo(x, targetSegmentStart.y);
      ctx.lineTo(x, y);
      targetSegmentStart = { x, y };
    } else {
      ctx.lineTo(x, y);
      targetSegmentStart = { x, y };
    }
  }
  ctx.stroke();
  ctx.setLineDash([]);

  // Detected pitch trace, broken across unvoiced frames.
  ctx.strokeStyle = COLORS.accent;
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  let previous: { x: number; y: number } | null = null;
  for (const point of points) {
    if (point.midi === null) {
      previous = null;
      continue;
    }
    const x = xFor(point.timestamp);
    const y = yFor(point.midi);
    if (previous) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
    previous = { x, y };
  }
  ctx.stroke();

  // Latest sample dot so a single frame is visible.
  if (points.length > 0) {
    const last = points[points.length - 1];
    if (last.midi !== null) {
      ctx.fillStyle = COLORS.accent;
      ctx.beginPath();
      ctx.arc(xFor(last.timestamp), yFor(last.midi), 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.fillStyle = COLORS.dim;
  ctx.textAlign = "right";
  ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillText(`${Math.round(GRAPH_WINDOW_MS / 1000)} s`, width - 4, height - 2);
}

export const AutotuneTuner: React.FC<AutotuneTunerProps> = ({
  analyser,
  stream,
  sampleRate,
  params,
  active = true,
  throttleMs = DEFAULT_THROTTLE_MS,
  className,
  onFrame,
  title = "Auto-Tune tuner",
}) => {
  const gaugeRef = useRef<HTMLCanvasElement | null>(null);
  const graphRef = useRef<HTMLCanvasElement | null>(null);
  const detectedRef = useRef<HTMLElement | null>(null);
  const centsRef = useRef<HTMLElement | null>(null);
  const frequencyRef = useRef<HTMLElement | null>(null);
  const targetRef = useRef<HTMLElement | null>(null);
  const shiftRef = useRef<HTMLElement | null>(null);
  const confidenceRef = useRef<HTMLElement | null>(null);
  const statusRef = useRef<HTMLElement | null>(null);
  const noteRef = useRef<HTMLDivElement | null>(null);
  const liveRef = useRef<HTMLSpanElement | null>(null);

  const paramsRef = useRef(params);
  paramsRef.current = params;
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;
  const lastFrameRef = useRef<TunerFrame | null>(null);
  const historyRef = useRef<TunerHistory | null>(null);
  if (!historyRef.current) historyRef.current = new TunerHistory(GRAPH_WINDOW_MS);

  const [streamAnalyser, setStreamAnalyser] = useState<PitchFrameSource | null>(null);

  // Real microphone/stream path: build an analyser from the supplied MediaStream
  // only when the caller did not already pass one.
  useEffect(() => {
    if (!stream || analyser) {
      setStreamAnalyser(null);
      return;
    }
    const Ctor =
      typeof window !== "undefined"
        ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;
    if (!Ctor) return;
    let ctx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let node: AnalyserNode | null = null;
    try {
      ctx = new Ctor({ latencyHint: "interactive" });
      source = ctx.createMediaStreamSource(stream);
      node = ctx.createAnalyser();
      node.fftSize = AUTOTUNE_DETECTION_WINDOW;
      node.smoothingTimeConstant = 0;
      source.connect(node);
      void ctx.resume().catch(() => {});
      setStreamAnalyser(node);
    } catch {
      setStreamAnalyser(null);
    }
    return () => {
      try {
        source?.disconnect();
      } catch {}
      try {
        node?.disconnect();
      } catch {}
      try {
        void ctx?.close();
      } catch {}
    };
  }, [stream, analyser]);

  const activeAnalyser = analyser ?? streamAnalyser;
  const resolvedSampleRate = resolveSampleRate(activeAnalyser, sampleRate);

  useEffect(() => {
    const gauge = gaugeRef.current;
    const graph = graphRef.current;
    if (!gauge || !graph) return;
    const history = historyRef.current as TunerHistory;
    const tracker = new AutotunePitchTracker(
      resolvedSampleRate,
      Math.min(AUTOTUNE_DETECTION_WINDOW, activeAnalyser?.fftSize ?? AUTOTUNE_DETECTION_WINDOW)
    );
    history.clear();

    let disposed = false;
    let raf = 0;
    let lastRun = 0;
    let lastDraw = 0;
    let lastLive = 0;
    let lastStatus = "";
    let lastVoiced: boolean | null = null;
    let visible = true;

    const updateReadout = (frame: TunerFrame | null) => {
      const voiced = Boolean(frame?.voiced);
      const note = voiced && frame ? midiName(frame.nearestMidi) : "—";
      const cents = voiced && frame ? `${signed(frame.cents, 1)}¢` : "—";
      const target = frame?.targetMidi !== null && frame?.targetMidi !== undefined ? midiName(frame.targetMidi) : "—";
      const shift =
        voiced && frame?.targetCents !== null && frame?.targetCents !== undefined
          ? `${signed(frame.targetCents, 0)}¢`
          : "—";
      const confidence = voiced && frame ? `${Math.round(frame.confidence * 100)}%` : "—";
      const frequency = voiced && frame ? `${frame.frequency.toFixed(1)} Hz` : "—";
      const status = statusDetail(frame);

      if (detectedRef.current && detectedRef.current.textContent !== note) detectedRef.current.textContent = note;
      if (centsRef.current && centsRef.current.textContent !== cents) centsRef.current.textContent = cents;
      if (targetRef.current && targetRef.current.textContent !== target) targetRef.current.textContent = target;
      if (shiftRef.current && shiftRef.current.textContent !== shift) shiftRef.current.textContent = shift;
      if (confidenceRef.current && confidenceRef.current.textContent !== confidence)
        confidenceRef.current.textContent = confidence;
      if (frequencyRef.current && frequencyRef.current.textContent !== frequency)
        frequencyRef.current.textContent = frequency;
      if (statusRef.current && statusRef.current.textContent !== status)
        statusRef.current.textContent = status;
      if (noteRef.current) {
        noteRef.current.dataset.voiced = voiced ? "true" : "false";
        noteRef.current.dataset.inTune = frame?.inTune ? "true" : "false";
      }
    };

    const draw = (frame: TunerFrame | null, now: number) => {
      const gaugeCtx = fitCanvas(gauge, GAUGE_HEIGHT);
      if (gaugeCtx) {
        const cssWidth = Math.max(
          220,
          Math.round(gauge.getBoundingClientRect().width || gauge.parentElement?.clientWidth || 320)
        );
        drawGauge(gaugeCtx, cssWidth, GAUGE_HEIGHT, frame);
      }
      const graphCtx = fitCanvas(graph, GRAPH_HEIGHT);
      if (graphCtx) {
        const cssWidth = Math.max(
          220,
          Math.round(graph.getBoundingClientRect().width || graph.parentElement?.clientWidth || 320)
        );
        drawGraph(graphCtx, cssWidth, GRAPH_HEIGHT, history, now);
      }
    };

    const loop = (ts: number) => {
      if (disposed) return;
      if (!active || !visible || (typeof document !== "undefined" && document.hidden)) {
        raf = requestAnimationFrame(loop);
        return;
      }
      if (!activeAnalyser) {
        if (ts - lastDraw > 250) {
          lastDraw = ts;
          draw(lastFrameRef.current, ts);
          updateReadout(lastFrameRef.current);
        }
        raf = requestAnimationFrame(loop);
        return;
      }
      if (ts - lastRun < Math.max(16, throttleMs)) {
        raf = requestAnimationFrame(loop);
        return;
      }
      lastRun = ts;
      const frame = tracker.update(activeAnalyser, paramsRef.current, ts);
      history.push(frame);
      lastFrameRef.current = frame;
      onFrameRef.current?.(frame);

      const nowVoiced = frame.voiced;
      if (frame.voiced || lastVoiced !== nowVoiced || frame.status !== lastStatus) {
        lastVoiced = nowVoiced;
        lastStatus = frame.status;
        draw(frame, ts);
        updateReadout(frame);
      }
      if (frame.voiced && ts - lastLive > 1000 && liveRef.current) {
        lastLive = ts;
        const cents = Math.abs(frame.cents) < 1 ? "in tune" : `${Math.abs(frame.cents).toFixed(0)} cents ${frame.cents > 0 ? "sharp" : "flat"}`;
        const target = frame.targetMidi === null ? "outside the correction range" : `target ${midiName(frame.targetMidi)}`;
        const message = `Detected ${midiName(frame.nearestMidi)}, ${cents}. ${target}. ${tunerStatusLabel(frame.status)}.`;
        if (liveRef.current.textContent !== message) liveRef.current.textContent = message;
      }
      raf = requestAnimationFrame(loop);
    };

    const resize = () => {
      draw(lastFrameRef.current, performance.now());
    };

    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined" && gauge.parentElement) {
      io = new IntersectionObserver(
        (entries) => {
          const entry = entries[entries.length - 1];
          if (entry) visible = entry.isIntersecting;
        },
        { rootMargin: "64px" }
      );
      io.observe(gauge);
    }
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => resize())
        : null;
    observer?.observe(gauge);
    observer?.observe(graph);

    draw(null, performance.now());
    updateReadout(null);
    raf = requestAnimationFrame(loop);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      observer?.disconnect();
      io?.disconnect();
      tracker.reset();
      history.clear();
    };
  }, [activeAnalyser, resolvedSampleRate, throttleMs, active]);

  const placeholder = !activeAnalyser ? "Waiting for audio" : "Listening for a monophonic source";

  return (
    <section
      className={`cl-autotune-tuner ${className || ""}`}
      aria-label={title}
      data-testid="autotune-tuner"
    >
      <div className="cl-autotune-readouts" aria-live="off">
        <div className="cl-autotune-readout cl-autotune-readout-main">
          <span className="cl-autotune-readout-label">Detected</span>
          <strong
            ref={detectedRef}
            className="cl-autotune-note"
            data-testid="autotune-detected-note"
            data-voiced="false"
            data-in-tune="false"
          >
            —
          </strong>
          <span ref={centsRef} className="cl-autotune-cents" data-testid="autotune-detected-cents">
            —
          </span>
        </div>
        <div className="cl-autotune-readout">
          <span className="cl-autotune-readout-label">Target</span>
          <strong className="cl-autotune-target" data-testid="autotune-target-note" ref={targetRef}>
            —
          </strong>
          <span className="cl-autotune-shift" data-testid="autotune-target-shift" ref={shiftRef}>
            —
          </span>
        </div>
        <div className="cl-autotune-readout cl-autotune-readout-status">
          <span className="cl-autotune-readout-label">Status</span>
          <span className="cl-autotune-status" data-testid="autotune-status" ref={statusRef}>
            {placeholder}
          </span>
          <span className="cl-autotune-meta">
            <span ref={frequencyRef} data-testid="autotune-frequency">—</span>
            <span aria-hidden="true"> · </span>
            <span ref={confidenceRef} data-testid="autotune-confidence">—</span>
          </span>
        </div>
      </div>

      <div className="cl-autotune-canvas-wrap" data-voiced="false" ref={noteRef}>
        <canvas
          ref={gaugeRef}
          className="cl-autotune-gauge"
          style={{ height: GAUGE_HEIGHT }}
          role="img"
          aria-label="Tuner gauge. The needle shows cents from the nearest chromatic note, with the in-tune window at centre."
          data-testid="autotune-gauge"
        />
        <canvas
          ref={graphRef}
          className="cl-autotune-graph"
          style={{ height: GRAPH_HEIGHT }}
          role="img"
          aria-label="Scrolling pitch graph of the detected note and the Auto-Tune target note over the last eight seconds."
          data-testid="autotune-graph"
        />
      </div>

      <span ref={liveRef} className="cl-autotune-live" role="status" aria-live="polite" />
    </section>
  );
};
