import React, { useEffect, useRef } from "react";
import { audioEngine } from "../audio/AudioEngine";
import {
  analyzeStereoBuffer,
  LiveMasterMeter,
  SpectrumSmoother,
  type LiveMasterAnalysis,
} from "../audio/dynamics/metering";

/**
 * Isolated dynamics metering leaves.
 *
 * These components own their animation loops, canvases and DOM updates. They
 * never call `setState` at meter rate and never cause the Mixer / NodeEditor
 * trees to re-render — the same contract the channel meters follow.
 */

const DB_MIN = -84;
const DB_MAX = 0;

function dbToY(db: number, height: number): number {
  const t = (db - DB_MIN) / (DB_MAX - DB_MIN);
  return height - Math.max(0, Math.min(1, t)) * height;
}

function fmtDb(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return "-∞";
  return `${v >= 0 ? "+" : ""}${v.toFixed(digits)}`;
}

function drawSpectrum(
  canvas: HTMLCanvasElement,
  db: Float32Array,
  frequencies: Float32Array,
  peaks?: Float32Array
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#070a10";
  ctx.fillRect(0, 0, w, h);

  // Grid.
  ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
  ctx.lineWidth = 1;
  for (const f of [50, 100, 500, 1000, 5000, 10000]) {
    const x = freqToX(f, w);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (const dbMark of [-12, -24, -48, -72]) {
    const y = dbToY(dbMark, h);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const n = Math.min(db.length, frequencies.length);
  const gradient = ctx.createLinearGradient(0, 0, 0, h);
  gradient.addColorStop(0, "rgba(34, 211, 238, 0.9)");
  gradient.addColorStop(0.65, "rgba(59, 130, 246, 0.55)");
  gradient.addColorStop(1, "rgba(59, 130, 246, 0.08)");
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.moveTo(0, h);
  for (let i = 0; i < n; i++) {
    const f = frequencies[i];
    if (f < 20 || f > 20000) continue;
    const x = freqToX(f, w);
    const y = dbToY(db[i], h);
    ctx.lineTo(x, y);
  }
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fill();

  if (peaks) {
    ctx.strokeStyle = "rgba(226, 232, 240, 0.55)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < Math.min(peaks.length, frequencies.length); i++) {
      const f = frequencies[i];
      if (f < 20 || f > 20000) continue;
      const x = freqToX(f, w);
      const y = dbToY(peaks[i], h);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function freqToX(freq: number, width: number): number {
  const min = Math.log10(20);
  const max = Math.log10(20000);
  return ((Math.log10(Math.max(20, Math.min(20000, freq))) - min) / (max - min)) * width;
}

const BANDS = ["SUB", "LOW", "L-MID", "MID", "H-MID", "HIGH", "AIR"];

export interface MasterDynamicsMetersProps {
  /** Small variant for the master strip column. */
  compact?: boolean;
  className?: string;
}

/**
 * Spectrum + phase + M/S + dynamic range + per-band meters for the master bus.
 * Reads the post-master stereo analysers and renders at ~15 fps only while the
 * panel is visible.
 */
export const MasterDynamicsMeters: React.FC<MasterDynamicsMetersProps> = ({
  compact = false,
  className,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const phaseRef = useRef<HTMLDivElement | null>(null);
  const phaseTextRef = useRef<HTMLSpanElement | null>(null);
  const midRef = useRef<HTMLDivElement | null>(null);
  const sideRef = useRef<HTMLDivElement | null>(null);
  const midTextRef = useRef<HTMLSpanElement | null>(null);
  const sideTextRef = useRef<HTMLSpanElement | null>(null);
  const drRef = useRef<HTMLSpanElement | null>(null);
  const crestRef = useRef<HTMLSpanElement | null>(null);
  const tpRef = useRef<HTMLSpanElement | null>(null);
  const bandRefs = useRef<Array<HTMLDivElement | null>>([]);
  const bandTextRefs = useRef<Array<HTMLSpanElement | null>>([]);

  useEffect(() => {
    let raf = 0;
    let last = 0;
    let disposed = false;
    let visible = true;
    const root = canvasRef.current;
    let observer: IntersectionObserver | null = null;
    if (root && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[entries.length - 1];
          if (entry) visible = entry.isIntersecting;
        },
        { rootMargin: "80px" }
      );
      observer.observe(root);
    }

    const left = new Float32Array(2048);
    const right = new Float32Array(2048);
    let meter: LiveMasterMeter | null = null;
    let smoother: SpectrumSmoother | null = null;
    let sampleRate = 48000;

    const tick = (ts: number) => {
      if (disposed) return;
      if (document.hidden || !visible) {
        raf = requestAnimationFrame(tick);
        return;
      }
      if (ts - last < 66) {
        raf = requestAnimationFrame(tick);
        return;
      }
      last = ts;
      const analysers = audioEngine.getMasterStereoAnalysers();
      if (!analysers.left || !analysers.right) {
        raf = requestAnimationFrame(tick);
        return;
      }
      sampleRate = analysers.left.context.sampleRate;
      if (!meter) meter = new LiveMasterMeter(sampleRate, 2048);
      if (!smoother) smoother = new SpectrumSmoother(1024, 0.55);
      analysers.left.getFloatTimeDomainData(left);
      analysers.right.getFloatTimeDomainData(right);
      const report: LiveMasterAnalysis = meter.process(left, right);
      const smoothed = smoother.process(report.spectrum.db);

      const canvas = canvasRef.current;
      if (canvas) drawSpectrum(canvas, smoothed, report.spectrum.frequencies, smoother.peaks);

      const phase = report.phaseCorrelation;
      if (phaseRef.current) {
        const pct = ((phase + 1) / 2) * 100;
        phaseRef.current.style.left = `calc(${pct}% - 1px)`;
      }
      if (phaseTextRef.current) {
        phaseTextRef.current.textContent =
          phase > 0.6 ? "MONO" : phase < -0.2 ? "OUT OF PHASE" : phase < 0.2 ? "OPEN" : "WIDE";
      }
      const midDb = report.midRmsDb;
      const sideDb = report.sideRmsDb;
      if (midRef.current) midRef.current.style.width = `${levelPct(midDb)}%`;
      if (sideRef.current) sideRef.current.style.width = `${levelPct(sideDb)}%`;
      if (midTextRef.current) midTextRef.current.textContent = fmtDb(midDb);
      if (sideTextRef.current) sideTextRef.current.textContent = fmtDb(sideDb);

      if (drRef.current) drRef.current.textContent = `${report.dynamicRangeDb.toFixed(1)} dB`;
      if (crestRef.current) crestRef.current.textContent = `${report.crestDb.toFixed(1)} dB`;
      if (tpRef.current) {
        const tp = report.truePeakDb;
        tpRef.current.textContent = `${fmtDb(tp)} dBTP`;
        tpRef.current.style.color = tp > -1 ? "#f87171" : tp > -3 ? "#fbbf24" : "#86efac";
      }
      report.bands.forEach((band, i) => {
        const bar = bandRefs.current[i];
        if (bar) bar.style.width = `${levelPct(band.levelDb)}%`;
        const text = bandTextRefs.current[i];
        if (text) text.textContent = fmtDb(band.levelDb, 0);
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, []);

  return (
    <div className={`cl-dyn-meters ${compact ? "compact" : ""} ${className || ""}`}>
      <div className="cl-dyn-head">
        <span>MASTER ANALYSIS</span>
        <span className="cl-dyn-tp" ref={tpRef}>
          -∞ dBTP
        </span>
      </div>
      <canvas
        ref={canvasRef}
        className="cl-dyn-spectrum"
        width={compact ? 268 : 420}
        height={compact ? 72 : 110}
        aria-label="Master spectrum analyser"
      />
      <div className="cl-dyn-row">
        <span className="cl-dyn-label">PHASE</span>
        <div className="cl-dyn-phase-track" title="Phase correlation: -1 anti-phase, 0 uncorrelated, +1 mono">
          <div className="cl-dyn-phase-mid" />
          <div className="cl-dyn-phase-dot" ref={phaseRef} />
        </div>
        <span className="cl-dyn-value" ref={phaseTextRef}>
          —
        </span>
      </div>
      <div className="cl-dyn-row">
        <span className="cl-dyn-label">MID</span>
        <div className="cl-dyn-bar">
          <div className="cl-dyn-bar-fill mid" ref={midRef} />
        </div>
        <span className="cl-dyn-value" ref={midTextRef}>
          —
        </span>
      </div>
      <div className="cl-dyn-row">
        <span className="cl-dyn-label">SIDE</span>
        <div className="cl-dyn-bar">
          <div className="cl-dyn-bar-fill side" ref={sideRef} />
        </div>
        <span className="cl-dyn-value" ref={sideTextRef}>
          —
        </span>
      </div>
      <div className="cl-dyn-stats">
        <span>
          DR <b ref={drRef}>0.0 dB</b>
        </span>
        <span>
          CREST <b ref={crestRef}>0.0 dB</b>
        </span>
      </div>
      <div className="cl-dyn-bands">
        {BANDS.map((name, i) => (
          <div className="cl-dyn-band" key={name}>
            <span>{name}</span>
            <div className="cl-dyn-band-track">
              <div
                className="cl-dyn-band-fill"
                ref={(el) => {
                  bandRefs.current[i] = el;
                }}
              />
            </div>
            <span className="cl-dyn-band-val">
              <b
                ref={(el) => {
                  bandTextRefs.current[i] = el;
                }}
              >
                -∞
              </b>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

function levelPct(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
}

export interface NodeDynamicsMeterProps {
  nodeId: string;
  busId?: string;
}

/**
 * Gain-reduction and true-peak readout for one dynamics node in the inspector.
 * Polls the worklet meter messages and mutates refs directly (no re-render).
 */
export const NodeDynamicsMeter: React.FC<NodeDynamicsMeterProps> = ({ nodeId, busId }) => {
  const grRef = useRef<HTMLDivElement | null>(null);
  const grTextRef = useRef<HTMLSpanElement | null>(null);
  const tpRef = useRef<HTMLSpanElement | null>(null);
  const bandRefs = useRef<Array<HTMLDivElement | null>>([]);
  const bandTextRefs = useRef<Array<HTMLSpanElement | null>>([]);

  useEffect(() => {
    let timer: number | null = null;
    let disposed = false;
    const tick = () => {
      if (disposed) return;
      const meters =
        audioEngine.getBusNodeMeters(busId, nodeId) ?? audioEngine.getNodeMeters(nodeId);
      if (meters) {
        const gr = meters.gainReductionDb;
        if (grRef.current) grRef.current.style.width = `${Math.min(100, (gr / 24) * 100)}%`;
        if (grTextRef.current) grTextRef.current.textContent = `${fmtDb(-gr)} dB`;
        if (tpRef.current) {
          tpRef.current.textContent = `${fmtDb(meters.truePeakDb)} dBTP`;
          tpRef.current.style.color = meters.truePeakDb > -1 ? "#f87171" : "#86efac";
        }
        meters.bandGainReductionDb.forEach((value, i) => {
          const bar = bandRefs.current[i];
          if (bar) bar.style.width = `${Math.min(100, (value / 24) * 100)}%`;
          const text = bandTextRefs.current[i];
          if (text) text.textContent = `${fmtDb(-value)}`;
        });
      }
      timer = window.setTimeout(tick, 80);
    };
    tick();
    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [nodeId, busId]);

  return (
    <div className="cl-node-dyn-meter">
      <div className="cl-node-dyn-row">
        <span>GAIN REDUCTION</span>
        <b ref={grTextRef}>0.0 dB</b>
      </div>
      <div className="cl-node-dyn-track">
        <div className="cl-node-dyn-fill" ref={grRef} />
      </div>
      <div className="cl-node-dyn-bands">
        {[0, 1, 2].map((i) => (
          <div className="cl-node-dyn-band" key={i}>
            <span>B{i + 1}</span>
            <div className="cl-node-dyn-band-track">
              <div
                className="cl-node-dyn-band-fill"
                ref={(el) => {
                  bandRefs.current[i] = el;
                }}
              />
            </div>
            <b
              ref={(el) => {
                bandTextRefs.current[i] = el;
              }}
            >
              0.0
            </b>
          </div>
        ))}
      </div>
      <div className="cl-node-dyn-row">
        <span>TRUE PEAK</span>
        <b ref={tpRef}>-∞ dBTP</b>
      </div>
    </div>
  );
};

/** Gain-reduction / true-peak readout for the master true-peak limiter. */
export const MasterLimiterMeter: React.FC<{ enabled: boolean }> = ({ enabled }) => {
  const grRef = useRef<HTMLSpanElement | null>(null);
  const tpRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    let timer: number | null = null;
    let disposed = false;
    const tick = () => {
      if (disposed) return;
      const status = audioEngine.getMasterLimiterStatus();
      const meters = audioEngine.getMasterLimiterMeters();
      if (grRef.current) {
        grRef.current.textContent = status.error
          ? "UNAVAILABLE"
          : meters
            ? `${fmtDb(-meters.gainReductionDb)} dB`
            : "—";
      }
      if (tpRef.current) {
        tpRef.current.textContent = status.error ? "—" : meters ? `${fmtDb(meters.truePeakDb)} dBTP` : "—";
        tpRef.current.style.color = status.error
          ? "#f87171"
          : meters && meters.truePeakDb > -1
            ? "#f87171"
            : meters
              ? "#86efac"
              : "#94a3b8";
      }
      timer = window.setTimeout(tick, 120);
    };
    tick();
    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [enabled]);
  return (
    <div className={`cl-master-lim-meter ${enabled ? "on" : ""}`} title="True-peak limiter gain reduction / output dBTP">
      <span>TP GR <b ref={grRef}>—</b></span>
      <span>OUT <b ref={tpRef}>—</b></span>
    </div>
  );
};

/**
 * Offline analysis helper used by the agent report / QA: returns the same
 * numbers the UI meters show, computed from a rendered buffer.
 */
export function analyzeRenderedStereo(buffer: AudioBuffer): ReturnType<typeof analyzeStereoBuffer> {
  const left = buffer.getChannelData(0);
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
  return analyzeStereoBuffer(left, right, {
    sampleRate: buffer.sampleRate,
    fftSize: 4096,
    maxFrames: 128,
  });
}
