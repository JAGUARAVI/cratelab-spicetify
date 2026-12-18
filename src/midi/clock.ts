/**
 * MIDI clock (24 PPQN) sync.
 *
 * Web MIDI exposes clock bytes but no scheduling callback, so CrateLab derives
 * an external tempo from pulse spacing, and exposes START/STOP/CONTINUE/SONG
 * POSITION so the transport can follow an external sequencer. This is a
 * best-effort follow (no sample-accurate slave lock); the documented limitation
 * is in docs/MIDI-CONTROLLERS.md.
 */

export interface MidiClockConfig {
  /** Follow the external tempo (writes the project BPM). */
  followBpm: boolean;
  /** Start/stop the transport from MIDI START/STOP/CONTINUE. */
  followTransport: boolean;
  /** Ignore tempo estimates outside this range. */
  minBpm: number;
  maxBpm: number;
  /** Number of recent pulses used for the estimate. */
  window: number;
}

export const DEFAULT_CLOCK_CONFIG: MidiClockConfig = {
  followBpm: true,
  followTransport: true,
  minBpm: 40,
  maxBpm: 240,
  window: 48,
};

export interface MidiClockState {
  running: boolean;
  bpm: number;
  /** True after enough evenly spaced pulses to trust the estimate. */
  confident: boolean;
  /** 24 pulses per quarter note; phase 0..23 within the current beat. */
  pulseInBeat: number;
  /** Song position in quarter notes, from START or the last song-position event. */
  beatsSinceStart: number;
  lastPulseAt: number;
}

const PPQN = 24;

export class MidiClockTracker {
  config: MidiClockConfig;
  private pulseTimes: number[] = [];
  private bpm = 0;
  private running = false;
  private pulsesSinceStart = 0;
  private lastPulseAt = 0;

  constructor(config: Partial<MidiClockConfig> = {}) {
    this.config = { ...DEFAULT_CLOCK_CONFIG, ...config };
  }

  setConfig(config: Partial<MidiClockConfig>): void {
    this.config = { ...this.config, ...config };
  }

  reset(): void {
    this.pulseTimes = [];
    this.bpm = 0;
    this.pulsesSinceStart = 0;
    this.lastPulseAt = 0;
  }

  handleStart(now: number): MidiClockState {
    this.reset();
    this.running = true;
    this.lastPulseAt = now;
    return this.state();
  }

  handleContinue(now: number): MidiClockState {
    this.running = true;
    this.lastPulseAt = now;
    return this.state();
  }

  handleStop(): MidiClockState {
    this.running = false;
    return this.state();
  }

  /** Song Position Pointer value is in MIDI beats (16th notes). */
  handleSongPosition(position16ths: number): MidiClockState {
    this.pulsesSinceStart = Math.max(0, position16ths) * (PPQN / 4);
    return this.state();
  }

  /**
   * Feeds one clock pulse. `now` must be monotonic milliseconds (performance.now
   * is ideal). Returns the current state; `bpm` stays 0 until two pulses arrive.
   */
  handleClock(now: number): MidiClockState {
    const last = this.pulseTimes[this.pulseTimes.length - 1];
    if (last !== undefined) {
      const delta = now - last;
      // Ignore double triggers / absurd gaps; a real clock never jumps 3x.
      if (delta > 1 && delta < 500) {
        this.pulseTimes.push(now);
        if (this.pulseTimes.length > this.config.window) this.pulseTimes.shift();
        const estimate = this.estimateBpm();
        if (estimate >= this.config.minBpm && estimate <= this.config.maxBpm) {
          this.bpm =
            this.bpm > 0
              ? this.bpm * 0.82 + estimate * 0.18
              : estimate;
        }
      }
    } else {
      this.pulseTimes.push(now);
    }
    this.lastPulseAt = now;
    if (this.running) this.pulsesSinceStart += 1;
    return this.state();
  }

  private estimateBpm(): number {
    const times = this.pulseTimes;
    if (times.length < 3) return 0;
    const deltas: number[] = [];
    for (let i = 1; i < times.length; i++) deltas.push(times[i] - times[i - 1]);
    deltas.sort((a, b) => a - b);
    // Median rejects the occasional USB jitter outlier without hiding a real
    // tempo change (the window is ~2 beats at 120 BPM).
    const median = deltas[Math.floor(deltas.length / 2)];
    if (!(median > 0)) return 0;
    return 60000 / (median * PPQN);
  }

  getBpm(): number {
    return this.bpm > 0 ? Math.round(this.bpm * 100) / 100 : 0;
  }

  isRunning(): boolean {
    return this.running;
  }

  state(): MidiClockState {
    const pulses = Math.max(0, this.pulsesSinceStart);
    return {
      running: this.running,
      bpm: this.getBpm(),
      confident: this.pulseTimes.length >= 9 && this.bpm > 0,
      pulseInBeat: pulses % PPQN,
      beatsSinceStart: pulses / PPQN,
      lastPulseAt: this.lastPulseAt,
    };
  }
}
