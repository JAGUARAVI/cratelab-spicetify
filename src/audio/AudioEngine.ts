import { DrumPattern, FxBus, FxGraphState, Slice } from "../types";
import { DrumMachine } from "./DrumMachine";
import { NodeGraphEngine } from "./NodeGraphEngine";
import { encodeWav } from "./WavExporter";
import { buildMasterChain } from "./masterSpec";

interface ActiveVoice {
  id: string;
  sliceId: string;
  chokeGroup: number;
  source: AudioBufferSourceNode;
  envGain: GainNode;
  panner: StereoPannerNode;
  startedAt: number;
  sliceStart: number;
  sliceEnd: number;
  playbackRate: number;
  reverse: boolean;
  release: number;
  /** Destination the voice was routed to (used to scope choke groups per track bus). */
  dest: AudioNode;
}

/**
 * Structural fingerprint of a Fusion graph. Param/position edits keep the same
 * signature, so buses can update values in place instead of rebuilding the whole
 * DSP chain on every node drag or slider tick.
 */
function graphStructureSignature(g: FxGraphState): string {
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


export class AudioEngine {
  private ctx: AudioContext | null = null;
  private graph: NodeGraphEngine | null = null;
  private drums: DrumMachine | null = null;
  private masterOut: GainNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;

  private buffer: AudioBuffer | null = null;
  private reversedBuffer: AudioBuffer | null = null;
  private activeVoices = new Map<string, ActiveVoice>();
  private previewSource: AudioBufferSourceNode | null = null;
  private previewStartCtxTime = 0;
  private previewStartOffset = 0;

  // Live performance recorder
  private recordStreamDest: MediaStreamAudioDestinationNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private isRecording = false;

  // Callbacks
  public onPlayheadUpdate?: (sec: number | null) => void;
  public onActiveSlicesChange?: (sliceIds: Set<string>) => void;

  ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: "interactive" });
      this.graph = new NodeGraphEngine(this.ctx);
      this.masterOut = this.ctx.createGain();
      this.masterAnalyser = this.ctx.createAnalyser();
      this.masterAnalyser.fftSize = 256;
      this.recordStreamDest = this.ctx.createMediaStreamDestination();

      // Mirror the offline bounce master chain (20 Hz DC blocker + brickwall
      // limiter) so live playback and bounced WAVs share the same headroom and
      // no DC offset from the saturation/shaper stages reaches the output.
      this.graph.output.connect(this.masterOut);
      buildMasterChain(this.ctx, this.masterOut, this.masterAnalyser);
      this.masterAnalyser.connect(this.ctx.destination);
      this.masterOut.connect(this.recordStreamDest);

      this.drums = new DrumMachine(this.ctx, this.masterOut);
      this.liveFxGainNode = this.ctx.createGain();
      this.liveFxGainNode.gain.value = 0.85;
      this.liveFxGainNode.connect(this.graph.input);
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private liveFxGainNode: GainNode | null = null;
  private liveFxAbort: AbortController | null = null;
  private liveFxMicStream: MediaStream | null = null;
  private liveFxMicSource: MediaStreamAudioSourceNode | null = null;
  private liveFxActive = false;

  // Multiple live FX return buses. Offline bounces already honored fxBusId,
  // but live playback used to send every FX track through one graph.
  private busState = new Map<
    string,
    {
      engine: NodeGraphEngine;
      gain: GainNode;
      graphRef: FxGraphState | null;
      sig: string;
      bpm: number;
    }
  >();
  private defaultDest: AudioNode | null = null;

  /**
   * Compiles/updates one live graph per FX Return Bus and keeps bus gain/mute
   * in sync. Recompiles only when the graph structure (or BPM) changes; param and
   * position edits are applied in place so dragging a node or a knob does not
   * tear down and rebuild the bus DSP chain on every render.
   */
  syncFxBuses(buses: FxBus[], bpm: number) {
    const ctx = this.ensureContext();
    if (!this.masterOut) return;
    const seen = new Set<string>();
    for (const b of buses) {
      seen.add(b.id);
      let st = this.busState.get(b.id);
      if (!st) {
        const engine = new NodeGraphEngine(ctx);
        const gain = ctx.createGain();
        engine.output.connect(gain).connect(this.masterOut);
        st = { engine, gain, graphRef: null, sig: "", bpm };
        this.busState.set(b.id, st);
      }
      const sig = graphStructureSignature(b.graph);
      if (st.sig !== sig) {
        st.engine.compile(b.graph, bpm);
      } else if (st.bpm !== bpm) {
        st.engine.setBpm(bpm, b.graph);
      } else if (st.graphRef !== b.graph) {
        // Same topology, new params: push values without re-instantiating nodes.
        for (const n of b.graph.nodes) st.engine.updateNodeParams(n.id, n.params);
      }
      st.graphRef = b.graph;
      st.sig = sig;
      st.bpm = bpm;
      const targetGain = b.muted ? 0 : Math.max(0, Math.min(1.4, b.volume ?? 1));
      st.gain.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.02);
    }
    for (const [id, st] of Array.from(this.busState.entries())) {
      if (seen.has(id)) continue;
      try {
        st.engine.dispose();
        st.gain.disconnect();
      } catch {}
      this.busState.delete(id);
    }
  }

  getBusInput(busId: string | null | undefined): AudioNode | null {
    if (!busId || busId === "dry") return null;
    return this.busState.get(busId)?.engine.input ?? null;
  }

  updateBusNodeParams(
    busId: string | null | undefined,
    nodeId: string,
    params: Record<string, number | string | boolean>
  ) {
    if (!busId || busId === "dry") return;
    this.busState.get(busId)?.engine.updateNodeParams(nodeId, params);
  }

  getBusNodeAnalyser(busId: string | null | undefined, nodeId: string): AnalyserNode | undefined {
    if (!busId || busId === "dry") return undefined;
    return this.busState.get(busId)?.engine.getAnalyser(nodeId);
  }

  setDefaultDest(dest: AudioNode | null) {
    this.defaultDest = dest;
  }

  getContext(): AudioContext | null {
    return this.ctx;
  }

  getMasterOutput(): GainNode | null {
    return this.masterOut;
  }

  getFxInput(): AudioNode | null {
    return this.graph?.input ?? this.masterOut;
  }

  getMasterAnalyser(): AnalyserNode | null {
    return this.masterAnalyser;
  }

  getNodeAnalyser(nodeId: string): AnalyserNode | undefined {
    return this.graph?.getAnalyser(nodeId);
  }

  getBuffer(): AudioBuffer | null {
    return this.buffer;
  }

  /**
   * Lightweight runtime census for agent/QA checks: context state, active
   * voices, FX bus graphs and JS heap when Chromium exposes it. Never creates an
   * AudioContext, so it is safe to call while the studio is idle.
   */
  getRuntimeStats(): Record<string, any> {
    const ctx = this.ctx;
    const perf = typeof performance !== "undefined" ? (performance as any) : null;
    const mem = perf?.memory;
    return {
      contextState: ctx?.state ?? "closed",
      sampleRate: ctx?.sampleRate ?? null,
      baseLatencySec: typeof ctx?.baseLatency === "number" ? Number(ctx.baseLatency.toFixed(4)) : null,
      outputLatencySec: typeof ctx?.outputLatency === "number" ? Number(ctx.outputLatency.toFixed(4)) : null,
      activeVoices: this.activeVoices.size,
      fxBuses: this.busState.size,
      fxBusGraphNodes: Array.from(this.busState.entries()).map(([busId, st]) => ({
        busId,
        nodes: st.engine.getNodeCount(),
      })),
      masterGraphNodes: this.graph?.getNodeCount() ?? 0,
      bufferDurationSec: this.buffer ? Number(this.buffer.duration.toFixed(3)) : 0,
      playbackSpeed: this.playbackSpeed,
      isPreviewing: this.isPreviewing(),
      isRecording: this.isRecording,
      liveFxActive: this.liveFxActive,
      heap: mem
        ? {
            usedJSHeapSizeMb: Number((mem.usedJSHeapSize / 1048576).toFixed(1)),
            totalJSHeapSizeMb: Number((mem.totalJSHeapSize / 1048576).toFixed(1)),
            jsHeapSizeLimitMb: Number((mem.jsHeapSizeLimit / 1048576).toFixed(1)),
          }
        : null,
    };
  }

  setBuffer(buffer: AudioBuffer) {
    this.stopAllVoices();
    this.stopPreview();
    this.buffer = buffer;
    this.reversedBuffer = null; // lazily generated when a reversed slice plays
  }

  async decodeAudioFile(file: File | ArrayBuffer): Promise<AudioBuffer> {
    const ctx = this.ensureContext();
    const arrayBuf = file instanceof File ? await file.arrayBuffer() : file;
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
    this.setBuffer(decoded);
    return decoded;
  }

  private getReversedBuffer(): AudioBuffer | null {
    if (!this.buffer || !this.ctx) return null;
    if (this.reversedBuffer) return this.reversedBuffer;
    const rev = this.ctx.createBuffer(
      this.buffer.numberOfChannels,
      this.buffer.length,
      this.buffer.sampleRate
    );
    for (let ch = 0; ch < this.buffer.numberOfChannels; ch++) {
      const src = this.buffer.getChannelData(ch);
      const dst = rev.getChannelData(ch);
      for (let i = 0, len = src.length; i < len; i++) {
        dst[i] = src[len - 1 - i];
      }
    }
    this.reversedBuffer = rev;
    return rev;
  }

  compileGraph(fxGraph: FxGraphState, bpm: number) {
    this.ensureContext();
    this.graph?.compile(fxGraph, bpm);
  }

  updateNodeParams(nodeId: string, params: Record<string, number | string | boolean>) {
    this.graph?.updateNodeParams(nodeId, params);
  }

  setBpm(bpm: number, fxGraph: FxGraphState) {
    this.graph?.setBpm(bpm, fxGraph);
    this.drums?.setBpm(bpm);
  }

  setDrumPattern(pattern: DrumPattern, onStep?: (step: number) => void) {
    this.ensureContext();
    this.drums?.setPattern(pattern, onStep);
  }

  setDrumVolume(vol: number) {
    this.drums?.setVolume(vol);
  }

  /**
   * Triggers a slice with optional chromatic pitch offset and velocity.
   * Returns a voiceKey so keyup can release Gate/Loop voices.
   *
   * `when` schedules the hit ahead of the audio clock (sequencer lookahead) and
   * `gateSec` caps the sounding length (sequencer clip length), mirroring how
   * the offline bounce renders arranged events.
   */
  triggerSlice(
    slice: Slice,
    options?: {
      chromaticOffset?: number;
      velocity?: number;
      voiceKey?: string;
      dest?: AudioNode;
      when?: number;
      gateSec?: number;
    }
  ): string | null {
    if (!this.buffer) return null;
    const ctx = this.ensureContext();
    if (!this.graph) return null;

    const now = ctx.currentTime;
    const when = Math.max(now, options?.when ?? now);
    const chromatic = options?.chromaticOffset ?? 0;
    const velocity = Math.max(0.1, Math.min(1, options?.velocity ?? 1));
    const voiceKey = options?.voiceKey || `${slice.id}:${chromatic}`;
    const dest = options?.dest ?? this.defaultDest ?? this.graph.input;

    // Hard polyphony cap: under heavy live playing, drop the oldest voice instead
    // of letting the voice map grow without bound.
    if (this.activeVoices.size >= 64) {
      let oldestKey: string | null = null;
      let oldestAt = Infinity;
      for (const [k, v] of this.activeVoices.entries()) {
        if (v.startedAt < oldestAt) {
          oldestAt = v.startedAt;
          oldestKey = k;
        }
      }
      if (oldestKey) this.stopVoiceInternal(oldestKey, 0.005);
    }

    // Choke group handling: smoothly cut any playing voices in the same group.
    // Scoped to the same destination so two sequencer tracks that both use the
    // default choke group do not cut each other's chops. The cut is scheduled at
    // `when`, otherwise a lookahead hit would silence the hit before it.
    if (slice.chokeGroup > 0) {
      for (const [k, v] of this.activeVoices.entries()) {
        // `v.startedAt <= when`: never silence a voice that has not sounded yet
        // (lookahead schedules several hits ahead, possibly out of order).
        if (v.chokeGroup === slice.chokeGroup && v.dest === dest && v.startedAt <= when) {
          this.stopVoiceInternal(k, 0.008, when);
        }
      }
    } else if (this.activeVoices.has(voiceKey)) {
      this.stopVoiceInternal(voiceKey, 0.008, when);
    }

    const useBuf = slice.reverse ? this.getReversedBuffer() : this.buffer;
    if (!useBuf) return null;

    const src = ctx.createBufferSource();
    src.buffer = useBuf;
    const totalSemis = slice.pitchSemitones + chromatic + slice.detuneCents / 100;
    const rate = Math.pow(2, totalSemis / 12) * this.playbackSpeed;
    src.playbackRate.setValueAtTime(rate, when);

    const startOffset = slice.reverse
      ? Math.max(0, this.buffer.duration - slice.end)
      : Math.max(0, slice.start);
    const sliceDur = Math.max(0.02, slice.end - slice.start);

    if (slice.triggerMode === "loop") {
      src.loop = true;
      src.loopStart = startOffset;
      src.loopEnd = Math.min(useBuf.duration, startOffset + sliceDur);
    }

    const env = ctx.createGain();
    const peakGain = Math.max(0.001, slice.gain * velocity);
    const sustainGain = Math.max(0.0001, peakGain * slice.sustain);
    const attack = Math.max(0.002, slice.attack);
    const decay = Math.max(0.005, slice.decay);

    env.gain.setValueAtTime(0.0001, when);
    env.gain.linearRampToValueAtTime(peakGain, when + attack);
    env.gain.exponentialRampToValueAtTime(sustainGain, when + attack + decay);

    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(slice.pan, when);

    src.connect(env).connect(panner).connect(dest);

    if (slice.triggerMode === "loop") {
      src.start(when, startOffset);
      // A sequenced loop-mode slice still respects its clip length.
      if (options?.gateSec) {
        const gateEnd = when + Math.max(0.02, options.gateSec);
        env.gain.setValueAtTime(sustainGain, Math.max(when + attack, gateEnd - 0.01));
        env.gain.linearRampToValueAtTime(0.0001, gateEnd);
        src.stop(gateEnd + 0.02);
      }
    } else {
      const intrinsicSec = sliceDur / rate;
      const playSec = Math.min(
        intrinsicSec,
        options?.gateSec ? Math.max(0.02, options.gateSec) : intrinsicSec
      );
      src.start(when, startOffset, sliceDur);
      // Anti-click release ramp near end of oneshot
      const rel = Math.min(slice.release, playSec * 0.5);
      const fadeStart = when + Math.max(attack, playSec - rel);
      env.gain.setValueAtTime(sustainGain, fadeStart);
      env.gain.linearRampToValueAtTime(0.0001, Math.max(fadeStart, when + playSec));
      // Free the source once the (possibly shortened) clip has finished.
      src.stop(when + playSec + 0.03);
    }

    const voice: ActiveVoice = {
      id: voiceKey,
      sliceId: slice.id,
      chokeGroup: slice.chokeGroup,
      source: src,
      envGain: env,
      panner,
      startedAt: when,
      sliceStart: slice.start,
      sliceEnd: slice.end,
      playbackRate: rate,
      reverse: slice.reverse,
      release: slice.release,
      dest,
    };

    this.activeVoices.set(voiceKey, voice);
    this.notifyActiveSlices();

    src.onended = () => {
      if (this.activeVoices.get(voiceKey) === voice) {
        this.activeVoices.delete(voiceKey);
        this.notifyActiveSlices();
      }
      try {
        src.disconnect();
        env.disconnect();
        panner.disconnect();
      } catch {}
    };

    return voiceKey;
  }

  releaseVoice(voiceKey: string, triggerMode: Slice["triggerMode"]) {
    if (triggerMode === "oneshot") return;
    const v = this.activeVoices.get(voiceKey);
    if (!v) return;
    this.stopVoiceInternal(voiceKey, Math.max(0.01, v.release));
  }

  private stopVoiceInternal(voiceKey: string, fadeSec: number, atTime?: number) {
    const v = this.activeVoices.get(voiceKey);
    if (!v || !this.ctx) return;
    const now = this.ctx.currentTime;
    const t = Math.max(now, atTime ?? now);
    try {
      const gain = v.envGain.gain;
      if (typeof (gain as any).cancelAndHoldAtTime === "function") {
        (gain as any).cancelAndHoldAtTime(t);
      } else {
        gain.cancelScheduledValues(t);
        gain.setValueAtTime(Math.max(0.0001, gain.value), t);
      }
      gain.linearRampToValueAtTime(0.0001, t + fadeSec);
      v.source.stop(t + fadeSec + 0.005);
    } catch {}
    this.activeVoices.delete(voiceKey);
    this.notifyActiveSlices();
  }

  stopAllVoices() {
    for (const k of Array.from(this.activeVoices.keys())) {
      this.stopVoiceInternal(k, 0.01);
    }
  }

  private playbackSpeed = 1.0;

  setPlaybackSpeed(speed: number) {
    this.playbackSpeed = Math.max(0.5, Math.min(1.5, speed || 1.0));
    if (this.previewSource && this.ctx) {
      this.previewSource.playbackRate.setTargetAtTime(this.playbackSpeed, this.ctx.currentTime, 0.02);
    }
  }

  getPlaybackSpeed(): number {
    return this.playbackSpeed;
  }

  /**
   * Full buffer preview playback (used for listening and MPC-style Lazy Chopping).
   */
  togglePreview(startSec = 0): boolean {
    if (this.previewSource) {
      this.stopPreview();
      return false;
    }
    if (!this.buffer) return false;
    const ctx = this.ensureContext();
    if (!this.graph) return false;

    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.setValueAtTime(this.playbackSpeed, ctx.currentTime);
    src.connect(this.graph.input);
    const offset = Math.max(0, Math.min(this.buffer.duration - 0.05, startSec));
    src.start(ctx.currentTime, offset);
    this.previewSource = src;
    this.previewStartCtxTime = ctx.currentTime;
    this.previewStartOffset = offset;

    src.onended = () => {
      if (this.previewSource === src) {
        this.previewSource = null;
      }
    };
    return true;
  }

  stopPreview() {
    if (this.previewSource) {
      try {
        this.previewSource.stop();
        this.previewSource.disconnect();
      } catch {}
      this.previewSource = null;
    }
  }

  isPreviewing(): boolean {
    return this.previewSource !== null;
  }

  /**
   * Returns current playhead position in seconds (either from preview or most recent active slice).
   */
  getCurrentPlayheadSec(): number | null {
    if (!this.ctx || !this.buffer) return null;
    if (this.previewSource) {
      const elapsed = (this.ctx.currentTime - this.previewStartCtxTime) * this.playbackSpeed;
      const pos = this.previewStartOffset + elapsed;
      return pos <= this.buffer.duration ? pos : null;
    }
    // Otherwise return latest active voice playhead
    let latest: ActiveVoice | null = null;
    for (const v of this.activeVoices.values()) {
      if (!latest || v.startedAt > latest.startedAt) latest = v;
    }
    if (!latest) return null;
    const elapsed = Math.max(0, this.ctx.currentTime - latest.startedAt) * latest.playbackRate;
    const sliceLen = Math.max(0.01, latest.sliceEnd - latest.sliceStart);
    const modElapsed = elapsed % sliceLen;
    return latest.reverse
      ? Math.max(latest.sliceStart, latest.sliceEnd - modElapsed)
      : Math.min(latest.sliceEnd, latest.sliceStart + modElapsed);
  }

  /**
   * Live performance recording through the full Fusion FX graph.
   */
  startRecording(): boolean {
    this.ensureContext();
    if (!this.recordStreamDest || this.isRecording) return false;
    try {
      this.recordedChunks = [];
      this.mediaRecorder = new MediaRecorder(this.recordStreamDest.stream);
      this.mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) this.recordedChunks.push(e.data);
      };
      this.mediaRecorder.start(100);
      this.isRecording = true;
      return true;
    } catch {
      return false;
    }
  }

  async stopRecordingToWav(): Promise<Blob | null> {
    if (!this.mediaRecorder || !this.isRecording) return null;
    return new Promise((resolve) => {
      const mr = this.mediaRecorder!;
      mr.onstop = async () => {
        this.isRecording = false;
        const webmBlob = new Blob(this.recordedChunks, { type: mr.mimeType || "audio/webm" });
        try {
          const ctx = this.ensureContext();
          const arr = await webmBlob.arrayBuffer();
          const decoded = await ctx.decodeAudioData(arr);
          resolve(encodeWav(decoded));
        } catch {
          // Fallback to raw recorded blob if codec decode fails
          resolve(webmBlob);
        }
      };
      mr.stop();
    });
  }

  getRecordingState(): boolean {
    return this.isRecording;
  }

  /**
   * Real-time Live FX Passthrough: streams live unrecorded Spotify playback
   * from the local Linux bridge (/stream/live) straight into the Fusion Node FX Graph.
   */
  async startLiveFxFromBridge(bridgeUrl: string, onStop?: () => void): Promise<boolean> {
    this.stopLiveFx();
    const ctx = this.ensureContext();
    if (!this.liveFxGainNode) return false;

    const controller = new AbortController();
    this.liveFxAbort = controller;

    try {
      const res = await fetch(`${bridgeUrl}/stream/live`, { signal: controller.signal });
      if (!res.ok || !res.body) {
        this.liveFxAbort = null;
        return false;
      }

      const sampleRate = Number(res.headers.get("X-Sample-Rate") || 48000);
      const channels = Number(res.headers.get("X-Channels") || 2);
      const bytesPerFrame = channels * 2; // 16-bit PCM
      const reader = res.body.getReader();

      this.liveFxActive = true;
      let nextPlayTime = ctx.currentTime + 0.06;
      let leftover = new Uint8Array(0);

      (async () => {
        try {
          while (this.liveFxActive) {
            const { value, done } = await reader.read();
            if (done || !value) break;

            // Combine with any partial-frame leftover bytes
            const merged = new Uint8Array(leftover.length + value.length);
            merged.set(leftover, 0);
            merged.set(value, leftover.length);

            const usableFrames = Math.floor(merged.length / bytesPerFrame);
            const usableBytes = usableFrames * bytesPerFrame;
            leftover = merged.slice(usableBytes);

            if (usableFrames === 0) continue;

            const audioBuf = ctx.createBuffer(channels, usableFrames, sampleRate);
            const view = new DataView(merged.buffer, merged.byteOffset, usableBytes);
            const chData = Array.from({ length: channels }, (_, c) => audioBuf.getChannelData(c));

            let offset = 0;
            for (let i = 0; i < usableFrames; i++) {
              for (let c = 0; c < channels; c++) {
                chData[c][i] = view.getInt16(offset, true) / 32768;
                offset += 2;
              }
            }

            const src = ctx.createBufferSource();
            src.buffer = audioBuf;
            src.connect(this.liveFxGainNode!);

            // Keep latency tight and prevent drift
            if (nextPlayTime < ctx.currentTime + 0.015) {
              nextPlayTime = ctx.currentTime + 0.035;
            } else if (nextPlayTime > ctx.currentTime + 0.25) {
              nextPlayTime = ctx.currentTime + 0.06;
            }
            src.start(nextPlayTime);
            nextPlayTime += audioBuf.duration;
          }
        } catch {
          // Stream aborted cleanly
        } finally {
          this.liveFxActive = false;
          onStop?.();
        }
      })();

      return true;
    } catch {
      this.liveFxAbort = null;
      this.liveFxActive = false;
      return false;
    }
  }

  /**
   * Fallback Live FX Passthrough using browser audio input (loopback / virtual cable).
   */
  async startLiveFxFromMic(): Promise<boolean> {
    this.stopLiveFx();
    const ctx = this.ensureContext();
    if (!this.liveFxGainNode || !navigator.mediaDevices?.getUserMedia) return false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      const src = ctx.createMediaStreamSource(stream);
      src.connect(this.liveFxGainNode);
      this.liveFxMicStream = stream;
      this.liveFxMicSource = src;
      this.liveFxActive = true;
      return true;
    } catch {
      return false;
    }
  }

  stopLiveFx() {
    this.liveFxActive = false;
    if (this.liveFxAbort) {
      try { this.liveFxAbort.abort(); } catch {}
      this.liveFxAbort = null;
    }
    if (this.liveFxMicSource) {
      try { this.liveFxMicSource.disconnect(); } catch {}
      this.liveFxMicSource = null;
    }
    if (this.liveFxMicStream) {
      this.liveFxMicStream.getTracks().forEach((t) => t.stop());
      this.liveFxMicStream = null;
    }
  }

  setLiveFxGain(gain: number) {
    if (this.liveFxGainNode && this.ctx) {
      this.liveFxGainNode.gain.setTargetAtTime(Math.max(0, Math.min(1.5, gain)), this.ctx.currentTime, 0.02);
    }
  }

  isLiveFxActive(): boolean {
    return this.liveFxActive;
  }

  private notifyActiveSlices() {
    if (!this.onActiveSlicesChange) return;
    const set = new Set<string>();
    for (const v of this.activeVoices.values()) set.add(v.sliceId);
    this.onActiveSlicesChange(set);
  }
}

export const audioEngine = new AudioEngine();
