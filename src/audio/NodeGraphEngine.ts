import { AutotuneProcessor, createAutotuneAudioNode } from "../autotune/live";
import { FxGraphState, FxNodeData, NodeType } from "../types";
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
import type { DynamicsKind, DynamicsMeters, DynamicsParams } from "./dynamics/kernels";

export interface DspNodeInstance {
  id: string;
  type: FxNodeData["type"];
  inputs: AudioNode[];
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
  updateParams: (params: Record<string, number | string | boolean>, bpm: number) => void;
  dispose: () => void;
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

export function createDspNode(
  ctx: BaseAudioContext,
  data: FxNodeData,
  bpm: number
): DspNodeInstance {
  const disposers: Array<() => void> = [];
  const p = data.params;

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
    });
    let latestMeters: DynamicsMeters | undefined;
    node.port.onmessage = (event: MessageEvent) => {
      const payload = event.data as { type?: string; meters?: DynamicsMeters };
      if (payload?.type === "meters" && payload.meters) latestMeters = payload.meters;
    };
    const latency = dynamicsLatencySamples(dynamicsKind, data.params as DynamicsParams, ctx.sampleRate);
    return {
      id: data.id,
      type: data.type,
      inputs: [node],
      output: node,
      worklet: node,
      latencySamples: latency,
      getMeters: () => latestMeters,
      updateParams: (params) => {
        updateDynamicsNode(node, params as DynamicsParams);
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
        smooth(ctx, masterGain.gain, Number(params.volume ?? 0.9));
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
        smooth(ctx, gain.gain, Number(params.gain ?? 1));
        smooth(ctx, panner.pan, Number(params.pan ?? 0));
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
        smooth(ctx, inA.gain, Math.cos(bal * Math.PI * 0.5));
        smooth(ctx, inB.gain, Math.sin(bal * Math.PI * 0.5));
        smooth(ctx, out.gain, Number(params.gain ?? 1));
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
        smooth(ctx, predelay.delayTime, pre);
        smooth(ctx, dry.gain, 1 - mix * 0.65);
        smooth(ctx, wet.gain, mix * 1.15);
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
        smooth(ctx, delayL.delayTime, dt);
        smooth(ctx, delayR.delayTime, dt);
        smooth(ctx, fbL.gain, fb);
        smooth(ctx, fbR.gain, fb);
        smooth(ctx, tone.frequency, Number(params.tone ?? 4200));
        smooth(ctx, dry.gain, 1 - mix * 0.45);
        smooth(ctx, wet.gain, mix);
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
        smooth(ctx, lfoL.frequency, rate);
        smooth(ctx, lfoR.frequency, rate * 1.13);
        smooth(ctx, depthL.gain, depth);
        smooth(ctx, depthR.gain, depth);
        smooth(ctx, dry.gain, 1 - mix * 0.4);
        smooth(ctx, wet.gain, mix);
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
        smooth(ctx, lfo.frequency, Number(params.rate ?? 0.35));
        smooth(ctx, depth.gain, Number(params.depth ?? 0.003));
        smooth(ctx, fb.gain, Math.min(0.85, Number(params.feedback ?? 0.55)));
        const mix = Number(params.mix ?? 0.45);
        smooth(ctx, dry.gain, 1 - mix * 0.4);
        smooth(ctx, wet.gain, mix);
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
        smooth(ctx, lfo.frequency, Number(params.rate ?? 0.45));
        smooth(ctx, lfoGain.gain, depth);
        stages.forEach((s, i) => smooth(ctx, s.frequency, base * (1 + i * 0.25)));
        smooth(ctx, dry.gain, 1 - mix * 0.45);
        smooth(ctx, wet.gain, mix);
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
        smooth(ctx, filter.frequency, Number(params.freq ?? 3200));
        smooth(ctx, filter.Q, Number(params.q ?? 1.2));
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
        smooth(ctx, lfo.frequency, Number(params.rate ?? 0.5));
        smooth(ctx, filter.frequency, Number(params.baseFreq ?? 1200));
        smooth(ctx, lfoGain.gain, Number(params.depth ?? 900));
        smooth(ctx, filter.Q, Number(params.q ?? 2.5));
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
        smooth(ctx, low.gain, Number(params.low ?? 0));
        smooth(ctx, mid.gain, Number(params.mid ?? 0));
        smooth(ctx, high.gain, Number(params.high ?? 2));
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
        smooth(ctx, midGain.gain, Number(params.midGain ?? 1.2));
        smooth(ctx, sideGain.gain, Number(params.sideGain ?? 0.8));
        smooth(ctx, midHP.frequency, Number(params.vocalFocus ?? 180));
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
        smooth(ctx, tone.frequency, Number(params.tone ?? 9500));
        smooth(ctx, dry.gain, 1 - mix);
        smooth(ctx, wet.gain, mix * 0.92);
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
        smooth(ctx, lp.frequency, Number(params.tone ?? 3800));
        smooth(ctx, crackleGain.gain, Number(params.crackle ?? 0.14));
        smooth(ctx, wowDepth.gain, Number(params.wow ?? 0.0025));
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
        smooth(ctx, carrier.frequency, Number(params.freq ?? 220));
        const mix = Number(params.mix ?? 0.35);
        smooth(ctx, dry.gain, 1 - mix);
        smooth(ctx, wet.gain, mix);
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
        smooth(ctx, lfo.frequency, rate);
        if (stereo) {
          smooth(ctx, ampGain.gain, 1);
          smooth(ctx, lfoAmp.gain, 0);
          smooth(ctx, lfoPan.gain, depth);
        } else {
          smooth(ctx, ampGain.gain, 1 - depth * 0.5);
          smooth(ctx, lfoAmp.gain, depth * 0.5);
          smooth(ctx, lfoPan.gain, 0);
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
        smooth(ctx, comp.threshold, Number(params.threshold ?? -18));
        smooth(ctx, comp.ratio, Number(params.ratio ?? 5));
        smooth(ctx, comp.attack, Number(params.attack ?? 0.008));
        smooth(ctx, comp.release, Number(params.release ?? 0.15));
        smooth(ctx, makeup.gain, Number(params.makeup ?? 1.25));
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
        smooth(ctx, lfo.frequency, 1 / Math.max(0.05, periodSec));
        smooth(ctx, duckGain.gain, 1 - depth * 0.5);
        smooth(ctx, lfoScale.gain, depth * 0.5);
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

  compile(graph: FxGraphState, bpm: number) {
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
    for (const nodeData of graph.nodes) {
      const inst = createDspNode(this.ctx, nodeData, bpm);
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
        src.output.connect(targetInput);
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
