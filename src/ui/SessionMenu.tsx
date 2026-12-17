/**
 * SessionMenu — saved sessions grouped by version family.
 *
 * A flat list of every autosaved/named version gets unreadable fast, so the
 * menu shows one row per name (latest version) and puts older versions behind a
 * per-group History disclosure. Naming a group is driven by an optional
 * `versionGroup`; sessions without one fall back to a normalized project name
 * (case/whitespace-insensitive, trailing "v2"/"(v2)" stripped).
 *
 * This component never deletes silently: delete buttons only invoke the parent
 * callbacks, which own confirmation and persistence.
 */

import React, { useEffect, useState } from "react";
import type { SavedSessionMeta } from "../store/persistence";
import { BRIDGE_URL } from "../bridge/spotifyBridge";

/** Alias kept for callers that build richer local session view-models. */
export type SessionMenuEntry = SavedSessionMeta;

export interface SessionMenuProps {
  sessions: SessionMenuEntry[];
  onLoad: (id: string) => void;
  onDelete: (id: string) => void;
  onDeleteGroup?: (key: string) => void;
  /** Short summary label for dense toolbars (still lists every version). */
  compact?: boolean;
}

interface GroupedVersion {
  session: SessionMenuEntry;
  version: number;
}

interface SessionGroup {
  key: string;
  latest: SessionMenuEntry;
  latestVersion: number;
  versions: GroupedVersion[];
}

interface FormattedTime {
  text: string;
  iso?: string;
}

const VERSION_SUFFIX = /[\s\-–—]*[\(\[]?\bv(?:er(?:sion)?)?\.?\s*\d+[\)\]]?\s*$/i;

function finiteSavedAt(session: SavedSessionMeta): number {
  return Number.isFinite(session.savedAt) ? session.savedAt : 0;
}

function normalizeName(name: string): string {
  const base = (name || "").trim().toLowerCase().replace(/\s+/g, " ");
  return base.replace(VERSION_SUFFIX, "").trim() || base || "untitled";
}

function groupKey(session: SessionMenuEntry): string {
  const explicit = typeof session.versionGroup === "string" ? session.versionGroup.trim() : "";
  return explicit || normalizeName(session.name);
}

function formatTime(timestamp: number): FormattedTime {
  const date = new Date(timestamp);
  if (!Number.isFinite(timestamp) || Number.isNaN(date.getTime())) {
    return { text: "Unknown date" };
  }
  return { text: date.toLocaleString(), iso: date.toISOString() };
}

function barBpmWav(session: SavedSessionMeta): string[] {
  return [
    `${session.bars} ${session.bars === 1 ? "bar" : "bars"}`,
    `${session.bpm} BPM`,
    session.hasAudio ? "WAV" : "No WAV",
  ];
}

function groupSessions(sessions: SessionMenuEntry[]): SessionGroup[] {
  const byKey = new Map<string, SessionMenuEntry[]>();
  for (const session of sessions) {
    const key = groupKey(session);
    const list = byKey.get(key);
    if (list) list.push(session);
    else byKey.set(key, [session]);
  }

  const groups: SessionGroup[] = [];
  for (const [key, list] of byKey) {
    const ascending = [...list].sort((a, b) => finiteSavedAt(a) - finiteSavedAt(b));
    const versions = ascending.map((session, index) => {
      const explicit = session.version;
      const version =
        typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0
          ? Math.round(explicit)
          : index + 1;
      return { session, version };
    });
    // Newest version first for display, but keep the derived vN numbers stable.
    versions.sort(
      (a, b) => b.version - a.version || finiteSavedAt(b.session) - finiteSavedAt(a.session)
    );
    const latest = versions[0];
    groups.push({
      key,
      latest: latest.session,
      latestVersion: latest.version,
      versions,
    });
  }

  groups.sort((a, b) => finiteSavedAt(b.latest) - finiteSavedAt(a.latest));
  return groups;
}

export const SessionMenu: React.FC<SessionMenuProps> = ({
  sessions,
  onLoad,
  onDelete,
  onDeleteGroup,
  compact = false,
}) => {
  const safeSessions = Array.isArray(sessions) ? sessions : [];
  const groups = groupSessions(safeSessions);
  const totalVersions = safeSessions.length;
  const nameCount = groups.length;
  const [storageDir, setStorageDir] = useState("");
  const [storageBusy, setStorageBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`${BRIDGE_URL}/sessions/info`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((info) => {
        if (!cancelled && info?.ok && typeof info.dir === "string") setStorageDir(info.dir);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleChangeStorageDir = async () => {
    if (storageBusy) return;
    const next = window.prompt(
      "Persistent session storage folder (existing sessions and audio are copied; nothing is deleted):",
      storageDir || ""
    );
    if (!next || !next.trim()) return;
    setStorageBusy(true);
    try {
      const res = await fetch(`${BRIDGE_URL}/sessions/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dir: next.trim(), copyExisting: true }),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok || !payload?.ok) {
        throw new Error(payload?.error || `HTTP ${res.status}`);
      }
      setStorageDir(payload.dir || next.trim());
      window.alert(`Session storage folder changed to:\n${payload.dir || next.trim()}\n\nExisting sessions were copied, not moved.`);
    } catch (err: any) {
      window.alert(`Could not change storage folder: ${err?.message || err}`);
    } finally {
      setStorageBusy(false);
    }
  };

  return (
    <details className="cl-session-menu cl-session-menu--popover">
      <summary className="cl-session-summary">
        {compact
          ? `Sessions (${totalVersions})`
          : `Sessions (${totalVersions} versions · ${nameCount} names)`}
      </summary>

      <div className="cl-session-popover">
      {groups.length === 0 ? (
        <p className="cl-session-empty">No saved sessions yet.</p>
      ) : (
        <div className="cl-session-groups">
          {groups.map((group) => {
            const latestTime = formatTime(finiteSavedAt(group.latest));
            const latestMeta = barBpmWav(group.latest);
            return (
              <div
                className="cl-session-group"
                key={group.key}
                role="group"
                aria-label={`${group.latest.name} — ${group.versions.length} ${
                  group.versions.length === 1 ? "version" : "versions"
                }`}
              >
                <div className="cl-session-group-head">
                  <div className="cl-session-group-title">
                    <span className="cl-session-group-name" title={group.latest.name}>
                      {group.latest.name}
                    </span>
                    <span className="cl-session-version-pill">{`v${group.latestVersion}`}</span>
                    {group.versions.length > 1 ? (
                      <span className="cl-session-group-latest">latest</span>
                    ) : null}
                  </div>

                  <div className="cl-session-group-meta">
                    {latestMeta.map((part) => (
                      <span key={part}>{part}</span>
                    ))}
                    <time dateTime={latestTime.iso} title={latestTime.text}>
                      {latestTime.text}
                    </time>
                  </div>

                  <div className="cl-session-actions">
                    <button
                      type="button"
                      className="cl-btn cl-btn-sm cl-session-action-load"
                      onClick={() => onLoad(group.latest.id)}
                      aria-label={`Load ${group.latest.name} version ${group.latestVersion}`}
                      title={`Load "${group.latest.name}" v${group.latestVersion}`}
                    >
                      Load
                    </button>
                    <button
                      type="button"
                      className="cl-btn cl-btn-sm cl-btn-ghost-danger cl-session-action-delete"
                      onClick={() => onDelete(group.latest.id)}
                      aria-label={`Delete ${group.latest.name} version ${group.latestVersion}`}
                      title={`Delete "${group.latest.name}" v${group.latestVersion}`}
                    >
                      Delete
                    </button>
                    {onDeleteGroup && group.versions.length > 1 ? (
                      <button
                        type="button"
                        className="cl-btn cl-btn-sm cl-btn-ghost-danger cl-session-action-delete-group"
                        onClick={() => onDeleteGroup(group.key)}
                        aria-label={`Delete all versions of ${group.latest.name}`}
                        title="Delete every version in this group — the app asks for confirmation"
                      >
                        Delete all versions
                      </button>
                    ) : null}
                  </div>
                </div>

                {group.versions.length > 1 ? (
                  <details className="cl-session-history">
                    <summary className="cl-session-history-summary">
                      {`History (${group.versions.length} versions)`}
                    </summary>
                    <div className="cl-session-version-list">
                      {group.versions.map(({ session, version }, index) => {
                        const time = formatTime(finiteSavedAt(session));
                        const meta = barBpmWav(session);
                        const isLatest = index === 0;
                        return (
                          <div
                            className="cl-session-version"
                            key={`${session.id}-${version}-${index}`}
                          >
                            <span className="cl-session-version-badge">{`v${version}`}</span>
                            <div className="cl-session-version-info">
                              <span className="cl-session-version-name" title={session.name}>
                                {session.name}
                                {isLatest ? (
                                  <span className="cl-session-version-latest"> (latest)</span>
                                ) : null}
                              </span>
                              <span className="cl-session-version-meta">
                                {meta.map((part) => (
                                  <span key={part}>{part}</span>
                                ))}
                                <time dateTime={time.iso} title={time.text}>
                                  {time.text}
                                </time>
                              </span>
                            </div>
                            <div className="cl-session-actions">
                              <button
                                type="button"
                                className="cl-btn cl-btn-xs cl-session-action-load"
                                onClick={() => onLoad(session.id)}
                                aria-label={`Load ${session.name} version ${version}`}
                                title={`Load "${session.name}" v${version}`}
                              >
                                Load
                              </button>
                              <button
                                type="button"
                                className="cl-btn cl-btn-xs cl-btn-ghost-danger cl-session-action-delete"
                                onClick={() => onDelete(session.id)}
                                aria-label={`Delete ${session.name} version ${version}`}
                                title={`Delete "${session.name}" v${version}`}
                              >
                                Delete
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </details>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
      {storageDir ? (
        <div
          className="cl-session-storage"
          style={{
            marginTop: 8,
            paddingTop: 8,
            borderTop: "1px solid rgba(255,255,255,0.08)",
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
            fontSize: 11,
            opacity: 0.9,
          }}
        >
          <span title="Sessions and audio are saved on disk, outside Spotify's IndexedDB">
            Storage: <code>{storageDir}</code>
          </span>
          <button
            type="button"
            className="cl-btn cl-btn-xs"
            onClick={() => void handleChangeStorageDir()}
            disabled={storageBusy}
            title="Choose another persistent folder for sessions and audio"
          >
            {storageBusy ? "Changing…" : "Change folder…"}
          </button>
        </div>
      ) : null}
      </div>
    </details>
  );
};
