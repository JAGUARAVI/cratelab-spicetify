/**
 * Help & settings drawer. One place for: how the studio flows, the shortcut
 * reference, templates, appearance/accessibility settings and live system
 * status. Non-modal, so the transport and pads stay usable while it is open.
 */

import React, { useMemo, useRef, useState } from "react";
import { ACCENTS, updatePreferences, useUiPreferences, resetDismissedTips } from "./uiPreferences";
import { ProjectTemplate, TemplateId } from "./templates";
import { SHORTCUT_GROUPS } from "./shortcuts";
import { ResizeHandle } from "./layout";
import { TemplateCards } from "./EmptyState";
import { announce } from "./a11y";

type HelpTab = "guide" | "shortcuts" | "templates" | "settings";

const TABS: { id: HelpTab; label: string }[] = [
  { id: "guide", label: "Guide" },
  { id: "shortcuts", label: "Shortcuts" },
  { id: "templates", label: "Templates" },
  { id: "settings", label: "Settings" },
];

const GLOSSARY: { term: string; body: string }[] = [
  { term: "Sensitivity", body: "How aggressively transient detection splits the sample. Higher = more chops, including noise." },
  { term: "Speed", body: "Global playback rate of the sliced buffer (0.5× half-time to 1.5× sped up). Pitch follows unless a slice is pitch-locked." },
  { term: "Swing", body: "Delays every second 16th. 0% is straight, 60%+ is a heavy MPC shuffle." },
  { term: "Stereo width", body: "0% mono (safe club check), 100% natural, 200% ultra-wide mid/side." },
  { term: "Dry / FX routing", body: "Dry sends the track straight to the master. FX n sends it through that FX bus graph." },
  { term: "Choke", body: "Silences the previous voice from the same choke group — how open hats and 808s stop cleanly." },
  { term: "Rec Keys", body: "Arms keystroke recording: pad hits become sequencer events on the selected sampler track." },
];

interface HelpPanelProps {
  open: boolean;
  onClose: () => void;
  templates: ProjectTemplate[];
  onApplyTemplate: (id: TemplateId) => void;
  onOpenTour: () => void;
  onOpenShortcuts: () => void;
  onResetLayout: () => void;
  bridgeOnline: boolean;
  agentConnected: boolean;
  keysLocked: boolean;
  trackCount: number;
  sliceCount: number;
  bpm: number;
  activeBusName: string;
}

export const HelpPanel: React.FC<HelpPanelProps> = ({
  open,
  onClose,
  templates,
  onApplyTemplate,
  onOpenTour,
  onOpenShortcuts,
  onResetLayout,
  bridgeOnline,
  agentConnected,
  keysLocked,
  trackCount,
  sliceCount,
  bpm,
  activeBusName,
}) => {
  const prefs = useUiPreferences();
  const [tab, setTab] = useState<HelpTab>("guide");
  const tabRefs = useRef<Map<HelpTab, HTMLButtonElement>>(new Map());

  const orderedTabs = useMemo(() => TABS, []);

  if (!open) return null;

  const focusTab = (index: number) => {
    const next = orderedTabs[(index + orderedTabs.length) % orderedTabs.length];
    setTab(next.id);
    tabRefs.current.get(next.id)?.focus();
  };

  return (
    <aside
      className="cl-help-panel"
      id="cl-help-panel"
      aria-labelledby="cl-help-title"
      data-tour="help-panel"
      tabIndex={-1}
    >
      <ResizeHandle
        storageKey="help.panel"
        cssVar="--cl-help-w"
        defaultSize={348}
        min={286}
        max={560}
        axis="x"
        invert
        label="Resize help panel"
        className="cl-help-resize"
      />
      <header className="cl-help-head">
        <div>
          <div className="cl-modal-kicker">CrateLab</div>
          <h2 className="cl-help-title" id="cl-help-title">Help &amp; settings</h2>
        </div>
        <button className="cl-icon-btn" onClick={onClose} aria-label="Close help panel">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <line x1="5" y1="5" x2="19" y2="19" />
            <line x1="19" y1="5" x2="5" y2="19" />
          </svg>
        </button>
      </header>

      <div
        className="cl-help-tabs"
        role="tablist"
        aria-label="Help sections"
        onKeyDown={(e) => {
          const index = orderedTabs.findIndex((t) => t.id === tab);
          if (e.key === "ArrowRight") {
            e.preventDefault();
            focusTab(index + 1);
          } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            focusTab(index - 1);
          } else if (e.key === "Home") {
            e.preventDefault();
            focusTab(0);
          } else if (e.key === "End") {
            e.preventDefault();
            focusTab(orderedTabs.length - 1);
          }
        }}
      >
        {orderedTabs.map((t) => (
          <button
            key={t.id}
            ref={(el) => {
              if (el) tabRefs.current.set(t.id, el);
              else tabRefs.current.delete(t.id);
            }}
            role="tab"
            id={`cl-help-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls="cl-help-panel-body"
            tabIndex={tab === t.id ? 0 : -1}
            className={`cl-help-tab ${tab === t.id ? "active" : ""}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div
        className="cl-help-body"
        role="tabpanel"
        id="cl-help-panel-body"
        aria-labelledby={`cl-help-tab-${tab}`}
        tabIndex={0}
      >
        {tab === "guide" && (
          <section className="cl-help-section">
            <h3 className="cl-help-h3">The four-step loop</h3>
            <ol className="cl-help-steps">
              <li>
                <strong>Get audio.</strong> Capture Spotify, import a file, or load the demo. Nothing is destructive —
                your original stays on disk.
              </li>
              <li>
                <strong>Chop it.</strong> Slice by transients or to the grid, trim markers, tune in the inspector.
              </li>
              <li>
                <strong>Arrange it.</strong> Record pad hits with Rec Keys, add drum and synth tracks, set a loop.
              </li>
              <li>
                <strong>Finish it.</strong> Shape the FX bus, export a chop or bounce the full arrangement to WAV.
              </li>
            </ol>
            <div className="cl-help-callout">
              <div className="cl-help-callout-title">Keyboard first</div>
              <p>
                Every primary action has a binding and is searchable in the palette. Press <kbd>Ctrl</kbd>+<kbd>K</kbd>{" "}
                to search, <kbd>?</kbd> for the reference.
              </p>
              <div className="cl-help-btn-row">
                <button className="cl-btn cl-btn-sm" onClick={onOpenShortcuts}>
                  Shortcut sheet
                </button>
                <button className="cl-btn cl-btn-sm" onClick={onOpenTour}>
                  Replay tour
                </button>
              </div>
            </div>

            <h3 className="cl-help-h3">Dense controls, decoded</h3>
            <dl className="cl-glossary">
              {GLOSSARY.map((entry) => (
                <div className="cl-glossary-row" key={entry.term}>
                  <dt>{entry.term}</dt>
                  <dd>{entry.body}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}

        {tab === "shortcuts" && (
          <section className="cl-help-section">
            <h3 className="cl-help-h3">Keyboard reference</h3>
            {SHORTCUT_GROUPS.map((group) => (
              <div className="cl-help-shortcut-group" key={group.id}>
                <div className="cl-help-shortcut-title">{group.title}</div>
                <ul className="cl-shortcut-list compact">
                  {group.items.map((item) => (
                    <li key={item.label} className="cl-shortcut-row">
                      <span className="cl-shortcut-keys">
                        {item.keys.map((key) => (
                          <kbd key={key}>{key}</kbd>
                        ))}
                      </span>
                      <span className="cl-shortcut-label">{item.label}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <button className="cl-btn cl-btn-sm" onClick={onOpenShortcuts}>
              Open searchable sheet
            </button>
          </section>
        )}

        {tab === "templates" && (
          <section className="cl-help-section">
            <h3 className="cl-help-h3">Start a new session</h3>
            <p className="cl-muted">
              Templates replace the current track list. Export or save a session first if you want to keep this one.
            </p>
            <TemplateCards
              templates={templates}
              onApply={(id) => {
                onApplyTemplate(id);
                onClose();
              }}
              compact
            />
          </section>
        )}

        {tab === "settings" && (
          <section className="cl-help-section">
            <h3 className="cl-help-h3">Appearance</h3>
            <div className="cl-setting">
              <div className="cl-setting-label" id="cl-accent-label">
                Accent colour
              </div>
              <div className="cl-accent-row" role="radiogroup" aria-labelledby="cl-accent-label">
                {ACCENTS.map((accent) => (
                  <button
                    key={accent.id}
                    role="radio"
                    aria-checked={prefs.accent === accent.id}
                    aria-label={accent.label}
                    title={accent.label}
                    className={`cl-accent-swatch ${prefs.accent === accent.id ? "active" : ""}`}
                    style={{ background: accent.swatch }}
                    onClick={() => updatePreferences({ accent: accent.id })}
                  >
                    <span className="cl-sr-only">{accent.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <ToggleRow
              label="High contrast"
              description="Stronger borders, brighter text and opaque surfaces."
              checked={prefs.highContrast}
              onChange={(v) => updatePreferences({ highContrast: v })}
            />
            <ToggleRow
              label="Reduced motion"
              description="Disables transitions, pulse animations and smooth scrolling."
              checked={prefs.reducedMotion}
              onChange={(v) => updatePreferences({ reducedMotion: v })}
            />

            <h3 className="cl-help-h3">Layout</h3>
            <div className="cl-help-btn-row">
              <button className="cl-btn cl-btn-sm" onClick={onResetLayout}>
                Reset panel sizes
              </button>
              <button
                className="cl-btn cl-btn-sm"
                onClick={() => {
                  resetDismissedTips();
                  announce("Contextual tips restored");
                }}
              >
                Restore tips
              </button>
            </div>

            <h3 className="cl-help-h3">Assistive tech</h3>
            <p className="cl-muted">
              Transport, capture, save and bounce events are announced through a live region. Use this to verify your
              screen reader is receiving them.
            </p>
            <button
              className="cl-btn cl-btn-sm"
              onClick={() => announce("CrateLab announcement test: transport is idle, project tempo is " + bpm + " BPM")}
            >
              Test announcement
            </button>

            <h3 className="cl-help-h3">Session</h3>
            <dl className="cl-status-list">
              <div>
                <dt>Audio bridge</dt>
                <dd className={bridgeOnline ? "ok" : "warn"}>{bridgeOnline ? "Online" : "Offline"}</dd>
              </div>
              <div>
                <dt>Agent hub</dt>
                <dd className={agentConnected ? "ok" : "warn"}>{agentConnected ? "Connected" : "Not connected"}</dd>
              </div>
              <div>
                <dt>Spotify keys</dt>
                <dd>{keysLocked ? "Locked to CrateLab" : "Passing through"}</dd>
              </div>
              <div>
                <dt>Project</dt>
                <dd>
                  {bpm} BPM · {trackCount} tracks · {sliceCount} chops
                </dd>
              </div>
              <div>
                <dt>Active FX bus</dt>
                <dd>{activeBusName}</dd>
              </div>
            </dl>
          </section>
        )}
      </div>
    </aside>
  );
};

const ToggleRow: React.FC<{
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}> = ({ label, description, checked, onChange }) => (
  <div className="cl-setting cl-toggle-row">
    <div>
      <div className="cl-setting-label">{label}</div>
      <div className="cl-setting-desc">{description}</div>
    </div>
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`cl-switch ${checked ? "on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span className="cl-switch-knob" aria-hidden="true" />
    </button>
  </div>
);
