/**
 * Say It — 1-click Judge Replay Mode.
 *
 * Replays a saved or bundled numeric recording through the exact same
 * RehearsalEngine the live camera uses, on a virtual clock. Needs NO webcam
 * and NO Presage API key.
 *
 * Speed: 1 (real time, default), 2, 4, or 'instant' (feed everything at once,
 * used by tests). The virtual clock advances at wall time x speed, and the
 * backend ticker uses the same virtual clock while a replay is active, so
 * time-based engine rules (warm-up, signal timeout) behave exactly as live.
 */
import type { RehearsalEngine } from './rehearsalEngine';
import type { SayItMetrics } from '../src/types/sayIt';
import { metricsFromSample, type RecordedSample, type SignalRecording } from './signalRecorder';

export type ReplaySpeed = 1 | 2 | 4 | 'instant';

export interface ReplayStatus {
  active: boolean;
  finished: boolean;
  recordingId: string | null;
  label: string | null;
  source: string | null;
  note: string | null;
  speed: ReplaySpeed;
  positionMs: number;
  durationMs: number;
  progress: number;
  samplesPlayed: number;
  sampleCount: number;
}

export function parseReplaySpeed(v: unknown): ReplaySpeed {
  if (v === 'instant' || v === 0 || v === '0') return 'instant';
  const n = typeof v === 'string' ? Number(v) : v;
  if (n === 2) return 2;
  if (n === 4) return 4;
  return 1;
}

export interface ReplayRunnerOptions {
  engine: RehearsalEngine;
  /** Virtual-clock origin for a replay (defaults to Date.now at start). */
  onSample: (metrics: SayItMetrics, validationCode: number | null, virtualNow: number) => void;
  onFinished: (status: ReplayStatus) => void;
  tickMs?: number;
}

export class ReplayRunner {
  private readonly engine: RehearsalEngine;
  private readonly opts: ReplayRunnerOptions;
  private recording: SignalRecording | null = null;
  private speed: ReplaySpeed = 1;
  private active = false;
  private finished = false;
  private index = 0;
  private originVirtual = 0;
  private originWall = 0;
  private frozenVirtual: number | null = null;
  private lastVirtual = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(opts: ReplayRunnerOptions) {
    this.opts = opts;
    this.engine = opts.engine;
  }

  get isActive(): boolean { return this.active; }

  /** Current virtual time of the replay (monotonic). */
  now(): number {
    if (!this.active) return this.lastVirtual || Date.now();
    if (this.frozenVirtual !== null) return this.frozenVirtual;
    const mult = this.speed === 'instant' ? 1 : this.speed;
    const v = this.originVirtual + (Date.now() - this.originWall) * mult;
    this.lastVirtual = Math.max(this.lastVirtual, v);
    return this.lastVirtual;
  }

  start(recording: SignalRecording, speed: ReplaySpeed, startEngine: (virtualNow: number) => void): ReplayStatus {
    this.stopTimer();
    this.recording = recording;
    this.speed = speed;
    this.index = 0;
    this.finished = false;
    this.active = true;
    this.frozenVirtual = null;
    this.originWall = Date.now();
    this.originVirtual = this.originWall;
    this.lastVirtual = this.originVirtual;

    startEngine(this.originVirtual);

    if (speed === 'instant') {
      // Feed every sample synchronously on the virtual timeline.
      while (this.index < recording.samples.length) this.playSample(recording.samples[this.index]);
      this.complete();
      return this.getStatus();
    }

    this.pump();
    this.timer = setInterval(() => this.pump(), this.opts.tickMs ?? 20);
    return this.getStatus();
  }

  private playSample(sample: RecordedSample): void {
    const at = this.originVirtual + sample.relativeMs;
    this.lastVirtual = Math.max(this.lastVirtual, at);
    const metrics = metricsFromSample(sample, at);
    this.engine.ingest(metrics, at);
    this.opts.onSample(metrics, sample.validationCode, at);
    this.index += 1;
  }

  private pump(): void {
    if (!this.active || !this.recording) return;
    const elapsed = this.now() - this.originVirtual;
    const samples = this.recording.samples;
    while (this.index < samples.length && samples[this.index].relativeMs <= elapsed) {
      this.playSample(samples[this.index]);
    }
    if (this.index >= samples.length && elapsed >= this.recording.durationMs) this.complete();
  }

  private complete(): void {
    if (!this.active) return;
    const end = this.originVirtual + (this.recording?.durationMs ?? 0);
    this.stopTimer();
    this.active = false;
    this.finished = true;
    this.lastVirtual = Math.max(this.lastVirtual, end);
    this.engine.tick(this.lastVirtual);
    this.opts.onFinished(this.getStatus());
  }

  /** Stop early. Returns the status after stopping. */
  stop(): ReplayStatus {
    this.stopTimer();
    if (this.active) {
      this.lastVirtual = this.now();
      this.active = false;
    }
    this.frozenVirtual = null;
    return this.getStatus();
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  getStatus(): ReplayStatus {
    const rec = this.recording;
    const duration = rec?.durationMs ?? 0;
    const pos = rec ? Math.max(0, Math.min(duration, (this.active ? this.now() : this.lastVirtual) - this.originVirtual)) : 0;
    return {
      active: this.active,
      finished: this.finished,
      recordingId: rec?.id ?? null,
      label: rec?.label ?? null,
      source: rec?.source ?? null,
      note: rec?.note ?? null,
      speed: this.speed,
      positionMs: Math.round(this.finished ? duration : pos),
      durationMs: duration,
      progress: duration > 0 ? Math.min(1, Math.round(((this.finished ? duration : pos) / duration) * 1000) / 1000) : (this.finished ? 1 : 0),
      samplesPlayed: this.index,
      sampleCount: rec?.samples.length ?? 0,
    };
  }
}
