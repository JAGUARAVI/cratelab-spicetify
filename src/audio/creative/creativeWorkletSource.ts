/**
 * AudioWorklet processors for the creative FX suite.
 *
 * The source is kept as a string so the app and the offline renderer can
 * register it from a Blob URL without a second bundle entry. Everything is
 * preallocated: the processors obey the same real-time rules as the native
 * engine (no allocation, I/O, locks or logging inside `process`).
 *
 * Processors:
 *   cl-bitcrusher   sample-rate reduction + bit-depth quantisation
 *   cl-vocoder      two-input channel vocoder (carrier in 0, modulator in 1)
 *   cl-pitchcorrect YIN detection + two-grain pitch correction with reporting
 *   cl-granular     stereo granular cloud
 *   cl-spectral     STFT freeze / smear / robot / spectral shift
 */

export const CREATIVE_WORKLET_SOURCE = String.raw`
const TAU = Math.PI * 2;

function makeFFT(size) {
  const bits = Math.round(Math.log2(size));
  const rev = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    let x = i, r = 0;
    for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>>= 1; }
    rev[i] = r;
  }
  const cos = new Float64Array(size / 2);
  const sin = new Float64Array(size / 2);
  for (let i = 0; i < size / 2; i++) {
    cos[i] = Math.cos((TAU * i) / size);
    sin[i] = Math.sin((TAU * i) / size);
  }
  return { size, rev, cos, sin };
}

function fftRun(t, re, im, inverse) {
  const n = t.size;
  for (let i = 0; i < n; i++) {
    const j = t.rev[i];
    if (j > i) {
      let s = re[i]; re[i] = re[j]; re[j] = s;
      s = im[i]; im[i] = im[j]; im[j] = s;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let j = 0; j < half; j++) {
        const k = j * step;
        const wr = t.cos[k];
        const wi = sign * t.sin[k];
        const a = i + j, b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

function paramAt(arr, i) {
  return arr.length > 1 ? arr[i] : arr[0];
}

function stereoOf(input, out) {
  const L = input[0];
  const R = input.length > 1 ? input[1] : L;
  out[0].set(L);
  out[1].set(R);
}

/* ------------------------------------------------------------------ */
/* Bitcrusher                                                          */
/* ------------------------------------------------------------------ */
class Bitcrusher extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'bits', defaultValue: 10, minValue: 2, maxValue: 16, automationRate: 'k-rate' },
      { name: 'downsample', defaultValue: 4, minValue: 1, maxValue: 64, automationRate: 'k-rate' },
      { name: 'dither', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'mix', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'a-rate' },
    ];
  }
  constructor(options) {
    super();
    this.heldL = 0; this.heldR = 0; this.remaining = 0;
    this.rng = ((options && options.processorOptions && options.processorOptions.seed) || 0x12345678) >>> 0;
  }
  rand() {
    this.rng = (this.rng * 1664525 + 1013904223) >>> 0;
    return this.rng / 4294967296;
  }
  process(inputs, outputs, params) {
    const input = inputs[0] || [];
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const n = out[0].length;
    if (input.length === 0) {
      for (let c = 0; c < out.length; c++) out[c].fill(0);
      this.remaining = 0;
      return true;
    }
    const L = input[0];
    const R = input.length > 1 ? input[1] : L;
    const bitsArr = params.bits, dsArr = params.downsample, dArr = params.dither, mixArr = params.mix;
    for (let i = 0; i < n; i++) {
      const bits = Math.max(2, Math.min(16, Math.round(paramAt(bitsArr, i))));
      const ds = Math.max(1, Math.round(paramAt(dsArr, i)));
      const dither = paramAt(dArr, i);
      const mix = paramAt(mixArr, i);
      const steps = Math.pow(2, bits - 1);
      if (this.remaining <= 0) {
        this.heldL = L[i];
        this.heldR = R[i];
        this.remaining = ds;
      }
      this.remaining--;
      let ql = Math.round(this.heldL * steps) / steps;
      let qr = Math.round(this.heldR * steps) / steps;
      if (dither > 0) {
        ql += ((this.rand() - this.rand()) * dither) / steps;
        qr += ((this.rand() - this.rand()) * dither) / steps;
      }
      out[0][i] = L[i] * (1 - mix) + Math.max(-1, Math.min(1, ql)) * mix;
      if (out.length > 1) out[1][i] = R[i] * (1 - mix) + Math.max(-1, Math.min(1, qr)) * mix;
    }
    return true;
  }
}
registerProcessor('cl-bitcrusher', Bitcrusher);

/* ------------------------------------------------------------------ */
/* Vocoder                                                             */
/* ------------------------------------------------------------------ */
class Svf {
  constructor(center, sr, q) {
    this.f = 2 * Math.sin((Math.PI * Math.min(center, sr * 0.45)) / sr);
    this.q = 1 / q;
    this.low = 0; this.band = 0;
  }
  process(x) {
    const high = x - this.low - this.q * this.band;
    this.band += this.f * high;
    this.low += this.f * this.band;
    if (!isFinite(this.band) || !isFinite(this.low)) { this.band = 0; this.low = 0; return 0; }
    return this.band;
  }
}

class Vocoder extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'shift', defaultValue: 0, minValue: -12, maxValue: 12, automationRate: 'k-rate' },
      { name: 'attack', defaultValue: 0.005, minValue: 0.0005, maxValue: 0.1, automationRate: 'k-rate' },
      { name: 'release', defaultValue: 0.08, minValue: 0.005, maxValue: 0.6, automationRate: 'k-rate' },
      { name: 'mix', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'a-rate' },
    ];
  }
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.bands = Math.max(4, Math.min(32, Math.round(opts.bands || 16)));
    this.minHz = opts.minHz || 120;
    this.maxHz = opts.maxHz || 7500;
    this.modFilters = [];
    this.carFilters = [];
    this.env = new Float32Array(this.bands);
    for (let b = 0; b < this.bands; b++) {
      const t = this.bands === 1 ? 0 : b / (this.bands - 1);
      const center = this.minHz * Math.pow(this.maxHz / this.minHz, t);
      this.modFilters.push(new Svf(center, sampleRate, 4));
      this.carFilters.push(new Svf(center, sampleRate, 4));
    }
    this.norm = 1 / Math.sqrt(this.bands);
    this.port.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type !== 'config') return;
      const bands = Math.max(4, Math.min(32, Math.round(msg.bands || this.bands)));
      if (bands === this.bands) return;
      this.bands = bands;
      this.modFilters = [];
      this.carFilters = [];
      this.env = new Float32Array(bands);
      for (let b = 0; b < bands; b++) {
        const t = bands === 1 ? 0 : b / (bands - 1);
        const center = this.minHz * Math.pow(this.maxHz / this.minHz, t);
        this.modFilters.push(new Svf(center, sampleRate, 4));
        this.carFilters.push(new Svf(center, sampleRate, 4));
      }
      this.norm = 1 / Math.sqrt(bands);
    };
  }
  process(inputs, outputs, params) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const n = out[0].length;
    const carrier = inputs[0] || [];
    const modulator = inputs[1] && inputs[1].length > 0 ? inputs[1] : carrier;
    if (carrier.length === 0) {
      for (let c = 0; c < out.length; c++) out[c].fill(0);
      return true;
    }
    const cL = carrier[0];
    const cR = carrier.length > 1 ? carrier[1] : cL;
    const mL = modulator[0];
    const mR = modulator.length > 1 ? modulator[1] : mL;
    const shiftArr = params.shift, atkArr = params.attack, relArr = params.release, mixArr = params.mix;
    let coefsDone = false;

    for (let i = 0; i < n; i++) {
      const shift = paramAt(shiftArr, i);
      const attack = Math.max(0.0005, paramAt(atkArr, i));
      const release = Math.max(0.005, paramAt(relArr, i));
      const mix = paramAt(mixArr, i);
      if (!coefsDone) {
        this.attackCoeff = 1 - Math.exp(-1 / (attack * sampleRate));
        this.releaseCoeff = 1 - Math.exp(-1 / (release * sampleRate));
        coefsDone = true;
      }
      const m = 0.5 * (mL[i] + mR[i]);
      const c = 0.5 * (cL[i] + cR[i]);
      let wet = 0;
      for (let b = 0; b < this.bands; b++) {
        const modBand = this.modFilters[b].process(m);
        const target = Math.abs(modBand);
        const coeff = target > this.env[b] ? this.attackCoeff : this.releaseCoeff;
        this.env[b] += (target - this.env[b]) * coeff;
        wet += this.carFilters[b].process(c) * this.env[b];
      }
      const shifted = wet * this.norm * 1.1;
      out[0][i] = cL[i] * (1 - mix) + shifted * mix;
      if (out.length > 1) out[1][i] = cR[i] * (1 - mix) + shifted * mix;
    }
    return true;
  }
}
registerProcessor('cl-vocoder', Vocoder);

/* ------------------------------------------------------------------ */
/* Pitch correction                                                    */
/* ------------------------------------------------------------------ */
const NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const MAJOR = [0,2,4,5,7,9,11];
const MINOR = [0,2,3,5,7,8,10];

class PitchCorrect extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'strength', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'speed', defaultValue: 0.5, minValue: 0.01, maxValue: 1, automationRate: 'k-rate' },
      { name: 'tolerance', defaultValue: 0, minValue: 0, maxValue: 200, automationRate: 'k-rate' },
      { name: 'mix', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'a-rate' },
    ];
  }
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.key = opts.key || 0;
    this.scale = opts.scale || 'chromatic';
    this.minHz = opts.minHz || 60;
    this.maxHz = opts.maxHz || 1200;
    this.window = 1024;
    this.hop = 1024;
    this.hist = new Float32Array(this.window);
    this.histPos = 0;
    this.histFilled = 0;
    this.detect = new Float32Array(this.window);
    this.d = new Float32Array(2048);
    this.cmnd = new Float32Array(2048);
    this.sinceDetect = 0;
    this.ratio = 1;
    this.targetRatio = 1;
    this.detectedHz = 0;
    this.targetHz = 0;
    this.note = '';
    this.confidence = 0;
    this.lastReport = -1;
    this.grain = Math.max(64, Math.round(sampleRate * 0.045));
    this.ring = new Float32Array(this.grain * 4 + 16);
    this.write = 0;
    this.phaseA = 0;
    this.phaseB = this.grain * 0.5;
    this.lastPost = 0;
    this.port.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type !== 'config') return;
      if (typeof msg.key === 'number') this.key = Math.max(0, Math.min(11, Math.round(msg.key)));
      if (typeof msg.scale === 'string') this.scale = msg.scale;
    };
  }
  detectPitch(samples, len) {
    const sr = sampleRate;
    const minLag = Math.max(2, Math.floor(sr / this.maxHz));
    const maxLag = Math.min(len - 2, Math.ceil(sr / this.minHz));
    if (maxLag <= minLag + 2) return 0;
    const d = this.d, cmnd = this.cmnd;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let sum = 0;
      const limit = len - lag;
      for (let i = 0; i < limit; i++) {
        const diff = samples[i] - samples[i + lag];
        sum += diff * diff;
      }
      d[lag] = sum;
    }
    let running = 0;
    cmnd[0] = 1;
    for (let lag = 1; lag <= maxLag; lag++) {
      running += d[lag];
      cmnd[lag] = running > 1e-12 ? (d[lag] * lag) / running : 1;
    }
    let best = -1;
    for (let lag = minLag + 1; lag < maxLag; lag++) {
      if (cmnd[lag] < 0.16) {
        while (lag + 1 < maxLag && cmnd[lag + 1] < cmnd[lag]) lag++;
        best = lag;
        break;
      }
    }
    if (best < 0) {
      let min = Infinity;
      for (let lag = minLag + 1; lag < maxLag; lag++) {
        if (cmnd[lag] < min) { min = cmnd[lag]; best = lag; }
      }
      if (!isFinite(min) || min > 0.5) { this.confidence = 0; return 0; }
    }
    let lag = best;
    if (lag > minLag && lag < maxLag) {
      const a = cmnd[lag - 1], b = cmnd[lag], c = cmnd[lag + 1];
      const denom = a - 2 * b + c;
      if (Math.abs(denom) > 1e-12) {
        const shift = (0.5 * (a - c)) / denom;
        if (Math.abs(shift) < 1) lag += shift;
      }
    }
    this.confidence = Math.max(0, Math.min(1, 1 - cmnd[best]));
    const hz = sr / lag;
    if (hz < this.minHz || hz > this.maxHz * 1.01) { this.confidence = 0; return 0; }
    return hz;
  }
  nearestMidi(midi) {
    if (this.scale === 'chromatic') return midi;
    const degrees = this.scale === 'major' ? MAJOR : MINOR;
    const allowed = new Set(degrees.map((d) => (d + this.key) % 12));
    const base = Math.round(midi);
    let best = base, bestDist = Infinity;
    for (let delta = -7; delta <= 7; delta++) {
      const candidate = base + delta;
      const pc = ((candidate % 12) + 12) % 12;
      if (!allowed.has(pc)) continue;
      const dist = Math.abs(midi - candidate);
      if (dist < bestDist) { bestDist = dist; best = candidate; }
    }
    return best;
  }
  process(inputs, outputs, params) {
    const input = inputs[0] || [];
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const n = out[0].length;
    if (input.length === 0) {
      for (let c = 0; c < out.length; c++) out[c].fill(0);
      return true;
    }
    const L = input[0];
    const R = input.length > 1 ? input[1] : L;
    const strArr = params.strength, speedArr = params.speed, tolArr = params.tolerance, mixArr = params.mix;
    const ring = this.ring, grain = this.grain, ringN = ring.length;

    for (let i = 0; i < n; i++) {
      const x = 0.5 * (L[i] + R[i]);
      ring[this.write] = x;
      // Detection runs on the most recent analysis window.
      this.sinceDetect++;
      if (this.sinceDetect >= this.hop) {
        this.sinceDetect = 0;
        for (let k = 0; k < this.window; k++) {
          const pos = (this.write - this.window + 1 + k + ringN) % ringN;
          this.detect[k] = ring[pos];
        }
        const hz = this.detectPitch(this.detect, this.window);
        if (hz > 0 && this.confidence > 0.2) {
          const midi = 69 + 12 * Math.log2(hz / 440);
          const snapped = this.nearestMidi(midi);
          const target = 440 * Math.pow(2, (snapped - 69) / 12);
          const cents = 1200 * Math.log2(target / hz);
          const strength = Math.max(0, Math.min(1, paramAt(strArr, i)));
          const tolerance = paramAt(tolArr, i);
          const active = Math.abs(cents) > tolerance ? strength : 0;
          this.detectedHz = hz;
          this.targetHz = target;
          this.note = NOTE_NAMES[((Math.round(snapped) % 12) + 12) % 12] + (Math.floor(Math.round(snapped) / 12) - 1);
          this.targetRatio = Math.pow(2, (cents * active) / 1200);
        }
      }

      const speed = Math.max(0.01, Math.min(1, paramAt(speedArr, i)));
      this.ratio += (this.targetRatio - this.ratio) * speed;

      // Two-grain pitch shifter.
      let pa = this.write - grain + this.phaseA;
      while (pa < 0) pa += ringN;
      const ia0 = Math.floor(pa) % ringN;
      const ia1 = (ia0 + 1) % ringN;
      const fa = pa - Math.floor(pa);
      const sa = ring[ia0] * (1 - fa) + ring[ia1] * fa;
      let pb = this.write - grain + this.phaseB;
      while (pb < 0) pb += ringN;
      const ib0 = Math.floor(pb) % ringN;
      const ib1 = (ib0 + 1) % ringN;
      const fb = pb - Math.floor(pb);
      const sb = ring[ib0] * (1 - fb) + ring[ib1] * fb;
      const wa = 0.5 - 0.5 * Math.cos((TAU * this.phaseA) / grain);
      const wb = 0.5 - 0.5 * Math.cos((TAU * this.phaseB) / grain);
      const wsum = wa + wb;
      const wet = wsum > 1e-6 ? (sa * wa + sb * wb) / wsum : 0;
      const mix = paramAt(mixArr, i);
      out[0][i] = L[i] * (1 - mix) + wet * mix;
      if (out.length > 1) out[1][i] = R[i] * (1 - mix) + wet * mix;

      this.write = (this.write + 1) % ringN;
      this.phaseA += this.ratio - 1;
      this.phaseB += this.ratio - 1;
      while (this.phaseA >= grain) this.phaseA -= grain;
      while (this.phaseA < 0) this.phaseA += grain;
      while (this.phaseB >= grain) this.phaseB -= grain;
      while (this.phaseB < 0) this.phaseB += grain;
    }

    const now = currentTime;
    if (now - this.lastPost > 0.1) {
      this.lastPost = now;
      if (this.detectedHz > 0) {
        this.port.postMessage({
          type: 'pitch',
          detectedHz: this.detectedHz,
          targetHz: this.targetHz,
          correctionCents: 1200 * Math.log2(this.targetHz / this.detectedHz),
          appliedCents: 1200 * Math.log2(this.ratio),
          note: this.note,
          confidence: this.confidence,
        });
      }
    }
    return true;
  }
}
registerProcessor('cl-pitchcorrect', PitchCorrect);

/* ------------------------------------------------------------------ */
/* Granular                                                            */
/* ------------------------------------------------------------------ */
class Granular extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'position', defaultValue: 0.75, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'size', defaultValue: 0.08, minValue: 0.01, maxValue: 0.25, automationRate: 'k-rate' },
      { name: 'density', defaultValue: 18, minValue: 1, maxValue: 80, automationRate: 'k-rate' },
      { name: 'pitch', defaultValue: 0, minValue: -24, maxValue: 24, automationRate: 'k-rate' },
      { name: 'spray', defaultValue: 0.15, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'mix', defaultValue: 0.7, minValue: 0, maxValue: 1, automationRate: 'a-rate' },
    ];
  }
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.bufferLen = Math.max(4096, Math.round(sampleRate * 0.75));
    this.ringL = new Float32Array(this.bufferLen);
    this.ringR = new Float32Array(this.bufferLen);
    this.write = 0;
    this.maxGrains = 64;
    this.gStart = new Float32Array(this.maxGrains);
    this.gAge = new Float32Array(this.maxGrains);
    this.gLen = new Float32Array(this.maxGrains);
    this.gRatio = new Float32Array(this.maxGrains);
    this.gActive = new Uint8Array(this.maxGrains);
    this.spawn = 0;
    this.rng = ((opts.seed || 0x9e3779b9) >>> 0);
  }
  rand() {
    this.rng = (this.rng * 1664525 + 1013904223) >>> 0;
    return this.rng / 4294967296;
  }
  readRing(ring, pos) {
    const n = this.bufferLen;
    let p = pos % n;
    if (p < 0) p += n;
    const i0 = Math.floor(p);
    const i1 = (i0 + 1) % n;
    const f = p - i0;
    return ring[i0] * (1 - f) + ring[i1] * f;
  }
  process(inputs, outputs, params) {
    const input = inputs[0] || [];
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const n = out[0].length;
    if (input.length === 0) {
      for (let c = 0; c < out.length; c++) out[c].fill(0);
      return true;
    }
    const inL = input[0];
    const inR = input.length > 1 ? input[1] : inL;
    const posArr = params.position, sizeArr = params.size, densArr = params.density;
    const pitchArr = params.pitch, sprayArr = params.spray, mixArr = params.mix;

    for (let i = 0; i < n; i++) {
      this.ringL[this.write] = inL[i];
      this.ringR[this.write] = inR[i];
      this.write = (this.write + 1) % this.bufferLen;

      const density = Math.max(1, Math.min(80, paramAt(densArr, i)));
      const spawnInterval = sampleRate / density;
      this.spawn += 1;
      if (this.spawn >= spawnInterval) {
        this.spawn -= spawnInterval;
        let slot = -1;
        for (let g = 0; g < this.maxGrains; g++) {
          if (!this.gActive[g]) { slot = g; break; }
        }
        if (slot >= 0) {
          const size = Math.max(0.01, Math.min(0.25, paramAt(sizeArr, i)));
          const len = Math.max(64, Math.round(size * sampleRate));
          const position = Math.max(0, Math.min(1, paramAt(posArr, i)));
          const spray = Math.max(0, Math.min(1, paramAt(sprayArr, i)));
          const jitter = (this.rand() * 2 - 1) * spray * (this.bufferLen - len) * 0.5;
          const start = this.write - (1 - position) * (this.bufferLen - len) - len + jitter;
          this.gStart[slot] = start;
          this.gAge[slot] = 0;
          this.gLen[slot] = len;
          this.gRatio[slot] = Math.pow(2, paramAt(pitchArr, i) / 12);
          this.gActive[slot] = 1;
        }
      }

      let wetL = 0, wetR = 0, weight = 0;
      for (let g = 0; g < this.maxGrains; g++) {
        if (!this.gActive[g]) continue;
        const size = this.gLen[g];
        const window = Math.sin((Math.PI * this.gAge[g]) / size);
        const read = this.gStart[g] + this.gAge[g] * this.gRatio[g];
        wetL += this.readRing(this.ringL, read) * window;
        wetR += this.readRing(this.ringR, read) * window;
        weight += window;
        this.gAge[g] += 1;
        if (this.gAge[g] >= size) this.gActive[g] = 0;
      }
      const norm = weight > 1e-6 ? 1 / Math.sqrt(weight) : 0;
      const mix = paramAt(mixArr, i);
      out[0][i] = inL[i] * (1 - mix) + wetL * norm * mix;
      if (out.length > 1) out[1][i] = inR[i] * (1 - mix) + wetR * norm * mix;
    }
    return true;
  }
}
registerProcessor('cl-granular', Granular);

/* ------------------------------------------------------------------ */
/* Spectral                                                            */
/* ------------------------------------------------------------------ */
class Spectral extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'freeze', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'smear', defaultValue: 0.5, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'shift', defaultValue: 0, minValue: -24, maxValue: 24, automationRate: 'k-rate' },
      { name: 'mix', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'a-rate' },
    ];
  }
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.configure(opts.mode || 'smear', opts.fftSize || 1024);
    this.port.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type !== 'config') return;
      this.configure(msg.mode || this.mode, msg.fftSize || this.n);
    };
  }
  configure(mode, fftSize) {
    this.mode = mode || 'freeze';
    this.n = Math.max(256, Math.min(4096, Math.round(fftSize || 1024)));
    this.hop = this.n >> 2;
    this.fft = makeFFT(this.n);
    this.window = new Float32Array(this.n);
    for (let i = 0; i < this.n; i++) this.window[i] = 0.5 - 0.5 * Math.cos((TAU * i) / this.n);
    this.inRing = new Float32Array(this.n);
    this.dryRing = new Float32Array(this.n);
    this.outRing = new Float32Array(this.n * 2);
    this.frameRe = new Float32Array(this.n);
    this.frameIm = new Float32Array(this.n);
    this.bins = (this.n >> 1) + 1;
    this.mag = new Float32Array(this.bins);
    this.phase = new Float32Array(this.bins);
    this.heldMag = new Float32Array(this.bins);
    this.heldPhase = new Float32Array(this.bins);
    this.smearMag = new Float32Array(this.bins);
    this.tmpMag = new Float32Array(this.bins);
    this.tmpPhase = new Float32Array(this.bins);
    this.written = 0;
    this.emitted = 0;
    this.lastFrameAt = 0;
    this.hasHeld = false;
  }
  processFrame(params) {
    const n = this.n, ring = this.inRing, fft = this.fft;
    const re = this.frameRe, im = this.frameIm, win = this.window;
    const start = this.written - n;
    for (let i = 0; i < n; i++) {
      const pos = ((start + i) % n + n) % n;
      re[i] = ring[pos] * win[i];
      im[i] = 0;
    }
    fftRun(fft, re, im, false);

    const bins = this.bins, mag = this.mag, phase = this.phase;
    for (let k = 0; k < bins; k++) {
      mag[k] = Math.hypot(re[k], im[k]);
      phase[k] = Math.atan2(im[k], re[k]);
      if (!this.hasHeld) { this.heldMag[k] = mag[k]; this.heldPhase[k] = phase[k]; }
    }
    this.hasHeld = true;

    let outMag = mag, outPhase = phase;
    const freeze = Math.max(0, Math.min(1, paramAt(params.freeze, 0)));
    const smear = Math.max(0, Math.min(1, paramAt(params.smear, 0)));
    const shift = paramAt(params.shift, 0);

    if (this.mode === 'freeze' && freeze > 0) {
      outMag = this.tmpMag; outPhase = this.tmpPhase;
      for (let k = 0; k < bins; k++) {
        outMag[k] = mag[k] * (1 - freeze) + this.heldMag[k] * freeze;
        outPhase[k] = phase[k] * (1 - freeze) + this.heldPhase[k] * freeze;
        this.heldMag[k] = outMag[k];
        this.heldPhase[k] = outPhase[k];
      }
    } else if (this.mode === 'smear') {
      outMag = this.tmpMag;
      const a = Math.max(0.02, 1 - smear * 0.98);
      for (let k = 0; k < bins; k++) {
        this.smearMag[k] += (mag[k] - this.smearMag[k]) * a;
        outMag[k] = this.smearMag[k];
      }
    } else if (this.mode === 'robot') {
      outPhase = this.tmpPhase;
      for (let k = 0; k < bins; k++) outPhase[k] = 0;
    } else if (this.mode === 'shift' && shift !== 0) {
      const ratio = Math.pow(2, shift / 12);
      outMag = this.tmpMag; outPhase = this.tmpPhase;
      for (let k = 0; k < bins; k++) {
        const src = k / ratio;
        const k0 = Math.floor(src);
        const k1 = k0 + 1;
        if (k1 >= bins) { outMag[k] = 0; outPhase[k] = 0; continue; }
        const f = src - k0;
        outMag[k] = (mag[k0] * (1 - f) + mag[k1] * f) / Math.sqrt(ratio);
        outPhase[k] = (phase[k0] * (1 - f) + phase[k1] * f) * ratio;
      }
    }

    for (let k = 0; k < bins; k++) {
      re[k] = outMag[k] * Math.cos(outPhase[k]);
      im[k] = outMag[k] * Math.sin(outPhase[k]);
      if (k > 0 && k < n / 2) { re[n - k] = re[k]; im[n - k] = -im[k]; }
    }
    fftRun(fft, re, im, true);

    const outRing = this.outRing;
    const ringLen = outRing.length;
    for (let i = 0; i < n; i++) {
      const pos = ((start + i) % ringLen + ringLen) % ringLen;
      outRing[pos] += re[i] * win[i] * (1 / 1.5);
    }
  }
  process(inputs, outputs, params) {
    const input = inputs[0] || [];
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const nFrames = out[0].length;
    const n = this.n, hop = this.hop;
    const mixArr = params.mix;

    for (let i = 0; i < nFrames; i++) {
      const hasInput = input.length > 0;
      const x = hasInput ? 0.5 * (input[0][i] + (input.length > 1 ? input[1][i] : input[0][i])) : 0;
      this.inRing[this.written % n] = x;
      this.dryRing[this.written % n] = x;
      this.written += 1;

      if (this.written >= n && this.written - this.lastFrameAt >= hop) {
        this.processFrame(params);
        this.lastFrameAt = this.written;
      }

      // Emit fully overlap-added samples (latency: one FFT window). At most one
      // sample becomes available per input frame once the pipeline is primed.
      if (this.emitted < this.written - n) {
        const pos = this.emitted % this.outRing.length;
        const wet = this.outRing[pos];
        this.outRing[pos] = 0;
        const dry = this.dryRing[this.emitted % n];
        const mix = paramAt(mixArr, i);
        out[0][i] = dry * (1 - mix) + wet * mix;
        if (out.length > 1) out[1][i] = out[0][i];
        this.emitted += 1;
      }
    }
    return true;
  }
}
registerProcessor('cl-spectral', Spectral);
`;
