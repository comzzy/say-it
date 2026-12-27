/**
 * Say It — physiology-aware two-phase rehearsal engine.
 *
 * Pure TypeScript (no Electron imports) so it can be unit-tested in plain Node.
 * The clock is injectable: every method takes an optional nowMs, and the
 * constructor accepts a clock function. Tests drive 30 s warm-ups instantly.
 *
 * Phases: idle -> warming_up -> silent_settle -> unlocked_speak ->
 *         voiced_confirmed -> (next question: silent_settle) ... -> completed
 * Plus a standalone 60 s signal_check mode.
 *
 * Physiology rules honoured here (SmartSpectra):
 *   - Pulse needs ~12 s and breathing ~30 s of warm-up.
 *   - breathing.rate.stable is true only when confidence >= 45.
 *   - Talking moves the chest/abdomen, so breathing scoring is paused while
 *     the user speaks the question out loud.
 * Nothing here is diagnostic; readings are only used to pace the rehearsal.
 */
import type {
  LiveSignals,
  QuestionCategory,
  RehearsalPhase,
  RehearsalState,
  SayItMetrics,
  SignalCheckSnapshot,
  SignalQuality,
  TraceSample,
  VoicedSummary,
} from '../src/types/sayIt';

export interface EngineQuestion {
  id: string;
  text: string;
  category: QuestionCategory;
  isHardest: boolean;
  voiced?: boolean;
  voicedAt?: string | null;
  attempts?: number;
}

export interface RehearsalEngineOptions {
  clock?: () => number;
  pulseWarmupMs?: number;
  breathingWarmupMs?: number;
  settleWindowMs?: number;
  /** Max breathing-rate spread (br/min) allowed inside the calm window. */
  steadyCadenceBandBpm?: number;
  /** Accumulated qualifying voiced speech needed to stamp Voiced. */
  voicedSpeechMs?: number;
  /** Talking bursts shorter than this are ignored (coughs / detector glitches). */
  minTalkingBurstMs?: number;
  /** Silence gap that ends a speaking attempt. */
  attemptGapMs?: number;
  /** No metrics for this long => no_signal. */
  signalTimeoutMs?: number;
  signalCheckDurationMs?: number;
  traceBufferSize?: number;
  stableConfidence?: number;
}

interface QuestionRuntime extends EngineQuestion {
  voiced: boolean;
  voicedAt: string | null;
  attempts: number;
  settleSeconds: number | null;
  baselineBreathingBpm: number | null;
  baselinePulseBpm: number | null;
  speakPulseDeltaBpm: number | null;
  skipped: boolean;
}

interface TimedValue { t: number; v: number }

const DEFAULTS: Required<Omit<RehearsalEngineOptions, 'clock'>> = {
  pulseWarmupMs: 12_000,
  breathingWarmupMs: 30_000,
  settleWindowMs: 8_000,
  steadyCadenceBandBpm: 4,
  voicedSpeechMs: 2_500,
  minTalkingBurstMs: 500,
  attemptGapMs: 1_500,
  signalTimeoutMs: 3_000,
  signalCheckDurationMs: 60_000,
  traceBufferSize: 180,
  stableConfidence: 45,
};

function round1(n: number | null): number | null {
  return n === null || !Number.isFinite(n) ? null : Math.round(n * 10) / 10;
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export class RehearsalEngine {
  private readonly cfg: Required<Omit<RehearsalEngineOptions, 'clock'>>;
  private readonly clock: () => number;

  private phase: RehearsalPhase = 'idle';
  private sessionId: string | null = null;
  private questions: QuestionRuntime[] = [];
  private index = 0;

  // Signal tracking
  private lastMetricsAt: number | null = null;
  private lastCreditAt: number | null = null;
  private breathingBpm: number | null = null;
  private breathingConfidence: number | null = null;
  private breathingStable = false;
  private pulseBpm: number | null = null;
  private pulseStable = false;
  private talking = false;
  private blinking = false;
  private frameTimes: number[] = [];
  private packetTimes: number[] = [];

  // Warm-up
  private warmupStartedAt: number | null = null;

  // Settle
  private settleStartedAt: number | null = null;
  private settleSamples: TimedValue[] = [];
  private settleInterrupted = false;
  private settleInterruptReason: 'signal' | 'talking' | 'cadence' | 'none' | null = null;
  private baselineBreathing: number[] = [];
  private baselinePulse: number[] = [];

  // Speaking
  private talkingRunStart: number | null = null;
  private talkingRunCounted = false;
  private attemptVoicedMs = 0;
  private attemptActive = false;
  private lastTalkingAt: number | null = null;
  private speakPulse: number[] = [];
  private attempts = 0;
  private lastVoiced: VoicedSummary | null = null;
  private currentSettleSeconds: number | null = null;

  // Signal check
  private checkStartedAt: number | null = null;
  private checkEndedAt: number | null = null;
  private upperTrace: TraceSample[] = [];
  private lowerTrace: TraceSample[] = [];
  private checkPackets = 0;
  private phaseBeforeCheck: RehearsalPhase = 'idle';

  private updatedAtMs = 0;

  constructor(options: RehearsalEngineOptions = {}) {
    const { clock, ...rest } = options;
    this.clock = clock ?? (() => Date.now());
    this.cfg = { ...DEFAULTS, ...rest };
  }

  private now(nowMs?: number): number {
    const t = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : this.clock();
    this.updatedAtMs = Math.max(this.updatedAtMs, t);
    return t;
  }

  // -------------------------------------------------------------------------
  // Controls
  // -------------------------------------------------------------------------

  startRehearsal(sessionId: string, questions: EngineQuestion[], nowMs?: number): RehearsalState {
    const t = this.now(nowMs);
    if (!questions.length) throw new Error('A rehearsal needs at least one question.');
    this.sessionId = sessionId;
    this.questions = questions.map((q) => ({
      ...q,
      voiced: !!q.voiced,
      voicedAt: q.voicedAt ?? null,
      attempts: q.attempts ?? 0,
      settleSeconds: null,
      baselineBreathingBpm: null,
      baselinePulseBpm: null,
      speakPulseDeltaBpm: null,
      skipped: false,
    }));
    this.index = 0;
    this.baselineBreathing = [];
    this.baselinePulse = [];
    this.lastVoiced = null;
    this.warmupStartedAt = t;
    this.phase = 'warming_up';
    this.resetSettle();
    this.resetSpeaking();
    return this.getState(t);
  }

  startSignalCheck(nowMs?: number): RehearsalState {
    const t = this.now(nowMs);
    if (this.phase !== 'signal_check') this.phaseBeforeCheck = this.phase;
    this.phase = 'signal_check';
    this.checkStartedAt = t;
    this.checkEndedAt = null;
    this.upperTrace = [];
    this.lowerTrace = [];
    this.checkPackets = 0;
    return this.getState(t);
  }

  stopSignalCheck(nowMs?: number): RehearsalState {
    const t = this.now(nowMs);
    if (this.phase === 'signal_check') {
      this.checkEndedAt = t;
      this.phase = this.phaseBeforeCheck === 'signal_check' ? 'idle' : this.phaseBeforeCheck;
      // Returning to a timed phase: restart its window honestly rather than
      // crediting time spent in the signal check.
      if (this.phase === 'warming_up') this.warmupStartedAt = t;
      if (this.phase === 'silent_settle') this.resetSettle();
      if (this.phase === 'unlocked_speak') this.resetSpeaking();
    }
    return this.getState(t);
  }

  /**
   * Forget the last signal check entirely (used when the window/page reloads)
   * so Signal Check opens fresh at 0 / 60s. If a check is still running, the
   * phase returns to whatever it was before the check. Rehearsal progress is
   * otherwise untouched.
   */
  resetSignalCheck(nowMs?: number): RehearsalState {
    const t = this.now(nowMs);
    if (this.phase === 'signal_check') {
      this.phase = this.phaseBeforeCheck === 'signal_check' ? 'idle' : this.phaseBeforeCheck;
      if (this.phase === 'warming_up') this.warmupStartedAt = t;
      if (this.phase === 'silent_settle') this.resetSettle();
      if (this.phase === 'unlocked_speak') this.resetSpeaking();
    }
    this.phaseBeforeCheck = 'idle';
    this.checkStartedAt = null;
    this.checkEndedAt = null;
    this.upperTrace = [];
    this.lowerTrace = [];
    this.checkPackets = 0;
    return this.getState(t);
  }

  /** Advance past the current question. Allowed from voiced_confirmed, or from any question phase with skip. */
  nextQuestion(nowMs?: number, options: { skip?: boolean } = {}): RehearsalState {
    const t = this.now(nowMs);
    if (!this.inQuestionPhase()) return this.getState(t);
    const q = this.questions[this.index];
    if (this.phase !== 'voiced_confirmed') {
      if (!options.skip) return this.getState(t);
      if (q && !q.voiced) q.skipped = true;
    }
    if (this.index >= this.questions.length - 1) {
      this.phase = 'completed';
      return this.getState(t);
    }
    this.index += 1;
    this.enterSettleOrWarmup(t);
    return this.getState(t);
  }

  retryQuestion(nowMs?: number): RehearsalState {
    const t = this.now(nowMs);
    if (!this.inQuestionPhase() && this.phase !== 'completed') return this.getState(t);
    if (this.phase === 'completed') this.index = Math.max(0, this.questions.length - 1);
    const q = this.questions[this.index];
    if (q) {
      q.voiced = false;
      q.voicedAt = null;
      q.speakPulseDeltaBpm = null;
      q.skipped = false;
    }
    this.enterSettleOrWarmup(t);
    return this.getState(t);
  }

  selectQuestion(index: number, nowMs?: number): RehearsalState {
    const t = this.now(nowMs);
    if (this.phase === 'idle' || this.phase === 'signal_check') return this.getState(t);
    if (!Number.isInteger(index) || index < 0 || index >= this.questions.length) return this.getState(t);
    this.index = index;
    this.enterSettleOrWarmup(t);
    return this.getState(t);
  }

  finish(nowMs?: number): RehearsalState {
    const t = this.now(nowMs);
    if (this.phase !== 'idle' && this.phase !== 'signal_check') this.phase = 'completed';
    return this.getState(t);
  }

  reset(nowMs?: number): RehearsalState {
    const t = this.now(nowMs);
    this.phase = 'idle';
    this.sessionId = null;
    this.questions = [];
    this.index = 0;
    this.warmupStartedAt = null;
    this.baselineBreathing = [];
    this.baselinePulse = [];
    this.lastVoiced = null;
    this.resetSettle();
    this.resetSpeaking();
    return this.getState(t);
  }

  /** Record an accepted camera frame (used only for FPS display). */
  noteFrame(nowMs?: number): void {
    const t = this.now(nowMs);
    this.frameTimes.push(t);
    this.trimTimes(this.frameTimes, t);
  }

  // -------------------------------------------------------------------------
  // Telemetry
  // -------------------------------------------------------------------------

  ingest(metrics: SayItMetrics, nowMs?: number): RehearsalState {
    const t = this.now(nowMs ?? metrics.receivedAtMs);
    this.lastMetricsAt = t;
    this.packetTimes.push(t);
    this.trimTimes(this.packetTimes, t);

    if (metrics.breathingRate) {
      const r = metrics.breathingRate;
      this.breathingBpm = r.value;
      this.breathingConfidence = r.confidence;
      this.breathingStable = this.isStable(r.stable, r.confidence) && r.value !== null && r.value > 0;
    }
    if (metrics.pulseRate) {
      const p = metrics.pulseRate;
      this.pulseBpm = p.value;
      this.pulseStable = (p.stable === true || (p.stable === null && (p.confidence ?? 0) >= this.cfg.stableConfidence))
        && p.value !== null && p.value > 0;
    }
    if (metrics.talking) this.talking = metrics.talking.detected === true;
    if (metrics.blinking) this.blinking = metrics.blinking.detected === true;

    if (this.phase === 'signal_check') {
      this.checkPackets += 1;
      this.pushTrace(this.upperTrace, metrics.chestTrace);
      this.pushTrace(this.lowerTrace, metrics.abdomenTrace);
    }

    this.advance(t, true);
    return this.getState(t);
  }

  /** Advance time-based logic without new telemetry (call periodically). */
  tick(nowMs?: number): RehearsalState {
    const t = this.now(nowMs);
    this.advance(t, false);
    return this.getState(t);
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private isStable(stable: boolean | null, confidence: number | null): boolean {
    if (confidence !== null && confidence < this.cfg.stableConfidence) return false;
    if (stable === true) return true;
    if (stable === false) return false;
    return confidence !== null && confidence >= this.cfg.stableConfidence;
  }

  private trimTimes(arr: number[], t: number): void {
    while (arr.length && t - arr[0] > 2_000) arr.shift();
  }

  private pushTrace(buf: TraceSample[], samples: TraceSample[] | undefined): void {
    if (!Array.isArray(samples)) return;
    for (const s of samples) buf.push({ value: s.value, stable: s.stable, timestampUs: s.timestampUs });
    if (buf.length > this.cfg.traceBufferSize) buf.splice(0, buf.length - this.cfg.traceBufferSize);
  }

  private inQuestionPhase(): boolean {
    return this.phase === 'warming_up' || this.phase === 'silent_settle'
      || this.phase === 'unlocked_speak' || this.phase === 'voiced_confirmed';
  }

  private signalFresh(t: number): boolean {
    return this.lastMetricsAt !== null && t - this.lastMetricsAt <= this.cfg.signalTimeoutMs;
  }

  private warmupElapsed(t: number): number {
    return this.warmupStartedAt === null ? 0 : Math.max(0, t - this.warmupStartedAt);
  }

  private breathingWarmupDone(t: number): boolean {
    return this.warmupStartedAt !== null && this.warmupElapsed(t) >= this.cfg.breathingWarmupMs;
  }

  private warmupReady(t: number): boolean {
    return this.breathingWarmupDone(t) && this.breathingStable && this.signalFresh(t);
  }

  private enterSettleOrWarmup(t: number): void {
    this.resetSettle();
    this.resetSpeaking();
    if (this.warmupReady(t)) {
      this.phase = 'silent_settle';
    } else {
      this.phase = 'warming_up';
    }
  }

  private resetSettle(): void {
    this.settleStartedAt = null;
    this.settleSamples = [];
    this.settleInterrupted = false;
    this.settleInterruptReason = null;
  }

  private resetSpeaking(): void {
    this.talkingRunStart = null;
    this.talkingRunCounted = false;
    this.attemptVoicedMs = 0;
    this.attemptActive = false;
    this.lastTalkingAt = null;
    this.speakPulse = [];
    this.lastCreditAt = null;
    this.attempts = 0;
  }

  private interruptSettle(reason: 'signal' | 'talking' | 'cadence' | 'none'): void {
    if (this.settleStartedAt !== null || this.settleSamples.length) this.settleInterrupted = true;
    this.settleStartedAt = null;
    this.settleSamples = [];
    this.settleInterruptReason = reason;
  }

  private advance(t: number, fromPacket: boolean): void {
    switch (this.phase) {
      case 'warming_up': {
        if (this.warmupReady(t)) {
          this.phase = 'silent_settle';
          this.resetSettle();
          if (fromPacket) this.settleStep(t);
        }
        break;
      }
      case 'silent_settle': {
        if (!fromPacket && !this.signalFresh(t)) {
          this.interruptSettle('signal');
          break;
        }
        if (fromPacket) this.settleStep(t);
        break;
      }
      case 'unlocked_speak': {
        this.speakStep(t, fromPacket);
        break;
      }
      case 'signal_check': {
        if (this.checkStartedAt !== null && this.checkEndedAt === null
          && t - this.checkStartedAt >= this.cfg.signalCheckDurationMs) {
          this.checkEndedAt = this.checkStartedAt + this.cfg.signalCheckDurationMs;
        }
        break;
      }
      default:
        break;
    }
  }

  private settleStep(t: number): void {
    if (!this.signalFresh(t)) { this.interruptSettle('signal'); return; }
    if (this.talking) { this.interruptSettle('talking'); return; }
    if (!this.breathingStable || this.breathingBpm === null) { this.interruptSettle('signal'); return; }

    if (this.settleStartedAt === null) {
      this.settleStartedAt = t;
      this.settleSamples = [];
    }
    this.settleSamples.push({ t, v: this.breathingBpm });

    // Steady cadence: breathing rate must stay within a narrow band.
    const vals = this.settleSamples.map((s) => s.v);
    const spread = Math.max(...vals) - Math.min(...vals);
    if (spread > this.cfg.steadyCadenceBandBpm) {
      // Keep only the most recent samples that fit the band, restarting the window.
      this.settleInterrupted = true;
      this.settleInterruptReason = 'cadence';
      const keep: TimedValue[] = [];
      for (let i = this.settleSamples.length - 1; i >= 0; i -= 1) {
        const candidate = [...keep, this.settleSamples[i]].map((s) => s.v);
        if (Math.max(...candidate) - Math.min(...candidate) > this.cfg.steadyCadenceBandBpm) break;
        keep.unshift(this.settleSamples[i]);
      }
      this.settleSamples = keep;
      this.settleStartedAt = keep.length ? keep[0].t : t;
      return;
    }
    this.settleInterrupted = false;
    this.settleInterruptReason = null;

    this.baselineBreathing.push(this.breathingBpm);
    if (this.baselineBreathing.length > 600) this.baselineBreathing.shift();
    if (this.pulseStable && this.pulseBpm !== null) {
      this.baselinePulse.push(this.pulseBpm);
      if (this.baselinePulse.length > 600) this.baselinePulse.shift();
    }

    if (t - this.settleStartedAt >= this.cfg.settleWindowMs) {
      this.currentSettleSeconds = round1((t - this.settleStartedAt) / 1000);
      const q = this.questions[this.index];
      if (q) {
        q.settleSeconds = this.currentSettleSeconds;
        q.baselineBreathingBpm = round1(mean(this.baselineBreathing));
        q.baselinePulseBpm = round1(mean(this.baselinePulse));
      }
      this.phase = 'unlocked_speak';
      this.resetSpeaking();
    }
  }

  private speakStep(t: number, fromPacket: boolean): void {
    const fresh = this.signalFresh(t);
    const talkingNow = fresh && this.talking;

    if (fromPacket && talkingNow && this.pulseStable && this.pulseBpm !== null) {
      this.speakPulse.push(this.pulseBpm);
    }

    if (talkingNow) {
      if (this.talkingRunStart === null) {
        // Gap check: a long silence ends the previous attempt.
        if (this.attemptActive && this.lastTalkingAt !== null && t - this.lastTalkingAt >= this.cfg.attemptGapMs) {
          this.endAttempt();
        }
        this.talkingRunStart = t;
        this.talkingRunCounted = false;
      }
      this.lastTalkingAt = t;
      const runMs = t - this.talkingRunStart;
      if (!this.talkingRunCounted && runMs >= this.cfg.minTalkingBurstMs) {
        // Burst is long enough to be real speech: credit it (including its first part).
        this.talkingRunCounted = true;
        this.attemptActive = true;
        this.attemptVoicedMs += runMs;
      } else if (this.talkingRunCounted) {
        this.attemptVoicedMs += Math.max(0, t - (this.lastCreditAt ?? t));
      }
      if (this.talkingRunCounted) this.lastCreditAt = t;
    } else if (this.talkingRunStart !== null) {
      // Talking stopped. Short bursts (< minTalkingBurstMs) were never credited.
      this.talkingRunStart = null;
      this.talkingRunCounted = false;
    }


    if (this.attemptActive && this.attemptVoicedMs >= this.cfg.voicedSpeechMs) {
      this.confirmVoiced(t);
      return;
    }

    // Attempt timeout after sustained silence (also when signal is lost).
    if (this.attemptActive && this.talkingRunStart === null && this.lastTalkingAt !== null
      && t - this.lastTalkingAt >= this.cfg.attemptGapMs) {
      this.endAttempt();
    } else if (!this.attemptActive && this.talkingRunStart === null && this.lastTalkingAt !== null
      && t - this.lastTalkingAt >= this.cfg.attemptGapMs) {
      // Only a short glitch happened; forget it without counting an attempt.
      this.lastTalkingAt = null;
    }
  }

  private endAttempt(): void {
    this.attempts += 1;
    const q = this.questions[this.index];
    if (q) q.attempts = this.attempts;
    this.attemptVoicedMs = 0;
    this.attemptActive = false;
    this.lastTalkingAt = null;
    this.speakPulse = [];
  }

  private confirmVoiced(t: number): void {
    const q = this.questions[this.index];
    this.attempts += 1;
    const baselinePulse = round1(mean(this.baselinePulse));
    const speakPulse = round1(mean(this.speakPulse)) ?? (this.pulseStable ? this.pulseBpm : null);
    const delta = baselinePulse !== null && speakPulse !== null ? round1(speakPulse - baselinePulse) : null;
    const voicedAt = new Date(Date.now() + (t - this.clock())).toISOString();
    if (q) {
      q.voiced = true;
      q.voicedAt = voicedAt;
      q.attempts = this.attempts;
      q.speakPulseDeltaBpm = delta;
      q.skipped = false;
      this.lastVoiced = {
        questionId: q.id,
        voicedAt,
        attempts: this.attempts,
        voicedSpeechSeconds: round1(this.attemptVoicedMs / 1000) ?? 0,
        settleSeconds: q.settleSeconds,
        baselineBreathingBpm: q.baselineBreathingBpm,
        baselinePulseBpm: baselinePulse,
        speakPulseBpm: speakPulse,
        speakPulseDeltaBpm: delta,
      };
    }
    this.phase = 'voiced_confirmed';
  }

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------

  private fps(t: number): number {
    const src = this.frameTimes.length ? this.frameTimes : this.packetTimes;
    const recent = src.filter((x) => t - x <= 2_000 && x <= t + 1);
    if (recent.length < 2) return 0;
    const span = (recent[recent.length - 1] - recent[0]) / 1000;
    return span > 0 ? Math.round(((recent.length - 1) / span) * 10) / 10 : 0;
  }

  private quality(t: number): { quality: SignalQuality; hint: string } {
    const fresh = this.signalFresh(t);
    if (this.phase === 'signal_check') {
      if (this.lastMetricsAt === null || !fresh) return { quality: 'no_signal', hint: 'No camera signal yet. Make sure the camera is on and your face is in view.' };
      if (!this.breathingWarmupDone(t) && this.warmupStartedAt !== null) return { quality: 'warming', hint: 'Signal is warming up. Sit still and face the camera.' };
      if (this.talking) return { quality: 'talking_interrupted', hint: 'Talking detected. Breathing readings pause while you speak.' };
      if (!this.breathingStable) return { quality: 'low_confidence', hint: 'Breathing signal is weak. Try brighter, even lighting and keep still.' };
      return { quality: 'good', hint: 'Signal looks good.' };
    }
    if (this.phase === 'completed') {
      return { quality: fresh ? 'good' : 'no_signal', hint: 'Rehearsal finished. Your Visit Card is ready.' };
    }
    if (this.phase === 'idle' && this.lastMetricsAt === null) {
      return { quality: 'no_signal', hint: 'Start a rehearsal when you are ready.' };
    }
    if (this.lastMetricsAt === null || !fresh) {
      return { quality: 'no_signal', hint: 'No camera signal. Check that the camera is on and your face is visible.' };
    }
    if (this.phase === 'warming_up') {
      if (!this.breathingWarmupDone(t)) {
        return { quality: 'warming', hint: 'Warming up the breathing signal. Sit comfortably, face the camera, and breathe normally.' };
      }
      if (this.talking) return { quality: 'talking_interrupted', hint: 'Warm-up is done, but talking was detected. Stay quiet for a moment so the reading can settle.' };
      return { quality: 'low_confidence', hint: 'Warm-up is done, but the breathing reading is not steady yet. Keep still with even light on your face.' };
    }
    if (this.phase === 'silent_settle') {
      if (this.talking) return { quality: 'talking_interrupted', hint: 'Talking detected. Stay quiet for a few seconds so we can find your calm baseline.' };
      if (!this.breathingStable) return { quality: 'low_confidence', hint: 'The breathing reading dropped. Stay still and quiet until it is steady again.' };
      if (this.settleInterruptReason === 'cadence') return { quality: 'good', hint: 'Your breathing pace changed. Settle into a steady, comfortable rhythm.' };
      return { quality: 'good', hint: 'Good. Keep breathing normally and stay quiet for a few more seconds.' };
    }
    if (this.phase === 'unlocked_speak') {
      return { quality: this.talking ? 'good' : 'good', hint: 'Your question is unlocked. Say it out loud, in your own voice, as you would in the room.' };
    }
    if (this.phase === 'voiced_confirmed') {
      return { quality: 'good', hint: 'Voiced. You said it out loud. Move on, try it again, or finish.' };
    }
    return { quality: 'good', hint: '' };
  }

  private liveSignals(t: number): LiveSignals {
    return {
      breathingBpm: this.breathingBpm,
      breathingConfidence: this.breathingConfidence,
      breathingStable: this.breathingStable,
      pulseBpm: this.pulseBpm,
      pulseStable: this.pulseStable,
      talking: this.talking,
      blinking: this.blinking,
      signalAgeMs: this.lastMetricsAt === null ? null : Math.max(0, t - this.lastMetricsAt),
    };
  }

  private signalCheckSnapshot(t: number): SignalCheckSnapshot | null {
    if (this.checkStartedAt === null) return null;
    const end = this.checkEndedAt ?? t;
    const elapsed = Math.min(this.cfg.signalCheckDurationMs, Math.max(0, end - this.checkStartedAt)) / 1000;
    return {
      active: this.phase === 'signal_check' && this.checkEndedAt === null,
      elapsedSeconds: round1(elapsed) ?? 0,
      durationSeconds: this.cfg.signalCheckDurationMs / 1000,
      done: this.checkEndedAt !== null,
      upperTrace: this.upperTrace.map((s) => ({ ...s })),
      lowerTrace: this.lowerTrace.map((s) => ({ ...s })),
      breathingBpm: this.breathingBpm,
      breathingConfidence: this.breathingConfidence,
      breathingStable: this.breathingStable,
      pulseBpm: this.pulseBpm,
      pulseStable: this.pulseStable,
      talking: this.talking,
      blinking: this.blinking,
      fps: this.fps(t),
      packetsReceived: this.checkPackets,
    };
  }

  getState(nowMs?: number): RehearsalState {
    const t = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : this.clock();
    const warmElapsed = this.warmupElapsed(t);
    const warmProgress = this.warmupStartedAt === null ? 0 : Math.min(1, warmElapsed / this.cfg.breathingWarmupMs);
    let settleMs = 0;
    if (this.phase === 'silent_settle' && this.settleStartedAt !== null) settleMs = Math.max(0, t - this.settleStartedAt);
    const baselinePulse = round1(mean(this.baselinePulse));
    const pulseDelta = baselinePulse !== null && this.pulseBpm !== null && this.pulseStable
      ? round1(this.pulseBpm - baselinePulse) : null;
    const { quality, hint } = this.quality(t);
    const qs = this.questions.map((q, i) => ({
      index: i,
      total: this.questions.length,
      id: q.id,
      text: q.text,
      category: q.category,
      isHardest: q.isHardest,
      voiced: q.voiced,
      voicedAt: q.voicedAt,
      attempts: q.attempts,
    }));
    const inQ = this.inQuestionPhase();
    return {
      phase: this.phase,
      sessionId: this.sessionId,
      warmupProgress: Math.round(warmProgress * 1000) / 1000,
      warmupSecondsRemaining: this.warmupStartedAt === null ? this.cfg.breathingWarmupMs / 1000
        : Math.max(0, Math.ceil((this.cfg.breathingWarmupMs - warmElapsed) / 1000)),
      pulseWarmupComplete: this.warmupStartedAt !== null && warmElapsed >= this.cfg.pulseWarmupMs,
      breathingWarmupComplete: this.breathingWarmupDone(t),
      warmupReady: this.warmupReady(t),
      settleProgress: this.phase === 'unlocked_speak' || this.phase === 'voiced_confirmed'
        ? 1 : Math.min(1, Math.round((settleMs / this.cfg.settleWindowMs) * 1000) / 1000),
      settleSeconds: round1(settleMs / 1000) ?? 0,
      settleTargetSeconds: this.cfg.settleWindowMs / 1000,
      settleInterrupted: this.phase === 'silent_settle' && this.settleInterrupted,
      breathingScoringPaused: this.phase === 'unlocked_speak',
      baselineBreathingBpm: round1(mean(this.baselineBreathing)),
      baselinePulseBpm: baselinePulse,
      pulseDeltaBpm: pulseDelta,
      voicedSpeechSeconds: round1(this.attemptVoicedMs / 1000) ?? 0,
      voicedSpeechTargetSeconds: this.cfg.voicedSpeechMs / 1000,
      attempts: this.attempts,
      signalQuality: quality,
      hint,
      signals: this.liveSignals(t),
      currentQuestion: inQ ? qs[this.index] ?? null : null,
      questions: qs,
      voicedCount: this.questions.filter((q) => q.voiced).length,
      lastVoiced: this.lastVoiced,
      signalCheck: this.signalCheckSnapshot(t),
      updatedAtMs: t,
    };
  }

  /** Per-question results for persisting back into the local session store. */
  getResults(): Array<{
    id: string; voiced: boolean; voicedAt: string | null; settleSeconds: number | null;
    baselineBreathingBpm: number | null; baselinePulseBpm: number | null;
    speakPulseDeltaBpm: number | null; attempts: number; skipped: boolean;
  }> {
    return this.questions.map((q) => ({
      id: q.id,
      voiced: q.voiced,
      voicedAt: q.voicedAt,
      settleSeconds: q.settleSeconds,
      baselineBreathingBpm: q.baselineBreathingBpm,
      baselinePulseBpm: q.baselinePulseBpm,
      speakPulseDeltaBpm: q.speakPulseDeltaBpm,
      attempts: q.attempts,
      skipped: q.skipped,
    }));
  }

  /** Measured frame/packet rate over the last 2 s (0 if unknown). */
  getFps(nowMs?: number): number {
    return this.fps(typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : this.clock());
  }

  getSessionId(): string | null { return this.sessionId; }
  getPhase(): RehearsalPhase { return this.phase; }
}
