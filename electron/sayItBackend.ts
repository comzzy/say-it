/**
 * Say It — shared backend host.
 *
 * Wires the SmartSpectra SDK runner, rehearsal engine, question bank, private
 * local store and Visit Card builders into one transport-agnostic object.
 * electron/main.ts exposes it over IPC (desktop) and electron/webBridge.ts
 * exposes it over HTTP + WebSocket (phone browser), so both runtimes share
 * identical behaviour. Events are pushed out through the `emit` callback.
 *
 * Also hosts:
 *   - plain-English validation / FPS hints on every status (validationHints.ts)
 *   - the numeric-only signal recorder (signalRecorder.ts)
 *   - Judge Replay Mode through the same RehearsalEngine (replayRunner.ts)
 *   - encrypted API key persistence through Electron safeStorage (keyVault.ts)
 */
import * as path from 'node:path';
import type {
  KeyVaultStatusInfo,
  PreflightInfo,
  RecordingMetaInfo,
  RehearsalSession,
  RehearsalState,
  ReplayStartResult,
  ReplayStatusInfo,
  SayItConfigStatus,
  SayItError,
  SayItFrame,
  SayItMetrics,
  SayItStatus,
  SaveKeyResult,
  SessionInput,
  ValidationHintInfo,
} from '../src/types/sayIt';
import { SdkRunner } from './sdkRunner';
import { RehearsalEngine } from './rehearsalEngine';
import { QUESTION_BANK, getQuestionBank } from './questionBank';
import { LocalStore } from './localStore';
import { buildVisitCardHtml, buildVisitCardText } from './visitCardExporter';
import { evaluateFpsHealth, evaluatePreflight, listValidationHints, mapValidationStatus } from './validationHints';
import { SignalRecorder, isSafeRecordingId } from './signalRecorder';
import { ReplayRunner, parseReplaySpeed } from './replayRunner';
import { KeyVault, electronSafeStorage, type KeyCipher } from './keyVault';

export type BackendEvent = 'metrics' | 'status' | 'error' | 'rehearsalState';

export interface SayItBackendOptions {
  dataDir: string;
  envPath: string;
  electronVersion?: string;
  /** Project root that holds bundled data/recordings. Defaults to two levels above dist-electron/electron. */
  projectRoot?: string;
  /** Extra directories to search for bundled recordings. */
  bundledRecordingsDirs?: string[];
  /**
   * Encrypted key storage:
   *   undefined -> auto-detect Electron safeStorage (null outside Electron)
   *   null      -> disabled
   *   cipher    -> use this cipher (tests)
   */
  keyCipher?: KeyCipher | null;
  /** Directory for api-key.enc (defaults to dataDir). */
  keyVaultDir?: string;
  emit: (event: BackendEvent, payload: unknown) => void;
}

export class HttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export const DEFAULT_REPLAY_RECORDING = 'sample-rehearsal';

export class SayItBackend {
  readonly runner: SdkRunner;
  readonly engine = new RehearsalEngine();
  readonly store: LocalStore;
  readonly recorder: SignalRecorder;
  readonly replay: ReplayRunner;
  readonly keyVault: KeyVault;
  private readonly emit: SayItBackendOptions['emit'];
  private tickTimer: NodeJS.Timeout | null = null;
  private lastPersistedSignature = '';
  /** True while replay drives the engine (active or finished, until a live action takes over). */
  private replayMode = false;
  private replayValidationCode: number | null = null;
  private replaySessionId: string | null = null;

  constructor(opts: SayItBackendOptions) {
    this.emit = opts.emit;
    this.store = new LocalStore(opts.dataDir);
    this.runner = new SdkRunner({
      envPath: opts.envPath,
      electronVersion: opts.electronVersion,
      onMetrics: (metrics) => this.handleMetrics(metrics),
      onStatus: () => this.emit('status', this.getStatus()),
      onError: (error: SayItError) => this.emit('error', error),
      onFrameAccepted: (now) => this.engine.noteFrame(now),
    });

    const projectRoot = opts.projectRoot ?? path.resolve(__dirname, '..', '..');
    const bundled = [path.join(projectRoot, 'data', 'recordings'), ...(opts.bundledRecordingsDirs ?? [])];
    if (process.resourcesPath) bundled.push(path.join(process.resourcesPath, 'data', 'recordings'));
    this.recorder = new SignalRecorder({ dataDir: opts.dataDir, bundledDirs: bundled });

    this.replay = new ReplayRunner({
      engine: this.engine,
      onSample: (metrics, validationCode, _virtualNow) => {
        if (validationCode !== this.replayValidationCode) {
          this.replayValidationCode = validationCode;
          this.emit('status', this.getStatus());
        }
        this.emit('metrics', metrics);
        this.publishState(this.engine.getState(_virtualNow));
      },
      onFinished: () => {
        this.publishState(this.engine.getState(this.replay.now()));
        this.emit('status', this.getStatus());
      },
    });

    const cipher = opts.keyCipher === undefined ? electronSafeStorage() : opts.keyCipher;
    this.keyVault = new KeyVault(opts.keyVaultDir ?? opts.dataDir, cipher);
  }

  /** Clock used for engine controls: replay virtual clock while in replay mode, else wall clock. */
  private engineNow(): number {
    return this.replayMode ? this.replay.now() : Date.now();
  }

  private handleMetrics(metrics: SayItMetrics): void {
    this.recorder.recordMetrics(metrics, this.runner.getValidationCode(), Date.now());
    if (this.replay.isActive) return; // live packets never disturb an active replay
    this.emit('metrics', metrics);
    if (this.engine.getPhase() !== 'idle') this.publishState(this.engine.ingest(metrics, metrics.receivedAtMs));
    else this.engine.ingest(metrics, metrics.receivedAtMs);
  }

  private persistEngineResults(state: RehearsalState): void {
    const sessionId = this.engine.getSessionId();
    if (!sessionId) return;
    if (this.replayMode && sessionId === this.replaySessionId && !this.store.getSession(sessionId)) return;
    const results = this.engine.getResults();
    const signature = JSON.stringify([sessionId, state.phase === 'completed', results]);
    if (signature === this.lastPersistedSignature) return;
    this.lastPersistedSignature = signature;
    try {
      this.store.applyResults(sessionId, results, state.phase === 'completed');
    } catch {
      /* local persistence failure must not break the live rehearsal */
    }
  }

  publishState(state: RehearsalState): RehearsalState {
    this.persistEngineResults(state);
    this.emit('rehearsalState', state);
    return state;
  }

  startTicker(): void {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => {
      const phase = this.engine.getPhase();
      if (phase === 'idle') return;
      this.publishState(this.engine.tick(this.engineNow()));
    }, 500);
  }

  dispose(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    this.replay.stop();
    void this.runner.stopSession();
  }

  /** Leave replay mode before a live action. */
  private leaveReplay(): void {
    if (this.replay.isActive) this.replay.stop();
    if (this.replayMode) {
      this.replayMode = false;
      this.replayValidationCode = null;
      this.emit('status', this.getStatus());
    }
  }

  // --- SDK -------------------------------------------------------------------
  getConfigStatus(): SayItConfigStatus { return this.runner.getConfigStatus(); }
  getEnvStatus() { return this.runner.getEnvStatus(); }
  setApiKey(key: unknown) { return this.runner.setApiKey(key); }
  saveApiKeyToEnv() { return this.runner.saveApiKeyToEnv(); }

  getStatus(): SayItStatus {
    const base = this.runner.getStatus();
    const now = this.engineNow();
    if (this.replayMode) {
      const code = this.replayValidationCode;
      const validation = mapValidationStatus(code);
      const fps: number | null = null; // replay carries metrics packets, not camera frames
      const fpsHealth = evaluateFpsHealth(fps);
      return {
        ...base,
        sessionActive: this.replay.isActive,
        validationCode: code,
        validationName: code === null ? null : validation.name,
        validationHint: validation.hint,
        mode: 'replay',
        validation,
        validationSeverity: validation.severity,
        fps,
        fpsHealth,
        preflight: evaluatePreflight(code, fps),
        replay: this.replay.getStatus(),
      };
    }
    const measured = this.engine.getFps(now);
    const fps = measured > 0 ? measured : null;
    const validation = mapValidationStatus(base.validationCode);
    return {
      ...base,
      mode: 'live',
      validation,
      validationSeverity: validation.severity,
      fps,
      fpsHealth: evaluateFpsHealth(fps),
      preflight: evaluatePreflight(base.validationCode, fps),
      replay: this.replay.getStatus().recordingId ? this.replay.getStatus() : null,
    };
  }

  startSession() { this.leaveReplay(); return this.runner.startSession(); }
  stopSession() { return this.runner.stopSession(); }
  sendFrame(frame: SayItFrame) { return this.runner.sendFrame(frame); }

  // --- validation hints ------------------------------------------------------
  getValidationHints(): ValidationHintInfo[] { return listValidationHints(); }
  getPreflight(): PreflightInfo {
    const s = this.getStatus();
    return s.preflight ?? evaluatePreflight(s.validationCode, s.fps ?? null);
  }

  // --- encrypted key vault ---------------------------------------------------

  /** Load api-key.enc into memory if PRESAGE_API_KEY is not set. Call once on startup. */
  loadSavedApiKey(): { loaded: boolean; available: boolean } {
    const available = this.keyVault.isAvailable();
    if ((process.env.PRESAGE_API_KEY ?? '').trim() && (process.env.PRESAGE_API_KEY ?? '').trim() !== 'your_api_key_here') {
      return { loaded: false, available };
    }
    const key = this.keyVault.load();
    if (!key) return { loaded: false, available };
    this.runner.setStoredApiKey(key);
    return { loaded: true, available };
  }

  /**
   * Save the given key (or the active key) encrypted with safeStorage.
   * Falls back to the local .env only when explicitly requested? No: outside
   * Electron it reports unavailable and changes nothing, so web mode keeps
   * its existing session-only / explicit .env behaviour.
   */
  saveApiKeySecurely(key?: unknown): SaveKeyResult {
    if (typeof key === 'string' && key.trim()) this.runner.setApiKey(key);
    const { key: active } = this.runner.activeApiKey();
    if (!active) {
      return { ok: false, encrypted: false, storage: 'none', error: { code: null, codeName: null, retryable: false, source: 'config', message: 'No API key to save.' } };
    }
    if (!this.keyVault.isAvailable()) {
      return { ok: false, encrypted: false, storage: 'none', error: { code: null, codeName: null, retryable: false, source: 'config', message: 'Encrypted key storage is not available here. Use saveApiKeyToEnv() to save to the local .env instead.' } };
    }
    const r = this.keyVault.save(active);
    if (!r.ok) {
      return { ok: false, encrypted: false, storage: 'none', error: { code: null, codeName: null, retryable: false, source: 'config', message: r.error ?? 'Could not save the API key.' } };
    }
    this.runner.setStoredApiKey(active);
    return { ok: true, encrypted: true, storage: 'safeStorage' };
  }

  /** Delete api-key.enc and clear the in-memory session + stored key. */
  removeSavedApiKey(): { ok: boolean; removed: boolean; hasApiKey: boolean } {
    const r = this.keyVault.remove();
    this.runner.clearSessionAndStoredKeys();
    return { ok: r.ok, removed: r.removed, hasApiKey: this.runner.activeApiKey().key !== null };
  }

  getKeyVaultStatus(): KeyVaultStatusInfo { return this.keyVault.getStatus(); }

  // --- question bank ---------------------------------------------------------
  getQuestionBank() { return getQuestionBank(); }

  // --- consent + sessions ----------------------------------------------------
  getConsent() { return this.store.getConsent(); }
  setConsent(accepted: unknown) { return this.store.setConsent(accepted === true); }
  listSessions() { return this.store.listSessions(); }
  getSession(id: unknown) { return typeof id === 'string' ? this.store.getSession(id) : null; }
  saveSession(input: SessionInput | RehearsalSession) { return this.store.saveSession(input); }
  deleteSession(id: unknown): { ok: boolean } {
    if (typeof id !== 'string') return { ok: false };
    if (this.engine.getSessionId() === id) this.publishState(this.engine.reset());
    return { ok: this.store.deleteSession(id) };
  }
  wipeAllData(): { ok: boolean } {
    this.leaveReplay();
    this.publishState(this.engine.reset());
    this.store.wipeAllData();
    this.recorder.deleteAllUserRecordings();
    this.lastPersistedSignature = '';
    return { ok: true };
  }

  requireSession(id: unknown): RehearsalSession {
    const s = typeof id === 'string' ? this.store.getSession(id) : null;
    if (!s) throw new HttpError(404, 'Session not found.');
    return s;
  }

  // --- rehearsal -------------------------------------------------------------
  startRehearsal(sessionId: unknown): RehearsalState {
    const s = this.requireSession(sessionId);
    this.leaveReplay();
    this.lastPersistedSignature = '';
    this.startTicker();
    return this.publishState(this.engine.startRehearsal(s.id, s.questions.map((q) => ({
      id: q.id, text: q.text, category: q.category, isHardest: q.isHardest,
    })), Date.now()));
  }
  getRehearsalState() { return this.engine.getState(this.engineNow()); }
  nextQuestion(options: unknown) {
    const skip = !!(options && typeof options === 'object' && (options as { skip?: unknown }).skip === true);
    return this.publishState(this.engine.nextQuestion(this.engineNow(), { skip }));
  }
  retryQuestion() { return this.publishState(this.engine.retryQuestion(this.engineNow())); }
  selectQuestion(index: unknown) { return this.publishState(this.engine.selectQuestion(Number(index), this.engineNow())); }
  finishRehearsal() { return this.publishState(this.engine.finish(this.engineNow())); }
  resetRehearsal() {
    const state = this.engine.reset(this.engineNow());
    this.leaveReplay();
    return this.publishState(state);
  }
  startSignalCheck() {
    this.leaveReplay();
    this.startTicker();
    return this.publishState(this.engine.startSignalCheck(Date.now()));
  }
  stopSignalCheck() { return this.publishState(this.engine.stopSignalCheck(this.engineNow())); }
  resetSignalCheck() { return this.publishState(this.engine.resetSignalCheck(this.engineNow())); }

  // --- numeric-only signal recorder -----------------------------------------
  listRecordings(): RecordingMetaInfo[] { return this.recorder.listRecordings(); }
  getRecording(id: unknown) { return this.recorder.getRecording(id); }
  startRecording(label?: unknown) { return this.recorder.startRecording(label); }
  stopRecording() { return this.recorder.stopRecording(); }
  getRecordingStatus() { return this.recorder.getRecordingStatus(); }
  deleteRecording(id: unknown) { return this.recorder.deleteRecording(id); }

  // --- Judge Replay Mode -----------------------------------------------------
  startReplay(options?: unknown): ReplayStartResult {
    const o = (options && typeof options === 'object' ? options : {}) as { recordingId?: unknown; speed?: unknown; sessionId?: unknown };
    const recordingId = o.recordingId === undefined || o.recordingId === null || o.recordingId === ''
      ? DEFAULT_REPLAY_RECORDING
      : o.recordingId;
    if (!isSafeRecordingId(recordingId)) {
      return { ok: false, replay: this.replay.getStatus(), error: 'Invalid recording id.' };
    }
    const rec = this.recorder.getRecording(recordingId);
    if (!rec) return { ok: false, replay: this.replay.getStatus(), error: 'Recording not found.' };
    if (!rec.samples.length) return { ok: false, replay: this.replay.getStatus(), error: 'Recording has no samples.' };

    let questions = QUESTION_BANK.slice(0, 3).map((q, i) => ({ id: q.id, text: q.prompt, category: q.category as RehearsalSession['questions'][number]['category'], isHardest: i === 0 }));
    let sessionId = `replay:${rec.id}`;
    if (typeof o.sessionId === 'string' && o.sessionId) {
      const s = this.store.getSession(o.sessionId);
      if (!s) return { ok: false, replay: this.replay.getStatus(), error: 'Session not found.' };
      questions = s.questions.map((q) => ({ id: q.id, text: q.text, category: q.category, isHardest: q.isHardest }));
      sessionId = s.id;
    }

    if (this.replay.isActive) this.replay.stop();
    this.replayMode = true;
    this.replaySessionId = sessionId.startsWith('replay:') ? sessionId : null;
    this.replayValidationCode = null;
    this.lastPersistedSignature = '';
    this.startTicker();
    const speed = parseReplaySpeed(o.speed);
    const status = this.replay.start(rec, speed, (virtualNow) => {
      this.engine.reset(virtualNow);
      this.publishState(this.engine.startRehearsal(sessionId, questions, virtualNow));
    });
    this.emit('status', this.getStatus());
    return { ok: true, replay: status, state: this.engine.getState(this.replay.now()) };
  }

  stopReplay(): { ok: boolean; replay: ReplayStatusInfo; state: RehearsalState } {
    const wasActive = this.replay.isActive;
    const replay = this.replay.stop();
    const state = this.engine.getState(this.engineNow());
    if (wasActive) {
      this.publishState(state);
      this.emit('status', this.getStatus());
    }
    return { ok: true, replay, state };
  }

  getReplayStatus(): ReplayStatusInfo { return this.replay.getStatus(); }

  // --- Visit Card ------------------------------------------------------------
  getVisitCardText(id: unknown) { return buildVisitCardText(this.requireSession(id)); }
  getVisitCardHtml(id: unknown) { return buildVisitCardHtml(this.requireSession(id)); }
}
