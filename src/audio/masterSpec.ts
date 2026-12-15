/**
 * Single source of truth for the master output chain. Live playback
 * (AudioEngine.ensureContext) and the offline bounce (DawTransport) both build
 * this chain and previously duplicated the constants inline — a classic live vs
 * bounce mismatch. Tests assert the values and that both paths read from here.
 */
export interface MasterChainSpec {
  dcBlockerHz: number;
  dcBlockerQ: number;
  limiter: {
    thresholdDb: number;
    kneeDb: number;
    ratio: number;
    attackSec: number;
    releaseSec: number;
  };
}

export const MASTER_CHAIN: MasterChainSpec = {
  dcBlockerHz: 20,
  dcBlockerQ: 0.707,
  limiter: {
    thresholdDb: -1.8,
    kneeDb: 3.0,
    ratio: 18,
    attackSec: 0.002,
    releaseSec: 0.09,
  },
};

/** Applies the live/offline master chain to an existing Web Audio node graph. */
export function buildMasterChain(
  ctx: BaseAudioContext,
  source: AudioNode,
  destination: AudioNode = ctx.destination
): { dcBlocker: BiquadFilterNode; limiter: DynamicsCompressorNode } {
  const dcBlocker = ctx.createBiquadFilter();
  dcBlocker.type = "highpass";
  dcBlocker.frequency.value = MASTER_CHAIN.dcBlockerHz;
  dcBlocker.Q.value = MASTER_CHAIN.dcBlockerQ;

  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = MASTER_CHAIN.limiter.thresholdDb;
  limiter.knee.value = MASTER_CHAIN.limiter.kneeDb;
  limiter.ratio.value = MASTER_CHAIN.limiter.ratio;
  limiter.attack.value = MASTER_CHAIN.limiter.attackSec;
  limiter.release.value = MASTER_CHAIN.limiter.releaseSec;

  source.connect(dcBlocker).connect(limiter).connect(destination);
  return { dcBlocker, limiter };
}

/** dBFS of a linear amplitude (0 => -Infinity). */
export function linearToDb(amp: number): number {
  if (!Number.isFinite(amp) || amp <= 0) return -Infinity;
  return 20 * Math.log10(amp);
}

export function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}
