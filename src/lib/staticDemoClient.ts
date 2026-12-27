/**
 * Say It — static demo client (no backend).
 *
 * Used only when the app is opened as a plain static site (for example on
 * Vercel) where neither the Electron bridge (window.sayIt) nor the local
 * web bridge (/api + /ws from "npm run start:web") exists.
 *
 * It implements the same SayItApi surface entirely in the browser:
 *   - consent, visit sessions and rehearsal marks live in localStorage
 *   - the 16-question bank is bundled from electron/questionBank.ts
 *   - 1-Click Judge Replay Mode plays the bundled numeric trace
 *     data/recordings/sample-rehearsal.json through the SAME RehearsalEngine
 *     the desktop app uses, so the warm-up -> settle -> speak -> Voiced ✓
 *     progression is identical to Electron / the web bridge
 *   - the Visit Card is built with the same pure builders and printed with
 *     window.print() (Save as PDF)
 *   - live SmartSpectra camera sensing needs the local native SDK, so live
 *     actions return a clear, friendly explanation instead of failing
 *
 * Nothing here touches the network.
 */
import type {
  ConsentRecord,
  QuestionCategory,
  RecordingMetaInfo,
  RehearsalSession,
  RehearsalState,
  ReplaySpeedOption,
  ReplayStatusInfo,
  SayItBridge,
  SayItConfigStatus,
  SayItError,
  SayItMetrics,
  SayItResult,
  SayItStatus,
  SessionInput,
  SessionQuestion,
  SessionQuestionInput,
  SignalRecordingInfo,
  TraceSample,
} from '../types/sayIt';
import { RehearsalEngine } from '../../electron/rehearsalEngine';
import { QUESTION_BANK, findTemplate, getQuestionBank } from '../../electron/questionBank';
import { evaluateFpsHealth, evaluatePreflight, listValidationHints, mapValidationStatus } from '../../electron/validationHints';
import { buildVisitCardHtml, buildVisitCardText } from './visitCardTemplate';
import sampleRecording from '../../data/recordings/sample-rehearsal.json';
import liveMacbookRecording from '../../data/recordings/live-macbook-2026-12-27.json';

export const STATIC_DEMO_LIVE_MESSAGE =
  'Live SmartSpectra webcam sensing runs locally in the desktop Electron app or with "npm run start:web" (free Presage API key). ' +
  'On this hosted demo, 1-Click Judge Replay Mode runs right here in your browser with no camera and no key.';

const STORE_KEY = 'say-it:static-demo:store:v1';
const PRIVACY_VERSION = '1.0';
const CATEGORIES: QuestionCategory[] = ['medication-safety', 'diagnosis-clarity', 'second-opinion', 'loved-one-advocacy', 'custom'];

type Listener<T> = (payload: T) => void;

// ---------------------------------------------------------------------------
// localStorage-backed store (mirrors electron/localStore.ts rules)
// ---------------------------------------------------------------------------

interface StoreShape {
  version: 1;
  consent: ConsentRecord;
  sessions: RehearsalSession[];
}

function defaultConsent(): ConsentRecord {
  return {
    accepted: false,
    acceptedAt: null,
    privacyVersion: PRIVACY_VERSION,
    cameraFramesNeverSaved: true,
    telemetryDisabled: true,
  };
}

function emptyStore(): StoreShape {
  return { version: 1, consent: defaultConsent(), sessions: [] };
}

function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch { /* fall through */ }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function str(v: unknown, max = 2000): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function normaliseQuestion(input: SessionQuestionInput | SessionQuestion, i: number): SessionQuestion {
  const raw = input as Partial<SessionQuestion> & SessionQuestionInput;
  const tpl = raw.templateId ? findTemplate(raw.templateId) : undefined;
  const text = str(raw.text, 1000).trim() || (tpl ? tpl.prompt : '');
  if (!text) throw new Error(`Question ${i + 1} has no text.`);
  let category: QuestionCategory = tpl ? tpl.category : 'custom';
  if (raw.category && CATEGORIES.includes(raw.category)) category = raw.category;
  const isCustom = typeof raw.isCustom === 'boolean' ? raw.isCustom : !tpl && category === 'custom';
  return {
    id: str(raw.id, 100) || (tpl ? `${tpl.id}-${newId().slice(0, 8)}` : newId()),
    text,
    category,
    isCustom,
    isHardest: typeof raw.isHardest === 'boolean' ? raw.isHardest : !!tpl?.defaultHardest,
    voiced: raw.voiced === true,
    voicedAt: typeof raw.voicedAt === 'string' ? raw.voicedAt : null,
    settleSeconds: numOrNull(raw.settleSeconds),
    baselineBreathingBpm: numOrNull(raw.baselineBreathingBpm),
    baselinePulseBpm: numOrNull(raw.baselinePulseBpm),
    speakPulseDeltaBpm: numOrNull(raw.speakPulseDeltaBpm),
    attempts: typeof raw.attempts === 'number' && raw.attempts >= 0 ? Math.floor(raw.attempts) : 0,
    skipped: raw.skipped === true,
  };
}

class BrowserStore {
  private memory: StoreShape | null = null;

  private load(): StoreShape {
    if (this.memory) return this.memory;
    try {
      const raw = window.localStorage.getItem(STORE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoreShape>;
        this.memory = {
          version: 1,
          consent: { ...defaultConsent(), ...(parsed.consent ?? {}), cameraFramesNeverSaved: true, telemetryDisabled: true },
          sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        };
        return this.memory;
      }
    } catch { /* storage blocked or corrupt: start empty */ }
    this.memory = emptyStore();
    return this.memory;
  }

  private persist(): void {
    try {
      window.localStorage.setItem(STORE_KEY, JSON.stringify(this.load()));
    } catch { /* private mode / quota: keep in memory for this tab */ }
  }

  getConsent(): ConsentRecord {
    return { ...this.load().consent };
  }

  setConsent(accepted: boolean): ConsentRecord {
    const data = this.load();
    data.consent = { ...defaultConsent(), accepted, acceptedAt: accepted ? new Date().toISOString() : null };
    this.persist();
    return { ...data.consent };
  }

  listSessions(): RehearsalSession[] {
    return structuredClone(this.load().sessions).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  getSession(id: string): RehearsalSession | null {
    const s = this.load().sessions.find((x) => x.id === id);
    return s ? structuredClone(s) : null;
  }

  saveSession(input: SessionInput | RehearsalSession): RehearsalSession {
    if (!input || !Array.isArray(input.questions)) throw new Error('A session needs a questions list.');
    if (input.questions.length > 50) throw new Error('A session can hold at most 50 questions.');
    const data = this.load();
    const iso = new Date().toISOString();
    // Unlike the file store, an empty list is allowed so "Start a new visit"
    // can open a blank Prepare screen.
    const questions = input.questions.map((q, i) => normaliseQuestion(q, i));
    const idx = input.id ? data.sessions.findIndex((s) => s.id === input.id) : -1;
    const completedAt = (input as Partial<RehearsalSession>).completedAt;
    let session: RehearsalSession;
    if (idx >= 0) {
      const prev = data.sessions[idx];
      session = {
        ...prev,
        visitTitle: input.visitTitle !== undefined ? str(input.visitTitle, 200).trim() : prev.visitTitle,
        specialistNote: input.specialistNote !== undefined ? str(input.specialistNote, 500).trim() : prev.specialistNote,
        updatedAt: iso,
        questions,
        completedAt: completedAt !== undefined ? completedAt : prev.completedAt ?? null,
      };
      data.sessions[idx] = session;
    } else {
      session = {
        id: str(input.id, 100) || newId(),
        visitTitle: str(input.visitTitle, 200).trim() || 'My visit',
        specialistNote: str(input.specialistNote, 500).trim(),
        createdAt: iso,
        updatedAt: iso,
        questions,
        completedAt: completedAt ?? null,
      };
      data.sessions.push(session);
    }
    this.persist();
    return structuredClone(session);
  }

  applyResults(sessionId: string, results: ReturnType<RehearsalEngine['getResults']>, completed: boolean): void {
    const data = this.load();
    const s = data.sessions.find((x) => x.id === sessionId);
    if (!s) return;
    for (const r of results) {
      const q = s.questions.find((x) => x.id === r.id);
      if (!q) continue;
      q.voiced = r.voiced;
      if (r.voicedAt !== null) q.voicedAt = r.voicedAt;
      else if (!r.voiced) q.voicedAt = r.voicedAt;
      if (r.settleSeconds !== null) q.settleSeconds = r.settleSeconds;
      if (r.baselineBreathingBpm !== null) q.baselineBreathingBpm = r.baselineBreathingBpm;
      if (r.baselinePulseBpm !== null) q.baselinePulseBpm = r.baselinePulseBpm;
      if (r.speakPulseDeltaBpm !== null) q.speakPulseDeltaBpm = r.speakPulseDeltaBpm;
      q.attempts = Math.max(q.attempts ?? 0, r.attempts);
      q.skipped = r.skipped;
    }
    s.updatedAt = new Date().toISOString();
    if (completed) s.completedAt = new Date().toISOString();
    this.persist();
  }

  deleteSession(id: string): boolean {
    const data = this.load();
    const before = data.sessions.length;
    data.sessions = data.sessions.filter((s) => s.id !== id);
    if (data.sessions.length !== before) this.persist();
    return data.sessions.length !== before;
  }

  wipeAllData(): void {
    this.memory = emptyStore();
    try {
      const keys: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith('say-it:')) keys.push(k);
      }
      for (const k of keys) window.localStorage.removeItem(k);
    } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// Bundled numeric trace -> metrics (mirrors signalRecorder.metricsFromSample)
// ---------------------------------------------------------------------------

type Sample = SignalRecordingInfo['samples'][number];
const SAMPLE_RECORDING = sampleRecording as unknown as SignalRecordingInfo;
const LIVE_MACBOOK_RECORDING = liveMacbookRecording as unknown as SignalRecordingInfo;
/** Bundled traces available to Judge Replay in the static demo. The guided sample stays the default. */
const BUNDLED_RECORDINGS: SignalRecordingInfo[] = [SAMPLE_RECORDING, LIVE_MACBOOK_RECORDING];
function findBundledRecording(id: unknown): SignalRecordingInfo | null {
  if (id === undefined || id === null || id === '') return SAMPLE_RECORDING;
  return BUNDLED_RECORDINGS.find((r) => r.id === id) ?? null;
}

function metricsFromSample(s: Sample, atMs: number): SayItMetrics {
  const ts = s.relativeMs * 1000;
  const trace = (vals: number[]): TraceSample[] => vals.map((v) => ({ value: v, stable: null, timestampUs: ts }));
  return {
    eventTimestampUs: ts,
    receivedAtMs: atMs,
    breathingRate: s.breathingRate === null && s.breathingConfidence === null && s.breathingStable === null
      ? null
      : { value: s.breathingRate, stable: s.breathingStable, confidence: s.breathingConfidence, timestampUs: ts },
    chestTrace: trace(s.upperTrace),
    abdomenTrace: trace(s.lowerTrace),
    talking: s.talkingDetected === null && s.talkingStable === null
      ? null
      : { detected: s.talkingDetected, stable: s.talkingStable, timestampUs: ts },
    blinking: s.blinkingDetected === null && s.blinkingStable === null
      ? null
      : { detected: s.blinkingDetected, stable: s.blinkingStable, timestampUs: ts },
    pulseRate: s.pulseRate === null && s.pulseStable === null && s.pulseConfidence === null
      ? null
      : { value: s.pulseRate, stable: s.pulseStable, confidence: s.pulseConfidence, timestampUs: ts },
  };
}

function parseSpeed(v: unknown): ReplaySpeedOption {
  if (v === 'instant' || v === 0 || v === '0') return 'instant';
  const n = typeof v === 'string' ? Number(v) : v;
  if (n === 2) return 2;
  if (n === 4) return 4;
  return 1;
}

function liveUnavailable(): SayItResult {
  return {
    ok: false,
    error: { code: null, codeName: null, retryable: false, source: 'start', message: STATIC_DEMO_LIVE_MESSAGE },
  };
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class StaticDemoClient implements SayItBridge {
  private readonly store = new BrowserStore();
  private readonly engine = new RehearsalEngine();

  private readonly metricsListeners = new Set<Listener<SayItMetrics>>();
  private readonly statusListeners = new Set<Listener<SayItStatus>>();
  private readonly errorListeners = new Set<Listener<SayItError>>();
  private readonly stateListeners = new Set<Listener<RehearsalState>>();

  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private lastPersistedSignature = '';

  // Replay (browser port of electron/replayRunner.ts on a virtual clock)
  private replayMode = false;
  private replaySessionId: string | null = null;
  private replayValidationCode: number | null = null;
  private replayActive = false;
  private replayFinished = false;
  private replayStarted = false;
  private replaySpeed: ReplaySpeedOption = 1;
  private replayIndex = 0;
  private replayOriginVirtual = 0;
  private replayOriginWall = 0;
  private replayLastVirtual = 0;
  private replayTimer: ReturnType<typeof setInterval> | null = null;
  private replayRecording: SignalRecordingInfo = SAMPLE_RECORDING;

  private engineNow(): number {
    return this.replayMode ? this.replayNow() : Date.now();
  }

  private replayNow(): number {
    if (!this.replayActive) return this.replayLastVirtual || Date.now();
    const mult = this.replaySpeed === 'instant' ? 1 : this.replaySpeed;
    const v = this.replayOriginVirtual + (Date.now() - this.replayOriginWall) * mult;
    this.replayLastVirtual = Math.max(this.replayLastVirtual, v);
    return this.replayLastVirtual;
  }

  private persistEngineResults(state: RehearsalState): void {
    const sessionId = this.engine.getSessionId();
    if (!sessionId) return;
    if (this.replayMode && sessionId === this.replaySessionId && !this.store.getSession(sessionId)) return;
    const results = this.engine.getResults();
    const signature = JSON.stringify([sessionId, state.phase === 'completed', results]);
    if (signature === this.lastPersistedSignature) return;
    this.lastPersistedSignature = signature;
    try { this.store.applyResults(sessionId, results, state.phase === 'completed'); } catch { /* never break rehearsal */ }
  }

  private publishState(state: RehearsalState): RehearsalState {
    this.persistEngineResults(state);
    for (const cb of this.stateListeners) cb(state);
    return state;
  }

  private emitStatus(): void {
    const s = this.getStatusSync();
    for (const cb of this.statusListeners) cb(s);
  }

  private startTicker(): void {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => {
      if (this.engine.getPhase() === 'idle') return;
      this.publishState(this.engine.tick(this.engineNow()));
    }, 500);
  }

  private stopReplayTimer(): void {
    if (this.replayTimer) clearInterval(this.replayTimer);
    this.replayTimer = null;
  }

  private leaveReplay(): void {
    if (this.replayActive) this.stopReplayInternal();
    if (this.replayMode) {
      this.replayMode = false;
      this.replayValidationCode = null;
      this.emitStatus();
    }
  }

  private playSample(sample: Sample): void {
    const at = this.replayOriginVirtual + sample.relativeMs;
    this.replayLastVirtual = Math.max(this.replayLastVirtual, at);
    const metrics = metricsFromSample(sample, at);
    this.engine.ingest(metrics, at);
    if (sample.validationCode !== this.replayValidationCode) {
      this.replayValidationCode = sample.validationCode;
      this.emitStatus();
    }
    for (const cb of this.metricsListeners) cb(metrics);
    this.publishState(this.engine.getState(at));
    this.replayIndex += 1;
  }

  private pump(): void {
    if (!this.replayActive) return;
    const elapsed = this.replayNow() - this.replayOriginVirtual;
    const samples = this.replayRecording.samples;
    while (this.replayIndex < samples.length && samples[this.replayIndex].relativeMs <= elapsed) {
      this.playSample(samples[this.replayIndex]);
    }
    if (this.replayIndex >= samples.length && elapsed >= this.replayRecording.durationMs) this.completeReplay();
  }

  private completeReplay(): void {
    if (!this.replayActive) return;
    const end = this.replayOriginVirtual + this.replayRecording.durationMs;
    this.stopReplayTimer();
    this.replayActive = false;
    this.replayFinished = true;
    this.replayLastVirtual = Math.max(this.replayLastVirtual, end);
    this.engine.tick(this.replayLastVirtual);
    this.publishState(this.engine.getState(this.replayLastVirtual));
    this.emitStatus();
  }

  private stopReplayInternal(): ReplayStatusInfo {
    this.stopReplayTimer();
    if (this.replayActive) {
      this.replayLastVirtual = this.replayNow();
      this.replayActive = false;
    }
    return this.replayStatus();
  }

  private replayStatus(): ReplayStatusInfo {
    const duration = this.replayStarted ? this.replayRecording.durationMs : 0;
    const pos = this.replayStarted
      ? Math.max(0, Math.min(duration, (this.replayActive ? this.replayNow() : this.replayLastVirtual) - this.replayOriginVirtual))
      : 0;
    return {
      active: this.replayActive,
      finished: this.replayFinished,
      recordingId: this.replayStarted ? this.replayRecording.id : null,
      label: this.replayStarted ? this.replayRecording.label : null,
      source: this.replayStarted ? this.replayRecording.source : null,
      note: this.replayStarted ? this.replayRecording.note : null,
      speed: this.replaySpeed,
      positionMs: Math.round(this.replayFinished ? duration : pos),
      durationMs: duration,
      progress: duration > 0 ? Math.min(1, Math.round(((this.replayFinished ? duration : pos) / duration) * 1000) / 1000) : (this.replayFinished ? 1 : 0),
      samplesPlayed: this.replayIndex,
      sampleCount: this.replayStarted ? this.replayRecording.samples.length : 0,
    };
  }

  private getStatusSync(): SayItStatus {
    const base: SayItStatus = {
      processingStatus: 1,
      processingStatusName: 'idle',
      sessionActive: false,
      validationCode: null,
      validationName: null,
      validationHint: null,
      framesAccepted: 0,
      framesRejected: 0,
    };
    if (this.replayMode) {
      const code = this.replayValidationCode;
      const validation = mapValidationStatus(code);
      const fpsHealth = evaluateFpsHealth(null);
      return {
        ...base,
        sessionActive: this.replayActive,
        validationCode: code,
        validationName: code === null ? null : validation.name,
        validationHint: validation.hint,
        mode: 'replay',
        validation,
        validationSeverity: validation.severity,
        fps: null,
        fpsHealth,
        preflight: evaluatePreflight(code, null),
        replay: this.replayStatus(),
      };
    }
    const validation = mapValidationStatus(null);
    return {
      ...base,
      mode: 'live',
      validation,
      validationSeverity: validation.severity,
      fps: null,
      fpsHealth: evaluateFpsHealth(null),
      preflight: evaluatePreflight(null, null),
      replay: this.replayStarted ? this.replayStatus() : null,
    };
  }

  // --- SmartSpectra session (live sensing is not available on a static host) --
  getConfigStatus = async (): Promise<SayItConfigStatus> => ({
    apiKeySet: false,
    apiKeySource: 'none',
    platform: 'browser',
    arch: 'static-demo',
    sdkVersion: null,
    electronVersion: '',
    telemetryEnabled: false,
    requestedMetrics: [0, 1, 2, 15, 13, 12],
    requestedMetricNames: ['CHEST_BREATHING', 'ABDOMEN_BREATHING', 'BREATHING_RATE', 'PULSE_RATE', 'TALKING', 'BLINKING'],
    sdkLoaded: false,
    sdkLoadError: null,
  });
  getEnvStatus = async () => ({ hasApiKey: false, sdkReady: false, platform: 'browser' });
  setApiKey = async () => this.getConfigStatus();
  saveApiKeyToEnv = async () => ({
    ok: false,
    error: { code: null, codeName: null, retryable: false, source: 'config' as const, message: STATIC_DEMO_LIVE_MESSAGE },
  });
  startSession = async (): Promise<SayItResult> => liveUnavailable();
  stopSession = async (): Promise<SayItResult> => ({ ok: true });
  sendFrame = async () => ({
    ok: false, accepted: false, timestampUs: null,
    error: { code: null, codeName: null, retryable: false, source: 'frame' as const, message: STATIC_DEMO_LIVE_MESSAGE },
  });
  getStatus = async () => this.getStatusSync();
  onMetrics = (cb: Listener<SayItMetrics>) => { this.metricsListeners.add(cb); return () => { this.metricsListeners.delete(cb); }; };
  onStatus = (cb: Listener<SayItStatus>) => { this.statusListeners.add(cb); return () => { this.statusListeners.delete(cb); }; };
  onError = (cb: Listener<SayItError>) => { this.errorListeners.add(cb); return () => { this.errorListeners.delete(cb); }; };

  // --- question bank ---------------------------------------------------------
  getQuestionBank = async () => getQuestionBank();

  // --- consent + sessions ----------------------------------------------------
  getConsent = async () => this.store.getConsent();
  setConsent = async (accepted: boolean) => this.store.setConsent(accepted === true);
  listSessions = async () => this.store.listSessions();
  getSession = async (id: string) => this.store.getSession(String(id));
  saveSession = async (input: SessionInput | RehearsalSession) => this.store.saveSession(input);
  deleteSession = async (id: string) => {
    if (this.engine.getSessionId() === id) this.publishState(this.engine.reset());
    return { ok: this.store.deleteSession(String(id)) };
  };
  wipeAllData = async () => {
    this.leaveReplay();
    this.publishState(this.engine.reset());
    this.store.wipeAllData();
    this.lastPersistedSignature = '';
    this.replayStarted = false;
    this.replayFinished = false;
    return { ok: true };
  };

  // --- rehearsal engine ------------------------------------------------------
  startRehearsal = async (sessionId: string): Promise<RehearsalState> => {
    const s = this.store.getSession(String(sessionId));
    if (!s) throw new Error('Session not found.');
    this.leaveReplay();
    this.lastPersistedSignature = '';
    this.startTicker();
    return this.publishState(this.engine.startRehearsal(s.id, s.questions.map((q) => ({
      id: q.id, text: q.text, category: q.category, isHardest: q.isHardest,
    })), Date.now()));
  };
  getRehearsalState = async () => this.engine.getState(this.engineNow());
  nextQuestion = async (options?: { skip?: boolean }) =>
    this.publishState(this.engine.nextQuestion(this.engineNow(), { skip: options?.skip === true }));
  retryQuestion = async () => this.publishState(this.engine.retryQuestion(this.engineNow()));
  selectQuestion = async (index: number) => this.publishState(this.engine.selectQuestion(Number(index), this.engineNow()));
  finishRehearsal = async () => this.publishState(this.engine.finish(this.engineNow()));
  resetRehearsal = async () => {
    const state = this.engine.reset(this.engineNow());
    this.leaveReplay();
    return this.publishState(state);
  };
  /**
   * Signal Check. If a replay is driving the engine, keep it running so the
   * bundled trace fills the 60 s check (the local backend stops the replay
   * here, which would leave the hosted demo with an empty check).
   */
  startSignalCheck = async () => {
    if (!this.replayActive) this.leaveReplay();
    this.startTicker();
    return this.publishState(this.engine.startSignalCheck(this.engineNow()));
  };
  stopSignalCheck = async () => this.publishState(this.engine.stopSignalCheck(this.engineNow()));
  resetSignalCheck = async () => this.publishState(this.engine.resetSignalCheck(this.engineNow()));
  onRehearsalState = (cb: Listener<RehearsalState>) => { this.stateListeners.add(cb); return () => { this.stateListeners.delete(cb); }; };

  // --- Visit Card ------------------------------------------------------------
  getVisitCardText = async (id: string) => {
    const s = this.store.getSession(String(id));
    if (!s) throw new Error('Session not found.');
    return buildVisitCardText(s);
  };
  getVisitCardHtml = async (id: string) => {
    const s = this.store.getSession(String(id));
    if (!s) throw new Error('Session not found.');
    return buildVisitCardHtml(s);
  };
  copyVisitCard = async (id: string): Promise<{ ok: boolean }> => {
    let text: string;
    try { text = await this.getVisitCardText(id); } catch { return { ok: false }; }
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return { ok: true };
      }
    } catch { /* fall through */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return { ok };
    } catch {
      return { ok: false };
    }
  };

  /** Print the print-ready Visit Card from a hidden iframe via window.print(). */
  exportVisitCardPdf = async (id: string) => {
    const s = this.store.getSession(String(id));
    if (!s) return { ok: false, error: 'Session not found.' };
    const html = buildVisitCardHtml(s);
    try {
      const iframe = document.createElement('iframe');
      iframe.setAttribute('aria-hidden', 'true');
      iframe.title = 'Visit Card print view';
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      document.body.appendChild(iframe);
      const doc = iframe.contentDocument;
      const win = iframe.contentWindow;
      if (!doc || !win) {
        iframe.remove();
        window.print();
        return { ok: true };
      }
      doc.open();
      doc.write(html);
      doc.close();
      await new Promise((r) => setTimeout(r, 150));
      win.focus();
      win.print();
      setTimeout(() => iframe.remove(), 60_000);
      return { ok: true };
    } catch (err) {
      try { window.print(); return { ok: true }; } catch { /* ignore */ }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  // --- validation hints ------------------------------------------------------
  getValidationHints = async () => listValidationHints();
  getPreflight = async () => {
    const s = this.getStatusSync();
    return s.preflight ?? evaluatePreflight(s.validationCode, s.fps ?? null);
  };

  // --- recordings (bundled traces) --------------------------------------------
  listRecordings = async (): Promise<RecordingMetaInfo[]> => BUNDLED_RECORDINGS.map((rec) => ({
    id: rec.id,
    label: rec.label,
    source: rec.source,
    note: rec.note,
    createdAt: rec.createdAt,
    durationMs: rec.durationMs,
    sampleCount: rec.samples.length,
    bundled: true,
    numericOnly: true,
  }));
  getRecording = async (id: string) => {
    const rec = findBundledRecording(id);
    return rec ? structuredClone(rec) : null;
  };
  startRecording = async () => ({
    ok: false, recording: false, label: '', startedAtMs: 0,
    error: 'Recording a numeric trace needs the local desktop app or web bridge.',
  });
  stopRecording = async () => ({ ok: true, recording: null });
  getRecordingStatus = async () => ({ recording: false, label: null, elapsedMs: 0, sampleCount: 0 });
  deleteRecording = async () => ({ ok: false, error: 'The bundled sample cannot be deleted.' });

  // --- Judge Replay Mode -----------------------------------------------------
  startReplay = async (options?: Parameters<SayItBridge['startReplay']>[0]) => {
    const o = options ?? {};
    const chosen = findBundledRecording(o.recordingId);
    if (!chosen) {
      return { ok: false, replay: this.replayStatus(), error: 'Recording not found.' };
    }
    this.replayRecording = chosen;
    let questions = QUESTION_BANK.slice(0, 3).map((q, i) => ({
      id: q.id, text: q.prompt, category: q.category as RehearsalSession['questions'][number]['category'], isHardest: i === 0,
    }));
    let sessionId = `replay:${this.replayRecording.id}`;
    if (typeof o.sessionId === 'string' && o.sessionId) {
      const s = this.store.getSession(o.sessionId);
      if (!s) return { ok: false, replay: this.replayStatus(), error: 'Session not found.' };
      questions = s.questions.map((q) => ({ id: q.id, text: q.text, category: q.category, isHardest: q.isHardest }));
      sessionId = s.id;
    }
    if (questions.length === 0) {
      questions = QUESTION_BANK.slice(0, 3).map((q, i) => ({
        id: q.id, text: q.prompt, category: q.category as RehearsalSession['questions'][number]['category'], isHardest: i === 0,
      }));
    }

    this.stopReplayTimer();
    this.replayActive = false;
    this.replayMode = true;
    this.replaySessionId = sessionId.startsWith('replay:') ? sessionId : null;
    this.replayValidationCode = null;
    this.lastPersistedSignature = '';
    this.startTicker();

    this.replaySpeed = parseSpeed(o.speed);
    this.replayIndex = 0;
    this.replayFinished = false;
    this.replayActive = true;
    this.replayStarted = true;
    this.replayOriginWall = Date.now();
    this.replayOriginVirtual = this.replayOriginWall;
    this.replayLastVirtual = this.replayOriginVirtual;

    this.engine.reset(this.replayOriginVirtual);
    this.publishState(this.engine.startRehearsal(sessionId, questions, this.replayOriginVirtual));

    if (this.replaySpeed === 'instant') {
      while (this.replayIndex < this.replayRecording.samples.length) this.playSample(this.replayRecording.samples[this.replayIndex]);
      this.completeReplay();
    } else {
      this.pump();
      this.replayTimer = setInterval(() => this.pump(), 20);
    }
    this.emitStatus();
    return { ok: true, replay: this.replayStatus(), state: this.engine.getState(this.replayNow()) };
  };

  stopReplay = async () => {
    const wasActive = this.replayActive;
    const replay = this.stopReplayInternal();
    const state = this.engine.getState(this.engineNow());
    if (wasActive) {
      this.publishState(state);
      this.emitStatus();
    }
    return { ok: true, replay, state };
  };
  getReplayStatus = async () => this.replayStatus();

  // --- key vault (not applicable on a static host) ---------------------------
  saveApiKeySecurely = async () => ({
    ok: false, encrypted: false, storage: 'none' as const,
    error: { code: null, codeName: null, retryable: false, source: 'config' as const, message: STATIC_DEMO_LIVE_MESSAGE },
  });
  removeSavedApiKey = async () => ({ ok: true, removed: false, hasApiKey: false });
  getKeyVaultStatus = async () => ({ available: false, saved: false, backend: 'none' as const });
}
