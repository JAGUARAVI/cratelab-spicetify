/**
 * Ctrl/Cmd+K command palette — fuzzy search over every primary action, with
 * recent history, grouped results and full keyboard navigation.
 *
 * Combobox pattern: the input keeps DOM focus the whole time and points at the
 * active option through aria-activedescendant, which is what screen readers and
 * IMEs expect from a filterable list.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CommandDef, filterCommands, highlightRanges } from "./commands";
import { useFocusTrap } from "./focusTrap";
import { useOverlayLock } from "./overlayLock";

interface CommandPaletteProps {
  open: boolean;
  commands: CommandDef[];
  recentCommandIds: string[];
  onClose: () => void;
  onRun: (command: CommandDef) => void;
}

type Entry =
  | { kind: "header"; label: string; key: string }
  | { kind: "command"; command: CommandDef; selectableIndex: number };

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  commands,
  recentCommandIds,
  onClose,
  onRun,
}) => {
  useOverlayLock(open);
  const trapRef = useFocusTrap<HTMLDivElement>(open);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  const results = useMemo(() => filterCommands(commands, query), [commands, query]);

  // When the query is empty, recently used commands float to the top — and the
  // active index follows that order, so ArrowDown starts from the first recent.
  const recents = useMemo(() => {
    if (query.trim()) return [] as CommandDef[];
    return recentCommandIds
      .map((id) => commands.find((c) => c.id === id))
      .filter((c): c is CommandDef => Boolean(c) && c!.enabled !== false);
  }, [commands, recentCommandIds, query]);

  const selectable = useMemo(() => {
    const recentIds = new Set(recents.map((c) => c.id));
    const rest = results.filter((c) => !recentIds.has(c.id));
    return [...recents, ...rest].filter((c) => c.enabled !== false);
  }, [recents, results]);

  const activeCommand = selectable[Math.min(activeIndex, Math.max(0, selectable.length - 1))] || null;

  const entries = useMemo<Entry[]>(() => {
    const out: Entry[] = [];
    const indexById = new Map<string, number>();
    selectable.forEach((command, index) => indexById.set(command.id, index));

    if (recents.length > 0) {
      out.push({ kind: "header", label: "Recent", key: "hdr-recent" });
      recents.forEach((command) => {
        const idx = indexById.get(command.id);
        if (idx !== undefined) out.push({ kind: "command", command, selectableIndex: idx });
      });
    }

    const shown = new Set(
      out.filter((e) => e.kind === "command").map((e) => (e as Extract<Entry, { kind: "command" }>).command.id)
    );
    let lastCategory = "";
    results.forEach((command) => {
      if (shown.has(command.id)) return;
      if (command.category !== lastCategory) {
        lastCategory = command.category;
        out.push({ kind: "header", label: command.category, key: `hdr-${command.category}` });
      }
      const idx = indexById.get(command.id) ?? 0;
      out.push({ kind: "command", command, selectableIndex: idx });
    });
    return out;
  }, [results, selectable, recents]);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    setQuery("");
    setActiveIndex(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => {
      window.clearTimeout(timer);
      restoreFocusRef.current?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open || !activeCommand) return;
    const node = listRef.current?.querySelector<HTMLElement>(
      `[data-command-id="${activeCommand.id}"]`
    );
    node?.scrollIntoView({ block: "nearest" });
  }, [activeCommand, open]);

  // Escape works even if focus somehow leaves the input.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  const runActive = useCallback(() => {
    if (!activeCommand || activeCommand.enabled === false) return;
    onRun(activeCommand);
    onClose();
  }, [activeCommand, onClose, onRun]);

  const onInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const count = selectable.length;
    if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) {
      e.preventDefault();
      setActiveIndex((i) => (count === 0 ? 0 : (i + 1) % count));
      return;
    }
    if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) {
      e.preventDefault();
      setActiveIndex((i) => (count === 0 ? 0 : (i - 1 + count) % count));
      return;
    }
    if (e.key === "Home" && !e.shiftKey) {
      e.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (e.key === "End" && !e.shiftKey) {
      e.preventDefault();
      setActiveIndex(Math.max(0, count - 1));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      runActive();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  if (!open) return null;

  const activeId = activeCommand ? `cl-cmd-opt-${activeCommand.id}` : undefined;

  return (
    <div
      className="cl-palette-layer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="cl-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        ref={trapRef}
      >
        <div className="cl-palette-search">
          <svg
            className="cl-palette-glyph"
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <line x1="16.5" y1="16.5" x2="21" y2="21" />
          </svg>
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-haspopup="listbox"
            aria-controls="cl-palette-list"
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            aria-label="Search commands"
            className="cl-palette-input"
            placeholder="Search actions, tabs, transport, slices, FX…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
            spellCheck={false}
            autoComplete="off"
          />
          <button className="cl-palette-esc" onClick={onClose} aria-label="Close command palette">
            Esc
          </button>
        </div>

        <div className="cl-palette-list" id="cl-palette-list" role="listbox" ref={listRef} aria-label="Commands">
          {entries.length === 0 && (
            <div className="cl-palette-empty">
              <div className="cl-palette-empty-title">No commands match “{query}”</div>
              <div className="cl-palette-empty-body">
                Try “slice”, “capture”, “export”, “drums”, “mute” or a tab name.
              </div>
            </div>
          )}
          {entries.map((entry) => {
            if (entry.kind === "header") {
              return (
                <div className="cl-palette-group" role="presentation" aria-hidden="true" key={entry.key}>
                  {entry.label}
                </div>
              );
            }
            const { command, selectableIndex } = entry;
            const disabled = command.enabled === false;
            const active = activeCommand?.id === command.id;
            return (
              <div
                key={`${command.category}-${command.id}`}
                id={`cl-cmd-opt-${command.id}`}
                data-command-id={command.id}
                role="option"
                aria-selected={active}
                aria-disabled={disabled || undefined}
                className={`cl-palette-item ${active ? "active" : ""} ${disabled ? "disabled" : ""}`}
                onMouseMove={() => {
                  if (!disabled && selectableIndex !== activeIndex) setActiveIndex(selectableIndex);
                }}
                onClick={() => {
                  if (disabled) return;
                  onRun(command);
                  onClose();
                }}
              >
                <span className="cl-palette-cat">{command.category}</span>
                <span className="cl-palette-title">{renderHighlighted(command.title, query)}</span>
                {command.state && <span className="cl-palette-state">{command.state}</span>}
                {command.shortcut && <kbd className="cl-palette-key">{command.shortcut}</kbd>}
              </div>
            );
          })}
        </div>

        <div className="cl-palette-footer">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> navigate
          </span>
          <span>
            <kbd>↵</kbd> run
          </span>
          <span>
            <kbd>esc</kbd> close
          </span>
          <span className="cl-palette-count">
            {selectable.length} action{selectable.length === 1 ? "" : "s"}
          </span>
        </div>
      </div>
    </div>
  );
};

function renderHighlighted(text: string, query: string): React.ReactNode {
  const ranges = highlightRanges(text, query);
  if (ranges.length === 0) return text;
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((range, i) => {
    if (range.start > cursor) parts.push(text.slice(cursor, range.start));
    parts.push(
      <mark className="cl-palette-mark" key={i}>
        {text.slice(range.start, range.end)}
      </mark>
    );
    cursor = range.end;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}
