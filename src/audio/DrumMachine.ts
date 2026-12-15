import { DrumPattern } from "../types";

/**
 * Built-in synthesized backing drum machine so producers can immediately jam chops
 * over a Graduation bounce, Don Toliver half-time trap groove, Boom-Bap, or Metronome.
 */
export class DrumMachine {
  private ctx: AudioContext;
  private output: GainNode;
  private timerId: number | null = null;
  private step = 0;
  private bpm = 94;
  private pattern: DrumPattern = "off";
  private onStep?: (step: number) => void;

  constructor(ctx: AudioContext, destination: AudioNode) {
    this.ctx = ctx;
    this.output = ctx.createGain();
    this.output.gain.value = 0.55;
    this.output.connect(destination);
  }

  setVolume(vol: number) {
    this.output.gain.setTargetAtTime(vol, this.ctx.currentTime, 0.02);
  }

  setBpm(bpm: number) {
    this.bpm = Math.max(50, Math.min(220, bpm || 94));
    if (this.pattern !== "off") {
      this.restartTimer();
    }
  }

  setPattern(pattern: DrumPattern, onStep?: (step: number) => void) {
    this.pattern = pattern;
    this.onStep = onStep;
    this.stop();
    if (pattern !== "off") {
      this.step = 0;
      this.restartTimer();
    }
  }

  stop() {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  private restartTimer() {
    this.stop();
    const sixteenthMs = ((60 / this.bpm) / 4) * 1000;
    this.triggerStep(this.step);
    this.timerId = window.setInterval(() => {
      this.step = (this.step + 1) % 16;
      this.triggerStep(this.step);
    }, sixteenthMs);
  }

  private triggerStep(s: number) {
    const t = this.ctx.currentTime + 0.01;
    this.onStep?.(s);

    if (this.pattern === "metronome") {
      if (s % 4 === 0) this.playClick(t, s === 0);
      return;
    }

    if (this.pattern === "graduation") {
      // Punchy stadium hip-hop bounce
      if ([0, 7, 10].includes(s)) this.playKick(t, false);
      if ([4, 12].includes(s)) this.playSnare(t, true);
      if (s % 2 === 0) this.playHat(t, s % 4 === 2 ? 0.28 : 0.18);
      if (s === 14) this.playHat(t, 0.22);
    } else if (this.pattern === "dontoliver") {
      // Moody half-time trap groove with rumbling 808 sub
      if ([0, 6, 10].includes(s)) this.playKick(t, true);
      if (s === 8) this.playSnare(t, false);
      if (s % 2 === 0 || s === 11 || s === 15) this.playHat(t, s === 11 || s === 15 ? 0.14 : 0.2);
    } else if (this.pattern === "boombap") {
      // Classic 90s dusty swing
      if ([0, 3, 10].includes(s)) this.playKick(t, false);
      if ([4, 12].includes(s)) this.playSnare(t, false);
      if (s % 2 === 0) this.playHat(t, 0.22);
    }
  }

  private playClick(t: number, accent: boolean) {
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.frequency.setValueAtTime(accent ? 1320 : 880, t);
    g.gain.setValueAtTime(0.35, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.04);
    osc.connect(g).connect(this.output);
    osc.onended = () => {
      try { osc.disconnect(); g.disconnect(); } catch {}
    };
    osc.start(t);
    osc.stop(t + 0.05);
  }

  private playKick(t: number, is808: boolean) {
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(is808 ? 135 : 150, t);
    osc.frequency.exponentialRampToValueAtTime(is808 ? 38 : 46, t + (is808 ? 0.12 : 0.07));
    g.gain.setValueAtTime(0.95, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + (is808 ? 0.55 : 0.22));
    osc.connect(g).connect(this.output);
    osc.onended = () => {
      try { osc.disconnect(); g.disconnect(); } catch {}
    };
    osc.start(t);
    osc.stop(t + (is808 ? 0.58 : 0.25));
  }

  private playSnare(t: number, clapLayer: boolean) {
    // Noise burst
    const len = Math.floor(this.ctx.sampleRate * 0.18);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const hp = this.ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = clapLayer ? 1100 : 800;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.55, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    src.connect(hp).connect(g).connect(this.output);
    src.onended = () => {
      try { src.disconnect(); hp.disconnect(); g.disconnect(); } catch {}
    };
    src.start(t);

    // Body punch
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.frequency.setValueAtTime(195, t);
    osc.frequency.exponentialRampToValueAtTime(95, t + 0.06);
    og.gain.setValueAtTime(0.4, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    osc.connect(og).connect(this.output);
    src.onended = () => {
      try {
        src.disconnect();
        hp.disconnect();
        g.disconnect();
        osc.disconnect();
        og.disconnect();
      } catch {}
    };
    osc.start(t);
    osc.stop(t + 0.09);
  }

  private playHat(t: number, vel: number) {
    const len = Math.floor(this.ctx.sampleRate * 0.05);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const hp = this.ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 7200;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vel, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.045);
    src.connect(hp).connect(g).connect(this.output);
    src.onended = () => {
      try { src.disconnect(); hp.disconnect(); g.disconnect(); } catch {}
    };
    src.start(t);
  }
}
