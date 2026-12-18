import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DrumLaneId } from "../types";
import { libraryClient } from "./libraryClient";
import {
  ASSET_CATEGORIES,
  DRUM_LANE_IDS,
  DRUM_LANE_LABELS,
  LibraryFilter,
  LibrarySort,
  SampleAsset,
  SamplePack,
} from "./types";
import { licenseLabel, typeLabel } from "./manifest";

export interface SampleBrowserProps {
  /** Called after a decoded one-shot/loop is loaded into the sampler. */
  onSampleLoaded: (asset: SampleAsset, buffer: AudioBuffer) => void;
  /** Called after a kit is registered and the live drum bank switched. */
  onDrumKitLoaded: (asset: SampleAsset, kitName: string, loaded: number) => void;
  /** Called after a single sample is assigned to a drum lane. */
  onDrumLaneLoaded: (asset: SampleAsset, lane: DrumLaneId) => void;
  /** Status line in the app header. */
  onStatus?: (message: string) => void;
  /** Project tempo, used to highlight tempo-compatible loops. */
  projectBpm?: number;
}

type ViewMode = "list" | "grid";

const SORT_OPTIONS: Array<{ id: LibrarySort; label: string }> = [
  { id: "relevance", label: "Best match" },
  { id: "name", label: "Name A–Z" },
  { id: "type", label: "Type" },
  { id: "bpm", label: "BPM" },
  { id: "duration", label: "Duration" },
  { id: "recent", label: "Newest" },
];

const AUDIO_DRAG_TYPE = "application/x-dawgify-asset";

function formatBytes(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDuration(seconds: number | undefined): string {
  if (!seconds || seconds <= 0) return "—";
  if (seconds < 1) return `${Math.round(seconds * 1000)} ms`;
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return m > 0 ? `${m}:${s.toFixed(1).padStart(4, "0")}` : `${s.toFixed(2)} s`;
}

function formatCount(n: number): string {
  return n.toLocaleString();
}

// ---------------------------------------------------------------------------
// Small icons (kept local to avoid touching the shared icon set)
// ---------------------------------------------------------------------------

function Svg({
  children,
  size = 14,
  fill = "none",
}: {
  children: React.ReactNode;
  size?: number;
  fill?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fill}
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0 }}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const IconSearch = () => (
  <Svg>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.2-3.2" />
  </Svg>
);
const IconStar = ({ filled, size = 14 }: { filled?: boolean; size?: number }) => (
  <Svg size={size} fill={filled ? "currentColor" : "none"}>
    <path d="M12 3.6l2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z" />
  </Svg>
);
const IconPlay = ({ size = 13 }: { size?: number }) => (
  <Svg size={size} fill="currentColor">
    <path d="M7 4.5v15l13-7.5z" stroke="none" />
  </Svg>
);
const IconStop = ({ size = 13 }: { size?: number }) => (
  <Svg size={size} fill="currentColor">
    <rect x="6" y="6" width="12" height="12" rx="2" stroke="none" />
  </Svg>
);
const IconUpload = () => (
  <Svg>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <path d="M17 8l-5-5-5 5" />
    <path d="M12 3v12" />
  </Svg>
);
const IconFolder = () => (
  <Svg>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </Svg>
);
const IconManifest = () => (
  <Svg>
    <path d="M7 3h7l4 4v14H7z" />
    <path d="M14 3v5h4" />
    <path d="M9 13h7M9 17h5" />
  </Svg>
);
const IconTrash = () => (
  <Svg>
    <path d="M4 7h16M10 11v6M14 11v6" />
    <path d="M6 7l1 13h10l1-13" />
    <path d="M9 7V4h6v3" />
  </Svg>
);
const IconDownload = () => (
  <Svg>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <path d="M7 10l5 5 5-5" />
    <path d="M12 15V3" />
  </Svg>
);
const IconClose = () => (
  <Svg>
    <path d="M6 6l12 12M18 6L6 18" />
  </Svg>
);
const IconKit = () => (
  <Svg>
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="2.4" />
    <path d="M12 4v3M12 17v3M4 12h3M17 12h3" />
  </Svg>
);
const IconGrid = ({ size = 14 }: { size?: number }) => (
  <Svg size={size}>
    <rect x="4" y="4" width="7" height="7" rx="1.4" />
    <rect x="13" y="4" width="7" height="7" rx="1.4" />
    <rect x="4" y="13" width="7" height="7" rx="1.4" />
    <rect x="13" y="13" width="7" height="7" rx="1.4" />
  </Svg>
);
const IconList = ({ size = 14 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M5 7h14M5 12h14M5 17h10" />
  </Svg>
);

// ---------------------------------------------------------------------------
// Waveform preview
// ---------------------------------------------------------------------------

const PeakWave: React.FC<{
  peaks: number[];
  color?: string;
  height?: number;
  dim?: boolean;
  className?: string;
}> = ({ peaks, color = "#1ed760", height = 28, dim, className }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const parentWidth = canvas.parentElement?.clientWidth || 160;
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      const width = Math.max(24, parentWidth);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const mid = height / 2;
      // center guide
      ctx.globalAlpha = 0.18;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, mid + 0.5);
      ctx.lineTo(width, mid + 0.5);
      ctx.stroke();
      ctx.globalAlpha = dim ? 0.35 : 0.9;
      const bars = Math.max(1, Math.floor(width / 2.5));
      const step = width / bars;
      for (let i = 0; i < bars; i++) {
        const idx = Math.floor((i / bars) * peaks.length);
        const v = peaks[idx] ?? 0;
        const h = Math.max(1, v * (height - 3));
        ctx.fillStyle = color;
        ctx.fillRect(i * step + 0.4, mid - h / 2, Math.max(1, step - 0.9), h);
      }
      ctx.globalAlpha = 1;
    };
    draw();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && canvas.parentElement) {
      observer = new ResizeObserver(draw);
      observer.observe(canvas.parentElement);
    }
    return () => observer?.disconnect();
  }, [peaks, color, height, dim]);

  return (
    <canvas
      ref={canvasRef}
      className={`cl-lib-wave ${className || ""}`}
      style={{ height }}
      aria-hidden="true"
    />
  );
};

// ---------------------------------------------------------------------------
// Browser
// ---------------------------------------------------------------------------

export const SampleBrowser: React.FC<SampleBrowserProps> = ({
  onSampleLoaded,
  onDrumKitLoaded,
  onDrumLaneLoaded,
  onStatus,
  projectBpm,
}) => {
  const [version, setVersion] = useState(0);
  const [ready, setReady] = useState(() => libraryClient.isReady());
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<LibraryFilter["category"]>("all");
  const [packId, setPackId] = useState("");
  const [typeFilter, setTypeFilter] = useState<LibraryFilter["type"]>("all");
  const [keyFilter, setKeyFilter] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [bpmMin, setBpmMin] = useState("");
  const [bpmMax, setBpmMax] = useState("");
  const [sort, setSort] = useState<LibrarySort>("relevance");
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [selectedId, setSelectedId] = useState<string>("");
  const [collectionId, setCollectionId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "info" | "error" | "success"; text: string } | null>(
    null
  );
  const [showManager, setShowManager] = useState(false);
  const [importing, setImporting] = useState(false);
  const [managerBusy, setManagerBusy] = useState(false);
  const [storage, setStorage] = useState<{ usage?: number; quota?: number } | null>(null);
  const [laneTarget, setLaneTarget] = useState<DrumLaneId>("kick");
  const [laneDropHover, setLaneDropHover] = useState<DrumLaneId | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const manifestInputRef = useRef<HTMLInputElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const flash = useCallback(
    (kind: "info" | "error" | "success", text: string) => {
      setNotice({ kind, text });
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = window.setTimeout(() => {
        setNotice(null);
        noticeTimerRef.current = null;
      }, kind === "error" ? 9000 : 5000);
      if (kind !== "error") onStatus?.(text);
    },
    [onStatus]
  );

  useEffect(() => {
    let alive = true;
    libraryClient.onPreviewStateChange = (id) => {
      if (alive) setPreviewId(id);
    };
    const unsubscribe = libraryClient.subscribe(bump);
    const initPromise = libraryClient.init();
    // Built-ins are registered synchronously inside init(); show them now and
    // let imported packs/favorites appear when IndexedDB hydration completes.
    setReady(true);
    bump();
    initPromise
      .then(() => {
        if (alive) bump();
      })
      .catch((err) => {
        if (alive) {
          flash("error", `Library failed to initialize: ${String((err as Error)?.message || err)}`);
          setReady(true);
          bump();
        }
      });
    return () => {
      alive = false;
      unsubscribe();
      libraryClient.onPreviewStateChange = undefined;
      libraryClient.stopPreview();
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    };
  }, [bump, flash]);

  useEffect(() => {
    if (!showManager) return;
    let alive = true;
    libraryClient
      .getStorageEstimate()
      .then((est) => {
        if (alive) setStorage({ usage: est.usageBytes, quota: est.quotaBytes });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [showManager, version]);

  const filter = useMemo<LibraryFilter>(
    () => ({
      packId: packId || undefined,
      category,
      type: typeFilter,
      key: keyFilter || undefined,
      favoritesOnly,
      tags: tagFilter.length > 0 ? tagFilter : undefined,
      bpmMin: bpmMin.trim() ? Number(bpmMin) : undefined,
      bpmMax: bpmMax.trim() ? Number(bpmMax) : undefined,
      sort,
    }),
    [packId, category, typeFilter, keyFilter, favoritesOnly, tagFilter, bpmMin, bpmMax, sort]
  );

  // Auto-collections derived from stored sample analyses (BPM, key, role...).
  const collections = useMemo(() => {
    void version;
    return libraryClient.autoCollections();
  }, [version]);

  const activeCollection = useMemo(
    () => collections.find((match) => match.collection.id === collectionId) || null,
    [collections, collectionId]
  );

  // version is intentionally read so client mutations re-run the memo.
  const assets = useMemo(() => {
    void version;
    const list = libraryClient.searchSamples(query, filter);
    if (!collectionId) return list;
    const match = collections.find((entry) => entry.collection.id === collectionId);
    if (!match) return [];
    const allowed = new Set(match.items.map((item) => item.id));
    return list.filter((asset) => allowed.has(asset.id));
  }, [query, filter, version, collectionId, collections]);

  const packs = useMemo(() => {
    void version;
    return libraryClient.listPacks();
  }, [version]);

  const categoryCounts = useMemo(() => {
    void version;
    return libraryClient.categoryCounts();
  }, [version]);

  const stats = useMemo(() => {
    void version;
    return libraryClient.getStats();
  }, [version]);

  const types = useMemo(() => {
    void version;
    return libraryClient.listTypes();
  }, [version]);

  const keys = useMemo(() => {
    void version;
    return libraryClient.listKeys();
  }, [version]);

  const favorites = useMemo(() => {
    void version;
    return new Set(libraryClient.getFavorites());
  }, [version]);

  // Stable peak arrays per asset so 100+ row canvases only redraw when the
  // filtered list itself changes, not on every keystroke/hover.
  const peaksById = useMemo(() => {
    void version;
    const map = new Map<string, number[]>();
    for (const asset of assets) {
      map.set(asset.id, libraryClient.getPeaksSync(asset.id, 96));
    }
    return map;
  }, [assets, version]);

  const selected = useMemo(() => {
    const found = assets.find((a) => a.id === selectedId);
    if (found) return found;
    return assets[0];
  }, [assets, selectedId]);

  useEffect(() => {
    if (!selected) return;
    if (selected.id !== selectedId) setSelectedId(selected.id);
  }, [selected, selectedId]);

  // Clear filters helper
  const clearFilters = () => {
    setQuery("");
    setCategory("all");
    setPackId("");
    setTypeFilter("all");
    setKeyFilter("");
    setFavoritesOnly(false);
    setTagFilter([]);
    setBpmMin("");
    setBpmMax("");
    setSort("relevance");
  };

  const activeFilterCount =
    (category !== "all" ? 1 : 0) +
    (packId ? 1 : 0) +
    (typeFilter !== "all" ? 1 : 0) +
    (keyFilter ? 1 : 0) +
    (favoritesOnly ? 1 : 0) +
    tagFilter.length +
    (bpmMin ? 1 : 0) +
    (bpmMax ? 1 : 0);

  const handlePreview = useCallback(
    async (asset: SampleAsset) => {
      if (previewId === asset.id) {
        libraryClient.stopPreview();
        return;
      }
      setLoadingId(asset.id);
      try {
        await libraryClient.preview(asset.id, {
          loop: asset.type === "loop" || asset.type === "pad",
        });
      } catch (err) {
        flash("error", `${asset.name}: ${String((err as Error)?.message || err)}`);
        setPreviewId(null);
      } finally {
        setLoadingId(null);
      }
    },
    [previewId, flash]
  );

  const loadAsset = useCallback(
    async (asset: SampleAsset) => {
      if (asset.type === "drumkit") {
        setLoadingId(asset.id);
        try {
          const result = await libraryClient.loadDrumKit(asset.id);
          onDrumKitLoaded(asset, result.kitName, result.loaded);
          flash(
            result.missing.length > 0 ? "info" : "success",
            `Loaded kit "${asset.name}" (${result.loaded}/6 lanes)${
              result.missing.length ? ` — missing: ${result.missing.join(", ")}` : ""
            }`
          );
        } catch (err) {
          flash("error", String((err as Error)?.message || err));
        } finally {
          setLoadingId(null);
        }
        return;
      }
      if (!asset.userImported && asset.type !== "loop") {
        // one-shots and kit lanes may still be loaded into the sampler
      }
      setLoadingId(asset.id);
      try {
        const buffer = await libraryClient.getAudioBuffer(asset.id);
        onSampleLoaded(asset, buffer);
        flash("success", `Loaded "${asset.name}" into the Sampler`);
      } catch (err) {
        flash("error", `${asset.name}: ${String((err as Error)?.message || err)}`);
      } finally {
        setLoadingId(null);
      }
    },
    [flash, onDrumKitLoaded, onSampleLoaded]
  );

  const loadLane = useCallback(
    async (asset: SampleAsset, lane: DrumLaneId) => {
      setLoadingId(asset.id);
      try {
        await libraryClient.loadDrumLane(asset.id, lane);
        onDrumLaneLoaded(asset, lane);
        flash("success", `"${asset.name}" → ${DRUM_LANE_LABELS[lane]}`);
      } catch (err) {
        flash("error", String((err as Error)?.message || err));
      } finally {
        setLoadingId(null);
      }
    },
    [flash, onDrumLaneLoaded]
  );

  const toggleFavorite = useCallback(
    async (asset: SampleAsset) => {
      const next = await libraryClient.toggleFavorite(asset.id);
      flash("info", next ? `Added "${asset.name}" to favorites` : `Removed "${asset.name}" from favorites`);
      bump();
    },
    [bump, flash]
  );

  const handleFiles = useCallback(
    async (files: FileList | null, source: "files" | "folder") => {
      if (!files || files.length === 0) return;
      setImporting(true);
      try {
        const result = await libraryClient.importFilesOrFolder(files);
        const skipped = result.skipped.length;
        flash(
          result.persisted ? "success" : "error",
          `Imported ${result.added} sample${result.added === 1 ? "" : "s"} into "${result.pack.name}"${
            skipped ? ` (${skipped} skipped)` : ""
          }${result.warnings.length ? ` — ${result.warnings[0]}` : ""}`
        );
        setPackId(result.pack.id);
        setCategory("all");
        setFavoritesOnly(false);
        setSelectedId(result.pack.assets[0]?.id || "");
        if (source === "folder") setViewMode("list");
      } catch (err) {
        flash("error", String((err as Error)?.message || err));
      } finally {
        setImporting(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
        if (folderInputRef.current) folderInputRef.current.value = "";
        if (manifestInputRef.current) manifestInputRef.current.value = "";
      }
    },
    [flash]
  );

  const handleManifestFiles = useCallback(
    async (files: FileList | null) => {
      if (!files || files.length === 0) return;
      setImporting(true);
      try {
        const list = Array.from(files);
        const json = list.find((f) => /\.json$/i.test(f.name));
        if (!json) throw new Error("Select a pack .json manifest (optionally with its audio files).");
        const result = await libraryClient.importPackManifest(
          await json.text(),
          list.filter((f) => f !== json)
        );
        flash(
          result.persisted ? "success" : "error",
          `Imported pack "${result.pack.name}" (${result.added} samples)${
            result.skipped.length ? ` — ${result.skipped.length} assets skipped` : ""
          }`
        );
        setPackId(result.pack.id);
        setCategory("all");
        setSelectedId(result.pack.assets[0]?.id || "");
      } catch (err) {
        flash("error", String((err as Error)?.message || err));
      } finally {
        setImporting(false);
        if (manifestInputRef.current) manifestInputRef.current.value = "";
      }
    },
    [flash]
  );

  const deletePack = useCallback(
    async (pack: SamplePack) => {
      if (!window.confirm(`Delete imported pack "${pack.name}" and its local audio?`)) return;
      setManagerBusy(true);
      try {
        await libraryClient.deletePack(pack.id);
        flash("success", `Deleted "${pack.name}"`);
        if (packId === pack.id) setPackId("");
        bump();
      } catch (err) {
        flash("error", String((err as Error)?.message || err));
      } finally {
        setManagerBusy(false);
      }
    },
    [bump, flash, packId]
  );

  const clearImports = useCallback(async () => {
    if (!window.confirm("Delete ALL imported packs and reset local library preferences?")) return;
    setManagerBusy(true);
    try {
      await libraryClient.clearImportedPacks();
      flash("success", "All imported packs were removed.");
      setPackId("");
      bump();
    } catch (err) {
      flash("error", String((err as Error)?.message || err));
    } finally {
      setManagerBusy(false);
    }
  }, [bump, flash]);

  const downloadManifest = useCallback(
    (pack: SamplePack) => {
      try {
        const json = libraryClient.exportPackManifest(pack.id);
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${pack.id.replace(/[^a-z0-9._-]+/gi, "_")}.manifest.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch (err) {
        flash("error", String((err as Error)?.message || err));
      }
    },
    [flash]
  );

  useEffect(() => {
    if (!showManager) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowManager(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showManager]);

  const onRowKeyDown = (e: React.KeyboardEvent, asset: SampleAsset) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void loadAsset(asset);
    } else if (e.key === " ") {
      e.preventDefault();
      void handlePreview(asset);
    } else if (e.key.toLowerCase() === "f") {
      e.preventDefault();
      void toggleFavorite(asset);
    }
  };

  const selectedPeaks = useMemo(
    () => (selected ? libraryClient.getPeaksSync(selected.id, 140) : []),
    [selected, version]
  );
  const selectedFavorite = selected ? favorites.has(selected.id) : false;
  const selectedIsKit = selected?.type === "drumkit";
  const kitLaneEntries = useMemo(() => {
    if (!selected?.kitLanes) return [];
    return DRUM_LANE_IDS.map((lane) => {
      const id = selected.kitLanes?.[lane];
      const asset = id ? libraryClient.getAsset(id) : undefined;
      return { lane, asset };
    });
  }, [selected, version]);

  const packForSelected = selected ? packs.find((p) => p.pack.id === selected.packId) : undefined;
  const thirdPartyCredits = packs
    .flatMap(({ pack }) => pack.assets)
    .filter(
      (asset) =>
        asset.type !== "drumkit" &&
        asset.license !== "original" &&
        asset.license !== "user-import"
    )
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="cl-lib" aria-label="Sample library">
      {/* Sidebar: packs & categories */}
      <aside className="cl-lib-side">
        <div className="cl-lib-side-head">
          <div>
            <div className="cl-lib-title">Library</div>
            <div className="cl-lib-subtitle">
              {formatCount(stats.totalAssets)} samples · {stats.packCount} packs ·{" "}
              {formatBytes(stats.totalAudioBytes)}
            </div>
          </div>
          <button
            className="cl-lib-icon-btn"
            title="Pack manager & imports"
            aria-label="Open pack manager"
            onClick={() => setShowManager(true)}
          >
            <IconKit />
          </button>
        </div>

        <div className="cl-lib-side-scroll">
        <div className="cl-lib-side-section">
          <div className="cl-lib-section-label">Packs</div>
          <button
            className={`cl-lib-nav ${!packId ? "active" : ""}`}
            onClick={() => {
              setPackId("");
              setCategory("all");
            }}
          >
            <span>All samples</span>
            <span className="cl-lib-nav-count">{stats.totalAssets}</span>
          </button>
          <button
            className={`cl-lib-nav ${favoritesOnly ? "active" : ""}`}
            onClick={() => {
              setFavoritesOnly((v) => !v);
              setPackId("");
            }}
          >
            <span className="cl-lib-nav-label">
              <IconStar filled={favoritesOnly} size={12} /> Favorites
            </span>
            <span className="cl-lib-nav-count">{stats.favoriteCount}</span>
          </button>
          {packs.map(({ pack, assetCount, builtin }) => (
            <button
              key={pack.id}
              className={`cl-lib-nav cl-lib-nav-pack ${packId === pack.id ? "active" : ""}`}
              onClick={() => {
                setPackId(pack.id === packId ? "" : pack.id);
                setCategory("all");
                setFavoritesOnly(false);
              }}
              title={`${pack.name} — ${pack.assets.length} assets`}
            >
              <span className="cl-lib-nav-label">
                <span className={`cl-lib-pack-dot ${builtin ? "builtin" : "user"}`} />
                <span className="cl-lib-nav-text">{pack.name}</span>
              </span>
              <span className="cl-lib-nav-count">{assetCount}</span>
            </button>
          ))}
        </div>

        <div className="cl-lib-side-section">
          <div className="cl-lib-section-label">Categories</div>
          <button
            className={`cl-lib-nav ${category === "all" && !packId && !favoritesOnly ? "active" : ""}`}
            onClick={() => {
              setCategory("all");
              setPackId("");
              setFavoritesOnly(false);
            }}
          >
            <span>Everything</span>
            <span className="cl-lib-nav-count">{stats.totalAssets}</span>
          </button>
          {ASSET_CATEGORIES.map((cat) => {
            const count = categoryCounts[cat.id] || 0;
            if (count === 0) return null;
            return (
              <button
                key={cat.id}
                className={`cl-lib-nav ${category === cat.id && !packId ? "active" : ""}`}
                onClick={() => {
                  setCategory(cat.id);
                  setPackId("");
                  setFavoritesOnly(false);
                }}
              >
                <span>{cat.label}</span>
                <span className="cl-lib-nav-count">{count}</span>
              </button>
            );
          })}
        </div>

        {collections.length > 0 && (
          <div className="cl-lib-side-section">
            <div className="cl-lib-section-label">Smart collections</div>
            <button
              className={`cl-lib-nav ${collectionId === null ? "active" : ""}`}
              onClick={() => setCollectionId(null)}
              title="Show all samples again"
            >
              <span>All collections</span>
              <span className="cl-lib-nav-count">{stats.totalAssets}</span>
            </button>
            {collections.map((match) => (
              <button
                key={match.collection.id}
                className={`cl-lib-nav ${collectionId === match.collection.id ? "active" : ""}`}
                onClick={() =>
                  setCollectionId(collectionId === match.collection.id ? null : match.collection.id)
                }
                title={match.collection.description}
              >
                <span>{match.collection.name}</span>
                <span className="cl-lib-nav-count">{match.items.length}</span>
              </button>
            ))}
          </div>
        )}
        </div>

        <div className="cl-lib-side-actions">
          <button className="cl-lib-btn cl-lib-btn-primary" onClick={() => fileInputRef.current?.click()}>
            <IconUpload /> Import files
          </button>
          <button className="cl-lib-btn" onClick={() => folderInputRef.current?.click()}>
            <IconFolder /> Import folder
          </button>
          <button
            className="cl-lib-btn"
            onClick={() => manifestInputRef.current?.click()}
            title="Import a pack manifest, optionally with its audio files"
          >
            <IconManifest /> Import pack .json
          </button>
          <div className="cl-lib-license-note">
            Built-in audio is original synthesis plus licensed real recordings. Imports stay
            local (<code>user-import</code>) and are never redistributed.
          </div>
        </div>
      </aside>

      {/* Main list */}
      <main className="cl-lib-main">
        <div className="cl-lib-toolbar">
          <div className="cl-lib-search">
            <IconSearch />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search names, tags, packs, keys…"
              aria-label="Search samples"
              spellCheck={false}
            />
            {query && (
              <button
                className="cl-lib-clear"
                onClick={() => setQuery("")}
                aria-label="Clear search"
                title="Clear search"
              >
                <IconClose />
              </button>
            )}
          </div>

          <div className="cl-lib-filters">
            <select
              className="cl-select cl-lib-select"
              value={typeFilter || "all"}
              onChange={(e) => setTypeFilter(e.target.value as LibraryFilter["type"])}
              aria-label="Filter by sample type"
            >
              <option value="all">All types</option>
              {types.map((t) => (
                <option key={t} value={t}>
                  {typeLabel(t)}
                </option>
              ))}
            </select>

            <select
              className="cl-select cl-lib-select"
              value={keyFilter}
              onChange={(e) => setKeyFilter(e.target.value)}
              aria-label="Filter by musical key"
            >
              <option value="">Any key</option>
              {keys.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>

            <div className="cl-lib-bpm">
              <span className="cl-lib-bpm-label">BPM</span>
              <input
                type="number"
                min={20}
                max={300}
                placeholder="min"
                value={bpmMin}
                onChange={(e) => setBpmMin(e.target.value)}
                aria-label="Minimum BPM"
              />
              <span>–</span>
              <input
                type="number"
                min={20}
                max={300}
                placeholder="max"
                value={bpmMax}
                onChange={(e) => setBpmMax(e.target.value)}
                aria-label="Maximum BPM"
              />
            </div>

            <select
              className="cl-select cl-lib-select"
              value={sort}
              onChange={(e) => setSort(e.target.value as LibrarySort)}
              aria-label="Sort samples"
            >
              {SORT_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>

            <button
              className={`cl-lib-icon-btn ${favoritesOnly ? "active" : ""}`}
              onClick={() => setFavoritesOnly((v) => !v)}
              title={favoritesOnly ? "Show all samples" : "Show favorites only"}
              aria-label="Toggle favorites filter"
            >
              <IconStar filled={favoritesOnly} size={14} />
            </button>

            <div className="cl-lib-view-toggle" role="group" aria-label="View mode">
              <button
                className={`cl-lib-icon-btn ${viewMode === "list" ? "active" : ""}`}
                onClick={() => setViewMode("list")}
                title="List view"
                aria-label="List view"
              >
                <IconList />
              </button>
              <button
                className={`cl-lib-icon-btn ${viewMode === "grid" ? "active" : ""}`}
                onClick={() => setViewMode("grid")}
                title="Grid view"
                aria-label="Grid view"
              >
                <IconGrid />
              </button>
            </div>

            {activeFilterCount > 0 && (
              <button className="cl-lib-clear-filters" onClick={clearFilters}>
                Clear {activeFilterCount}
              </button>
            )}
          </div>

          {(tagFilter.length > 0 || packId) && (
            <div className="cl-lib-active-filters">
              {packId && (
                <span className="cl-lib-chip">
                  Pack: {packs.find((p) => p.pack.id === packId)?.pack.name || packId}
                  <button onClick={() => setPackId("")} aria-label="Clear pack filter">
                    <IconClose />
                  </button>
                </span>
              )}
              {tagFilter.map((tag) => (
                <span key={tag} className="cl-lib-chip">
                  #{tag}
                  <button
                    onClick={() => setTagFilter((prev) => prev.filter((t) => t !== tag))}
                    aria-label={`Remove tag ${tag}`}
                  >
                    <IconClose />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {notice && (
          <div className={`cl-lib-notice ${notice.kind}`} role="status">
            <span>{notice.text}</span>
            <button onClick={() => setNotice(null)} aria-label="Dismiss message">
              <IconClose />
            </button>
          </div>
        )}

        <div className="cl-lib-drop-hint">
          <span>
            Drag a sample into the workspace to load it, drop it on a drum lane below, or
            double-click to load it into the Sampler.
          </span>
          {projectBpm ? <span className="cl-lib-hint-bpm">Project {projectBpm} BPM</span> : null}
        </div>

        <div className="cl-lib-lane-drops" aria-label="Drum lane drop targets">
          <span className="cl-lib-lane-drops-label">Drop on lane:</span>
          {DRUM_LANE_IDS.map((lane) => (
            <div
              key={lane}
              className={`cl-lib-lane-drop ${laneDropHover === lane ? "hover" : ""}`}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes(AUDIO_DRAG_TYPE)) {
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = "copy";
                  if (laneDropHover !== lane) setLaneDropHover(lane);
                }
              }}
              onDragLeave={() => setLaneDropHover((cur) => (cur === lane ? null : cur))}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setLaneDropHover(null);
                const id =
                  e.dataTransfer.getData(AUDIO_DRAG_TYPE) ||
                  e.dataTransfer.getData("text/plain");
                const asset = id ? libraryClient.getAsset(id) : undefined;
                if (!asset) {
                  flash("error", "That drag did not contain a library sample.");
                  return;
                }
                if (asset.type === "drumkit") {
                  flash("error", "Drop a drum one-shot on a lane, or load the kit from its card.");
                  return;
                }
                void loadLane(asset, lane);
              }}
            >
              {DRUM_LANE_LABELS[lane]}
            </div>
          ))}
        </div>

        <div className="cl-lib-results-head">
          <span>
            {formatCount(assets.length)} sample{assets.length === 1 ? "" : "s"}
            {query ? ` for “${query}”` : ""}
          </span>
          {loadingId && <span className="cl-lib-loading">Decoding audio…</span>}
        </div>

        {!ready ? (
          <div className="cl-lib-empty">Loading library…</div>
        ) : assets.length === 0 ? (
          <div className="cl-lib-empty">
            <div className="cl-lib-empty-title">No samples match your filters</div>
            <div className="cl-lib-empty-body">
              Try clearing search, choosing another pack, or importing your own audio.
            </div>
            <div className="cl-lib-empty-actions">
              <button className="cl-lib-btn" onClick={clearFilters}>
                Clear filters
              </button>
              <button className="cl-lib-btn" onClick={() => fileInputRef.current?.click()}>
                <IconUpload /> Import audio
              </button>
            </div>
          </div>
        ) : viewMode === "grid" ? (
          <div className="cl-lib-grid" role="listbox" aria-label="Samples">
            {assets.map((asset) => {
              const isSelected = selected?.id === asset.id;
              const isPreviewing = previewId === asset.id;
              return (
                <div
                  key={asset.id}
                  role="option"
                  aria-selected={isSelected}
                  tabIndex={0}
                  draggable
                  className={`cl-lib-card ${isSelected ? "selected" : ""} ${
                    draggingId === asset.id ? "dragging" : ""
                  }`}
                  onClick={() => setSelectedId(asset.id)}
                  onDoubleClick={() => void loadAsset(asset)}
                  onKeyDown={(e) => onRowKeyDown(e, asset)}
                  onDragStart={(e) => {
                    setDraggingId(asset.id);
                    e.dataTransfer.setData(AUDIO_DRAG_TYPE, asset.id);
                    e.dataTransfer.setData("text/plain", asset.id);
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                  onDragEnd={() => setDraggingId(null)}
                  title={`${asset.name} — double-click to load`}
                >
                  <div className="cl-lib-card-top">
                    <button
                      className={`cl-lib-play ${isPreviewing ? "playing" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handlePreview(asset);
                      }}
                      aria-label={isPreviewing ? `Stop ${asset.name}` : `Preview ${asset.name}`}
                    >
                      {isPreviewing ? <IconStop /> : <IconPlay />}
                    </button>
                    <span className="cl-lib-card-name">{asset.name}</span>
                    <button
                      className={`cl-lib-fav ${favorites.has(asset.id) ? "active" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void toggleFavorite(asset);
                      }}
                      aria-label={`Toggle favorite for ${asset.name}`}
                    >
                      <IconStar filled={favorites.has(asset.id)} size={13} />
                    </button>
                  </div>
                  <div className="cl-lib-card-wave">
                    <PeakWave
                      peaks={peaksById.get(asset.id) || []}
                      color={isSelected ? "var(--cl-accent)" : "rgba(255,255,255,0.55)"}
                      height={30}
                      dim={!isSelected}
                    />
                  </div>
                  <div className="cl-lib-card-meta">
                    <span className="cl-lib-badge">{typeLabel(asset.type)}</span>
                    {asset.bpm ? <span className="cl-lib-badge bpm">{asset.bpm} BPM</span> : null}
                    {asset.key ? <span className="cl-lib-badge key">{asset.key}</span> : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="cl-lib-list" role="listbox" aria-label="Samples">
            <div className="cl-lib-list-head" aria-hidden="true">
              <span className="cl-lib-col-play" />
              <span className="cl-lib-col-name">Sample</span>
              <span className="cl-lib-col-wave">Waveform</span>
              <span className="cl-lib-col-type">Type</span>
              <span className="cl-lib-col-meta">BPM / Key</span>
              <span className="cl-lib-col-len">Length</span>
              <span className="cl-lib-col-fav" />
            </div>
            {assets.map((asset) => {
              const isSelected = selected?.id === asset.id;
              const isPreviewing = previewId === asset.id;
              const isFav = favorites.has(asset.id);
              const loading = loadingId === asset.id;
              return (
                <div
                  key={asset.id}
                  role="option"
                  aria-selected={isSelected}
                  tabIndex={0}
                  draggable
                  className={`cl-lib-row ${isSelected ? "selected" : ""} ${
                    draggingId === asset.id ? "dragging" : ""
                  } ${loading ? "loading" : ""}`}
                  onClick={() => setSelectedId(asset.id)}
                  onDoubleClick={() => void loadAsset(asset)}
                  onKeyDown={(e) => onRowKeyDown(e, asset)}
                  onDragStart={(e) => {
                    setDraggingId(asset.id);
                    e.dataTransfer.setData(AUDIO_DRAG_TYPE, asset.id);
                    e.dataTransfer.setData("text/plain", asset.id);
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                  onDragEnd={() => setDraggingId(null)}
                  title={`${asset.name} — drag to workspace, double-click to load, Space to preview`}
                >
                  <span className="cl-lib-col-play">
                    <button
                      className={`cl-lib-play ${isPreviewing ? "playing" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handlePreview(asset);
                      }}
                      aria-label={isPreviewing ? `Stop ${asset.name}` : `Preview ${asset.name}`}
                      title={isPreviewing ? "Stop preview" : "Preview (Space)"}
                    >
                      {isPreviewing ? <IconStop /> : <IconPlay />}
                    </button>
                  </span>
                  <span className="cl-lib-col-name">
                    <span className="cl-lib-name">{asset.name}</span>
                    <span className="cl-lib-sub">
                      {asset.packId === "dawgify-core-drums" ? "Core Drums" : packs.find((p) => p.pack.id === asset.packId)?.pack.name?.replace(/^DAWgify Core — /, "") || asset.packId}
                      {asset.userImported ? " · local" : ""}
                    </span>
                  </span>
                  <span className="cl-lib-col-wave">
                    <PeakWave
                      peaks={peaksById.get(asset.id) || []}
                      color={isSelected ? "#1ed760" : "rgba(255,255,255,0.5)"}
                      height={24}
                      dim={!isSelected}
                    />
                  </span>
                  <span className="cl-lib-col-type">
                    <span className="cl-lib-badge">{typeLabel(asset.type)}</span>
                  </span>
                  <span className="cl-lib-col-meta">
                    {(() => {
                      const analysis = libraryClient.getAnalysis(asset.id);
                      const bpm = asset.bpm ?? (analysis?.bpm ? Math.round(analysis.bpm) : undefined);
                      const key = asset.key ?? analysis?.key?.name;
                      return (
                        <>
                          {bpm ? <span className="cl-lib-badge bpm">{bpm}</span> : null}
                          {key ? <span className="cl-lib-badge key">{key}</span> : null}
                          {analysis ? (
                            <span className="cl-lib-badge" title={`Analysed: ${analysis.tags.join(", ")}`}>
                              {analysis.role}
                            </span>
                          ) : null}
                          {!bpm && !key && !analysis ? <span className="cl-lib-dim">—</span> : null}
                        </>
                      );
                    })()}
                  </span>
                  <span className="cl-lib-col-len">{formatDuration(asset.durationSec)}</span>
                  <span className="cl-lib-col-fav">
                    <button
                      className={`cl-lib-fav ${isFav ? "active" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void toggleFavorite(asset);
                      }}
                      aria-label={`Toggle favorite for ${asset.name}`}
                      title="Favorite (F)"
                    >
                      <IconStar filled={isFav} size={13} />
                    </button>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* Details */}
      <aside className="cl-lib-detail" aria-label="Sample details">
        {selected ? (
          <>
            <div className="cl-lib-detail-head">
              <div>
                <div className="cl-lib-detail-kicker">{typeLabel(selected.type)}</div>
                <h2 className="cl-lib-detail-title" title={selected.name}>
                  {selected.name}
                </h2>
                <div className="cl-lib-detail-pack" title={packForSelected?.pack.name}>
                  {packForSelected?.pack.name || selected.packId}
                </div>
              </div>
              <button
                className={`cl-lib-fav big ${selectedFavorite ? "active" : ""}`}
                onClick={() => void toggleFavorite(selected)}
                aria-label="Toggle favorite"
                title="Favorite"
              >
                <IconStar filled={selectedFavorite} size={18} />
              </button>
            </div>

            <div className="cl-lib-detail-wave">
              <PeakWave peaks={selectedPeaks} height={74} color="#1ed760" />
              {previewId === selected.id && <div className="cl-lib-detail-playing">Playing preview…</div>}
            </div>

            <div className="cl-lib-detail-actions">
              <button
                className="cl-lib-btn cl-lib-btn-primary"
                onClick={() => void loadAsset(selected)}
                disabled={loadingId === selected.id}
              >
                {selectedIsKit ? <IconKit /> : <IconPlay />}
                {selectedIsKit ? "Load kit" : "Load to Sampler"}
              </button>
              <button className="cl-lib-btn" onClick={() => void handlePreview(selected)}>
                {previewId === selected.id ? <IconStop /> : <IconPlay />}
                {previewId === selected.id ? "Stop" : "Preview"}
              </button>
              <button
                className="cl-lib-btn"
                disabled={selectedIsKit}
                onClick={() => {
                  try {
                    libraryClient.downloadAsset(selected.id);
                  } catch (err) {
                    flash("error", String((err as Error)?.message || err));
                  }
                }}
                title={selectedIsKit ? "Drum kits are a lane mapping, not a single WAV" : "Download this sample as WAV"}
              >
                <IconDownload /> WAV
              </button>
            </div>

            {!selectedIsKit && (
              <div className="cl-lib-lane-send">
                <label htmlFor="cl-lib-lane-select">Send to drum lane</label>
                <div className="cl-lib-lane-row">
                  <select
                    id="cl-lib-lane-select"
                    className="cl-select cl-lib-select"
                    value={laneTarget}
                    onChange={(e) => setLaneTarget(e.target.value as DrumLaneId)}
                  >
                    {DRUM_LANE_IDS.map((lane) => (
                      <option key={lane} value={lane}>
                        {DRUM_LANE_LABELS[lane]}
                      </option>
                    ))}
                  </select>
                  <button className="cl-lib-btn" onClick={() => void loadLane(selected, laneTarget)}>
                    Assign
                  </button>
                </div>
              </div>
            )}

            <div className="cl-lib-meta-grid">
              <div>
                <span>Duration</span>
                <strong>{formatDuration(selected.durationSec)}</strong>
              </div>
              <div>
                <span>BPM</span>
                <strong>{selected.bpm ?? "—"}</strong>
              </div>
              <div>
                <span>Key</span>
                <strong>{selected.key || selected.rootNote || "—"}</strong>
              </div>
              <div>
                <span>Size</span>
                <strong>{formatBytes(selected.sizeBytes)}</strong>
              </div>
              <div>
                <span>Sample rate</span>
                <strong>{selected.sampleRate ? `${(selected.sampleRate / 1000).toFixed(1)} kHz` : "—"}</strong>
              </div>
              <div>
                <span>Channels</span>
                <strong>{selected.channels === 2 ? "Stereo" : selected.channels === 1 ? "Mono" : "—"}</strong>
              </div>
            </div>

            <div className="cl-lib-meta-list">
              <div>
                <span>License</span>
                <span className={`cl-lib-license ${selected.license}`}>{licenseLabel(selected.license)}</span>
              </div>
              <div>
                <span>Author</span>
                <span>{selected.author || "—"}</span>
              </div>
              <div>
                <span>Source</span>
                <span className="cl-lib-source">{selected.source || "—"}</span>
              </div>
              <div>
                <span>Asset ID</span>
                <code className="cl-lib-id">{selected.id}</code>
              </div>
            </div>

            {(selected.attribution || selected.sourceUrl || selected.licenseUrl) && (
              <div className="cl-lib-provenance">
                {selected.attribution && <p>{selected.attribution}</p>}
                <div className="cl-lib-provenance-links">
                  {selected.sourceUrl && (
                    <a href={selected.sourceUrl} target="_blank" rel="noreferrer">
                      Source
                    </a>
                  )}
                  {selected.licenseUrl && (
                    <a href={selected.licenseUrl} target="_blank" rel="noreferrer">
                      Licence
                    </a>
                  )}
                </div>
              </div>
            )}

            {selected.description && <p className="cl-lib-desc">{selected.description}</p>}

            {selected.tags.length > 0 && (
              <div className="cl-lib-tags">
                {selected.tags.map((tag) => (
                  <button
                    key={tag}
                    className={`cl-lib-tag ${tagFilter.includes(tag) ? "active" : ""}`}
                    onClick={() =>
                      setTagFilter((prev) =>
                        prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
                      )
                    }
                    title={`Filter by #${tag}`}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            )}

            {selectedIsKit && (
              <div className="cl-lib-kit-lanes">
                <div className="cl-lib-section-label">Kit lanes</div>
                {kitLaneEntries.map(({ lane, asset }) => (
                  <div key={lane} className="cl-lib-kit-lane">
                    <span className="cl-lib-kit-lane-label">{DRUM_LANE_LABELS[lane]}</span>
                    <span className="cl-lib-kit-lane-name">{asset?.name || "Missing sample"}</span>
                    <button
                      className="cl-lib-icon-btn"
                      disabled={!asset}
                      onClick={() => asset && void handlePreview(asset)}
                      title="Preview lane sample"
                      aria-label={`Preview ${DRUM_LANE_LABELS[lane]}`}
                    >
                      <IconPlay size={11} />
                    </button>
                    <button
                      className="cl-lib-mini-btn"
                      disabled={!asset}
                      onClick={() => asset && void loadLane(asset, lane)}
                      title="Assign lane sample to the live drum bank"
                    >
                      Assign
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="cl-lib-detail-foot">
              <span>Double-click loads · drag to workspace · Space preview · F favorite</span>
            </div>
          </>
        ) : (
          <div className="cl-lib-empty">Select a sample to see details.</div>
        )}
      </aside>

      {/* Hidden import inputs */}
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a,.aif,.aiff"
        multiple
        style={{ display: "none" }}
        onChange={(e) => void handleFiles(e.target.files, "files")}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        // Chromium/Electron folder picker attributes
        {...({ webkitdirectory: "true", directory: "true" } as any)}
        onChange={(e) => void handleFiles(e.target.files, "folder")}
      />
      <input
        ref={manifestInputRef}
        type="file"
        accept=".json,application/json,audio/*,.wav,.mp3,.ogg,.flac,.m4a,.aif,.aiff"
        multiple
        style={{ display: "none" }}
        title="Select a pack manifest (and optionally its audio files)"
        onChange={(e) => void handleManifestFiles(e.target.files)}
      />

      {importing && (
        <div className="cl-lib-importing" role="status">
          <span>Importing audio locally…</span>
        </div>
      )}

      {showManager && (
        <div
          className="cl-lib-modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowManager(false);
          }}
        >
          <div className="cl-lib-modal" role="dialog" aria-modal="true" aria-label="Pack manager">
            <div className="cl-lib-modal-head">
              <div>
                <h2>Pack manager</h2>
                <p>
                  {stats.builtinPackCount} built-in packs · {stats.userPackCount} local pack
                  {stats.userPackCount === 1 ? "" : "s"} · {formatBytes(stats.totalAudioBytes)} audio
                </p>
              </div>
              <button
                className="cl-lib-icon-btn"
                onClick={() => setShowManager(false)}
                aria-label="Close pack manager"
              >
                <IconClose />
              </button>
            </div>

            <div className="cl-lib-modal-actions">
              <button
                className="cl-lib-btn cl-lib-btn-primary"
                onClick={() => fileInputRef.current?.click()}
                disabled={managerBusy}
              >
                <IconUpload /> Import audio files
              </button>
              <button
                className="cl-lib-btn"
                onClick={() => folderInputRef.current?.click()}
                disabled={managerBusy}
              >
                <IconFolder /> Import folder
              </button>
              <button
                className="cl-lib-btn"
                onClick={() => manifestInputRef.current?.click()}
                disabled={managerBusy}
              >
                <IconManifest /> Import pack .json
              </button>
              <button
                className="cl-lib-btn danger"
                onClick={() => void clearImports()}
                disabled={managerBusy || stats.userPackCount === 0}
                title="Delete every imported pack and favorite"
              >
                <IconTrash /> Remove all imports
              </button>
            </div>

            <div className="cl-lib-modal-storage">
              <div>
                <span>Local import storage</span>
                <strong>{formatBytes(stats.userAudioBytes)} of audio</strong>
              </div>
              {storage && storage.quota ? (
                <div>
                  <span>Browser quota used</span>
                  <strong>
                    {formatBytes(storage.usage)} / {formatBytes(storage.quota)}
                  </strong>
                </div>
              ) : (
                <div>
                  <span>Persistence</span>
                  <strong>{libraryClient.canPersist() ? "IndexedDB available" : "Session only"}</strong>
                </div>
              )}
            </div>

            <div className="cl-lib-pack-list">
              {packs.map(({ pack, assetCount, builtin }) => (
                <div key={pack.id} className="cl-lib-pack-row">
                  <div className="cl-lib-pack-main">
                    <div className="cl-lib-pack-name">
                      {pack.name}
                      <span className={`cl-lib-license ${builtin ? pack.license : "user-import"}`}>
                        {builtin
                          ? pack.license === "mixed"
                            ? "built-in · mixed"
                            : "built-in · original"
                          : "local · user-import"}
                      </span>
                    </div>
                    <div className="cl-lib-pack-desc">{pack.description || "No description."}</div>
                    <div className="cl-lib-pack-meta">
                      <span>v{pack.version}</span>
                      <span>{assetCount} assets</span>
                      <span>{pack.author || "Unknown author"}</span>
                      {pack.tags?.slice(0, 5).map((t) => (
                        <span key={t} className="cl-lib-pack-tag">
                          #{t}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="cl-lib-pack-actions">
                    <button
                      className="cl-lib-mini-btn"
                      onClick={() => {
                        setPackId(pack.id);
                        setCategory("all");
                        setShowManager(false);
                      }}
                    >
                      Browse
                    </button>
                    <button
                      className="cl-lib-mini-btn"
                      onClick={() => downloadManifest(pack)}
                      title="Download this pack's manifest (audio is not embedded)"
                    >
                      <IconDownload /> Manifest
                    </button>
                    {!builtin && (
                      <button
                        className="cl-lib-mini-btn danger"
                        onClick={() => void deletePack(pack)}
                        disabled={managerBusy}
                      >
                        <IconTrash /> Delete
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {thirdPartyCredits.length > 0 && (
              <div className="cl-lib-credits">
                <div className="cl-lib-section-label">Third-party audio credits</div>
                <p>
                  Built-in recordings keep their source licences. CC0 requires no attribution;
                  CC BY credits are listed here and in each sample's detail panel.
                </p>
                <div className="cl-lib-credit-list">
                  {thirdPartyCredits.map((asset) => (
                    <div key={asset.id} className="cl-lib-credit">
                      <div className="cl-lib-credit-head">
                        <strong>{asset.name}</strong>
                        <span className={`cl-lib-license ${asset.license}`}>
                          {licenseLabel(asset.license)}
                        </span>
                      </div>
                      <p>{asset.attribution || `${asset.author || "Unknown"} — ${asset.source || ""}`}</p>
                      <div className="cl-lib-provenance-links">
                        {asset.sourceUrl && (
                          <a href={asset.sourceUrl} target="_blank" rel="noreferrer">
                            Source
                          </a>
                        )}
                        {asset.licenseUrl && (
                          <a href={asset.licenseUrl} target="_blank" rel="noreferrer">
                            Licence
                          </a>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="cl-lib-modal-foot">
              <strong>Licensing.</strong> Bundled audio is original synthesis plus licensed real
              recordings (see <code>src/library/packs/LICENSES.md</code> and <code>NOTICE.md</code>).
              Imported packs remain on this device and are tagged <code>user-import</code>; deleting
              them removes their audio from IndexedDB.
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
