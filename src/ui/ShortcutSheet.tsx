/**
 * Keyboard cheat-sheet (`?` or Ctrl+/). Filterable so it doubles as a
 * discoverable reference when you half-remember a binding.
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import { SHORTCUT_GROUPS } from "./shortcuts";
import { useFocusTrap } from "./focusTrap";
import { useOverlayLock } from "./overlayLock";

interface ShortcutSheetProps {
  open: boolean;
  onClose: () => void;
}

export const ShortcutSheet: React.FC<ShortcutSheetProps> = ({ open, onClose }) => {
  useOverlayLock(open);
  const trapRef = useFocusTrap<HTMLDivElement>(open);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    setQuery("");
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => {
      window.clearTimeout(timer);
      restoreFocusRef.current?.focus?.();
    };
  }, [open]);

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

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SHORTCUT_GROUPS;
    return SHORTCUT_GROUPS.map((group) => ({
      ...group,
      items: group.items.filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          item.keys.join(" ").toLowerCase().includes(q) ||
          (item.detail || "").toLowerCase().includes(q)
      ),
    })).filter((group) => group.items.length > 0);
  }, [query]);

  if (!open) return null;

  return (
    <div
      className="cl-modal-layer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="cl-modal cl-shortcut-sheet" role="dialog" aria-modal="true" aria-labelledby="cl-shortcuts-title" ref={trapRef}>
        <header className="cl-modal-head">
          <div>
            <div className="cl-modal-kicker">Reference</div>
            <h2 id="cl-shortcuts-title" className="cl-modal-title">
              Keyboard shortcuts
            </h2>
          </div>
          <button className="cl-icon-btn" onClick={onClose} aria-label="Close shortcuts">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <line x1="5" y1="5" x2="19" y2="19" />
              <line x1="19" y1="5" x2="5" y2="19" />
            </svg>
          </button>
        </header>

        <label className="cl-field">
          <span className="cl-sr-only">Filter shortcuts</span>
          <input
            ref={inputRef}
            className="cl-input"
            placeholder="Filter shortcuts — transport, slice, undo…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </label>

        <div className="cl-shortcut-groups">
          {groups.length === 0 && <p className="cl-muted">No shortcut matches “{query}”.</p>}
          {groups.map((group) => (
            <section className="cl-shortcut-group" key={group.id} aria-labelledby={`cl-sc-${group.id}`}>
              <h3 id={`cl-sc-${group.id}`} className="cl-shortcut-group-title">
                {group.title}
              </h3>
              <ul className="cl-shortcut-list">
                {group.items.map((item) => (
                  <li key={item.label} className="cl-shortcut-row">
                    <span className="cl-shortcut-keys">
                      {item.keys.map((key) => (
                        <kbd key={key}>{key}</kbd>
                      ))}
                    </span>
                    <span className="cl-shortcut-label">
                      {item.label}
                      {item.detail && <span className="cl-shortcut-detail">{item.detail}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <footer className="cl-modal-foot">
          <span className="cl-muted">Tip: press <kbd>Ctrl</kbd>+<kbd>K</kbd> to run any action by name.</span>
          <button className="cl-btn cl-btn-sm" onClick={onClose}>
            Close
          </button>
        </footer>
      </div>
    </div>
  );
};
