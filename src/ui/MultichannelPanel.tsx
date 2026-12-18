import React, { useCallback, useState } from "react";
import { TimeSignature } from "../types";
import {
  AMBISONIC_NOTE,
  CHANNEL_LAYOUTS,
  getChannelLayout,
  channelMaskForLayout,
} from "../audio/multichannelWav";
import { beatsPerBar, normalizeTimeSignature } from "../arrangement/meter";

/**
 * Multichannel / ambisonic delivery panel. The layout list, channel mask and
 * channel order are shown verbatim so the export can be verified against the
 * file rather than trusted blindly.
 */

export interface MultichannelExportInfo {
  layoutId: string;
  label: string;
  channels: number;
  mask: number;
  bitDepth: number;
  bytes: number;
  sampleRate: number;
  durationSec: number;
  warnings: string[];
}

export interface MultichannelPanelProps {
  bpm: number;
  bars: number;
  timeSignature: TimeSignature;
  /** Exact song duration under the tempo map; falls back to fixed BPM. */
  durationSec?: number;
  sampleRate: number;
  onExport: (layoutId: string, bitDepth: 16 | 24 | 32) => Promise<unknown> | unknown;
  lastExport?: MultichannelExportInfo | null;
  statusMessage?: string;
}

export const MultichannelPanel: React.FC<MultichannelPanelProps> = ({
  bpm,
  bars,
  timeSignature,
  durationSec: durationOverride,
  sampleRate,
  onExport,
  lastExport,
  statusMessage,
}) => {
  const [layoutId, setLayoutId] = useState<string>("5.1");
  const [bitDepth, setBitDepth] = useState<16 | 24 | 32>(24);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sig = normalizeTimeSignature(timeSignature);
  const layout = getChannelLayout(layoutId);
  const totalBeats = Math.max(1, bars * beatsPerBar(sig));
  const durationSec =
    durationOverride !== undefined && Number.isFinite(durationOverride) && durationOverride >= 0
      ? durationOverride
      : (totalBeats * 60) / Math.max(1, bpm);

  const exportNow = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await onExport(layout.id, bitDepth);
    } catch (err) {
      setError(String((err as Error)?.message || err));
    } finally {
      setBusy(false);
    }
  }, [bitDepth, layout.id, onExport]);

  return (
    <div className="cl-surround-panel">
      <div className="cl-surround-head">
        <div>
          <h3>Multichannel &amp; ambisonic delivery</h3>
          <p>
            Open standards only: RIFF WAVE_FORMAT_EXTENSIBLE with the correct speaker mask, or AmbiX (ACN/SN3D)
            B-format for 1st–3rd order. Speaker layouts are derived from the stereo master with a documented
            matrix upmix.
          </p>
        </div>
        <div className="cl-surround-summary">
          <span>{layout.label}</span>
          <strong>{layout.channels} ch</strong>
          <code>mask 0x{channelMaskForLayout(layout).toString(16)}</code>
          <span>
            {sampleRate} Hz · {bitDepth === 32 ? "32-bit float" : `${bitDepth}-bit PCM`}
          </span>
        </div>
      </div>

      <div className="cl-surround-controls">
        <label>
          Channel layout
          <select
            className="cl-select"
            value={layoutId}
            onChange={(event) => setLayoutId(event.target.value)}
            aria-label="Channel layout"
          >
            <optgroup label="Speaker layouts">
              {CHANNEL_LAYOUTS.filter((entry) => !entry.ambisonic).map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label} — {entry.channels} ch (0x{entry.mask.toString(16)})
                </option>
              ))}
            </optgroup>
            <optgroup label="Ambisonic (AmbiX, open)">
              {CHANNEL_LAYOUTS.filter((entry) => entry.ambisonic).map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label} — {entry.channels} ch
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <label>
          Bit depth
          <select
            className="cl-select"
            value={bitDepth}
            onChange={(event) => setBitDepth(Number(event.target.value) as 16 | 24 | 32)}
            aria-label="Multichannel bit depth"
          >
            <option value={16}>16-bit PCM</option>
            <option value={24}>24-bit PCM</option>
            <option value={32}>32-bit float</option>
          </select>
        </label>
        <button className="cl-btn cl-btn-primary" onClick={() => void exportNow()} disabled={busy}>
          {busy ? "Rendering multichannel…" : `Export ${layout.channels}-channel WAV`}
        </button>
      </div>

      <div className="cl-surround-channels">
        {layout.speakers.map((speaker, index) => (
          <span key={`${speaker}-${index}`} className="cl-surround-channel">
            <em>{index + 1}</em>
            {speaker}
          </span>
        ))}
      </div>

      {layout.ambisonic ? (
        <div className="cl-surround-note ambisonic">
          <strong>AmbiX B-format:</strong> ACN channel order, SN3D normalization, {layout.ambisonic.order}
          {layout.ambisonic.order === 1 ? "st" : layout.ambisonic.order === 2 ? "nd" : "rd"}-order. {AMBISONIC_NOTE}
        </div>
      ) : (
        <div className="cl-surround-note">
          The stereo master is matrix-upmixed: L/R direct, center from the mid component, LFE from an 80 Hz
          low-pass, surrounds from delayed side energy and heights from the high band. This is an honest upmix, not
          a discrete object mix.
        </div>
      )}

      <div className="cl-surround-note warn">
        <strong>Dolby Atmos limitation:</strong> object-based Atmos authoring, RMU rendering and Dolby certification
        are proprietary and not available in CrateLab. Use this open multichannel/ambisonic path instead.
      </div>

      <div className="cl-surround-meta">
        Song length {durationSec.toFixed(2)}s · {totalBeats} beats · {sig.numerator}/{sig.denominator}
        {durationOverride !== undefined ? " · tempo map applied" : ` · ${bpm} BPM`}
      </div>

      {error && (
        <div className="cl-video-error" role="alert">
          Multichannel export failed: {error}
        </div>
      )}
      {(statusMessage || lastExport) && (
        <div className="cl-surround-result" role="status">
          {statusMessage && <div>{statusMessage}</div>}
          {lastExport && (
            <ul>
              <li>
                <strong>{lastExport.label}</strong>: {lastExport.channels} channels, mask 0x
                {lastExport.mask.toString(16)}, {lastExport.bitDepth === 32 ? "32-bit float" : `${lastExport.bitDepth}-bit`},{" "}
                {lastExport.sampleRate} Hz, {(lastExport.bytes / 1024 / 1024).toFixed(2)} MB
              </li>
              {lastExport.warnings.map((warning, index) => (
                <li key={`${warning}-${index}`}>{warning}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
