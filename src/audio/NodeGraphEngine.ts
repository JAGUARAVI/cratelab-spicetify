import { AutotuneProcessor, createAutotuneAudioNode } from "../autotune/live";
import { FxGraphState, FxNodeData, FxParamAutomationLane, NodeType } from "../types";
import {
  generateReverbIR,
  generateVinylNoiseBuffer,
  makeBitcrushCurve,
  makeSaturationCurve,
  ReverbSpace,
  SaturationMode,
} from "./ImpulseGen";
import {
  createDynamicsNode,
  dynamicsLatencySamples,
  updateDynamicsNode,
} from "./dynamics/worklet";
import type { DynamicsAutomationLane } from "./dynamics/worklet";
import type { DynamicsKind, DynamicsMeters, DynamicsParams } from "./dynamics/kernels";
import { createIrAudioBuffer } from "./creative/ir";
import type { IrId } from "./creative/irAssets";
import { isIrId } from "./creative/irAssets";
import type { PitchReport } from "./creative/types";
import {
  createCreativeWorkletNode,
  isCreativeWorkletReady,
  CreativeWorkletError,
} from "./creative/worklets";
import { findParamSpec } from "./creative/fxAutomation";
import { evalFxAutomationLane } from "./creative/fxAutomation";

export interface ParamAutomationTarget {
  param: AudioParam;
  /** Maps the user-facing parameter value to the AudioParam's native value. */
  toNative?: (value: number) => number;
}

export interface DspNodeInstance {
  id: string;
  type: FxNodeData["type"];
  inputs: AudioNode[];
  /** Per-input AudioNode port index (defaults to 0). */
  inputPortIndices?: number[];
  output: AudioNode;
  analyser?: AnalyserNode;
  /** Live Auto-Tune state hook for the tuner/UI (absent on other nodes). */
  autotune?: AutotuneProcessor;
  /** Present for AudioWorklet-backed dynamics/mastering nodes. */
  worklet?: AudioWorkletNode;
  /** Latest per-node meter snapshot (gain reduction / true peak). */
  getMeters?: () => DynamicsMeters | undefined;
  /** Latency in samples this node adds (lookahead limiters). */
  latencySamples?: number;
  /** Continuous parameters that can be scheduled from an automation lane. */
  paramTargets?: Record<string, ParamAutomationTarget[]>;
  /** Latest pitch-correction report, when this node produces one. */
  getReport?: () => PitchReport | null;
  updateParams: (params: Record<string, number | string | boolean>, bpm: number) => void;
  dispose: () => void;
}

function isOfflineContext(ctx: BaseAudioContext): boolean {
  return typeof OfflineAudioContext !== "undefined" && ctx instanceof OfflineAudioContext;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function makeWorkletNode(
  ctx: BaseAudioContext,
  kind: "bitcrusher" | "vocoder" | "pitchcorrect" | "granular" | "spectral",
  options: AudioWorkletNodeOptions
): AudioWorkletNode {
  if (!isCreativeWorkletReady(ctx)) {
    throw new CreativeWorkletError(
      `The ${kind} node needs its AudioWorklet module to be registered before compilation.`
    );
  }
  return createCreativeWorkletNode(ctx, kind, options);
}

/**
 * Converts beat-based FX automation into context-relative seconds for a
 * processor that does not expose AudioParams (the dynamics worklet). The first
 * point is placed at t=0 with the value the lane had at the render start, so a
 * bounce that begins mid-song still follows the drawn curve.
 */
function dynamicsAutomationForNode(
  graph: FxGraphState,
  nodeType: NodeType,
  nodeId: string,
  startBeat: number,
  beatToSeconds: (beat: number) => number
): DynamicsAutomationLane[] {
  const lanes = (graph.paramAutomation || []).filter(
    (lane) => lane.nodeId === nodeId && lane.enabled && lane.points.length > 0
  );
  if (lanes.length === 0) return [];
  const startSeconds = beatToSeconds(startBeat);
  const out: DynamicsAutomationLane[] = [];
  for (const lane of lanes) {
    const spec = findParamSpec(nodeType, lane.param);
    if (!spec || spec.type !== "range") continue;
    const min = spec.min ?? 0;
    const max = spec.max ?? 1;
    const startValue = evalFxAutomationLane(lane, startBeat, spec);
    if (startValue === null) continue;
    const points = [...lane.points]
      .sort((a, b) => a.beat - b.beat)
      .filter((point) => point.beat > startBeat)
      .map((point) => ({
        time: Math.max(0, beatToSeconds(point.beat) - startSeconds),
        value: Math.max(min, Math.min(max, point.value)),
        curve: point.curve,
      }));
    out.push({
      param: lane.param,
      points: [
        { time: 0, value: Math.max(min, Math.min(max, startValue)), curve: points[0]?.curve ?? "linear" },
        ...points,
      ],
    });
  }
  return out;
}


const DYNAMICS_NODE_KINDS: Partial<Record<NodeType, DynamicsKind>> = {
  dyneq: "dyneq",
  multiband: "multiband",
  transient: "transient",
  deesser: "deesser",
  gate: "gate",
  limiter: "limiter",
  mastering: "mastering",
};

export function isDynamicsNodeType(type: NodeType): boolean {
  return type in DYNAMICS_NODE_KINDS;
}

function divisionToSeconds(division: string, bpm: number): number {
  const beatSec = 60 / Math.max(40, Math.min(260, bpm || 120));
  switch (division) {
    case "1/16":
      return beatSec * 0.25;
    case "1/8":
      return beatSec * 0.5;
    case "3/16":
      return beatSec * 0.75;
    case "1/4":
      return beatSec;
    case "3/8":
      return beatSec * 1.5;
    case "1/2":
      return beatSec * 2;
    default:
      return beatSec * 0.5;
  }
}

function smooth(ctx: BaseAudioContext, param: AudioParam, value: number) {
  if (ctx instanceof AudioContext) {
    param.setTargetAtTime(value, ctx.currentTime, 0.015);
  } else {
    param.setValueAtTime(value, 0);
  }
}

/** Fixed tube-preamp transfer curve; drive comes from the input gain stage. */
function makeAmpPreampCurve(): Float32Array<ArrayBuffer> {
  const samples = 4097;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const bias = 0.16;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    // Asymmetric soft clip: even harmonics from the bias, odd from tanh.
    curve[i] = (Math.tanh((x + bias) * 2.4) - Math.tanh(bias * 2.4)) / 1.35;
  }
  return curve;
}

/** Push-pull power-amp soft clip with a little crossover compression. */
function makeAmpPowerCurve(): Float32Array<ArrayBuffer> {
  const samples = 4097;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    const shaped = Math.tanh(x * 1.8) * 0.92;
    // Small dead-zone smoothing around zero for the push-pull character.
    curve[i] = shaped + 0.015 * Math.sin(x * Math.PI * 6) * (1 - Math.abs(x));
  }
  return curve;
}

export function createDspNode(
  ctx: BaseAudioContext,
  data: FxNodeData,
  bpm: number,
  options: { dynamicsAutomation?: DynamicsAutomationLane[] } = {}
): DspNodeInstance {
  const disposers: Array<() => void> = [];
  const p = data.params;

  // The first value pushed into a parameter is applied immediately: a live
  // AudioContext would otherwise glide from the node's default value for ~15 ms
  // at load, while an offline render starts at the target value. That startup
  // glide made live and offline renders briefly disagree (and could shift
  // deterministic grain clocks). Subsequent edits still smooth.
  const touchedParams = new Set<AudioParam>();
  const setParam = (param: AudioParam, value: number) => {
    if (!touchedParams.has(param)) {
      touchedParams.add(param);
      param.setValueAtTime(value, 0);
      return;
    }
    smooth(ctx, param, value);
  };

  // Bypassed passthrough for non-IO nodes
  if (data.bypassed && data.type !== "input" && data.type !== "output") {
    const pass = ctx.createGain();
    const inputs = data.type === "mixer" ? [pass, ctx.createGain()] : [pass];
    if (inputs[1]) inputs[1].connect(pass);
    return {
      id: data.id,
      type: data.type,
      inputs,
      output: pass,
      updateParams: () => {},
      dispose: () => {
        inputs.forEach((n) => n.disconnect());
        pass.disconnect();
      },
    };
  }

  // --- Dynamics / mastering AudioWorklet nodes ----------------------------
  // These run the real kernels in `dynamics/kernels.ts` on the audio thread.
  // If the worklet module is not installed the typed error from
  // `createDynamicsNode` propagates to the caller instead of silently
  // bypassing the processor.
  const dynamicsKind = DYNAMICS_NODE_KINDS[data.type];
  if (dynamicsKind) {
    const node = createDynamicsNode(ctx, {
      kind: dynamicsKind,
      params: data.params as DynamicsParams,
      automation: options.dynamicsAutomation,
    });
    let latestMeters: DynamicsMeters | undefined;
    node.port.onmessage = (event: MessageEvent) => {
      const payload = event.data as { type?: string; meters?: DynamicsMeters };
      if (payload?.type === "meters" && payload.meters) latestMeters = payload.meters;
    };
    const latency = dynamicsLatencySamples(dynamicsKind, data.params as DynamicsParams, ctx.sampleRate);
    const instance: DspNodeInstance = {
      id: data.id,
      type: data.type,
      inputs: [node],
      output: node,
      worklet: node,
      latencySamples: latency,
      getMeters: () => latestMeters,
      updateParams: (params) => {
        const next = params as DynamicsParams;
        updateDynamicsNode(node, next);
        instance.latencySamples = dynamicsLatencySamples(dynamicsKind, next, ctx.sampleRate);
      },
      dispose: () => {
        try {
          node.port.onmessage = null;
          node.port.close();
        } catch {}
        try {
          node.disconnect();
        } catch {}
      },
    };
    return instance;
  }

  switch (data.type) {
    case "input": {
      const out = ctx.createGain();
      return {
        id: data.id,
        type: data.type,
        inputs: [out],
        output: out,
        updateParams: () => {},
        dispose: () => out.disconnect(),
      };
    }

    case "output": {
      const input = ctx.createGain();
      const dcBlock = ctx.createBiquadFilter();
      dcBlock.type = "highpass";
      dcBlock.frequency.value = 20;
      dcBlock.Q.value = 0.707;
      const masterGain = ctx.createGain();
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1.5;
      limiter.knee.value = 6;
      limiter.ratio.value = 18;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.08;

      const out = ctx.createGain();
      input.connect(dcBlock).connect(masterGain);
      let limiterConnected: boolean | null = null;

      const apply = (params: Record<string, number | string | boolean>) => {
        setParam(masterGain.gain, Number(params.volume ?? 0.9));
        const wantLimiter = params.limiter !== false;
        if (wantLimiter !== limiterConnected) {
          // Only rewire when the bypass state actually flips; rewriting the
          // connections on every knob tick causes avoidable graph churn.
          masterGain.disconnect();
          limiter.disconnect();
          if (wantLimiter) {
            masterGain.connect(limiter);
            limiter.connect(out);
          } else {
            masterGain.connect(out);
          }
          limiterConnected = wantLimiter;
        }
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: out,
        updateParams: (params) => apply(params),
        dispose: () => {
          input.disconnect();
          dcBlock.disconnect();
          masterGain.disconnect();
          limiter.disconnect();
          out.disconnect();
        },
      };
    }

    case "gain": {
      const gain = ctx.createGain();
      const panner = ctx.createStereoPanner();
      gain.connect(panner);
      const apply = (params: Record<string, number | string | boolean>) => {
        setParam(gain.gain, Number(params.gain ?? 1));
        setParam(panner.pan, Number(params.pan ?? 0));
      };
      apply(p);
      return {
        id: data.id,
        type: data.type,
        inputs: [gain],
        output: panner,
        updateParams: (params) => apply(params),
        dispose: () => {
          gain.disconnect();
          panner.disconnect();
        },
      };
    }

    case "mixer": {
      const inA = ctx.createGain();
      const inB = ctx.createGain();
      const out = ctx.createGain();
      inA.connect(out);
      inB.connect(out);

      const apply = (params: Record<string, number | string | boolean>) => {
        const bal = Math.max(0, Math.min(1, Number(params.balance ?? 0.5)));
        setParam(inA.gain, Math.cos(bal * Math.PI * 0.5));
        setParam(inB.gain, Math.sin(bal * Math.PI * 0.5));
        setParam(out.gain, Number(params.gain ?? 1));
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [inA, inB],
        output: out,
        updateParams: (params) => apply(params),
        dispose: () => {
          inA.disconnect();
          inB.disconnect();
          out.disconnect();
        },
      };
    }

    case "meter": {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.8;
      return {
        id: data.id,
        type: data.type,
        inputs: [analyser],
        output: analyser,
        analyser,
        updateParams: () => {},
        dispose: () => analyser.disconnect(),
      };
    }

    case "reverb": {
      const input = ctx.createGain();
      const dry = ctx.createGain();
      const wet = ctx.createGain();
      const predelay = ctx.createDelay(0.5);
      const convolver = ctx.createConvolver();
      const out = ctx.createGain();

      input.connect(dry).connect(out);
      input.connect(predelay).connect(convolver).connect(wet).connect(out);

      let lastIrKey = "";
      const apply = (params: Record<string, number | string | boolean>) => {
        const space = (String(params.space ?? "hall") as ReverbSpace);
        const decay = Number(params.decay ?? 2.8);
        const damping = Number(params.damping ?? 0.45);
        const mix = Number(params.mix ?? 0.35);
        const pre = Number(params.predelay ?? 0.02);

        const irKey = `${space}:${decay.toFixed(1)}:${damping.toFixed(2)}`;
        if (irKey !== lastIrKey) {
          convolver.buffer = generateReverbIR(ctx, space, decay, damping);
          lastIrKey = irKey;
        }
        setParam(predelay.delayTime, pre);
        setParam(dry.gain, 1 - mix * 0.65);
        setParam(wet.gain, mix * 1.15);
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: out,
        updateParams: (params) => apply(params),
        dispose: () => {
          input.disconnect();
          dry.disconnect();
          wet.disconnect();
          predelay.disconnect();
          convolver.disconnect();
          out.disconnect();
        },
      };
    }

    case "delay": {
      const input = ctx.createGain();
      const dry = ctx.createGain();
      const wet = ctx.createGain();
      const delayL = ctx.createDelay(2.5);
      const delayR = ctx.createDelay(2.5);
      const fbL = ctx.createGain();
      const fbR = ctx.createGain();
      const tone = ctx.createBiquadFilter();
      tone.type = "lowpass";
      const merger = ctx.createChannelMerger(2);
      const out = ctx.createGain();

      input.connect(dry).connect(out);
      input.connect(tone);
      tone.connect(delayL);
      // Ping-pong cross feedback L -> R -> L
      delayL.connect(fbL).connect(delayR);
      delayR.connect(fbR).connect(delayL);
      delayL.connect(merger, 0, 0);
      delayR.connect(merger, 0, 1);
      merger.connect(wet).connect(out);

      const apply = (params: Record<string, number | string | boolean>, curBpm: number) => {
        const dt = Math.min(2.0, divisionToSeconds(String(params.division ?? "3/16"), curBpm));
        const fb = Math.min(0.88, Number(params.feedback ?? 0.42));
        const mix = Number(params.mix ?? 0.3);
        setParam(delayL.delayTime, dt);
        setParam(delayR.delayTime, dt);
        setParam(fbL.gain, fb);
        setParam(fbR.gain, fb);
        setParam(tone.frequency, Number(params.tone ?? 4200));
        setParam(dry.gain, 1 - mix * 0.45);
        setParam(wet.gain, mix);
      };
      apply(p, bpm);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: out,
        updateParams: (params, curBpm) => apply(params, curBpm),
        dispose: () => {
          [input, dry, wet, delayL, delayR, fbL, fbR, tone, merger, out].forEach((n) => n.disconnect());
        },
      };
    }

    case "chorus": {
      const input = ctx.createGain();
      const dry = ctx.createGain();
      const wet = ctx.createGain();
      const delayL = ctx.createDelay(0.1);
      const delayR = ctx.createDelay(0.1);
      delayL.delayTime.value = 0.018;
      delayR.delayTime.value = 0.022;

      const lfoL = ctx.createOscillator();
      const lfoR = ctx.createOscillator();
      const depthL = ctx.createGain();
      const depthR = ctx.createGain();
      lfoL.type = "sine";
      lfoR.type = "triangle";

      const merger = ctx.createChannelMerger(2);
      const out = ctx.createGain();

      input.connect(dry).connect(out);
      input.connect(delayL);
      input.connect(delayR);
      lfoL.connect(depthL).connect(delayL.delayTime);
      lfoR.connect(depthR).connect(delayR.delayTime);
      delayL.connect(merger, 0, 0);
      delayR.connect(merger, 0, 1);
      merger.connect(wet).connect(out);

      lfoL.start();
      lfoR.start();
      disposers.push(() => {
        try { lfoL.stop(); lfoR.stop(); } catch {}
      });

      const apply = (params: Record<string, number | string | boolean>) => {
        const rate = Number(params.rate ?? 0.8);
        const depth = Number(params.depth ?? 0.004);
        const mix = Number(params.mix ?? 0.45);
        setParam(lfoL.frequency, rate);
        setParam(lfoR.frequency, rate * 1.13);
        setParam(depthL.gain, depth);
        setParam(depthR.gain, depth);
        setParam(dry.gain, 1 - mix * 0.4);
        setParam(wet.gain, mix);
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: out,
        updateParams: (params) => apply(params),
        dispose: () => {
          disposers.forEach((d) => d());
          [input, dry, wet, delayL, delayR, lfoL, lfoR, depthL, depthR, merger, out].forEach((n) => n.disconnect());
        },
      };
    }

    case "flanger": {
      const input = ctx.createGain();
      const dry = ctx.createGain();
      const wet = ctx.createGain();
      const delay = ctx.createDelay(0.05);
      delay.delayTime.value = 0.005;
      const fb = ctx.createGain();
      const lfo = ctx.createOscillator();
      const depth = ctx.createGain();
      const out = ctx.createGain();

      input.connect(dry).connect(out);
      input.connect(delay);
      delay.connect(fb).connect(delay);
      lfo.connect(depth).connect(delay.delayTime);
      delay.connect(wet).connect(out);

      lfo.start();
      disposers.push(() => { try { lfo.stop(); } catch {} });

      const apply = (params: Record<string, number | string | boolean>) => {
        setParam(lfo.frequency, Number(params.rate ?? 0.35));
        setParam(depth.gain, Number(params.depth ?? 0.003));
        setParam(fb.gain, Math.min(0.85, Number(params.feedback ?? 0.55)));
        const mix = Number(params.mix ?? 0.45);
        setParam(dry.gain, 1 - mix * 0.4);
        setParam(wet.gain, mix);
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: out,
        updateParams: (params) => apply(params),
        dispose: () => {
          disposers.forEach((d) => d());
          [input, dry, wet, delay, fb, lfo, depth, out].forEach((n) => n.disconnect());
        },
      };
    }

    case "phaser": {
      const input = ctx.createGain();
      const dry = ctx.createGain();
      const wet = ctx.createGain();
      const stages = Array.from({ length: 4 }, () => {
        const f = ctx.createBiquadFilter();
        f.type = "allpass";
        f.Q.value = 1.4;
        return f;
      });
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      const out = ctx.createGain();

      input.connect(dry).connect(out);
      input.connect(stages[0]);
      for (let i = 0; i < stages.length - 1; i++) {
        stages[i].connect(stages[i + 1]);
      }
      stages[stages.length - 1].connect(wet).connect(out);
      lfo.connect(lfoGain);
      stages.forEach((s) => lfoGain.connect(s.frequency));
      lfo.start();
      disposers.push(() => { try { lfo.stop(); } catch {} });

      const apply = (params: Record<string, number | string | boolean>) => {
        const base = Number(params.baseFreq ?? 850);
        const depth = Number(params.depth ?? 600);
        const mix = Number(params.mix ?? 0.5);
        setParam(lfo.frequency, Number(params.rate ?? 0.45));
        setParam(lfoGain.gain, depth);
        stages.forEach((s, i) => setParam(s.frequency, base * (1 + i * 0.25)));
        setParam(dry.gain, 1 - mix * 0.45);
        setParam(wet.gain, mix);
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: out,
        updateParams: (params) => apply(params),
        dispose: () => {
          disposers.forEach((d) => d());
          [input, dry, wet, lfo, lfoGain, out, ...stages].forEach((n) => n.disconnect());
        },
      };
    }

    case "filter": {
      const filter = ctx.createBiquadFilter();
      const apply = (params: Record<string, number | string | boolean>) => {
        filter.type = (String(params.mode ?? "lowpass") as BiquadFilterType);
        setParam(filter.frequency, Number(params.freq ?? 3200));
        setParam(filter.Q, Number(params.q ?? 1.2));
      };
      apply(p);
      return {
        id: data.id,
        type: data.type,
        inputs: [filter],
        output: filter,
        updateParams: (params) => apply(params),
        dispose: () => filter.disconnect(),
      };
    }

    case "autofilter": {
      const filter = ctx.createBiquadFilter();
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.connect(lfoGain).connect(filter.frequency);
      lfo.start();
      disposers.push(() => { try { lfo.stop(); } catch {} });

      const apply = (params: Record<string, number | string | boolean>) => {
        filter.type = (String(params.mode ?? "lowpass") as BiquadFilterType);
        setParam(lfo.frequency, Number(params.rate ?? 0.5));
        setParam(filter.frequency, Number(params.baseFreq ?? 1200));
        setParam(lfoGain.gain, Number(params.depth ?? 900));
        setParam(filter.Q, Number(params.q ?? 2.5));
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [filter],
        output: filter,
        updateParams: (params) => apply(params),
        dispose: () => {
          disposers.forEach((d) => d());
          filter.disconnect();
          lfo.disconnect();
          lfoGain.disconnect();
        },
      };
    }

    case "eq3": {
      const low = ctx.createBiquadFilter();
      low.type = "lowshelf";
      low.frequency.value = 120;
      const mid = ctx.createBiquadFilter();
      mid.type = "peaking";
      mid.frequency.value = 1200;
      mid.Q.value = 0.9;
      const high = ctx.createBiquadFilter();
      high.type = "highshelf";
      high.frequency.value = 6500;

      low.connect(mid).connect(high);
      const apply = (params: Record<string, number | string | boolean>) => {
        setParam(low.gain, Number(params.low ?? 0));
        setParam(mid.gain, Number(params.mid ?? 0));
        setParam(high.gain, Number(params.high ?? 2));
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [low],
        output: high,
        updateParams: (params) => apply(params),
        dispose: () => {
          low.disconnect();
          mid.disconnect();
          high.disconnect();
        },
      };
    }

    case "midside": {
      // True Mid/Side Matrix: M = (L+R)*0.5, S = (L-R)*0.5 -> L' = M+S, R' = M-S
      const input = ctx.createGain();
      const splitter = ctx.createChannelSplitter(2);
      const midSum = ctx.createGain();
      const sideL = ctx.createGain();
      const sideRInv = ctx.createGain();
      sideRInv.gain.value = -1;
      const sideSum = ctx.createGain();

      const midHP = ctx.createBiquadFilter();
      midHP.type = "highpass";
      const midGain = ctx.createGain();
      const sideGain = ctx.createGain();

      const sideOutInv = ctx.createGain();
      sideOutInv.gain.value = -1;

      const outL = ctx.createGain();
      const outR = ctx.createGain();
      const merger = ctx.createChannelMerger(2);

      input.connect(splitter);
      // Mid = (L + R) * 0.5
      midSum.gain.value = 0.5;
      splitter.connect(midSum, 0);
      splitter.connect(midSum, 1);
      midSum.connect(midHP).connect(midGain);

      // Side = (L - R) * 0.5
      sideSum.gain.value = 0.5;
      splitter.connect(sideL, 0);
      splitter.connect(sideRInv, 1);
      sideL.connect(sideSum);
      sideRInv.connect(sideSum);
      sideSum.connect(sideGain);

      // Reconstruct L = M + S, R = M - S
      midGain.connect(outL);
      sideGain.connect(outL);
      midGain.connect(outR);
      sideGain.connect(sideOutInv).connect(outR);

      outL.connect(merger, 0, 0);
      outR.connect(merger, 0, 1);

      const apply = (params: Record<string, number | string | boolean>) => {
        setParam(midGain.gain, Number(params.midGain ?? 1.2));
        setParam(sideGain.gain, Number(params.sideGain ?? 0.8));
        setParam(midHP.frequency, Number(params.vocalFocus ?? 180));
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: merger,
        updateParams: (params) => apply(params),
        dispose: () => {
          [input, splitter, midSum, sideL, sideRInv, sideSum, midHP, midGain, sideGain, sideOutInv, outL, outR, merger].forEach((n) => n.disconnect());
        },
      };
    }

    case "saturation": {
      const input = ctx.createGain();
      const dry = ctx.createGain();
      const wet = ctx.createGain();
      const shaper = ctx.createWaveShaper();
      shaper.oversample = "2x";
      const tone = ctx.createBiquadFilter();
      tone.type = "lowpass";
      const out = ctx.createGain();

      input.connect(dry).connect(out);
      input.connect(shaper).connect(tone).connect(wet).connect(out);

      let curveKey = "";
      const apply = (params: Record<string, number | string | boolean>) => {
        const mode = (String(params.mode ?? "tape") as SaturationMode);
        const drive = Number(params.drive ?? 0.35);
        const mix = Number(params.mix ?? 0.65);
        const nextCurveKey = `${mode}:${drive}`;
        if (nextCurveKey !== curveKey) {
          shaper.curve = makeSaturationCurve(mode, drive);
          curveKey = nextCurveKey;
        }
        setParam(tone.frequency, Number(params.tone ?? 9500));
        setParam(dry.gain, 1 - mix);
        setParam(wet.gain, mix * 0.92);
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: out,
        updateParams: (params) => apply(params),
        dispose: () => {
          [input, dry, wet, shaper, tone, out].forEach((n) => n.disconnect());
        },
      };
    }

    case "lofi": {
      const input = ctx.createGain();
      const crusher = ctx.createWaveShaper();
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      const wowDelay = ctx.createDelay(0.05);
      wowDelay.delayTime.value = 0.01;
      const wowLfo = ctx.createOscillator();
      wowLfo.frequency.value = 0.55;
      const wowDepth = ctx.createGain();

      const crackleSrc = ctx.createBufferSource();
      crackleSrc.buffer = generateVinylNoiseBuffer(ctx, 5);
      crackleSrc.loop = true;
      const crackleGain = ctx.createGain();
      // Free-running vinyl crackle must not leak static while the live engine
      // is paused: in a live AudioContext the noise only opens while input
      // signal is present (kept open briefly for gaps/decays). Offline renders
      // keep the full effect through the whole range.
      const liveContext = typeof AudioContext !== "undefined" && ctx instanceof AudioContext;
      const crackleGate = ctx.createGain();
      crackleGate.gain.value = liveContext ? 0 : 1;
      const out = ctx.createGain();

      input.connect(crusher).connect(lp).connect(wowDelay).connect(out);
      wowLfo.connect(wowDepth).connect(wowDelay.delayTime);
      crackleSrc.connect(crackleGain).connect(crackleGate).connect(out);

      wowLfo.start();
      crackleSrc.start();
      disposers.push(() => {
        try { wowLfo.stop(); crackleSrc.stop(); } catch {}
      });

      let activityTimer: number | null = null;
      let activityAnalyser: AnalyserNode | null = null;
      let activityTap: GainNode | null = null;
      if (liveContext && typeof window !== "undefined" && typeof ctx.createAnalyser === "function") {
        activityAnalyser = ctx.createAnalyser();
        activityAnalyser.fftSize = 256;
        activityAnalyser.smoothingTimeConstant = 0;
        activityTap = ctx.createGain();
        activityTap.gain.value = 0;
        input.connect(activityAnalyser);
        activityAnalyser.connect(activityTap).connect(out);
        const samples = new Float32Array(activityAnalyser.fftSize);
        let openUntil = 0;
        const poll = () => {
          try {
            activityAnalyser?.getFloatTimeDomainData(samples);
            let sum = 0;
            for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
            const rms = Math.sqrt(sum / samples.length);
            const now = ctx.currentTime;
            if (rms > 0.0008) openUntil = now + 0.25;
            const open = now < openUntil;
            crackleGate.gain.setTargetAtTime(open ? 1 : 0, now, open ? 0.008 : 0.06);
          } catch {}
          activityTimer = window.setTimeout(poll, 50);
        };
        activityTimer = window.setTimeout(poll, 30);
      }

      let lastBits = Number.NaN;
      const apply = (params: Record<string, number | string | boolean>) => {
        const bits = Number(params.bits ?? 9);
        if (bits !== lastBits) {
          crusher.curve = makeBitcrushCurve(bits);
          lastBits = bits;
        }
        setParam(lp.frequency, Number(params.tone ?? 3800));
        setParam(crackleGain.gain, Number(params.crackle ?? 0.14));
        setParam(wowDepth.gain, Number(params.wow ?? 0.0025));
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: out,
        updateParams: (params) => apply(params),
        dispose: () => {
          if (activityTimer !== null && typeof window !== "undefined") {
            window.clearTimeout(activityTimer);
            activityTimer = null;
          }
          disposers.forEach((d) => d());
          [
            input,
            crusher,
            lp,
            wowDelay,
            wowLfo,
            wowDepth,
            crackleSrc,
            crackleGain,
            crackleGate,
            activityAnalyser,
            activityTap,
            out,
          ].forEach((n) => {
            if (n) n.disconnect();
          });
        },
      };
    }

    case "ringmod": {
      const input = ctx.createGain();
      const dry = ctx.createGain();
      const wet = ctx.createGain();
      const modGain = ctx.createGain();
      modGain.gain.value = 0;
      const carrier = ctx.createOscillator();
      carrier.type = "sine";
      const out = ctx.createGain();

      input.connect(dry).connect(out);
      input.connect(modGain).connect(wet).connect(out);
      carrier.connect(modGain.gain);
      carrier.start();
      disposers.push(() => { try { carrier.stop(); } catch {} });

      const apply = (params: Record<string, number | string | boolean>) => {
        setParam(carrier.frequency, Number(params.freq ?? 220));
        const mix = Number(params.mix ?? 0.35);
        setParam(dry.gain, 1 - mix);
        setParam(wet.gain, mix);
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: out,
        updateParams: (params) => apply(params),
        dispose: () => {
          disposers.forEach((d) => d());
          [input, dry, wet, modGain, carrier, out].forEach((n) => n.disconnect());
        },
      };
    }

    case "tremolo": {
      const input = ctx.createGain();
      const ampGain = ctx.createGain();
      const panner = ctx.createStereoPanner();
      const lfo = ctx.createOscillator();
      const lfoAmp = ctx.createGain();
      const lfoPan = ctx.createGain();

      input.connect(ampGain).connect(panner);
      lfo.connect(lfoAmp).connect(ampGain.gain);
      lfo.connect(lfoPan).connect(panner.pan);
      lfo.start();
      disposers.push(() => { try { lfo.stop(); } catch {} });

      const apply = (params: Record<string, number | string | boolean>) => {
        const rate = Number(params.rate ?? 4);
        const depth = Number(params.depth ?? 0.55);
        const stereo = Boolean(params.stereo ?? true);
        setParam(lfo.frequency, rate);
        if (stereo) {
          setParam(ampGain.gain, 1);
          setParam(lfoAmp.gain, 0);
          setParam(lfoPan.gain, depth);
        } else {
          setParam(ampGain.gain, 1 - depth * 0.5);
          setParam(lfoAmp.gain, depth * 0.5);
          setParam(lfoPan.gain, 0);
        }
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: panner,
        updateParams: (params) => apply(params),
        dispose: () => {
          disposers.forEach((d) => d());
          [input, ampGain, panner, lfo, lfoAmp, lfoPan].forEach((n) => n.disconnect());
        },
      };
    }

    case "compressor": {
      const comp = ctx.createDynamicsCompressor();
      const makeup = ctx.createGain();
      comp.connect(makeup);

      const apply = (params: Record<string, number | string | boolean>) => {
        setParam(comp.threshold, Number(params.threshold ?? -18));
        setParam(comp.ratio, Number(params.ratio ?? 5));
        setParam(comp.attack, Number(params.attack ?? 0.008));
        setParam(comp.release, Number(params.release ?? 0.15));
        setParam(makeup.gain, Number(params.makeup ?? 1.25));
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [comp],
        output: makeup,
        updateParams: (params) => apply(params),
        dispose: () => {
          comp.disconnect();
          makeup.disconnect();
        },
      };
    }

    case "autotune": {
      const handle = createAutotuneAudioNode(ctx, p);
      return {
        id: data.id,
        type: data.type,
        inputs: [handle.input],
        output: handle.output,
        autotune: handle.processor,
        updateParams: (params) => handle.updateParams(params),
        dispose: () => handle.dispose(),
      };
    }

    case "sidechain": {
      const input = ctx.createGain();
      const duckGain = ctx.createGain();
      const lfo = ctx.createOscillator();
      // Sawtooth ramping up from -1 to +1 simulates classic kick sidechain release curve
      lfo.type = "sawtooth";
      const lfoScale = ctx.createGain();

      input.connect(duckGain);
      lfo.connect(lfoScale).connect(duckGain.gain);
      lfo.start();
      disposers.push(() => { try { lfo.stop(); } catch {} });

      const apply = (params: Record<string, number | string | boolean>, curBpm: number) => {
        const periodSec = divisionToSeconds(String(params.division ?? "1/4"), curBpm);
        const depth = Math.max(0, Math.min(0.95, Number(params.depth ?? 0.65)));
        setParam(lfo.frequency, 1 / Math.max(0.05, periodSec));
        setParam(duckGain.gain, 1 - depth * 0.5);
        setParam(lfoScale.gain, depth * 0.5);
      };
      apply(p, bpm);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: duckGain,
        updateParams: (params, curBpm) => apply(params, curBpm),
        dispose: () => {
          disposers.forEach((d) => d());
          [input, duckGain, lfo, lfoScale].forEach((n) => n.disconnect());
        },
      };
    }

    case "convolution": {
      const input = ctx.createGain();
      const dry = ctx.createGain();
      const predelay = ctx.createDelay(0.5);
      const convolver = ctx.createConvolver();
      convolver.normalize = false;
      const damping = ctx.createBiquadFilter();
      damping.type = "lowpass";
      damping.Q.value = 0.707;
      const lowcut = ctx.createBiquadFilter();
      lowcut.type = "highpass";
      lowcut.Q.value = 0.707;
      const wet = ctx.createGain();
      const returnGain = ctx.createGain();
      const out = ctx.createGain();

      input.connect(dry).connect(out);
      input
        .connect(predelay)
        .connect(convolver)
        .connect(damping)
        .connect(lowcut)
        .connect(wet)
        .connect(returnGain)
        .connect(out);

      let irKey = "";
      const apply = (params: Record<string, number | string | boolean>) => {
        const rawSpace = String(params.space ?? "royal-ballroom");
        const space: IrId = isIrId(rawSpace) ? rawSpace : "royal-ballroom";
        const length = clamp(Number(params.length ?? 1), 0.1, 1);
        const mix = clamp(Number(params.mix ?? 0.3), 0, 1);
        const nextKey = `${space}:${length.toFixed(2)}`;
        if (nextKey !== irKey) {
          convolver.buffer = createIrAudioBuffer(ctx, space, { lengthScale: length });
          irKey = nextKey;
        }
        const dampingAmount = clamp(Number(params.damping ?? 0.35), 0, 1);
        const dampHz = 20000 * Math.pow(0.055, dampingAmount); // 20 kHz -> ~1.1 kHz
        setParam(predelay.delayTime, clamp(Number(params.predelay ?? 0.015), 0, 0.15));
        setParam(damping.frequency, dampHz);
        setParam(lowcut.frequency, clamp(Number(params.lowcut ?? 60), 20, 400));
        setParam(dry.gain, 1 - mix);
        setParam(wet.gain, mix);
        setParam(returnGain.gain, clamp(Number(params.gain ?? 1), 0, 2));
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: out,
        updateParams: (params) => apply(params),
        paramTargets: {
          mix: [
            { param: wet.gain },
            { param: dry.gain, toNative: (v) => 1 - clamp(v, 0, 1) },
          ],
          gain: [{ param: returnGain.gain }],
          predelay: [{ param: predelay.delayTime }],
          damping: [{ param: damping.frequency, toNative: (v) => 20000 * Math.pow(0.055, clamp(v, 0, 1)) }],
          lowcut: [{ param: lowcut.frequency }],
        },
        dispose: () => {
          [input, dry, predelay, convolver, damping, lowcut, wet, returnGain, out].forEach((n) =>
            n.disconnect()
          );
        },
      };
    }

    case "tape": {
      const input = ctx.createGain();
      const dry = ctx.createGain();
      const preEmphasis = ctx.createBiquadFilter();
      preEmphasis.type = "highshelf";
      preEmphasis.frequency.value = 4200;
      preEmphasis.gain.value = 3.5;
      const preGain = ctx.createGain();
      const shaper = ctx.createWaveShaper();
      shaper.oversample = "4x";
      const headBump = ctx.createBiquadFilter();
      headBump.type = "lowshelf";
      headBump.frequency.value = 95;
      const hfLoss = ctx.createBiquadFilter();
      hfLoss.type = "lowpass";
      hfLoss.Q.value = 0.707;
      const wowDelay = ctx.createDelay(0.05);
      wowDelay.delayTime.value = 0.012;
      const wowLfo = ctx.createOscillator();
      wowLfo.type = "sine";
      wowLfo.frequency.value = 0.55;
      const wowDepth = ctx.createGain();
      const flutterLfo = ctx.createOscillator();
      flutterLfo.type = "sine";
      flutterLfo.frequency.value = 6.3;
      const flutterDepth = ctx.createGain();
      const wet = ctx.createGain();
      const out = ctx.createGain();

      input.connect(dry).connect(out);
      input
        .connect(preEmphasis)
        .connect(preGain)
        .connect(shaper)
        .connect(headBump)
        .connect(hfLoss)
        .connect(wowDelay)
        .connect(wet)
        .connect(out);
      wowLfo.connect(wowDepth).connect(wowDelay.delayTime);
      flutterLfo.connect(flutterDepth).connect(wowDelay.delayTime);
      wowLfo.start();
      flutterLfo.start();
      disposers.push(() => {
        try {
          wowLfo.stop();
          flutterLfo.stop();
        } catch {}
      });

      let curveKey = "";
      const apply = (params: Record<string, number | string | boolean>) => {
        const drive = clamp(Number(params.drive ?? 0.4), 0, 1);
        const mix = clamp(Number(params.mix ?? 0.7), 0, 1);
        const nextCurve = `tape:${drive.toFixed(3)}`;
        if (nextCurve !== curveKey) {
          shaper.curve = makeSaturationCurve("tape", drive);
          curveKey = nextCurve;
        }
        const driveGain = 1 + drive * 8;
        setParam(preGain.gain, driveGain);
        // Compensate so drive changes character rather than only level.
        setParam(wet.gain, mix / Math.sqrt(driveGain));
        setParam(dry.gain, 1 - mix);
        setParam(hfLoss.frequency, clamp(Number(params.tone ?? 9000), 2000, 18000));
        setParam(headBump.gain, clamp(Number(params.headBump ?? 0.35), 0, 1) * 7);
        setParam(wowDepth.gain, clamp(Number(params.wow ?? 0.0012), 0, 0.006));
        setParam(flutterDepth.gain, clamp(Number(params.flutter ?? 0.0006), 0, 0.003));
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: out,
        updateParams: (params) => apply(params),
        paramTargets: {
          drive: [{ param: preGain.gain, toNative: (v) => 1 + clamp(v, 0, 1) * 8 }],
          mix: [
            { param: wet.gain },
            { param: dry.gain, toNative: (v) => 1 - clamp(v, 0, 1) },
          ],
          tone: [{ param: hfLoss.frequency }],
          headBump: [{ param: headBump.gain, toNative: (v) => clamp(v, 0, 1) * 7 }],
          wow: [{ param: wowDepth.gain }],
          flutter: [{ param: flutterDepth.gain }],
        },
        dispose: () => {
          disposers.forEach((d) => d());
          [
            input,
            dry,
            preEmphasis,
            preGain,
            shaper,
            headBump,
            hfLoss,
            wowDelay,
            wowLfo,
            wowDepth,
            flutterLfo,
            flutterDepth,
            wet,
            out,
          ].forEach((n) => n.disconnect());
        },
      };
    }

    case "console": {
      const input = ctx.createGain();
      const dry = ctx.createGain();
      const inputGain = ctx.createGain();
      const shaper = ctx.createWaveShaper();
      shaper.oversample = "2x";
      const transformer = ctx.createBiquadFilter();
      transformer.type = "lowshelf";
      transformer.frequency.value = 110;
      const air = ctx.createBiquadFilter();
      air.type = "highshelf";
      air.frequency.value = 8200;
      const trim = ctx.createGain();
      const wet = ctx.createGain();
      const out = ctx.createGain();

      input.connect(dry).connect(out);
      input
        .connect(inputGain)
        .connect(shaper)
        .connect(transformer)
        .connect(air)
        .connect(trim)
        .connect(wet)
        .connect(out);

      let curveKey = "";
      const apply = (params: Record<string, number | string | boolean>) => {
        const drive = clamp(Number(params.drive ?? 0.35), 0, 1);
        const nextCurve = `console:${drive.toFixed(3)}`;
        if (nextCurve !== curveKey) {
          shaper.curve = makeSaturationCurve("tube", drive);
          curveKey = nextCurve;
        }
        const gain = 1 + drive * 4;
        setParam(inputGain.gain, gain);
        setParam(trim.gain, 1 / gain);
        setParam(transformer.gain, clamp(Number(params.transformer ?? 0.4), 0, 1) * 7);
        setParam(air.gain, clamp(Number(params.air ?? 0.3), 0, 1) * 5);
        const mix = clamp(Number(params.mix ?? 0.65), 0, 1);
        setParam(wet.gain, mix);
        setParam(dry.gain, 1 - mix);
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: out,
        updateParams: (params) => apply(params),
        paramTargets: {
          drive: [{ param: inputGain.gain, toNative: (v) => 1 + clamp(v, 0, 1) * 4 }],
          transformer: [{ param: transformer.gain, toNative: (v) => clamp(v, 0, 1) * 7 }],
          air: [{ param: air.gain, toNative: (v) => clamp(v, 0, 1) * 5 }],
          mix: [
            { param: wet.gain },
            { param: dry.gain, toNative: (v) => 1 - clamp(v, 0, 1) },
          ],
        },
        dispose: () => {
          [input, dry, inputGain, shaper, transformer, air, trim, wet, out].forEach((n) =>
            n.disconnect()
          );
        },
      };
    }

    case "amp": {
      const input = ctx.createGain();
      const dry = ctx.createGain();
      const inputGain = ctx.createGain();
      const preamp = ctx.createWaveShaper();
      preamp.oversample = "4x";
      const bass = ctx.createBiquadFilter();
      bass.type = "lowshelf";
      bass.frequency.value = 110;
      const mid = ctx.createBiquadFilter();
      mid.type = "peaking";
      mid.frequency.value = 780;
      mid.Q.value = 0.75;
      const treble = ctx.createBiquadFilter();
      treble.type = "highshelf";
      treble.frequency.value = 2800;
      const presence = ctx.createBiquadFilter();
      presence.type = "peaking";
      presence.frequency.value = 4200;
      presence.Q.value = 0.7;
      const power = ctx.createWaveShaper();
      power.oversample = "2x";
      const cab = ctx.createConvolver();
      cab.normalize = false;
      const cabBypass = ctx.createGain();
      const master = ctx.createGain();
      const wet = ctx.createGain();
      const out = ctx.createGain();

      input.connect(dry).connect(out);
      input
        .connect(inputGain)
        .connect(preamp)
        .connect(bass)
        .connect(mid)
        .connect(treble)
        .connect(presence)
        .connect(power);
      power.connect(cab).connect(cabBypass).connect(master).connect(wet).connect(out);

      let cabKey = "";
      preamp.curve = makeAmpPreampCurve();
      power.curve = makeAmpPowerCurve();
      const apply = (params: Record<string, number | string | boolean>) => {
        const gain = clamp(Number(params.gain ?? 2.2), 0.2, 8);
        setParam(inputGain.gain, gain);
        setParam(bass.gain, clamp(Number(params.bass ?? 2), -12, 12));
        setParam(mid.gain, clamp(Number(params.mid ?? -1), -12, 12));
        setParam(treble.gain, clamp(Number(params.treble ?? 3.5), -12, 12));
        setParam(presence.gain, clamp(Number(params.presence ?? 4), -12, 12));
        setParam(master.gain, clamp(Number(params.master ?? 0.8), 0, 1.5));

        const cabId = String(params.cab ?? "jester-4x12-v30");
        const nextCab = cabId === "direct" ? "direct" : "jester-4x12-v30";
        if (nextCab !== cabKey) {
          if (nextCab === "direct") {
            cab.buffer = null;
          } else {
            cab.buffer = createIrAudioBuffer(ctx, "jester-4x12-v30", { forceStereo: true });
          }
          cabKey = nextCab;
        }
        // A direct amp is louder than a mic'd cab; balance the two modes.
        setParam(cabBypass.gain, nextCab === "direct" ? 0.55 : 1);
        const mix = clamp(Number(params.mix ?? 1), 0, 1);
        setParam(wet.gain, mix);
        setParam(dry.gain, 1 - mix);
      };
      apply(p);

      return {
        id: data.id,
        type: data.type,
        inputs: [input],
        output: out,
        updateParams: (params) => apply(params),
        paramTargets: {
          gain: [{ param: inputGain.gain }],
          master: [{ param: master.gain }],
          mix: [
            { param: wet.gain },
            { param: dry.gain, toNative: (v) => 1 - clamp(v, 0, 1) },
          ],
        },
        dispose: () => {
          [input, dry, inputGain, preamp, bass, mid, treble, presence, power, cab, cabBypass, master, wet, out].forEach(
            (n) => n.disconnect()
          );
        },
      };
    }

    case "bitcrusher": {
      const node = makeWorkletNode(ctx, "bitcrusher", {
        processorOptions: { seed: 0x51ed270b },
      });
      const out = ctx.createGain();
      node.connect(out);
      const apply = (params: Record<string, number | string | boolean>) => {
        const bits = node.parameters.get("bits");
        const ds = node.parameters.get("downsample");
        const dither = node.parameters.get("dither");
        const mix = node.parameters.get("mix");
        if (bits) setParam(bits, clamp(Number(params.bits ?? 9), 2, 16));
        if (ds) setParam(ds, clamp(Number(params.downsample ?? 4), 1, 64));
        if (dither) setParam(dither, clamp(Number(params.dither ?? 0), 0, 1));
        if (mix) setParam(mix, clamp(Number(params.mix ?? 0.75), 0, 1));
      };
      apply(p);
      return {
        id: data.id,
        type: data.type,
        inputs: [node],
        output: out,
        updateParams: (params) => apply(params),
        paramTargets: {
          bits: [{ param: node.parameters.get("bits")! }],
          downsample: [{ param: node.parameters.get("downsample")! }],
          dither: [{ param: node.parameters.get("dither")! }],
          mix: [{ param: node.parameters.get("mix")! }],
        },
        dispose: () => {
          node.disconnect();
          out.disconnect();
        },
      };
    }

    case "vocoder": {
      const node = makeWorkletNode(ctx, "vocoder", {
        numberOfInputs: 2,
        processorOptions: { bands: Math.round(Number(p.bands ?? 16)) },
      });
      const out = ctx.createGain();
      node.connect(out);
      let lastBands = Math.round(Number(p.bands ?? 16));
      const apply = (params: Record<string, number | string | boolean>) => {
        const bands = clamp(Math.round(Number(params.bands ?? 16)), 4, 32);
        if (bands !== lastBands) {
          node.port.postMessage({ type: "config", bands });
          lastBands = bands;
        }
        const shift = node.parameters.get("shift");
        const attack = node.parameters.get("attack");
        const release = node.parameters.get("release");
        const mix = node.parameters.get("mix");
        if (shift) setParam(shift, clamp(Number(params.shift ?? 0), -12, 12));
        if (attack) setParam(attack, clamp(Number(params.attack ?? 0.005), 0.0005, 0.05));
        if (release) setParam(release, clamp(Number(params.release ?? 0.08), 0.01, 0.5));
        if (mix) setParam(mix, clamp(Number(params.mix ?? 0.9), 0, 1));
      };
      apply(p);
      return {
        id: data.id,
        type: data.type,
        inputs: [node, node],
        inputPortIndices: [0, 1],
        output: out,
        updateParams: (params) => apply(params),
        paramTargets: {
          shift: [{ param: node.parameters.get("shift")! }],
          attack: [{ param: node.parameters.get("attack")! }],
          release: [{ param: node.parameters.get("release")! }],
          mix: [{ param: node.parameters.get("mix")! }],
        },
        dispose: () => {
          node.disconnect();
          out.disconnect();
        },
      };
    }

    case "pitchcorrect": {
      const node = makeWorkletNode(ctx, "pitchcorrect", {
        processorOptions: {
          key: Math.round(Number(p.key ?? 0)),
          scale: String(p.scale ?? "major"),
          minHz: 60,
          maxHz: 1200,
        },
      });
      const out = ctx.createGain();
      node.connect(out);
      let latest: PitchReport | null = null;
      let lastPitchConfig = "";
      node.port.onmessage = (event: MessageEvent) => {
        const msg = event.data as Partial<PitchReport> | null;
        if (msg && msg.type === "pitch" && Number.isFinite(msg.detectedHz)) {
          latest = {
            type: "pitch",
            detectedHz: Number(msg.detectedHz),
            targetHz: Number(msg.targetHz ?? msg.detectedHz),
            correctionCents: Number(msg.correctionCents ?? 0),
            appliedCents: Number(msg.appliedCents ?? 0),
            note: String(msg.note ?? ""),
            confidence: Number(msg.confidence ?? 0),
            at: Date.now(),
          };
        }
      };
      const apply = (params: Record<string, number | string | boolean>) => {
        const configKey = `${Math.round(Number(params.key ?? 0))}:${String(params.scale ?? "major")}`;
        if (configKey !== lastPitchConfig) {
          node.port.postMessage({
            type: "config",
            key: Math.round(Number(params.key ?? 0)),
            scale: String(params.scale ?? "major"),
          });
          lastPitchConfig = configKey;
        }
        const strength = node.parameters.get("strength");
        const speed = node.parameters.get("speed");
        const tolerance = node.parameters.get("tolerance");
        const mix = node.parameters.get("mix");
        if (strength) setParam(strength, clamp(Number(params.strength ?? 0.8), 0, 1));
        if (speed) setParam(speed, clamp(Number(params.speed ?? 0.4), 0.01, 1));
        if (tolerance) setParam(tolerance, clamp(Number(params.tolerance ?? 10), 0, 100));
        if (mix) setParam(mix, clamp(Number(params.mix ?? 1), 0, 1));
      };
      apply(p);
      return {
        id: data.id,
        type: data.type,
        inputs: [node],
        output: out,
        updateParams: (params) => apply(params),
        paramTargets: {
          strength: [{ param: node.parameters.get("strength")! }],
          speed: [{ param: node.parameters.get("speed")! }],
          tolerance: [{ param: node.parameters.get("tolerance")! }],
          mix: [{ param: node.parameters.get("mix")! }],
        },
        getReport: () => latest,
        dispose: () => {
          node.port.onmessage = null;
          node.disconnect();
          out.disconnect();
        },
      };
    }

    case "granular": {
      const node = makeWorkletNode(ctx, "granular", {
        processorOptions: { seed: 0x2f6e2b1 },
      });
      const out = ctx.createGain();
      node.connect(out);
      const apply = (params: Record<string, number | string | boolean>) => {
        const position = node.parameters.get("position");
        const size = node.parameters.get("size");
        const density = node.parameters.get("density");
        const pitch = node.parameters.get("pitch");
        const spray = node.parameters.get("spray");
        const mix = node.parameters.get("mix");
        if (position) setParam(position, clamp(Number(params.position ?? 0.75), 0, 1));
        if (size) setParam(size, clamp(Number(params.size ?? 0.08), 0.01, 0.25));
        if (density) setParam(density, clamp(Number(params.density ?? 18), 1, 80));
        if (pitch) setParam(pitch, clamp(Number(params.pitch ?? 0), -24, 24));
        if (spray) setParam(spray, clamp(Number(params.spray ?? 0.15), 0, 1));
        if (mix) setParam(mix, clamp(Number(params.mix ?? 0.7), 0, 1));
      };
      apply(p);
      return {
        id: data.id,
        type: data.type,
        inputs: [node],
        output: out,
        updateParams: (params) => apply(params),
        paramTargets: {
          position: [{ param: node.parameters.get("position")! }],
          size: [{ param: node.parameters.get("size")! }],
          density: [{ param: node.parameters.get("density")! }],
          pitch: [{ param: node.parameters.get("pitch")! }],
          spray: [{ param: node.parameters.get("spray")! }],
          mix: [{ param: node.parameters.get("mix")! }],
        },
        dispose: () => {
          node.disconnect();
          out.disconnect();
        },
      };
    }

    case "spectral": {
      const node = makeWorkletNode(ctx, "spectral", {
        processorOptions: {
          mode: String(p.mode ?? "smear"),
          fftSize: Math.round(Number(p.fftSize ?? 1024)),
        },
      });
      const out = ctx.createGain();
      node.connect(out);
      let lastConfig = `${String(p.mode ?? "smear")}:${Math.round(Number(p.fftSize ?? 1024))}`;
      const apply = (params: Record<string, number | string | boolean>) => {
        const mode = String(params.mode ?? "smear");
        const fftSize = clamp(Math.round(Number(params.fftSize ?? 1024)), 256, 4096);
        const config = `${mode}:${fftSize}`;
        if (config !== lastConfig) {
          node.port.postMessage({ type: "config", mode, fftSize });
          lastConfig = config;
        }
        const freeze = node.parameters.get("freeze");
        const smear = node.parameters.get("smear");
        const shift = node.parameters.get("shift");
        const mix = node.parameters.get("mix");
        if (freeze) setParam(freeze, clamp(Number(params.freeze ?? 0.5), 0, 1));
        if (smear) setParam(smear, clamp(Number(params.smear ?? 0.5), 0, 1));
        if (shift) setParam(shift, clamp(Number(params.shift ?? 0), -24, 24));
        if (mix) setParam(mix, clamp(Number(params.mix ?? 0.7), 0, 1));
      };
      apply(p);
      return {
        id: data.id,
        type: data.type,
        inputs: [node],
        output: out,
        updateParams: (params) => apply(params),
        paramTargets: {
          freeze: [{ param: node.parameters.get("freeze")! }],
          smear: [{ param: node.parameters.get("smear")! }],
          shift: [{ param: node.parameters.get("shift")! }],
          mix: [{ param: node.parameters.get("mix")! }],
        },
        dispose: () => {
          node.disconnect();
          out.disconnect();
        },
      };
    }
  }
  // Every supported NodeType is handled above; keep the compiler honest if a
  // new node type is added without a DSP implementation.
  throw new Error(`Unsupported FX node type: ${String(data.type)}`);
}

/**
 * Structural fingerprint of a Fusion graph. Param/position edits keep the same
 * signature, so an engine can update values in place instead of rebuilding the
 * whole DSP chain on every node drag or slider tick.
 */
export function graphStructureSignature(g: FxGraphState): string {
  const nodes = g.nodes
    .map((n) => `${n.id}:${n.type}:${n.bypassed ? 1 : 0}`)
    .sort()
    .join("|");
  const conns = g.connections
    .map((c) => `${c.fromNodeId}>${c.toNodeId}:${c.fromPort}:${c.toPort}`)
    .sort()
    .join("|");
  return `${nodes}||${conns}`;
}

function copyParams(
  params: Record<string, number | string | boolean>
): Record<string, number | string | boolean> {
  const out: Record<string, number | string | boolean> = {};
  for (const key of Object.keys(params)) out[key] = params[key];
  return out;
}

function paramsEqual(
  a: Record<string, number | string | boolean> | undefined,
  b: Record<string, number | string | boolean>
): boolean {
  if (!a) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of bKeys) {
    if (!Object.prototype.hasOwnProperty.call(a, key)) return false;
    if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}

/**
 * Compiles a visual FxGraphState into a live Web Audio API signal graph.
 */
export class NodeGraphEngine {
  private ctx: BaseAudioContext;
  private instances = new Map<string, DspNodeInstance>();

  /** Number of live DSP nodes in this graph (QA/leak checks). */
  getNodeCount(): number {
    return this.instances.size;
  }
  private entryNode: GainNode;
  private exitNode: GainNode;
  private bpm = 120;
  private compiled = false;
  private structureSig = "";
  private compiledBpm = 0;
  private appliedParams = new Map<string, Record<string, number | string | boolean>>();

  constructor(ctx: BaseAudioContext) {
    this.ctx = ctx;
    this.entryNode = ctx.createGain();
    this.exitNode = ctx.createGain();
  }

  get input(): AudioNode {
    return this.entryNode;
  }

  get output(): AudioNode {
    return this.exitNode;
  }

  getAnalyser(nodeId: string): AnalyserNode | undefined {
    return this.instances.get(nodeId)?.analyser;
  }

  /** Auto-Tune processor for a node id, when that node is a live Auto-Tune. */
  getAutotuneProcessor(nodeId: string): AutotuneProcessor | undefined {
    return this.instances.get(nodeId)?.autotune;
  }

  /** Latest AudioWorklet meter snapshot for a dynamics node. */
  getNodeMeters(nodeId: string): DynamicsMeters | undefined {
    return this.instances.get(nodeId)?.getMeters?.();
  }

  /** Samples of lookahead latency contributed by one dynamics node. */
  getNodeLatencySamples(nodeId: string): number {
    return this.instances.get(nodeId)?.latencySamples ?? 0;
  }

  /** Largest lookahead latency in the current compiled graph. */
  getMaxLatencySamples(): number {
    let max = 0;
    for (const inst of this.instances.values()) {
      if ((inst.latencySamples ?? 0) > max) max = inst.latencySamples ?? 0;
    }
    return max;
  }

  setBpm(bpm: number, graph: FxGraphState) {
    this.bpm = bpm;
    this.compiledBpm = bpm;
    for (const nodeData of graph.nodes) {
      const inst = this.instances.get(nodeData.id);
      if (inst) {
        inst.updateParams(nodeData.params, bpm);
        this.appliedParams.set(nodeData.id, copyParams(nodeData.params));
      }
    }
  }

  updateNodeParams(nodeId: string, params: Record<string, number | string | boolean>) {
    const inst = this.instances.get(nodeId);
    if (!inst) return;
    if (paramsEqual(this.appliedParams.get(nodeId), params)) return;
    inst.updateParams(params, this.bpm);
    this.appliedParams.set(nodeId, copyParams(params));
  }

  compile(
    graph: FxGraphState,
    bpm: number,
    options: { startBeat?: number; beatToSeconds?: (beat: number) => number } = {}
  ) {
    const startBeat = Number.isFinite(options.startBeat) ? Number(options.startBeat) : 0;
    const safeBpm = Math.max(40, Math.min(260, bpm || 120));
    const beatToSeconds =
      options.beatToSeconds ?? ((beat: number) => Math.max(0, beat) * (60 / safeBpm));
    const sig = graphStructureSignature(graph);
    // Same topology: update changed parameters in place so dragging a node or
    // turning a knob never tears down/recreates the DSP graph (and its native
    // Web Audio nodes). Bypass/type/connection edits still rebuild below.
    if (this.compiled && this.structureSig === sig) {
      const bpmChanged = this.compiledBpm !== bpm;
      this.bpm = bpm;
      this.compiledBpm = bpm;
      for (const nodeData of graph.nodes) {
        const inst = this.instances.get(nodeData.id);
        if (!inst) continue;
        if (bpmChanged || !paramsEqual(this.appliedParams.get(nodeData.id), nodeData.params)) {
          inst.updateParams(nodeData.params, bpm);
          this.appliedParams.set(nodeData.id, copyParams(nodeData.params));
        }
      }
      return;
    }

    this.bpm = bpm;
    this.compiledBpm = bpm;
    this.structureSig = sig;
    this.compiled = true;
    this.appliedParams.clear();
    // Tear down previous instances cleanly
    this.entryNode.disconnect();
    for (const inst of this.instances.values()) {
      inst.dispose();
    }
    this.instances.clear();

    // Instantiate every node
    const offline = isOfflineContext(this.ctx);
    for (const nodeData of graph.nodes) {
      const inst = createDspNode(this.ctx, nodeData, bpm, {
        dynamicsAutomation: offline
          ? dynamicsAutomationForNode(graph, nodeData.type, nodeData.id, startBeat, beatToSeconds)
          : undefined,
      });
      this.instances.set(nodeData.id, inst);
      this.appliedParams.set(nodeData.id, copyParams(nodeData.params));
    }

    // Wire connections safely (avoiding feedback cycles)
    const adj = new Map<string, string[]>();
    const createsCycle = (from: string, to: string): boolean => {
      if (from === to) return true;
      const visited = new Set<string>();
      const stack = [to];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        if (cur === from) return true;
        if (visited.has(cur)) continue;
        visited.add(cur);
        for (const next of adj.get(cur) || []) {
          stack.push(next);
        }
      }
      return false;
    };

    for (const conn of graph.connections) {
      const src = this.instances.get(conn.fromNodeId);
      const dst = this.instances.get(conn.toNodeId);
      if (!src || !dst) continue;
      if (createsCycle(conn.fromNodeId, conn.toNodeId)) continue;

      const targetInput = dst.inputs[conn.toPort] ?? dst.inputs[0];
      if (targetInput) {
        const inputPort = dst.inputPortIndices?.[conn.toPort] ?? 0;
        if (inputPort === 0) {
          src.output.connect(targetInput);
        } else {
          src.output.connect(targetInput, 0, inputPort);
        }
        const list = adj.get(conn.fromNodeId) || [];
        list.push(conn.toNodeId);
        adj.set(conn.fromNodeId, list);
      }
    }

    // Connect global entry -> 'input' node, and 'output' node -> global exit
    const inputInst = Array.from(this.instances.values()).find((n) => n.type === "input");
    const outputInst = Array.from(this.instances.values()).find((n) => n.type === "output");

    if (inputInst) {
      this.entryNode.connect(inputInst.inputs[0]);
    } else {
      this.entryNode.connect(this.exitNode);
    }

    if (outputInst) {
      outputInst.output.connect(this.exitNode);
    }

    // Offline renders schedule drawn FX automation directly onto the native
    // AudioParams so an automated mix/drive is sample-accurate. Live playback
    // applies the same lanes from the transport tick (see AppShell) because the
    // graph can be recompiled mid-song.
    if (isOfflineContext(this.ctx)) {
      this.scheduleParamAutomation(graph, bpm, startBeat, beatToSeconds);
    }
  }

  /**
   * Beat-based parameter automation for this graph. Exposed so tests and the
   * live transport can apply the same evaluator; `compile` calls it for
   * OfflineAudioContexts.
   */
  scheduleParamAutomation(
    graph: FxGraphState,
    bpm: number,
    startBeat = 0,
    beatToSeconds?: (beat: number) => number
  ) {
    const lanes = graph.paramAutomation || [];
    if (lanes.length === 0) return;
    const safeBpm = Math.max(40, Math.min(260, bpm || 120));
    const toSeconds =
      beatToSeconds ?? ((beat: number) => Math.max(0, beat) * (60 / safeBpm));
    const startSeconds = toSeconds(startBeat);
    for (const lane of lanes) {
      if (!lane.enabled || lane.points.length === 0) continue;
      const inst = this.instances.get(lane.nodeId);
      const targets = inst?.paramTargets?.[lane.param];
      if (!inst || !targets || targets.length === 0) continue;
      const spec = findParamSpec(inst.type, lane.param);
      if (!spec) continue;
      const min = spec.min ?? 0;
      const max = spec.max ?? 1;
      const startValue = evalFxAutomationLane(lane, startBeat, spec);
      if (startValue === null) continue;
      const sorted = [...lane.points].sort((a, b) => a.beat - b.beat);
      const points = [
        {
          time: 0,
          value: Math.max(min, Math.min(max, startValue)),
          curve: sorted.find((point) => point.beat > startBeat)?.curve ?? "linear",
        },
        ...sorted
          .filter((point) => point.beat > startBeat)
          .map((point) => ({
            time: Math.max(0, toSeconds(point.beat) - startSeconds),
            value: Math.max(min, Math.min(max, point.value)),
            curve: point.curve,
          })),
      ];
      if (points.length === 0) continue;
      for (const target of targets) {
        const param = target.param;
        try {
          param.cancelScheduledValues(0);
        } catch {}
        const first = points[0];
        const nativeFirst = target.toNative ? target.toNative(first.value) : first.value;
        param.setValueAtTime(nativeFirst, first.time);
        for (let i = 1; i < points.length; i++) {
          const point = points[i];
          const native = target.toNative ? target.toNative(point.value) : point.value;
          if (point.curve === "hold") {
            param.setValueAtTime(native, point.time);
          } else {
            param.linearRampToValueAtTime(native, point.time);
          }
        }
      }
    }
  }

  /** Latest pitch-correction report for a node (null when it has not reported). */
  getPitchReport(nodeId: string): PitchReport | null {
    return this.instances.get(nodeId)?.getReport?.() ?? null;
  }

  dispose() {
    this.entryNode.disconnect();
    for (const inst of this.instances.values()) {
      inst.dispose();
    }
    this.instances.clear();
    this.appliedParams.clear();
    this.compiled = false;
    this.structureSig = "";
    this.exitNode.disconnect();
  }
}
