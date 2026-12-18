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
import { NODE_DEFINITIONS, FX_PRESETS, type ParamSpec } from "../audio/NodeDefinitions";
import {
  FX_CATEGORY_LABELS,
  FX_CATEGORY_ORDER,
  FX_MANUAL_ENTRIES,
  FX_MANUAL_RECIPES,
  FX_NODE_COUNT,
  FX_SIGNAL_FLOW_STEPS,
} from "./fxManual";
import type { NodeType } from "../types";
import { announce } from "./a11y";

type HelpTab = "guide" | "fx" | "shortcuts" | "templates" | "settings";

const TABS: { id: HelpTab; label: string }[] = [
  { id: "guide", label: "Guide" },
  { id: "fx", label: "FX Nodes" },
  { id: "shortcuts", label: "Shortcuts" },
  { id: "templates", label: "Templates" },
  { id: "settings", label: "Settings" },
];

const WORKSPACE_TABS: { tab: string; body: string }[] = [
  { tab: "Sampler", body: "Capture or import audio, slice it, tune chops, build multisample mappings and edit pads." },
  { tab: "Library", body: "Browse the built-in licensed sample packs, search by type/BPM/tags and load sounds into tracks." },
  { tab: "Analyze", body: "Detect BPM, beat grid, key, notes, drum lanes and groove; tag samples and build smart collections." },
  { tab: "Sequencer", body: "Arrange clips, drum/synth parts, song sections, automation, tempo lanes and the piano roll." },
  { tab: "Patterns", body: "Build named patterns, place pattern clips and launch scenes in the clip launcher." },
  { tab: "Score", body: "Read and edit the arrangement as notation, then round-trip MIDI, MusicXML or printable SVG." },
  { tab: "Pro", body: "Video sync, surround/ambisonic delivery, the local loop library and hardware controller presets." },
  { tab: "Mixer", body: "Balance channels, groups, VCAs, sends and returns; inspect meters and capture A/B mix snapshots." },
  { tab: "Node FX", body: "Build the Fusion-style effect graph per FX bus, with dynamics, creative nodes and modulation." },
  { tab: "Split", body: "Work on the waveform, slices and the selected sample beside the arrangement." },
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
  /** Optional deep-link target for docs/tests; normal open state uses the Guide. */
  initialTab?: HelpTab;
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
  initialTab = "guide",
}) => {
  const prefs = useUiPreferences();
  const [tab, setTab] = useState<HelpTab>(initialTab);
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
            <h3 className="cl-help-h3">Workspace tabs</h3>
            <p className="cl-muted">
              Every production surface is one tab away. Switch with the tab row under the top bar;
              the Sample panel folds automatically when you enter an arrangement or mixing view.
            </p>
            <div className="cl-help-tab-guide">
              {WORKSPACE_TABS.map((entry) => (
                <div className="cl-help-tab-guide-row" key={entry.tab}>
                  <strong>{entry.tab}</strong>
                  <span>{entry.body}</span>
                </div>
              ))}
            </div>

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

        {tab === "fx" && (
          <section className="cl-help-section cl-fx-manual">
            <h3 className="cl-help-h3">Fusion FX node manual</h3>
            <p className="cl-muted">
              Node FX processes the active FX bus. Tracks routed to a bus send their wet signal here;
              the graph shapes it and returns it to the song. This guide describes every node and its
              controls. For deeper reference, open <code>docs/FX-NODES.md</code> in the project.
            </p>

            <h3 className="cl-help-h3">How a graph flows</h3>
            <ol className="cl-help-steps">
              {FX_SIGNAL_FLOW_STEPS.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>

            <div className="cl-help-callout">
              <div className="cl-help-callout-title">Wet/Dry Merge (MRG)</div>
              <p>
                The two-input merge is for parallel processing. Patch dry audio into <strong>Input A</strong>{" "}
                (upper-left) and a processed duplicate into <strong>Input B</strong> (lower-left), then
                send the output onward. <strong>A ↔ B</strong> is equal-power: 0 = A only, 0.5 = equal
                blend, 1 = B only. Keep one path truly dry and the other genuinely processed to avoid
                comb filtering. For a single effect's internal blend, use that node's <strong>Wet Mix</strong>.
              </p>
            </div>

            <h3 className="cl-help-h3">Quick recipes</h3>
            <div className="cl-fx-help-recipes">
              {FX_MANUAL_RECIPES.map((recipe) => (
                <div className="cl-fx-help-recipe" key={recipe.name}>
                  <strong>{recipe.name}</strong>
                  <span>{recipe.steps}</span>
                </div>
              ))}
            </div>

            <h3 className="cl-help-h3">Node catalog ({FX_NODE_COUNT})</h3>
            {FX_CATEGORY_ORDER.map((category) => {
              const nodes = Object.values(NODE_DEFINITIONS).filter((def) => def.category === category);
              if (nodes.length === 0) return null;
              return (
                <div className="cl-fx-help-group" key={category}>
                  <div className="cl-fx-help-group-title">{FX_CATEGORY_LABELS[category]}</div>
                  {nodes.map((def) => {
                    const entry = FX_MANUAL_ENTRIES[def.type as NodeType];
                    if (!entry) return null;
                    return (
                      <details
                        className="cl-fx-help-node"
                        key={def.type}
                        open={def.type === "mixer"}
                      >
                        <summary>
                          <span className="cl-fx-badge" style={{ background: def.color }}>
                            {def.shortName}
                          </span>
                          <span className="cl-fx-help-node-name">{def.title}</span>
                          <span className="cl-fx-help-node-summary">{entry.summary}</span>
                        </summary>
                        <div className="cl-fx-help-node-body">
                          <p>{entry.use}</p>
                          {def.params.length > 0 ? (
                            <dl className="cl-fx-help-params">
                              {def.params.map((spec) => (
                                <div className="cl-fx-help-param" key={spec.key}>
                                  <dt>{spec.label}</dt>
                                  <dd>{paramDescription(spec)}</dd>
                                </div>
                              ))}
                            </dl>
                          ) : (
                            <p className="cl-muted">No parameters — this is a fixed input node.</p>
                          )}
                          {entry.tips && entry.tips.length > 0 ? (
                            <ul className="cl-fx-help-tips">
                              {entry.tips.map((tip) => (
                                <li key={tip}>{tip}</li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      </details>
                    );
                  })}
                </div>
              );
            })}

            <h3 className="cl-help-h3">Studio chains</h3>
            <ul className="cl-fx-help-presets">
              {FX_PRESETS.map((preset) => (
                <li key={preset.id}>
                  <strong>{preset.name}</strong>
                  <span>{preset.vibe}</span>
                </li>
              ))}
            </ul>

            <h3 className="cl-help-h3">Agent control</h3>
            <p className="cl-muted">
              MCP clients can add and edit nodes with <code>add_fx_node</code>, <code>update_fx_node</code>,{" "}
              <code>remove_fx_node</code> and <code>connect_fx_nodes</code> (use <code>toPort: 1</code> for
              Wet/Dry Merge Input B). Select the bus first with <code>select_fx_bus</code>.
            </p>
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


function paramDescription(spec: ParamSpec): string {
  if (spec.type === "range") {
    return `${spec.min ?? 0}–${spec.max ?? 1}${spec.unit ? ` ${spec.unit}` : ""} · default ${spec.defaultValue}`;
  }
  if (spec.type === "select") {
    const options = (spec.options || []).map((option) => option.label).join(" / ");
    return `${options} · default ${spec.defaultValue}`;
  }
  return `${spec.defaultValue ? "on" : "off"} by default`;
}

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
