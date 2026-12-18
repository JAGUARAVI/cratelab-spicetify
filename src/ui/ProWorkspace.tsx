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
  const focusTab = (id: ProTab) => {
    if (typeof document === "undefined") return;
    document.getElementById(`cl-pro-tab-${id}`)?.focus();
  };
  return (
    <div className="cl-pro-workspace">
      <div
        className="cl-pro-subtabs"
        role="tablist"
        aria-label="Pro workspaces"
        onKeyDown={(event) => {
          const index = TABS.findIndex((tab) => tab.id === active);
          if (index < 0) return;
          let next = index;
          if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
          else if (event.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
          else if (event.key === "Home") next = 0;
          else if (event.key === "End") next = TABS.length - 1;
          else return;
          event.preventDefault();
          const nextTab = TABS[next].id;
          onTab(nextTab);
          focusTab(nextTab);
        }}
      >
        {TABS.map((tab) => (
          <button
            key={tab.id}
            role="tab"
            id={`cl-pro-tab-${tab.id}`}
            aria-selected={active === tab.id}
            aria-controls={`cl-pro-panel-${tab.id}`}
            tabIndex={active === tab.id ? 0 : -1}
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
