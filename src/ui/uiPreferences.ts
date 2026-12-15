/**
 * Lightweight, dependency-free UI preference store for CrateLab.
 *
 * Everything here is presentation-only: accents, motion, contrast, dismissed
 * tips, recent palette commands and remembered panel sizes. Audio/project state
 * never lives here, so a corrupt or missing preference blob can always be
 * replaced by defaults without risking a session.
 */

import { useEffect, useState } from "react";

export type AccentId = "spotify" | "violet" | "cyan" | "amber" | "rose";

export const ACCENTS: { id: AccentId; label: string; swatch: string }[] = [
  { id: "spotify", label: "Spotify Green", swatch: "#1ed760" },
  { id: "violet", label: "Violet", swatch: "#a78bfa" },
  { id: "cyan", label: "Cyan", swatch: "#38bdf8" },
  { id: "amber", label: "Amber", swatch: "#fbbf24" },
  { id: "rose", label: "Rose", swatch: "#fb7185" },
];

export interface UiPreferences {
  accent: AccentId;
  reducedMotion: boolean;
  highContrast: boolean;
  onboardingDone: boolean;
  dismissedTips: string[];
  recentCommands: string[];
  collapsed: Record<string, boolean>;
}

const PREFS_KEY = "cratelab.ui.prefs.v1";
const PANELS_KEY = "cratelab.ui.panels.v1";

export const DEFAULT_PREFERENCES: UiPreferences = {
  accent: "spotify",
  reducedMotion: false,
  highContrast: false,
  onboardingDone: false,
  dismissedTips: [],
  recentCommands: [],
  collapsed: {},
};

const hasStorage = () =>
  typeof window !== "undefined" && typeof window.localStorage !== "undefined";

/**
 * Defensive merge: a corrupt, partial or hostile localStorage blob must never
 * break the shell. Unknown keys are dropped, bad types fall back to defaults.
 */
export function sanitizePreferences(raw: unknown): UiPreferences {
  const parsed = (raw && typeof raw === "object" ? raw : {}) as Partial<UiPreferences>;
  const accent = ACCENTS.some((a) => a.id === parsed.accent)
    ? (parsed.accent as AccentId)
    : DEFAULT_PREFERENCES.accent;
  return {
    accent,
    reducedMotion: parsed.reducedMotion === true,
    highContrast: parsed.highContrast === true,
    onboardingDone: parsed.onboardingDone === true,
    dismissedTips: Array.isArray(parsed.dismissedTips)
      ? parsed.dismissedTips.filter((t): t is string => typeof t === "string").slice(0, 40)
      : [],
    recentCommands: Array.isArray(parsed.recentCommands)
      ? parsed.recentCommands.filter((t): t is string => typeof t === "string").slice(0, 8)
      : [],
    collapsed:
      parsed.collapsed && typeof parsed.collapsed === "object"
        ? Object.fromEntries(
            Object.entries(parsed.collapsed).filter((entry): entry is [string, boolean] =>
              typeof entry[1] === "boolean"
            )
          )
        : {},
  };
}

function readPreferences(): UiPreferences {
  if (!hasStorage()) return { ...DEFAULT_PREFERENCES };
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };
    return sanitizePreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

let current: UiPreferences = readPreferences();
const listeners = new Set<() => void>();

function commit(next: UiPreferences) {
  current = next;
  if (hasStorage()) {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(current));
    } catch {
      /* quota / private mode — preferences simply do not persist */
    }
  }
  applyAppearance(current);
  listeners.forEach((fn) => fn());
}

function applyAppearance(prefs: UiPreferences) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.setAttribute("data-cl-accent", prefs.accent);
  root.setAttribute("data-cl-motion", prefs.reducedMotion ? "reduced" : "full");
  root.setAttribute("data-cl-contrast", prefs.highContrast ? "high" : "normal");
}

export function getPreferences(): UiPreferences {
  return current;
}

export function updatePreferences(
  patch: Partial<UiPreferences> | ((prev: UiPreferences) => Partial<UiPreferences>)
): UiPreferences {
  const delta = typeof patch === "function" ? patch(current) : patch;
  commit({ ...current, ...delta });
  return current;
}

/** Push a command id to the front of the recents list (deduped, capped). */
export function pushRecentCommand(id: string) {
  const recent = [id, ...current.recentCommands.filter((r) => r !== id)].slice(0, 6);
  updatePreferences({ recentCommands: recent });
}

export function dismissTip(id: string) {
  if (current.dismissedTips.includes(id)) return;
  updatePreferences({ dismissedTips: [...current.dismissedTips, id] });
}

export function resetDismissedTips() {
  updatePreferences({ dismissedTips: [] });
}

export function isCollapsed(id: string, fallback = false): boolean {
  return current.collapsed[id] ?? fallback;
}

export function setCollapsed(id: string, collapsed: boolean) {
  updatePreferences({ collapsed: { ...current.collapsed, [id]: collapsed } });
}

export function useUiPreferences(): UiPreferences {
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => force((n) => n + 1);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return current;
}

/* ------------------------------------------------------------------ */
/* Panel sizes — kept in a separate blob so the frequent drag commits   */
/* never touch preference listeners (and therefore never re-render the  */
/* whole AppShell while dragging).                                      */
/* ------------------------------------------------------------------ */

function readPanels(): Record<string, number> {
  if (!hasStorage()) return {};
  try {
    const raw = window.localStorage.getItem(PANELS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, number] =>
        typeof entry[1] === "number" && Number.isFinite(entry[1])
      )
    );
  } catch {
    return {};
  }
}

const panels: Record<string, number> = readPanels();

export function readPanelSize(key: string, fallback: number): number {
  const value = panels[key];
  return typeof value === "number" ? value : fallback;
}

export function writePanelSize(key: string, value: number) {
  panels[key] = Math.round(value);
  if (!hasStorage()) return;
  try {
    window.localStorage.setItem(PANELS_KEY, JSON.stringify(panels));
  } catch {
    /* ignore */
  }
}

export function resetPanelSizes() {
  Object.keys(panels).forEach((key) => delete panels[key]);
  if (hasStorage()) {
    try {
      window.localStorage.removeItem(PANELS_KEY);
    } catch {
      /* ignore */
    }
  }
  listeners.forEach((fn) => fn());
}

// Reflect persisted appearance on first import of this module.
applyAppearance(current);
