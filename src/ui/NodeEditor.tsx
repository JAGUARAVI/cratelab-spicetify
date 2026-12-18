import React, { useEffect, useRef, useState } from "react";
import { EditableNumber } from "./EditableNumber";
import { audioEngine } from "../audio/AudioEngine";
import {
  createDefaultParams,
  FX_PRESETS,
  NODE_DEFINITIONS,
  NODE_PRESETS,
  type NodePresetDef,
  PRESET_NODE_VARIANTS,
  type PresetNodeVariant,
} from "../audio/NodeDefinitions";
import { NodeAutomationStrip } from "./NodeAutomationStrip";
import type { PitchReport } from "../audio/creative/types";
import {
  deleteUserFxChain,
  loadUserFxChains,
  SavedFxChain,
  saveUserFxChain,
} from "../store/persistence";
import { FxConnection, FxGraphState, FxNodeData, NodeCategory, NodeType } from "../types";
import { AutotuneNodePanel } from "./AutotuneNodePanel";
import {
  autotuneNodeParamPatch,
  autotuneParamsFromNode,
  isAutotuneNode,
} from "../autotune/nodeBridge";
import type { AutotuneParams } from "../autotune/types";
import { NodeDynamicsMeter } from "./DynamicsMeters";
import { isDynamicsNodeType } from "../audio/NodeGraphEngine";

interface NodeEditorProps {
  graph: FxGraphState;
  activeBusId?: string;
  /** Song length in beats, used to scale the automation editor. */
  totalBeats?: number;
  onGraphChange: (next: FxGraphState, structural: boolean) => void;
  onParamChange: (nodeId: string, params: Record<string, number | string | boolean>) => void;
}

const NODE_WIDTH = 164;
const NODE_HEIGHT = 76;

const CATEGORY_ORDER: Array<{ id: NodeCategory; label: string }> = [
  { id: "space", label: "Space & Mod" },
  { id: "tone", label: "Filters & Tone" },
  { id: "character", label: "Character & Grit" },
  { id: "dynamics", label: "Dynamics" },
  { id: "creative", label: "Creative & Pitch" },
  { id: "routing", label: "Routing & Scope" },
];

const InlineMeterCanvas: React.FC<{ nodeId: string; mode: string; busId?: string }> = ({
  nodeId,
  mode,
  busId,
}) => {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let raf = 0;
    let last = 0;
    let waveData: Uint8Array<ArrayBuffer> | null = null;
    let freqData: Uint8Array<ArrayBuffer> | null = null;
    let timer = 0;
    let disposed = false;
    let visible = true;
    let ctx2d: CanvasRenderingContext2D | null = null;
    // Offscreen meters (e.g. scrolled out of the node graph / split view) stop
    // their 30 fps loop entirely instead of sampling an analyser nobody sees.
    let io: IntersectionObserver | null = null;
    const canvasEl = ref.current;
    if (canvasEl && typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(
        (entries) => {
          const entry = entries[entries.length - 1];
          if (entry) visible = entry.isIntersecting;
        },
        { rootMargin: "64px" }
      );
      io.observe(canvasEl);
    }

    const isLive = () =>
      visible &&
      Boolean(audioEngine.getNodeAnalyser(nodeId)) &&
      (audioEngine.isPreviewing() ||
        audioEngine.isLiveFxActive() ||
        audioEngine.getCurrentPlayheadSec() !== null);

    const draw = (ts: number) => {
      if (disposed) return;
      const live = isLive() && !document.hidden;
      // 30 fps only while sound is actually flowing through the node. Idle
      // meters drop to a 4 fps poll instead of a permanent rAF loop (several
      // meter nodes × 30 fps was a steady heat source in the Fusion tab).
      if (!live) {
        raf = 0;
        timer = window.setTimeout(() => draw(performance.now()), 250);
        return;
      }
      if (ts - last < 33) {
        raf = requestAnimationFrame(draw);
        return;
      }
      last = ts;
      const canvas = ref.current;
      const analyser =
        audioEngine.getBusNodeAnalyser(busId, nodeId) ?? audioEngine.getNodeAnalyser(nodeId);
      if (canvas) {
        const ctx = (ctx2d ??= canvas.getContext("2d"));
        if (ctx) {
          ctx.fillStyle = "#080a0f";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          if (analyser) {
            if (mode === "wave") {
              if (!waveData || waveData.length !== analyser.fftSize) {
                waveData = new Uint8Array(analyser.fftSize);
              }
              const data = waveData;
              analyser.getByteTimeDomainData(data);
              ctx.strokeStyle = "#38bdf8";
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              for (let i = 0; i < data.length; i++) {
                const x = (i / data.length) * canvas.width;
                const y = (data[i] / 255) * canvas.height;
                if (i === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
              }
              ctx.stroke();
            } else {
              if (!freqData || freqData.length !== analyser.frequencyBinCount) {
                freqData = new Uint8Array(analyser.frequencyBinCount);
              }
              const data = freqData;
              analyser.getByteFrequencyData(data);
              const bars = 28;
              const bw = canvas.width / bars;
              for (let i = 0; i < bars; i++) {
                const val = data[Math.floor((i / bars) * (data.length * 0.7))] / 255;
                const h = val * canvas.height;
                ctx.fillStyle = `hsl(${195 + i * 3}, 90%, 60%)`;
                ctx.fillRect(i * bw + 1, canvas.height - h, Math.max(1, bw - 2), h);
              }
            }
          }
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      io?.disconnect();
    };
  }, [nodeId, mode, busId]);

  return <canvas ref={ref} width={144} height={36} className="cl-node-meter-canvas" />;
};

function getPortPos(node: FxNodeData, kind: "in" | "out", portIndex: number) {
  const def = NODE_DEFINITIONS[node.type];
  const h = node.type === "meter" ? 96 : NODE_HEIGHT;
  if (kind === "out") {
    return { x: node.x + NODE_WIDTH, y: node.y + h / 2 };
  }
  if (def.inputs === 2) {
    return { x: node.x, y: node.y + (portIndex === 0 ? h * 0.34 : h * 0.72) };
  }
  return { x: node.x, y: node.y + h / 2 };
}

function makeBezier(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(45, Math.abs(x2 - x1) * 0.55);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export const NodeEditor: React.FC<NodeEditorProps> = ({
  graph,
  activeBusId,
  totalBeats = 32,
  onGraphChange,
  onParamChange,
}) => {
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    graph.nodes[1]?.id || graph.nodes[0]?.id || null
  );
  const [userChains, setUserChains] = useState<SavedFxChain[]>(() => loadUserFxChains());
  const [activePresetId, setActivePresetId] = useState<string>(FX_PRESETS[0]?.id || "stadium_soul");
  const [isSavingChain, setIsSavingChain] = useState(false);
  const [chainNameInput, setChainNameInput] = useState("");
  const [pan, setPan] = useState({ x: 20, y: 20 });
  const [zoom, setZoom] = useState(0.95);
  const [draggingNode, setDraggingNode] = useState<{
    id: string;
    startMouseX: number;
    startMouseY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [dragPos, setDragPos] = useState<{ id: string; x: number; y: number } | null>(null);
  const [panning, setPanning] = useState<{
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);
  const [wiring, setWiring] = useState<{
    fromNodeId: string;
    fromPort: number;
    mouseX: number;
    mouseY: number;
  } | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const selectedNode = graph.nodes.find((n) => n.id === selectedNodeId) || null;
  const [pitchReport, setPitchReport] = useState<PitchReport | null>(null);
  const selectedIsPitch = selectedNode?.type === "pitchcorrect";

  // The pitch-correction worklet posts a detection/correction report ~10 Hz.
  // Poll the engine (which owns the port listener) only while this node is
  // selected, so no background work runs for unopened nodes.
  useEffect(() => {
    if (!selectedNode || !selectedIsPitch) {
      setPitchReport(null);
      return;
    }
    const nodeId = selectedNode.id;
    const read = () => setPitchReport(audioEngine.getPitchReport(nodeId, activeBusId));
    read();
    const timer = window.setInterval(read, 250);
    return () => window.clearInterval(timer);
  }, [selectedNode?.id, selectedIsPitch, activeBusId]);

  const clientToWorld = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left - pan.x) / zoom,
      y: (clientY - rect.top - pan.y) / zoom,
    };
  };

  const addNode = (type: NodeType) => {
    const def = NODE_DEFINITIONS[type];
    const id = `${type}-${Date.now().toString(36)}`;
    const anchor = selectedNode || graph.nodes[0];
    const newNode: FxNodeData = {
      id,
      type,
      label: def.title,
      x: (anchor ? anchor.x + 190 : 300) + Math.round(Math.random() * 25),
      y: (anchor ? anchor.y + 40 : 140) + Math.round(Math.random() * 35),
      bypassed: false,
      params: createDefaultParams(type),
    };
    onGraphChange(
      {
        nodes: [...graph.nodes, newNode],
        connections: graph.connections,
      },
      true
    );
    setSelectedNodeId(id);
  };

  const addNodeVariant = (variant: PresetNodeVariant) => {
    const def = NODE_DEFINITIONS[variant.type];
    if (!def) return;
    const id = `${variant.type}-${Date.now().toString(36)}`;
    const anchor = selectedNode || graph.nodes[0];
    const newNode: FxNodeData = {
      id,
      type: variant.type,
      label: variant.label,
      x: (anchor ? anchor.x + 190 : 300) + Math.round(Math.random() * 25),
      y: (anchor ? anchor.y + 40 : 140) + Math.round(Math.random() * 35),
      bypassed: false,
      params: { ...createDefaultParams(variant.type), ...variant.params },
    };
    onGraphChange(
      {
        nodes: [...graph.nodes, newNode],
        connections: graph.connections,
      },
      true
    );
    setSelectedNodeId(id);
  };

  const deleteNode = (id: string) => {
    const node = graph.nodes.find((n) => n.id === id);
    if (!node || !NODE_DEFINITIONS[node.type].deletable) return;
    onGraphChange(
      {
        nodes: graph.nodes.filter((n) => n.id !== id),
        connections: graph.connections.filter(
          (c) => c.fromNodeId !== id && c.toNodeId !== id
        ),
      },
      true
    );
    if (selectedNodeId === id) setSelectedNodeId(null);
  };

  const toggleBypass = (id: string) => {
    const nextNodes = graph.nodes.map((n) =>
      n.id === id ? { ...n, bypassed: !n.bypassed } : n
    );
    onGraphChange({ nodes: nextNodes, connections: graph.connections }, true);
  };

  const removeConnection = (connId: string) => {
    onGraphChange(
      {
        nodes: graph.nodes,
        connections: graph.connections.filter((c) => c.id !== connId),
      },
      true
    );
  };

  const completeWire = (toNodeId: string, toPort: number) => {
    if (!wiring) return;
    if (wiring.fromNodeId === toNodeId) {
      setWiring(null);
      return;
    }
    const exists = graph.connections.some(
      (c) =>
        c.fromNodeId === wiring.fromNodeId &&
        c.toNodeId === toNodeId &&
        c.toPort === toPort
    );
    if (!exists) {
      const conn: FxConnection = {
        id: `conn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        fromNodeId: wiring.fromNodeId,
        fromPort: wiring.fromPort,
        toNodeId,
        toPort,
      };
      onGraphChange(
        {
          nodes: graph.nodes,
          connections: [...graph.connections, conn],
        },
        true
      );
    }
    setWiring(null);
  };

  const handleStageMouseMove = (e: React.MouseEvent) => {
    if (draggingNode) {
      const dx = (e.clientX - draggingNode.startMouseX) / zoom;
      const dy = (e.clientY - draggingNode.startMouseY) / zoom;
      // Keep drag positions local; committing every mousemove re-rendered the
      // whole studio shell + reset autosave/SSE debounces dozens of times/sec.
      setDragPos({
        id: draggingNode.id,
        x: Math.round(draggingNode.origX + dx),
        y: Math.round(draggingNode.origY + dy),
      });
    } else if (panning) {
      setPan({
        x: panning.origPanX + (e.clientX - panning.startX),
        y: panning.origPanY + (e.clientY - panning.startY),
      });
    } else if (wiring) {
      const world = clientToWorld(e.clientX, e.clientY);
      setWiring({ ...wiring, mouseX: world.x, mouseY: world.y });
    }
  };

  const handleStageMouseUp = () => {
    if (draggingNode && dragPos) {
      const nextNodes = graph.nodes.map((n) =>
        n.id === dragPos.id ? { ...n, x: dragPos.x, y: dragPos.y } : n
      );
      onGraphChange({ nodes: nextNodes, connections: graph.connections }, false);
    }
    setDraggingNode(null);
    setDragPos(null);
    setPanning(null);
    setWiring(null);
  };

  const handleParamEdit = (key: string, value: number | string | boolean) => {
    if (!selectedNode) return;
    const nextParams = { ...selectedNode.params, [key]: value };
    const nextNodes = graph.nodes.map((n) =>
      n.id === selectedNode.id ? { ...n, params: nextParams } : n
    );
    onGraphChange({ nodes: nextNodes, connections: graph.connections }, false);
    onParamChange(selectedNode.id, nextParams);
  };

  const handleAutotuneParams = (next: AutotuneParams) => {
    if (!selectedNode) return;
    const patch = autotuneNodeParamPatch(selectedNode, next);
    if (Object.keys(patch).length === 0) return;
    const nextParams = { ...selectedNode.params, ...patch };
    const nextNodes = graph.nodes.map((n) =>
      n.id === selectedNode.id ? { ...n, params: nextParams } : n
    );
    onGraphChange({ nodes: nextNodes, connections: graph.connections }, false);
    onParamChange(selectedNode.id, nextParams);
  };

  const applyNodePreset = (preset: NodePresetDef) => {
    if (!selectedNode) return;
    const nextParams = { ...selectedNode.params, ...preset.params };
    const nextNodes = graph.nodes.map((n) =>
      n.id === selectedNode.id ? { ...n, params: nextParams } : n
    );
    onGraphChange({ nodes: nextNodes, connections: graph.connections }, false);
    onParamChange(selectedNode.id, nextParams);
  };

  return (
    <div className="cl-fusion-layout">
      {/* Left Node Library Palette */}
      <div className="cl-node-palette">
        <div className="cl-palette-title">FX NODE LIBRARY</div>
        {CATEGORY_ORDER.map((cat) => {
          const defs = Object.values(NODE_DEFINITIONS).filter(
            (d) => d.category === cat.id && d.deletable
          );
          return (
            <div key={cat.id} className="cl-palette-group">
              <div className="cl-palette-cat">{cat.label}</div>
              <div className="cl-palette-items">
                {defs.map((d) => (
                  <button
                    key={d.type}
                    className="cl-palette-btn"
                    onClick={() => addNode(d.type)}
                    title={`Add ${d.title} node`}
                  >
                    <span className="cl-dot" style={{ background: d.color }} />
                    <span>{d.title}</span>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
        <div className="cl-palette-group">
          <div className="cl-palette-cat">Preset Flavors</div>
          <div className="cl-palette-items">
            {PRESET_NODE_VARIANTS.map((variant) => {
              const def = NODE_DEFINITIONS[variant.type];
              return (
                <button
                  key={variant.id}
                  className="cl-palette-btn"
                  onClick={() => addNodeVariant(variant)}
                  title={`Add ${variant.label} (${def.title}) with preset parameters`}
                >
                  <span className="cl-dot" style={{ background: def.color }} />
                  <span>{variant.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Center Fusion Infinite Canvas */}
      <div className="cl-fusion-center">
        <div className="cl-fusion-topbar">
          <div className="cl-preset-strip">
            <span className="cl-preset-label">Chain</span>
            <select
              className="cl-select"
              value={activePresetId}
              onChange={(e) => {
                const val = e.target.value;
                setActivePresetId(val);
                const factory = FX_PRESETS.find((p) => p.id === val);
                const custom = userChains.find((c) => c.id === val);
                const targetGraph = factory?.graph || custom?.graph;
                if (targetGraph) {
                  const cloned: FxGraphState = JSON.parse(JSON.stringify(targetGraph));
                  onGraphChange(cloned, true);
                  setSelectedNodeId(cloned.nodes[1]?.id || cloned.nodes[0]?.id || null);
                }
              }}
            >
              <optgroup label="Studio Chains">
                {FX_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name}
                  </option>
                ))}
              </optgroup>
              {userChains.length > 0 && (
                <optgroup label="Saved Chains">
                  {userChains.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>

            {!isSavingChain ? (
              <button
                className="cl-btn cl-btn-sm"
                onClick={() => {
                  setChainNameInput("");
                  setIsSavingChain(true);
                }}
              >
                Save Chain
              </button>
            ) : (
              <div className="cl-strip-group">
                <input
                  type="text"
                  className="cl-select"
                  style={{ width: 135 }}
                  placeholder="Chain name..."
                  autoFocus
                  value={chainNameInput}
                  onChange={(e) => setChainNameInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && chainNameInput.trim()) {
                      const saved = saveUserFxChain(chainNameInput, graph);
                      setUserChains(loadUserFxChains());
                      setActivePresetId(saved.id);
                      setIsSavingChain(false);
                    } else if (e.key === "Escape") {
                      setIsSavingChain(false);
                    }
                  }}
                />
                <button
                  className="cl-btn cl-btn-sm cl-btn-primary"
                  onClick={() => {
                    if (!chainNameInput.trim()) return;
                    const saved = saveUserFxChain(chainNameInput, graph);
                    setUserChains(loadUserFxChains());
                    setActivePresetId(saved.id);
                    setIsSavingChain(false);
                  }}
                >
                  Save
                </button>
                <button
                  className="cl-btn cl-btn-sm"
                  onClick={() => setIsSavingChain(false)}
                >
                  Cancel
                </button>
              </div>
            )}

            {userChains.some((c) => c.id === activePresetId) && (
              <button
                className="cl-btn cl-btn-sm cl-btn-ghost-danger"
                onClick={() => {
                  const next = deleteUserFxChain(activePresetId);
                  setUserChains(next);
                  setActivePresetId(FX_PRESETS[0].id);
                }}
              >
                Delete
              </button>
            )}
          </div>
          <div className="cl-canvas-tools">
            <button className="cl-btn cl-btn-sm" onClick={() => setZoom((z) => Math.max(0.45, z - 0.1))}>
              −
            </button>
            <span className="cl-zoom-readout">{Math.round(zoom * 100)}%</span>
            <button className="cl-btn cl-btn-sm" onClick={() => setZoom((z) => Math.min(1.6, z + 0.1))}>
              +
            </button>
            <button
              className="cl-btn cl-btn-sm"
              onClick={() => {
                setPan({ x: 20, y: 20 });
                setZoom(0.95);
              }}
            >
              Reset View
            </button>
          </div>
        </div>

        <div
          ref={stageRef}
          className="cl-fusion-stage"
          role="group"
          tabIndex={0}
          aria-label="FX graph canvas. Arrow keys pan, plus and minus zoom, Tab to move between nodes."
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              const step = e.shiftKey ? 60 : 24;
              setPan((prev) => ({
                x: prev.x + (e.key === "ArrowLeft" ? step : e.key === "ArrowRight" ? -step : 0),
                y: prev.y + (e.key === "ArrowUp" ? step : e.key === "ArrowDown" ? -step : 0),
              }));
            } else if (e.key === "+" || e.key === "=") {
              e.preventDefault();
              setZoom((z) => Math.min(1.6, z + 0.1));
            } else if (e.key === "-" || e.key === "_") {
              e.preventDefault();
              setZoom((z) => Math.max(0.45, z - 0.1));
            }
          }}
          onMouseDown={(e) => {
            if (e.target === stageRef.current || (e.target as HTMLElement).classList.contains("cl-fusion-svg")) {
              setPanning({
                startX: e.clientX,
                startY: e.clientY,
                origPanX: pan.x,
                origPanY: pan.y,
              });
            }
          }}
          onMouseMove={handleStageMouseMove}
          onMouseUp={handleStageMouseUp}
          onMouseLeave={handleStageMouseUp}
          onWheel={(e) => {
            e.preventDefault();
            setZoom((z) => Math.max(0.45, Math.min(1.6, z * (e.deltaY < 0 ? 1.08 : 0.92))));
          }}
        >
          <div
            className="cl-fusion-world"
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
          >
            {/* SVG Patch Cables */}
            <svg className="cl-fusion-svg" width={3000} height={2000}>
              {graph.connections.map((conn) => {
                const src = graph.nodes.find((n) => n.id === conn.fromNodeId);
                const dst = graph.nodes.find((n) => n.id === conn.toNodeId);
                if (!src || !dst) return null;
                const p1 = getPortPos(src, "out", conn.fromPort);
                const p2 = getPortPos(dst, "in", conn.toPort);
                const color = NODE_DEFINITIONS[src.type].color;
                return (
                  <g
                    key={conn.id}
                    className="cl-cable-group"
                    role="button"
                    tabIndex={0}
                    aria-label={`Remove cable from ${NODE_DEFINITIONS[src.type].title} to ${NODE_DEFINITIONS[dst.type].title}`}
                    onClick={() => removeConnection(conn.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " " || e.key === "Delete" || e.key === "Backspace") {
                        e.preventDefault();
                        removeConnection(conn.id);
                      }
                    }}
                  >
                    <path
                      d={makeBezier(p1.x, p1.y, p2.x, p2.y)}
                      stroke="transparent"
                      strokeWidth={14}
                      fill="none"
                    />
                    <path
                      className="cl-cable-path"
                      d={makeBezier(p1.x, p1.y, p2.x, p2.y)}
                      stroke={color}
                      strokeWidth={2.8}
                      fill="none"
                    />
                  </g>
                );
              })}

              {wiring && (() => {
                const src = graph.nodes.find((n) => n.id === wiring.fromNodeId);
                if (!src) return null;
                const p1 = getPortPos(src, "out", wiring.fromPort);
                return (
                  <path
                    d={makeBezier(p1.x, p1.y, wiring.mouseX, wiring.mouseY)}
                    stroke="#facc15"
                    strokeWidth={2.5}
                    strokeDasharray="6 4"
                    fill="none"
                  />
                );
              })()}
            </svg>

            {/* Nodes */}
            {graph.nodes.map((node) => {
              const def = NODE_DEFINITIONS[node.type];
              const isSelected = node.id === selectedNodeId;
              const h = node.type === "meter" ? 96 : NODE_HEIGHT;
              return (
                <div
                  key={node.id}
                  role="group"
                  tabIndex={0}
                  aria-label={`${node.label} node, ${node.bypassed ? "bypassed" : "active"}. Arrow keys move it, Delete removes it.`}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    const isArrow =
                      e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown";
                    if (isArrow) {
                      e.preventDefault();
                      e.stopPropagation();
                      const step = e.shiftKey ? 20 : 8;
                      const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
                      const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
                      onGraphChange(
                        {
                          nodes: graph.nodes.map((n) =>
                            n.id === node.id ? { ...n, x: n.x + dx, y: n.y + dy } : n
                          ),
                          connections: graph.connections,
                        },
                        false
                      );
                      return;
                    }
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedNodeId(node.id);
                      return;
                    }
                    if (e.key === "Delete" || e.key === "Backspace") {
                      e.preventDefault();
                      deleteNode(node.id);
                    }
                  }}
                  className={`cl-fx-node ${isSelected ? "selected" : ""} ${node.bypassed ? "bypassed" : ""}`}
                  style={{
                    left: dragPos?.id === node.id ? dragPos.x : node.x,
                    top: dragPos?.id === node.id ? dragPos.y : node.y,
                    width: NODE_WIDTH,
                    height: h,
                    borderColor: isSelected ? "#fff" : def.color,
                  }}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    setSelectedNodeId(node.id);
                    setDraggingNode({
                      id: node.id,
                      startMouseX: e.clientX,
                      startMouseY: e.clientY,
                      origX: node.x,
                      origY: node.y,
                    });
                  }}
                >
                  <div className="cl-fx-node-hdr" style={{ background: `${def.color}33`, borderBottomColor: `${def.color}66` }}>
                    <span className="cl-fx-badge" style={{ background: def.color }}>
                      {def.shortName}
                    </span>
                    <span className="cl-fx-title">{node.label}</span>
                    {def.deletable && (
                      <div className="cl-fx-node-btns">
                        <button
                          className={`cl-node-led ${node.bypassed ? "off" : "on"}`}
                          title="Bypass node"
                          aria-pressed={node.bypassed}
                          aria-label={`Bypass ${node.label}`}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleBypass(node.id);
                          }}
                        />
                        <button
                          className="cl-node-del"
                          title="Delete node"
                          aria-label={`Delete ${node.label}`}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteNode(node.id);
                          }}
                        >
                          ×
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="cl-fx-node-body">
                    {node.type === "meter" ? (
                      <InlineMeterCanvas
                        nodeId={node.id}
                        mode={String(node.params.mode || "fft")}
                        busId={activeBusId}
                      />
                    ) : (
                      <div className="cl-fx-summary">
                        {def.params.slice(0, 2).map((spec) => {
                          const val = node.params[spec.key];
                          return (
                            <div key={spec.key} className="cl-fx-mini-row">
                              <span>{spec.label}</span>
                              <strong>
                                {typeof val === "number"
                                  ? `${val}${spec.unit || ""}`
                                  : String(val)}
                              </strong>
                            </div>
                          );
                        })}
                        {def.params.length === 0 && (
                          <span className="cl-fx-io-note">Audio Source →</span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Input Ports */}
                  {Array.from({ length: def.inputs }, (_, portIdx) => {
                    const topPct = def.inputs === 2 ? (portIdx === 0 ? "34%" : "72%") : "50%";
                    return (
                      <div
                        key={`in-${portIdx}`}
                        className="cl-port cl-port-in"
                        style={{ top: topPct }}
                        title={def.inputs === 2 ? (portIdx === 0 ? "Input A" : "Input B") : "Audio In"}
                        onMouseUp={(e) => {
                          e.stopPropagation();
                          completeWire(node.id, portIdx);
                        }}
                      />
                    );
                  })}

                  {/* Output Port */}
                  {def.outputs > 0 && (
                    <div
                      className="cl-port cl-port-out"
                      style={{ top: "50%", borderColor: def.color }}
                      title="Drag to connect cable"
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        const world = clientToWorld(e.clientX, e.clientY);
                        setWiring({
                          fromNodeId: node.id,
                          fromPort: 0,
                          mouseX: world.x,
                          mouseY: world.y,
                        });
                      }}
                    />
                  )}
                </div>
              );
            })}
          </div>
          <div className="cl-fusion-hint">
            Drag output dot → input dot to patch • Click cable to disconnect • Drag background to pan • Scroll to zoom
          </div>
        </div>
      </div>

      {/* Right Node Parameter Inspector */}
      <div className="cl-node-inspector">
        <div className="cl-palette-title">NODE INSPECTOR</div>
        {!selectedNode ? (
          <div className="cl-inspector-empty">Click any node to tweak its parameters.</div>
        ) : (
          <div className="cl-node-params-list">
            <div className="cl-node-insp-hdr">
              <span
                className="cl-fx-badge"
                style={{ background: NODE_DEFINITIONS[selectedNode.type].color }}
              >
                {NODE_DEFINITIONS[selectedNode.type].shortName}
              </span>
              <strong>{selectedNode.label}</strong>
            </div>

            {isDynamicsNodeType(selectedNode.type) && (
              <NodeDynamicsMeter nodeId={selectedNode.id} busId={activeBusId} />
            )}

            {NODE_DEFINITIONS[selectedNode.type].deletable && (
              <div className="cl-node-insp-actions">
                <button
                  className={`cl-btn cl-btn-sm ${selectedNode.bypassed ? "" : "cl-btn-active"}`}
                  onClick={() => toggleBypass(selectedNode.id)}
                >
                  {selectedNode.bypassed ? "Bypassed (OFF)" : "Active (ON)"}
                </button>
                <button
                  className="cl-btn cl-btn-sm cl-btn-danger"
                  onClick={() => deleteNode(selectedNode.id)}
                >
                  Delete
                </button>
              </div>
            )}

            {(NODE_PRESETS[selectedNode.type]?.length ?? 0) > 0 && (
              <div className="cl-param-row">
                <label>Preset</label>
                <select
                  className="cl-select"
                  aria-label="Node preset"
                  defaultValue=""
                  onChange={(e) => {
                    const preset = NODE_PRESETS[selectedNode.type]?.find(
                      (candidate) => candidate.id === e.target.value
                    );
                    if (preset) applyNodePreset(preset);
                    e.currentTarget.value = "";
                  }}
                >
                  <option value="" disabled>
                    Load a factory preset…
                  </option>
                  {NODE_PRESETS[selectedNode.type]?.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {selectedNode.type === "pitchcorrect" && (
              <div
                className="cl-strip-group"
                style={{
                  display: "block",
                  padding: "6px 8px",
                  background: "#0b111b",
                  border: "1px solid #223046",
                  borderRadius: 6,
                  fontSize: 11,
                  lineHeight: 1.5,
                }}
                aria-live="polite"
              >
                <div style={{ fontWeight: 700, color: "#a3e635" }}>PITCH REPORT</div>
                {pitchReport ? (
                  <>
                    <div>
                      Detected <strong>{pitchReport.detectedHz.toFixed(1)} Hz</strong>
                      {" → "}
                      <strong>
                        {pitchReport.note || "—"} ({pitchReport.targetHz.toFixed(1)} Hz)
                      </strong>
                    </div>
                    <div>
                      Correction <strong>{pitchReport.correctionCents.toFixed(1)}¢</strong>
                      {" · applied "}
                      {pitchReport.appliedCents.toFixed(1)}¢ · conf{" "}
                      {Math.round(pitchReport.confidence * 100)}%
                    </div>
                  </>
                ) : (
                  <div style={{ opacity: 0.7 }}>
                    Waiting for monophonic audio through this node…
                  </div>
                )}
              </div>
            )}

            {isAutotuneNode(selectedNode) ? (
              <AutotuneNodePanel
                nodeId={selectedNode.id}
                busId={activeBusId}
                params={autotuneParamsFromNode(selectedNode)}
                onChange={handleAutotuneParams}
              />
            ) : (
              NODE_DEFINITIONS[selectedNode.type].params.map((spec) => {
                const val = selectedNode.params[spec.key] ?? spec.defaultValue;
                if (spec.type === "select") {
                  return (
                    <div key={spec.key} className="cl-param-row">
                      <label>{spec.label}</label>
                      <select
                        className="cl-select"
                        aria-label={spec.label}
                        value={String(val)}
                        onChange={(e) => handleParamEdit(spec.key, e.target.value)}
                      >
                        {spec.options?.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                }
                if (spec.type === "toggle") {
                  return (
                    <div key={spec.key} className="cl-param-toggle">
                      <label>{spec.label}</label>
                      <input
                        type="checkbox"
                        aria-label={spec.label}
                        checked={Boolean(val)}
                        onChange={(e) => handleParamEdit(spec.key, e.target.checked)}
                      />
                    </div>
                  );
                }
                return (
                  <div key={spec.key} className="cl-param-row">
                    <label>
                      {spec.label}:{" "}
                      <EditableNumber
                        value={Number(val)}
                        min={spec.min ?? 0}
                        max={spec.max ?? 1}
                        step={spec.step || 1}
                        format={(v) =>
                          `${v.toFixed(spec.step && spec.step < 0.01 ? 4 : spec.step && spec.step < 1 ? 2 : 0)}${spec.unit || ""}`
                        }
                        ariaLabel={`${spec.label} value`}
                        onChange={(v) => handleParamEdit(spec.key, v)}
                      />
                    </label>
                    <input
                      type="range"
                      aria-label={spec.label}
                      min={spec.min}
                      max={spec.max}
                      step={spec.step}
                      value={Number(val)}
                      onChange={(e) => handleParamEdit(spec.key, Number(e.target.value))}
                    />
                  </div>
                );
              })
            )}

            <NodeAutomationStrip
              graph={graph}
              node={selectedNode}
              totalBeats={totalBeats}
              onChange={(lanes) =>
                onGraphChange({ ...graph, paramAutomation: lanes }, false)
              }
            />
          </div>
        )}
      </div>
    </div>
  );
};
