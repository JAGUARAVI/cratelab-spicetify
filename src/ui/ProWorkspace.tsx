import React from "react";

export type ProTab = "video" | "surround" | "loops" | "controllers";

const TABS: Array<{ id: ProTab; label: string; hint: string }> = [
  { id: "video", label: "Video", hint: "Import picture, sync to transport, export audio for video" },
  { id: "surround", label: "Surround / Ambisonic", hint: "Multichannel WAV export with masks and AmbiX" },
  { id: "loops", label: "Loop Library", hint: "Local loop import, tags and audition" },
  { id: "controllers", label: "Controllers", hint: "MIDI presets, learn and monitor" },
];

export interface ProWorkspaceProps {
  active: ProTab;
  onTab: (tab: ProTab) => void;
  video: React.ReactNode;
  surround: React.ReactNode;
  loops: React.ReactNode;
  controllers: React.ReactNode;
}

/** Shell for the pro extras: video, surround/ambisonic, loops and controllers. */
export const ProWorkspace: React.FC<ProWorkspaceProps> = ({
  active,
  onTab,
  video,
  surround,
  loops,
  controllers,
}) => {
  return (
    <div className="cl-pro-workspace">
      <div className="cl-pro-subtabs" role="tablist" aria-label="Pro workspaces">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            role="tab"
            id={`cl-pro-tab-${tab.id}`}
            aria-selected={active === tab.id}
            aria-controls={`cl-pro-panel-${tab.id}`}
            className={`cl-pro-subtab ${active === tab.id ? "active" : ""}`}
            onClick={() => onTab(tab.id)}
            title={tab.hint}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        className="cl-pro-panel"
        id={`cl-pro-panel-${active}`}
        role="tabpanel"
        aria-labelledby={`cl-pro-tab-${active}`}
      >
        {active === "video" && video}
        {active === "surround" && surround}
        {active === "loops" && loops}
        {active === "controllers" && controllers}
      </div>
    </div>
  );
};
