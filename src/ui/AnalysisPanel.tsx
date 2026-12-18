import React, { useEffect, useMemo, useRef } from "react";
import { libraryClient } from "../library/libraryClient";
import type { AnalysisOptions, SampleAnalysis } from "../analysis/types";
import { describeAnalysis } from "../analysis/types";
import { IconRefresh, IconWave } from "./Icons";

export interface AnalysisPanelProps {
  buffer: AudioBuffer | null;
  /** Library asset currently loaded in the sampler, when known. */
  assetId: string | null;
  trackName: string;
  projectBpm: number;
  analysis: SampleAnalysis | null;
  busy: boolean;
  progress: { done: number; total: number } | null;
  /** Bumps whenever library analyses change so derived lists refresh. */
  libraryVersion: number;
  onAnalyze: () => void;
  onAnalyzeLibrary: () => void;
  onApplyBpm: (bpm: number) => void;
  onApplyKey: (name: string) => void;
  onSliceToGrid: () => void;
  onExportMidi: () => void;
  onSendMelody: () => void;
  onStatus: (message: string) => void;
}

function formatDb(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  return `${value.toFixed(1)} dB`;
}

/**
 * Sample-intelligence workspace: detection results, beat-grid overlay,
 * note/piano-roll preview, groove, tags, auto-collections, similarity and
 * duplicate warnings.
 */
export const AnalysisPanel: React.FC<AnalysisPanelProps> = ({
  buffer,
  assetId,
  trackName,
  projectBpm,
  analysis,
  busy,
  progress,
  libraryVersion,
  onAnalyze,
  onAnalyzeLibrary,
  onApplyBpm,
  onApplyKey,
  onSliceToGrid,
  onExportMidi,
  onSendMelody,
  onStatus,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rollRef = useRef<HTMLCanvasElement | null>(null);

  // Derived library views (collections/duplicates/similarity) recompute when
  // analyses change; they are cheap map lookups over the in-memory records.
  const collections = useMemo(() => {
    void libraryVersion;
    return libraryClient.autoCollections();
  }, [libraryVersion]);

  const duplicates = useMemo(() => {
    void libraryVersion;
    return libraryClient.findDuplicates();
  }, [libraryVersion]);

  const similar = useMemo(() => {
    void libraryVersion;
    if (!assetId) return [];
    return libraryClient.findSimilar(assetId, 6);
  }, [libraryVersion, assetId]);

  const stats = useMemo(() => {
    void libraryVersion;
    return libraryClient.getAnalysisStats();
  }, [libraryVersion]);

  const missingCount = useMemo(() => {
    void libraryVersion;
    return libraryClient.unanalyzedAssetIds().length;
  }, [libraryVersion]);

  // Waveform + beat grid overlay.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth || 720;
    const height = canvas.clientHeight || 160;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#0b0f14";
    ctx.fillRect(0, 0, width, height);

    if (!analysis) {
      ctx.fillStyle = "#5b6b7c";
      ctx.font = "12px system-ui, sans-serif";
      ctx.fillText(buffer ? "Press Analyze to inspect this sample." : "Load a sample to analyse.", 14, height / 2);
      return;
    }
    const duration = analysis.durationSec || 1;
    const peaks = analysis.peaks.length ? analysis.peaks : [];
    const mid = height / 2;
    ctx.strokeStyle = "rgba(56, 189, 248, 0.9)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < peaks.length; i++) {
      const x = (i / Math.max(1, peaks.length - 1)) * width;
      const amp = Math.max(0.02, peaks[i]) * (height * 0.38);
      ctx.moveTo(x, mid - amp);
      ctx.lineTo(x, mid + amp);
    }
    ctx.stroke();

    const grid = analysis.beatGrid;
    if (grid) {
      for (let i = 0; i < grid.beatTimesSec.length; i++) {
        const x = (grid.beatTimesSec[i] / duration) * width;
        const isBar = grid.barTimesSec.some((t) => Math.abs(t - grid.beatTimesSec[i]) < 0.002);
        ctx.strokeStyle = isBar ? "rgba(244, 114, 182, 0.75)" : "rgba(148, 163, 184, 0.28)";
        ctx.lineWidth = isBar ? 1.6 : 1;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
    }
    ctx.fillStyle = "rgba(250, 204, 21, 0.85)";
    for (const time of analysis.onsetTimesSec) {
      const x = (time / duration) * width;
      ctx.fillRect(x - 0.75, height - 10, 1.5, 8);
    }
    ctx.fillStyle = "#7c8b9c";
    ctx.font = "10px system-ui, sans-serif";
    ctx.fillText(`${analysis.durationSec.toFixed(2)} s`, width - 56, height - 4);
  }, [analysis, buffer]);

  // Piano roll of detected notes.
  useEffect(() => {
    const canvas = rollRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth || 720;
    const height = canvas.clientHeight || 110;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0b0f14";
    ctx.fillRect(0, 0, width, height);
    const notes = analysis?.notes ?? [];
    if (notes.length === 0) {
      ctx.fillStyle = "#5b6b7c";
      ctx.font = "12px system-ui, sans-serif";
      ctx.fillText(
        analysis?.drumHits.length
          ? `Percussive material — ${analysis.drumHits.length} hits transcribed to drum MIDI.`
          : "No monophonic notes detected (atonal or percussive).",
        14,
        height / 2
      );
      return;
    }
    const duration = analysis?.durationSec || 1;
    const minMidi = Math.min(...notes.map((note) => note.midi)) - 2;
    const maxMidi = Math.max(...notes.map((note) => note.midi)) + 2;
    const rowHeight = Math.max(3, height / Math.max(8, maxMidi - minMidi));
    ctx.fillStyle = "#22d3ee";
    for (const note of notes) {
      const x = (note.startSec / duration) * width;
      const w = Math.max(2, ((note.endSec - note.startSec) / duration) * width);
      const y = height - (note.midi - minMidi) * rowHeight - rowHeight;
      ctx.globalAlpha = 0.55 + 0.45 * Math.min(1, note.velocity / 127);
      ctx.fillRect(x, y, w, Math.max(2, rowHeight - 1));
    }
    ctx.globalAlpha = 1;
  }, [analysis]);

  const beatGrid = analysis?.beatGrid;
  const canAnalyze = Boolean(buffer || assetId) && !busy;

  return (
    <div className="cl-analysis">
      <div className="cl-analysis-head">
        <div>
          <h3 className="cl-analysis-title">
            <IconWave size={15} /> Sample Intelligence
          </h3>
          <div className="cl-analysis-sub">
            {trackName} · {analysis ? describeAnalysis(analysis) : "BPM, beat grid, key, notes, groove, tags"}
          </div>
        </div>
        <div className="cl-analysis-actions">
          <button
            type="button"
            className="cl-btn cl-btn-primary"
            onClick={onAnalyze}
            disabled={!canAnalyze}
            title="Analyse the loaded sample (BPM, beat grid, key, notes, drums, groove, tags)"
          >
            {busy ? "Analysing…" : analysis ? "Re-analyse" : "Analyse sample"}
          </button>
          <button
            type="button"
            className="cl-btn"
            onClick={onAnalyzeLibrary}
            disabled={busy || missingCount === 0}
            title="Analyse every unanalysed library asset and store the results"
          >
            <IconRefresh size={12} /> Analyse library ({missingCount})
          </button>
        </div>
      </div>

      {progress && (
        <div className="cl-analysis-progress" role="status" aria-live="polite">
          Analysing {progress.done}/{progress.total}…
        </div>
      )}

      <div className="cl-analysis-grid">
        <section className="cl-analysis-card cl-analysis-wave">
          <header>
            <span>Waveform &amp; beat grid</span>
            <span className="cl-analysis-muted">
              {analysis?.timeSignature
                ? `${analysis.timeSignature.numerator}/${analysis.timeSignature.denominator}`
                : "meter —"}
            </span>
          </header>
          <canvas ref={canvasRef} className="cl-analysis-canvas" aria-label="Waveform with beat grid" />
          <canvas ref={rollRef} className="cl-analysis-roll" aria-label="Detected notes piano roll" />
        </section>

        <section className="cl-analysis-card">
          <header>
            <span>Detection</span>
            <span className="cl-analysis-muted">{analysis ? `${analysis.analysisMs} ms` : "—"}</span>
          </header>
          <dl className="cl-analysis-facts">
            <div>
              <dt>BPM</dt>
              <dd data-testid="analysis-bpm">
                {analysis?.bpm !== null && analysis?.bpm !== undefined ? analysis.bpm.toFixed(2) : "—"}
                {analysis && analysis.bpmConfidence < 0.35 ? <span className="cl-analysis-warn"> low</span> : null}
              </dd>
            </div>
            <div>
              <dt>Key</dt>
              <dd data-testid="analysis-key">
                {analysis?.key?.name ?? "—"}
                {analysis?.key?.modeAmbiguous ? <span className="cl-analysis-warn"> (mode?)</span> : null}
              </dd>
            </div>
            <div>
              <dt>Groove</dt>
              <dd>{beatGrid && analysis?.groove ? `${analysis.groove.swingPercent.toFixed(1)}% swing` : "—"}</dd>
            </div>
            <div>
              <dt>Confidence</dt>
              <dd>{analysis ? `${Math.round(analysis.bpmConfidence * 100)}%` : "—"}</dd>
            </div>
            <div>
              <dt>Role</dt>
              <dd>{analysis ? `${analysis.role}${analysis.isLoop ? " · loop" : ""}` : "—"}</dd>
            </div>
            <div>
              <dt>Loudness</dt>
              <dd>
                {analysis ? `${formatDb(analysis.loudness.rmsDbfs)} RMS` : "—"}
                {analysis ? ` / ${analysis.loudness.crestFactorDb.toFixed(1)} dB crest` : ""}
              </dd>
            </div>
            <div>
              <dt>Brightness</dt>
              <dd>{analysis ? `${analysis.spectral.brightness} · ${analysis.spectral.centroidHz} Hz` : "—"}</dd>
            </div>
            <div>
              <dt>Root</dt>
              <dd>{analysis?.rootNote ?? "—"}</dd>
            </div>
          </dl>
          <div className="cl-analysis-buttons">
            <button
              type="button"
              className="cl-btn cl-btn-xs"
              disabled={!analysis?.bpm}
              onClick={() => analysis?.bpm && onApplyBpm(Math.round(analysis.bpm * 100) / 100)}
              title="Set the project tempo to the detected BPM"
            >
              Apply {analysis?.bpm ? analysis.bpm.toFixed(1) : "—"} BPM
            </button>
            <button
              type="button"
              className="cl-btn cl-btn-xs"
              disabled={!analysis?.key}
              onClick={() => analysis?.key && onApplyKey(analysis.key.name)}
              title="Tag the project key with the detected key"
            >
              Apply key
            </button>
            <button
              type="button"
              className="cl-btn cl-btn-xs"
              disabled={!analysis}
              onClick={onSliceToGrid}
              title="Slice the sample on the detected beat grid"
            >
              Slice to grid
            </button>
            <button
              type="button"
              className="cl-btn cl-btn-xs"
              disabled={!analysis}
              onClick={onExportMidi}
              title="Export the detected notes and drums as a MIDI file"
            >
              Export MIDI
            </button>
            <button
              type="button"
              className="cl-btn cl-btn-xs"
              disabled={!analysis || analysis.notes.length === 0}
              onClick={onSendMelody}
              title="Create a synth track from the detected melody"
            >
              Send melody to synth
            </button>
          </div>
          {analysis && analysis.bpmAlternatives.length > 0 && (
            <div className="cl-analysis-alt">
              Alternatives:{" "}
              {analysis.bpmAlternatives
                .filter((bpm) => bpm !== analysis.bpm)
                .slice(0, 3)
                .map((bpm) => bpm.toFixed(1))
                .join(" · ")}
              {analysis.tempoAmbiguous ? " — half/double-time possible" : ""}
            </div>
          )}
        </section>

        <section className="cl-analysis-card">
          <header>
            <span>Tags</span>
            <span className="cl-analysis-muted">{analysis?.tags.length ?? 0}</span>
          </header>
          <div className="cl-analysis-tags">
            {(analysis?.tags ?? []).map((tag) => (
              <span key={tag} className="cl-tag">
                {tag}
              </span>
            ))}
            {!analysis && <span className="cl-analysis-muted">No tags yet.</span>}
          </div>
          <header className="cl-analysis-subhead">
            <span>Similar samples</span>
          </header>
          <ul className="cl-analysis-list">
            {similar.map((match) => (
              <li key={match.id}>
                <button
                  type="button"
                  className="cl-analysis-link"
                  onClick={() => onStatus(`Similar: ${libraryClient.getAsset(match.id)?.name ?? match.id} (${Math.round(match.score * 100)}%)`)}
                >
                  {libraryClient.getAsset(match.id)?.name ?? match.id}
                </button>
                <span className="cl-analysis-pct">{Math.round(match.score * 100)}%</span>
              </li>
            ))}
            {similar.length === 0 && <li className="cl-analysis-muted">Analyse more samples to see matches.</li>}
          </ul>
        </section>

        <section className="cl-analysis-card">
          <header>
            <span>Collections</span>
            <span className="cl-analysis-muted">
              {stats.analyzed}/{stats.total} analysed
            </span>
          </header>
          <div className="cl-collection-grid">
            {collections.map((match) => (
              <button
                key={match.collection.id}
                type="button"
                className="cl-collection-chip"
                onClick={() =>
                  onStatus(`${match.collection.name}: ${match.items.length} sample${match.items.length === 1 ? "" : "s"}`)
                }
                title={match.collection.description}
              >
                <span>{match.collection.name}</span>
                <strong>{match.items.length}</strong>
              </button>
            ))}
            {collections.length === 0 && (
              <span className="cl-analysis-muted">Analyse samples to build smart collections.</span>
            )}
          </div>
          <header className="cl-analysis-subhead">
            <span>Duplicates</span>
            <span className="cl-analysis-muted">{duplicates.length}</span>
          </header>
          <ul className="cl-analysis-list">
            {duplicates.slice(0, 5).map((group) => (
              <li key={group.hash}>
                <span>
                  {group.exact.length + group.near.length + 1} copies ·{" "}
                  {libraryClient.getAsset(group.exact[0] ?? group.near[0]?.id ?? "")?.name ?? group.hash.slice(0, 8)}
                </span>
              </li>
            ))}
            {duplicates.length === 0 && (
              <li className="cl-analysis-muted">No duplicates found in the analysed set.</li>
            )}
          </ul>
        </section>
      </div>
    </div>
  );
};

export type { AnalysisOptions };
