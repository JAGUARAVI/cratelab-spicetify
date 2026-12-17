/**
 * Shortcut data shared by the cheat-sheet, the help drawer and the command
 * palette hint column. Keep this the single source of truth so the documentation
 * cannot drift from the handler in AppShell.
 */

export interface ShortcutItem {
  keys: string[];
  label: string;
  detail?: string;
}

export interface ShortcutGroup {
  id: string;
  title: string;
  items: ShortcutItem[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    id: "global",
    title: "Global",
    items: [
      { keys: ["Ctrl", "K"], label: "Command palette", detail: "⌘K on macOS" },
      { keys: ["?"], label: "Keyboard shortcuts" },
      { keys: ["Ctrl", "/"], label: "Keyboard shortcuts" },
      { keys: ["Ctrl", "Z"], label: "Undo" },
      { keys: ["Ctrl", "Shift", "Z"], label: "Redo" },
      { keys: ["Ctrl", "S"], label: "Export project JSON" },
      { keys: ["Esc"], label: "Stop all voices / close overlay" },
    ],
  },
  {
    id: "transport",
    title: "Transport & arrangement",
    items: [
      { keys: ["Space"], label: "Play / pause — sampler tabs preview the sample" },
      { keys: ["Shift", "Space"], label: "Stop & return to loop start" },
      { keys: ["L"], label: "Toggle loop region", detail: "Sequencer tab" },
      { keys: ["M"], label: "Toggle metronome", detail: "Sequencer tab" },
    ],
  },
  {
    id: "sampler",
    title: "Sampling & slicing",
    items: [
      { keys: ["1–8", "Q–I", "A–K", "Z–,"], label: "Trigger slice pads" },
      { keys: ["Z–M", "Q–P"], label: "Chromatic notes", detail: "Chromatic mode" },
      { keys: ["1–8", "Q–I"], label: "Spotify cue points", detail: "Cue mode" },
      { keys: ["Shift", "Space"], label: "Lazy chop at playhead", detail: "While previewing" },
      { keys: ["Esc"], label: "Panic — stop every voice" },
    ],
  },
  {
    id: "a11y",
    title: "Keyboard & accessibility",
    items: [
      { keys: ["Tab"], label: "Move focus (visible ring)" },
      { keys: ["←", "→"], label: "Switch workspace tabs" },
      { keys: ["↑", "↓"], label: "Move through track list" },
      { keys: ["Enter"], label: "Select focused item" },
      { keys: ["Alt", "←", "→"], label: "Resize a focused divider" },
    ],
  },
];
