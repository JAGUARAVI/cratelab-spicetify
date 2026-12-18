import React, { useEffect, useMemo, useState } from "react";
import {
  EXPORT_PRESETS,
  batchFilenames,
  findExportPreset,
  type ExportPreset,
  type NormalizeMode,
} from "../audio/export/presets";
import type { DeliveryFormat } from "../audio/export/codecs";
import type { ExportAudioOptions, ExportReport } from "../audio/export/exportAudio";
import type { DitherMode } from "../audio/export/dither";
import type { CapabilityReport } from "../audio/export/codecs";
import { defaultMetadata, type ExportMetadata } from "../audio/export/metadata";

export interface ExportDialogProps {
  open: boolean;
  onClose: () => void;
  capabilities: CapabilityReport | null;
  onProbe: (sampleRate: number) => Promise<CapabilityReport>;
  projectName: string;
  projectBpm: number;
  projectKey: string;
  sampleRate: number;
  /** Renders and encodes; resolves with the report for display. */
  onExport: (options: ExportAudioOptions) => Promise<ExportReport>;
  onStatus: (message: string) => void;
}

const NORMALIZE_OPTIONS: Array<{ id: NormalizeMode; label: string }> = [
  { id: "off", label: "None (preserve level)" },
  { id: "peak", label: "Peak −1 dBFS" },
  { id: "lufs", label: "Loudness (LUFS)" },
];

const DITHER_OPTIONS: Array<{ id: DitherMode; label: string }> = [
  { id: "none", label: "None" },
  { id: "tpdf", label: "TPDF" },
  { id: "shaped", label: "Noise-shaped" },
];

const FORMAT_LABELS: Record<DeliveryFormat, string> = {
  wav16: "WAV 16-bit PCM",
  wav24: "WAV 24-bit PCM",
  wav32f: "WAV 32-bit float",
  flac16: "FLAC 16-bit",
  flac24: "FLAC 24-bit",
  ogg: "Ogg Opus",
  aac: "AAC-LC",
  mp3: "MP3",
};

/**
 * Delivery dialog: real format capabilities, presets, metadata, dither,
 * normalisation, true-peak ceiling, batch naming and an export report with the
 * measured true peak / loudness of the file that was produced.
 */
export const ExportDialog: React.FC<ExportDialogProps> = ({
  open,
  onClose,
  capabilities,
  onProbe,
  projectName,
  projectBpm,
  projectKey,
  sampleRate,
  onExport,
  onStatus,
}) => {
  const [presetId, setPresetId] = useState<string>(EXPORT_PRESETS[0].id);
  const [format, setFormat] = useState<DeliveryFormat>("wav24");
  const [bitrate, setBitrate] = useState<number>(192000);
  const [normalize, setNormalize] = useState<NormalizeMode>("off");
  const [targetLufs, setTargetLufs] = useState<number>(-14);
  const [truePeakDb, setTruePeakDb] = useState<number>(-1);
  const [dither, setDither] = useState<DitherMode>("tpdf");
  const [title, setTitle] = useState(projectName);
  const [artist, setArtist] = useState("CrateLab");
  const [album, setAlbum] = useState("");
  const [comment, setComment] = useState("");
  const [genre, setGenre] = useState("");
  const [namingTemplate, setNamingTemplate] = useState("{project}_{bpm}bpm_{format}");
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<ExportReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [localCaps, setLocalCaps] = useState<CapabilityReport | null>(capabilities);

  useEffect(() => {
    if (capabilities) setLocalCaps(capabilities);
  }, [capabilities]);

  useEffect(() => {
    if (open) {
      setError(null);
      setReport(null);
    }
  }, [open]);

  const preset = useMemo(() => findExportPreset(presetId), [presetId]);

  useEffect(() => {
    if (!preset) return;
    setFormat(preset.format);
    setNormalize(preset.normalize);
    setTargetLufs(preset.targetLufs ?? -14);
    setTruePeakDb(preset.truePeakDb);
    setDither(preset.dither);
    setNamingTemplate(preset.filenameTemplate);
    if (preset.bitrate) setBitrate(preset.bitrate);
  }, [preset]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void onProbe(sampleRate)
      .then((report) => {
        if (!cancelled) setLocalCaps(report);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, onProbe, sampleRate]);

  const capability = localCaps?.capabilities.find((item) => item.format === format);
  const formatAvailable = capability?.available ?? (format.startsWith("wav") || format.startsWith("flac"));

  const previewName = useMemo(
    () =>
      batchFilenames({
        template: namingTemplate,
        context: {
          project: projectName,
          bpm: projectBpm,
          key: projectKey,
          date: new Date().toISOString().slice(0, 10),
        },
        extension: capability?.extension ?? ".wav",
        count: 1,
      })[0],
    [namingTemplate, projectName, projectBpm, projectKey, capability]
  );

  const applyPreset = (id: string) => {
    setPresetId(id);
  };

  const handleExport = async () => {
    if (!formatAvailable) {
      setError(capability?.reason ?? "This format is not available in this browser.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const metadata: ExportMetadata = {
        ...defaultMetadata(title || projectName, {
          artist,
          album,
          comment,
          genre,
          copyright: `© ${new Date().getFullYear()} ${artist || "CrateLab"}`,
        }),
      };
      const result = await onExport({
        format,
        bitrate,
        metadata,
        normalize,
        targetLufs,
        truePeakDb,
        dither,
        filenameTemplate: namingTemplate,
        naming: { project: projectName, bpm: projectBpm, key: projectKey },
      });
      setReport(result);
      onStatus(
        `Exported ${FORMAT_LABELS[format]} · ${result.truePeakDb.toFixed(2)} dBTP · ${
          Number.isFinite(result.integratedLufs) ? `${result.integratedLufs.toFixed(1)} LUFS` : "silent"
        }`
      );
    } catch (err) {
      const message = String((err as Error)?.message || err);
      setError(message);
      onStatus(`⚠ Export failed: ${message}`);
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  return (
    <div className="cl-modal-backdrop" role="presentation" onMouseDown={onClose}>
      <div
        className="cl-export-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Export audio"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="cl-export-head">
          <h3>Delivery — export audio</h3>
          <button type="button" className="cl-btn cl-btn-xs" onClick={onClose}>
            Close
          </button>
        </header>

        <div className="cl-export-body">
          <section className="cl-export-section">
            <h4>Preset</h4>
            <div className="cl-export-presets">
              {EXPORT_PRESETS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`cl-btn cl-btn-xs ${presetId === item.id ? "cl-btn-active" : ""}`}
                  onClick={() => applyPreset(item.id)}
                  title={item.description}
                >
                  {item.name}
                </button>
              ))}
            </div>
            {preset && <p className="cl-analysis-muted">{preset.description}</p>}
          </section>

          <section className="cl-export-section">
            <h4>Format</h4>
            <div className="cl-export-formats">
              {(localCaps?.capabilities ?? []).map((item) => (
                <label
                  key={item.format}
                  className={`cl-export-format ${item.format === format ? "is-selected" : ""} ${
                    item.available ? "" : "is-unavailable"
                  }`}
                  title={item.reason ?? item.label}
                >
                  <input
                    type="radio"
                    name="export-format"
                    value={item.format}
                    checked={item.format === format}
                    disabled={!item.available}
                    onChange={() => setFormat(item.format)}
                  />
                  <span>{FORMAT_LABELS[item.format] ?? item.label}</span>
                  {!item.available && <em>unavailable</em>}
                  {item.available && item.realtime && <em>realtime</em>}
                </label>
              ))}
            </div>
            {!formatAvailable && capability?.reason && (
              <p className="cl-export-note" data-testid="export-blocker">
                {capability.reason}
              </p>
            )}
            {(format === "ogg" || format === "aac") && (
              <label className="cl-export-field">
                <span>Bitrate (kbps)</span>
                <input
                  type="number"
                  min={64}
                  max={512}
                  step={32}
                  value={Math.round(bitrate / 1000)}
                  onChange={(event) => setBitrate(Math.max(64, Math.min(512, Number(event.target.value))) * 1000)}
                />
              </label>
            )}
          </section>

          <section className="cl-export-section">
            <h4>Level</h4>
            <div className="cl-export-row">
              <label className="cl-export-field">
                <span>Normalize</span>
                <select value={normalize} onChange={(event) => setNormalize(event.target.value as NormalizeMode)}>
                  {NORMALIZE_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              {normalize === "lufs" && (
                <label className="cl-export-field">
                  <span>Target LUFS</span>
                  <input
                    type="number"
                    min={-30}
                    max={-5}
                    step={0.5}
                    value={targetLufs}
                    onChange={(event) => setTargetLufs(Number(event.target.value))}
                  />
                </label>
              )}
              <label className="cl-export-field">
                <span>True-peak ceiling (dBTP)</span>
                <input
                  type="number"
                  min={-6}
                  max={0}
                  step={0.1}
                  value={truePeakDb}
                  onChange={(event) => setTruePeakDb(Number(event.target.value))}
                />
              </label>
              <label className="cl-export-field">
                <span>Dither</span>
                <select value={dither} onChange={(event) => setDither(event.target.value as DitherMode)}>
                  {DITHER_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </section>

          <section className="cl-export-section">
            <h4>Metadata</h4>
            <div className="cl-export-row">
              <label className="cl-export-field">
                <span>Title</span>
                <input value={title} onChange={(event) => setTitle(event.target.value)} />
              </label>
              <label className="cl-export-field">
                <span>Artist</span>
                <input value={artist} onChange={(event) => setArtist(event.target.value)} />
              </label>
            </div>
            <div className="cl-export-row">
              <label className="cl-export-field">
                <span>Album</span>
                <input value={album} onChange={(event) => setAlbum(event.target.value)} />
              </label>
              <label className="cl-export-field">
                <span>Genre</span>
                <input value={genre} onChange={(event) => setGenre(event.target.value)} />
              </label>
            </div>
            <label className="cl-export-field">
              <span>Comment</span>
              <input value={comment} onChange={(event) => setComment(event.target.value)} />
            </label>
            <label className="cl-export-field">
              <span>Filename template</span>
              <input
                value={namingTemplate}
                onChange={(event) => setNamingTemplate(event.target.value)}
                placeholder="{project}_{bpm}bpm_{date}"
              />
            </label>
            <p className="cl-analysis-muted" data-testid="export-filename-preview">
              {previewName}
            </p>
            <p className="cl-analysis-muted">
              Tokens: {"{project} {bpm} {key} {date} {index} {total} {name} {format}"}
            </p>
          </section>

          {report && (
            <section className="cl-export-section cl-export-report" data-testid="export-report">
              <h4>Report</h4>
              <dl className="cl-analysis-facts">
                <div>
                  <dt>True peak</dt>
                  <dd>{report.truePeakDb.toFixed(2)} dBTP</dd>
                </div>
                <div>
                  <dt>Loudness</dt>
                  <dd>
                    {Number.isFinite(report.integratedLufs) ? `${report.integratedLufs.toFixed(1)} LUFS` : "silent"}
                  </dd>
                </div>
                <div>
                  <dt>Limiter</dt>
                  <dd>{report.limiterGainReductionDb.toFixed(2)} dB GR</dd>
                </div>
                <div>
                  <dt>Dither</dt>
                  <dd>{report.dither}</dd>
                </div>
                <div>
                  <dt>Size</dt>
                  <dd>{(report.bytes / 1024 / 1024).toFixed(2)} MB</dd>
                </div>
                <div>
                  <dt>Encoder</dt>
                  <dd>
                    {report.encoder}
                    {report.realtime ? " (realtime)" : ""}
                  </dd>
                </div>
              </dl>
              {report.notes.length > 0 && (
                <ul className="cl-analysis-list">
                  {report.notes.map((note) => (
                    <li key={note} className="cl-analysis-muted">
                      {note}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {error && (
            <p className="cl-export-error" role="alert">
              {error}
            </p>
          )}
        </div>

        <footer className="cl-export-actions">
          <button type="button" className="cl-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="cl-btn cl-btn-primary"
            onClick={handleExport}
            disabled={busy || !formatAvailable}
            data-testid="export-submit"
          >
            {busy ? "Rendering & encoding…" : `Export ${FORMAT_LABELS[format]}`}
          </button>
        </footer>
      </div>
    </div>
  );
};

export type { ExportPreset };
