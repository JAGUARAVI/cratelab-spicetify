import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LOOP_MARKETPLACE_NOTE,
  LoopEntry,
  LoopFilter,
  allLoopTags,
  deleteLoop,
  filterLoops,
  formatLoopDuration,
  getLoopBlob,
  importLoopFiles,
  isLoopStorageAvailable,
  listLoops,
  updateLoop,
} from "../library/loopLibrary";

/**
 * Local loop library. Imports real audio files (or a folder), derives BPM/key/
 * tags from filenames, persists metadata + audio in IndexedDB and auditions via
 * a local blob URL. "Add to project" decodes the stored blob and hands it to the
 * normal sampler-track path.
 */

export interface LoopLibraryPanelProps {
  projectBpm: number;
  getAudioContext: () => AudioContext;
  onAddToProject: (entry: LoopEntry, buffer: AudioBuffer) => void;
  onStatus?: (message: string) => void;
  /** Test/embedding override; when provided the panel skips its initial IDB load. */
  initialEntries?: LoopEntry[];
}

export const LoopLibraryPanel: React.FC<LoopLibraryPanelProps> = ({
  projectBpm,
  getAudioContext,
  onAddToProject,
  onStatus,
  initialEntries,
}) => {
  const [entries, setEntries] = useState<LoopEntry[]>(initialEntries || []);
  const [loading, setLoading] = useState(!initialEntries);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [sort, setSort] = useState<NonNullable<LoopFilter["sort"]>>("recent");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftBpm, setDraftBpm] = useState("");
  const [draftKey, setDraftKey] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setEntries(await listLoops());
    } catch (err) {
      setError(String((err as Error)?.message || err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialEntries) return;
    let cancelled = false;
    if (!isLoopStorageAvailable()) {
      setError("Local loop storage (IndexedDB) is unavailable in this environment. Loops cannot be saved.");
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }
    setLoading(true);
    listLoops()
      .then((rows) => {
        if (!cancelled) setEntries(rows);
      })
      .catch((err) => {
        if (!cancelled) setError(String((err as Error)?.message || err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialEntries]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = "";
        audioRef.current = null;
      }
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, []);

  const select = useCallback((entry: LoopEntry | null) => {
    setSelectedId(entry?.id || null);
    setDraftName(entry?.name || "");
    setDraftBpm(entry?.bpm !== undefined ? String(entry.bpm) : "");
    setDraftKey(entry?.key || "");
    setDraftTags(entry ? entry.tags.join(", ") : "");
  }, []);

  const selected = entries.find((entry) => entry.id === selectedId) || null;
  const tags = useMemo(() => allLoopTags(entries), [entries]);
  const filtered = useMemo(
    () =>
      filterLoops(entries, {
        query,
        tag: tag || undefined,
        favoritesOnly,
        sort,
      }),
    [entries, favoritesOnly, query, sort, tag]
  );

  const stopPreview = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewId(null);
  }, []);

  const preview = useCallback(
    async (entry: LoopEntry) => {
      if (previewId === entry.id) {
        stopPreview();
        return;
      }
      stopPreview();
      try {
        const blob = await getLoopBlob(entry.id);
        if (!blob) {
          setError(`Loop audio for "${entry.name}" is missing.`);
          return;
        }
        const url = URL.createObjectURL(blob);
        previewUrlRef.current = url;
        const audio = new Audio(url);
        audio.loop = true;
        audio.volume = 0.9;
        audio.onended = () => {
          if (previewUrlRef.current === url) {
            URL.revokeObjectURL(url);
            previewUrlRef.current = null;
          }
        };
        audioRef.current = audio;
        await audio.play();
        setPreviewId(entry.id);
      } catch (err) {
        setError(`Could not preview the loop: ${String((err as Error)?.message || err)}`);
      }
    },
    [previewId, stopPreview]
  );

  const importFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      setBusy(true);
      setError(null);
      try {
        const result = await importLoopFiles(files, async (file) => {
          const ctx = getAudioContext();
          const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
          return {
            durationSec: buffer.duration,
            sampleRate: buffer.sampleRate,
            channels: buffer.numberOfChannels,
          };
        });
        await refresh();
        onStatus?.(
          `Imported ${result.imported.length} loop${result.imported.length === 1 ? "" : "s"}${
            result.skipped.length ? ` · ${result.skipped.length} skipped` : ""
          }`
        );
        if (result.skipped.length > 0) {
          setError(result.skipped.map((item) => `${item.fileName}: ${item.reason}`).slice(0, 4).join(" · "));
        }
      } catch (err) {
        setError(String((err as Error)?.message || err));
      } finally {
        setBusy(false);
      }
    },
    [getAudioContext, onStatus, refresh]
  );

  const saveMetadata = useCallback(async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await updateLoop(selected.id, {
        name: draftName,
        bpm: draftBpm.trim() === "" ? undefined : Number(draftBpm),
        key: draftKey,
        tags: draftTags,
      });
      if (updated) {
        setEntries((prev) => prev.map((entry) => (entry.id === updated.id ? updated : entry)));
        select(updated);
        onStatus?.(`Updated loop "${updated.name}"`);
      }
    } catch (err) {
      setError(String((err as Error)?.message || err));
    } finally {
      setBusy(false);
    }
  }, [draftBpm, draftKey, draftName, draftTags, onStatus, select, selected]);

  const toggleFavorite = useCallback(async (entry: LoopEntry) => {
    try {
      const updated = await updateLoop(entry.id, { favorite: !entry.favorite });
      if (updated) setEntries((prev) => prev.map((row) => (row.id === updated.id ? updated : row)));
    } catch (err) {
      setError(String((err as Error)?.message || err));
    }
  }, []);

  const remove = useCallback(
    async (entry: LoopEntry) => {
      if (typeof window !== "undefined" && !window.confirm(`Delete "${entry.name}" from the local loop library?`)) {
        return;
      }
      setBusy(true);
      try {
        await deleteLoop(entry.id);
        if (previewId === entry.id) stopPreview();
        setEntries((prev) => prev.filter((row) => row.id !== entry.id));
        if (selectedId === entry.id) select(null);
        onStatus?.(`Deleted loop "${entry.name}"`);
      } catch (err) {
        setError(String((err as Error)?.message || err));
      } finally {
        setBusy(false);
      }
    },
    [onStatus, previewId, select, selectedId, stopPreview]
  );

  const addToProject = useCallback(
    async (entry: LoopEntry) => {
      setBusy(true);
      setError(null);
      try {
        const blob = await getLoopBlob(entry.id);
        if (!blob) throw new Error("The stored loop audio is missing.");
        const ctx = getAudioContext();
        const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
        onAddToProject(entry, buffer);
        onStatus?.(`Added "${entry.name}" to the project`);
      } catch (err) {
        setError(String((err as Error)?.message || err));
      } finally {
        setBusy(false);
      }
    },
    [getAudioContext, onAddToProject, onStatus]
  );

  return (
    <div className="cl-loops-panel">
      <div className="cl-loops-head">
        <div>
          <h3>Local loop library</h3>
          <p>{LOOP_MARKETPLACE_NOTE} Import loops or a whole folder; BPM, key and tags are inferred from the filename and editable.</p>
        </div>
        <div className="cl-pr-group">
          <button className="cl-btn cl-btn-primary" onClick={() => fileInputRef.current?.click()} disabled={busy}>
            Import loops…
          </button>
          <button className="cl-btn" onClick={() => folderInputRef.current?.click()} disabled={busy}>
            Import folder…
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*"
            multiple
            hidden
            data-testid="loop-file-input"
            onChange={(event) => {
              const files = Array.from(event.target.files || []);
              event.currentTarget.value = "";
              void importFiles(files);
            }}
          />
          <input
            ref={folderInputRef}
            type="file"
            multiple
            hidden
            // Chromium (Spotify) supports directory picking.
            {...({ webkitdirectory: "" } as Record<string, string>)}
            data-testid="loop-folder-input"
            onChange={(event) => {
              const files = Array.from(event.target.files || []);
              event.currentTarget.value = "";
              void importFiles(files);
            }}
          />
        </div>
      </div>

      <div className="cl-loops-filters">
        <input
          className="cl-input"
          type="search"
          placeholder="Search loops, tags, key…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Search local loops"
        />
        <select className="cl-select cl-select-xs" value={tag} onChange={(event) => setTag(event.target.value)} aria-label="Loop tag filter">
          <option value="">All tags</option>
          {tags.map((entry) => (
            <option key={entry.tag} value={entry.tag}>
              {entry.tag} ({entry.count})
            </option>
          ))}
        </select>
        <select
          className="cl-select cl-select-xs"
          value={sort}
          onChange={(event) => setSort(event.target.value as NonNullable<LoopFilter["sort"]>)}
          aria-label="Loop sort"
        >
          <option value="recent">Recent</option>
          <option value="name">Name</option>
          <option value="bpm">BPM</option>
          <option value="duration">Duration</option>
        </select>
        <label className="cl-video-inline">
          <input type="checkbox" checked={favoritesOnly} onChange={(event) => setFavoritesOnly(event.target.checked)} />
          Favorites
        </label>
        <span className="cl-loops-count">
          {filtered.length} / {entries.length}
        </span>
      </div>

      <div className="cl-loops-body">
        <div className="cl-loops-list" role="listbox" aria-label="Local loop library">
          {loading && <div className="cl-loops-empty">Loading loops…</div>}
          {!loading && filtered.length === 0 && (
            <div className="cl-loops-empty">
              {entries.length === 0
                ? "No local loops yet. Import audio files or a folder of loops."
                : "No loops match these filters."}
            </div>
          )}
          {filtered.map((entry) => (
            <div
              key={entry.id}
              role="option"
              aria-selected={selectedId === entry.id}
              tabIndex={0}
              className={`cl-loop-row ${selectedId === entry.id ? "selected" : ""} ${
                previewId === entry.id ? "previewing" : ""
              }`}
              onClick={() => select(entry)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  select(entry);
                }
              }}
            >
              <button
                className={`cl-loop-fav ${entry.favorite ? "on" : ""}`}
                title={entry.favorite ? "Remove from favorites" : "Add to favorites"}
                aria-label={entry.favorite ? "Remove from favorites" : "Add to favorites"}
                onClick={(event) => {
                  event.stopPropagation();
                  void toggleFavorite(entry);
                }}
              >
                ★
              </button>
              <div className="cl-loop-main">
                <span className="cl-loop-name">{entry.name}</span>
                <span className="cl-loop-meta">
                  {entry.bpm ? `${entry.bpm} BPM` : "— BPM"} · {entry.key || "— key"} ·{" "}
                  {formatLoopDuration(entry.durationSec)} · {entry.channels}ch
                </span>
              </div>
              <div className="cl-loop-tags">
                {entry.tags.slice(0, 3).map((value) => (
                  <span key={value} className="cl-chip">
                    {value}
                  </span>
                ))}
              </div>
              <div className="cl-loop-actions">
                <button
                  className="cl-btn cl-btn-xs"
                  onClick={(event) => {
                    event.stopPropagation();
                    void preview(entry);
                  }}
                >
                  {previewId === entry.id ? "Stop" : "Preview"}
                </button>
                <button
                  className="cl-btn cl-btn-xs cl-btn-primary"
                  onClick={(event) => {
                    event.stopPropagation();
                    void addToProject(entry);
                  }}
                  disabled={busy}
                >
                  To project
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="cl-loops-inspector">
          <span className="cl-mini-label">LOOP DETAILS</span>
          {!selected && <p className="cl-score-hint">Select a loop to edit its name, BPM, key and tags.</p>}
          {selected && (
            <div className="cl-loop-detail-grid">
              <label>
                Name
                <input value={draftName} onChange={(event) => setDraftName(event.target.value)} aria-label="Loop name" />
              </label>
              <label>
                BPM
                <input
                  type="number"
                  min={40}
                  max={300}
                  value={draftBpm}
                  onChange={(event) => setDraftBpm(event.target.value)}
                  aria-label="Loop BPM"
                />
              </label>
              <label>
                Key
                <input value={draftKey} onChange={(event) => setDraftKey(event.target.value)} aria-label="Loop key" />
              </label>
              <label className="cl-loop-tags-input">
                Tags
                <input value={draftTags} onChange={(event) => setDraftTags(event.target.value)} aria-label="Loop tags" />
              </label>
              <div className="cl-loop-detail-actions">
                <button className="cl-btn cl-btn-primary" onClick={() => void saveMetadata()} disabled={busy}>
                  Save metadata
                </button>
                <button className="cl-btn cl-btn-danger" onClick={() => void remove(selected)} disabled={busy}>
                  Delete
                </button>
              </div>
              <div className="cl-loop-fileinfo">
                {selected.fileName} · {(selected.sizeBytes / 1024 / 1024).toFixed(2)} MB ·{" "}
                {selected.sampleRate || "?"} Hz
              </div>
            </div>
          )}
          <div className="cl-loops-project-bpm">
            Project tempo {projectBpm} BPM · loop tempo changes the project tempo when added.
          </div>
        </div>
      </div>

      {error && (
        <div className="cl-loops-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
};
