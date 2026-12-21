/** 4D Timeline ring buffer & replay controller. Shares immutable AssetState references copy-on-write for low memory overhead. */
import type { AssetState, ElevatorTelemetry } from './types';
import type { TwinStore } from './store';

export interface TimelineFrame {
  tsMs: number;
  alarmActive: boolean;
  warningCount: number;
  states: ReadonlyMap<string, AssetState>;
  elevators: ReadonlyMap<string, ElevatorTelemetry>;
}

export interface TimelineSnapshot {
  replaying: boolean;
  playing: boolean;
  cursor: number;
  count: number;
  currentTsMs: number;
  startTsMs: number;
  endTsMs: number;
  alarmIndices: number[];
}

export interface TimelineOptions {
  maxFrames?: number;
  intervalMs?: number;
  onApplyFrame?: (frame: TimelineFrame | null) => void;
}

export class TimelineRecorder {
  private readonly maxFrames: number;
  private readonly intervalMs: number;
  private readonly onApplyFrame?: (frame: TimelineFrame | null) => void;
  private readonly frames: TimelineFrame[] = [];
  private readonly subs = new Set<(state: TimelineSnapshot) => void>();
  private recordTimer: ReturnType<typeof setInterval> | null = null;
  private playTimer: ReturnType<typeof setInterval> | null = null;
  private stopAlarmSub: (() => void) | null = null;
  private replaying = false;
  private playing = false;
  private cursor = 0;

  constructor(private readonly store: TwinStore, options: TimelineOptions = {}) {
    this.maxFrames = Math.max(10, options.maxFrames ?? 300);
    this.intervalMs = Math.max(250, options.intervalMs ?? 1000);
    this.onApplyFrame = options.onApplyFrame;
  }

  start(): void {
    if (this.recordTimer !== null) return;
    this.capture();
    this.recordTimer = setInterval(() => this.capture(), this.intervalMs);
    this.stopAlarmSub = this.store.onAlarm(() => this.capture());
  }

  stop(): void {
    if (this.recordTimer !== null) clearInterval(this.recordTimer);
    this.recordTimer = null;
    this.stopAlarmSub?.();
    this.stopAlarmSub = null;
    this.setPlaying(false);
  }

  capture(tsMs = Date.now()): TimelineFrame {
    const prev = this.frames[this.frames.length - 1];
    const states = new Map<string, AssetState>();
    let warningCount = 0;
    for (const [id, st] of this.store.states) {
      if (st.status === 'alarm' || st.status === 'warning') warningCount++;
      const prevState = prev?.states.get(id);
      if (prevState && prevState === st) {
        states.set(id, prevState);
      } else {
        states.set(id, st.metrics ? { ...st, metrics: { ...st.metrics } } : { ...st });
      }
    }
    const elevators = new Map<string, ElevatorTelemetry>();
    for (const [id, tel] of this.store.elevatorTel) {
      elevators.set(id, { ...tel });
    }
    const frame: TimelineFrame = {
      tsMs,
      alarmActive: this.store.alarmActive,
      warningCount,
      states,
      elevators
    };
    this.frames.push(frame);
    if (this.frames.length > this.maxFrames) {
      this.frames.shift();
      if (this.replaying) this.cursor = Math.max(0, this.cursor - 1);
    }
    if (!this.replaying) {
      this.cursor = Math.max(0, this.frames.length - 1);
    }
    this.emit();
    return frame;
  }

  getFrame(index: number): TimelineFrame | undefined {
    return this.frames[index];
  }

  getActiveFrame(): TimelineFrame | null {
    return this.replaying ? (this.frames[this.cursor] ?? null) : null;
  }

  enterReplay(index?: number): void {
    if (this.frames.length === 0) this.capture();
    this.replaying = true;
    const target = index === undefined ? Math.max(0, this.frames.length - 1) : index;
    this.cursor = Math.max(0, Math.min(this.frames.length - 1, Math.trunc(target)));
    const frame = this.frames[this.cursor] ?? null;
    this.onApplyFrame?.(frame);
    this.emit();
  }

  seek(index: number): void {
    if (this.frames.length === 0) return;
    this.replaying = true;
    this.cursor = Math.max(0, Math.min(this.frames.length - 1, Math.trunc(index)));
    const frame = this.frames[this.cursor] ?? null;
    this.onApplyFrame?.(frame);
    this.emit();
  }

  setPlaying(on: boolean): void {
    if (on) {
      if (this.frames.length === 0) this.capture();
      if (!this.replaying) {
        this.replaying = true;
        if (this.cursor >= this.frames.length - 1) this.cursor = 0;
        this.onApplyFrame?.(this.frames[this.cursor] ?? null);
      } else if (this.cursor >= this.frames.length - 1) {
        this.cursor = 0;
        this.onApplyFrame?.(this.frames[this.cursor] ?? null);
      }
      if (this.playTimer !== null) clearInterval(this.playTimer);
      this.playing = true;
      this.playTimer = setInterval(() => {
        if (!this.replaying || !this.playing) { this.setPlaying(false); return; }
        if (this.cursor >= this.frames.length - 1) {
          this.setPlaying(false);
          return;
        }
        this.cursor++;
        this.onApplyFrame?.(this.frames[this.cursor] ?? null);
        this.emit();
      }, 450);
      this.emit();
      return;
    }
    if (this.playTimer !== null) clearInterval(this.playTimer);
    this.playTimer = null;
    if (this.playing) {
      this.playing = false;
      this.emit();
    }
  }

  exitReplay(): void {
    this.setPlaying(false);
    if (!this.replaying) return;
    this.replaying = false;
    this.cursor = Math.max(0, this.frames.length - 1);
    this.onApplyFrame?.(null);
    this.emit();
  }

  getState(): TimelineSnapshot {
    const count = this.frames.length;
    const first = this.frames[0];
    const last = this.frames[count - 1];
    const current = this.replaying ? this.frames[this.cursor] : last;
    const alarmIndices: number[] = [];
    for (let i = 0; i < count; i++) {
      if (this.frames[i].alarmActive || this.frames[i].warningCount > 0) alarmIndices.push(i);
    }
    return {
      replaying: this.replaying,
      playing: this.playing,
      cursor: count ? Math.min(this.cursor, count - 1) : 0,
      count,
      currentTsMs: current?.tsMs ?? Date.now(),
      startTsMs: first?.tsMs ?? Date.now(),
      endTsMs: last?.tsMs ?? Date.now(),
      alarmIndices
    };
  }

  onChange(cb: (state: TimelineSnapshot) => void): () => void {
    this.subs.add(cb);
    return () => { this.subs.delete(cb); };
  }

  private emit(): void {
    const snapshot = this.getState();
    this.subs.forEach(cb => cb(snapshot));
  }

  dispose(): void {
    this.stop();
    this.subs.clear();
  }
}
