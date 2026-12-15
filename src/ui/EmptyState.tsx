/**
 * Templates, empty states and loading feedback.
 *
 * The empty state is the first thing a new user sees, so it doubles as the
 * template picker: four named starting points, plus the two "bring your own
 * audio" paths (capture / import).
 */

import React from "react";
import { ProjectTemplate, TemplateId } from "./templates";

interface TemplateCardsProps {
  templates: ProjectTemplate[];
  onApply: (id: TemplateId) => void;
  compact?: boolean;
}

export const TemplateCards: React.FC<TemplateCardsProps> = ({ templates, onApply, compact }) => (
  <div className={`cl-template-grid ${compact ? "compact" : ""}`}>
    {templates.map((template) => (
      <article className="cl-template-card" key={template.id}>
        <header className="cl-template-head">
          <h3 className="cl-template-name">{template.name}</h3>
          <span className="cl-template-bpm">{template.bpm} BPM</span>
        </header>
        <div className="cl-template-tagline">{template.tagline}</div>
        <p className="cl-template-desc">{template.description}</p>
        <div className="cl-template-tags">
          {template.tags.map((tag) => (
            <span className="cl-tag" key={tag}>
              {tag}
            </span>
          ))}
        </div>
        <button
          className="cl-btn cl-btn-sm cl-btn-primary cl-template-cta"
          onClick={() => onApply(template.id)}
          aria-label={`Start a new ${template.name} session, ${template.bpm} BPM, ${template.bars} bars`}
        >
          Use template
        </button>
      </article>
    ))}
  </div>
);

interface EmptyStateProps {
  templates: ProjectTemplate[];
  bridgeOnline: boolean;
  busy: boolean;
  /** True when tracks/drums/synths already exist and only audio is missing. */
  hasArrangement?: boolean;
  onApplyTemplate: (id: TemplateId) => void;
  onLoadDemo: () => void;
  onImport: () => void;
  onCapture: () => void;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  templates,
  bridgeOnline,
  busy,
  hasArrangement = false,
  onApplyTemplate,
  onLoadDemo,
  onImport,
  onCapture,
}) => (
  <div
    className="cl-empty-state"
    role="region"
    aria-label={hasArrangement ? "Sampler is empty" : "Start a session"}
  >
    <header className="cl-empty-head">
      <div className="cl-modal-kicker">{hasArrangement ? "Sampler" : "New session"}</div>
      <h2 className="cl-empty-title">{hasArrangement ? "Add a sample" : "Load a sample"}</h2>
      <p className="cl-empty-sub">
        {hasArrangement
          ? "Your drums and synths are ready — the sampler just needs audio. Capture a phrase, import a file, or load the demo to chop. Templates below replace the arrangement."
          : "Start from a template, load the demo loop, or capture the Spotify track that is playing. Every track below is editable — nothing is committed until you export."}
      </p>
    </header>

    <TemplateCards templates={templates} onApply={onApplyTemplate} />

    <div className="cl-empty-paths">
      <button className="cl-empty-path" onClick={onLoadDemo}>
        <span className="cl-empty-path-title">Load demo loop</span>
        <span className="cl-empty-path-sub">16 chopped beats, ready to play</span>
      </button>
      <button className="cl-empty-path" onClick={onImport}>
        <span className="cl-empty-path-title">Import audio file</span>
        <span className="cl-empty-path-sub">WAV, MP3, or drag a file onto the waveform</span>
      </button>
      <button className="cl-empty-path" onClick={onCapture} disabled={busy}>
        <span className="cl-empty-path-title">Capture Spotify</span>
        <span className="cl-empty-path-sub">
          {bridgeOnline ? "Bridge online — record the live phrase" : "Needs the local bridge (npm run bridge)"}
        </span>
      </button>
    </div>
  </div>
);

/* ------------------------------------------------------------------ */
/* Loading skeletons                                                   */
/* ------------------------------------------------------------------ */

export const Skeleton: React.FC<{ width?: string; height?: number; radius?: number }> = ({
  width = "100%",
  height = 10,
  radius = 4,
}) => <span className="cl-skeleton" style={{ width, height, borderRadius: radius }} aria-hidden="true" />;

export const LoadingOverlay: React.FC<{ label: string; hint?: string }> = ({ label, hint }) => (
  <div className="cl-loading-overlay" role="status" aria-live="polite">
    <div className="cl-loading-card">
      <div className="cl-loading-label">{label}</div>
      <div className="cl-loading-skeleton">
        <Skeleton width="82%" height={9} />
        <Skeleton width="64%" height={9} />
        <Skeleton width="73%" height={9} />
      </div>
      {hint && <div className="cl-loading-hint">{hint}</div>}
    </div>
  </div>
);
