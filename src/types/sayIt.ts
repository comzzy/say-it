/**
 * Shared types for the Say It Electron bridge.
 *
 * Every SmartSpectra field name referenced here was verified against the
 * installed @smartspectra/node-sdk@3.5.0 package:
 *   - js/index.d.ts                  (SmartSpectraOptions, events, enums)
 *   - js/constants.js                (MetricType codes, metric bundles)
 *   - js/messages/generated.d.ts     (Metrics protobuf shape)
 */

/** Latest breathing-rate reading: Metrics.breathing.rate[last] (MeasurementWithConfidence). */
export interface BreathingRateReading {
  /** Breaths per minute. */
  value: number | null;
  /** true when confidence >= 45 (SDK's +/-1 br/min accuracy standard). */
  stable: boolean | null;
  confidence: number | null;
  /** Microseconds. */
  timestampUs: number | null;
}

/** One breathing trace sample: Metrics.breathing.upperTrace / lowerTrace (Measurement). */
export interface TraceSample {
  value: number | null;
  stable: boolean | null;
  timestampUs: number | null;
}

/** Detection status: Metrics.face.talking / blinking [last] (DetectionStatus). */
export interface DetectionReading {
  detected: boolean | null;
  stable: boolean | null;
  timestampUs: number | null;
}

/** Pulse rate: Metrics.cardio.pulseRate[last] (MeasurementWithConfidence). */
export interface PulseRateReading {
  /** Beats per minute. */
  value: number | null;
  stable: boolean | null;
  confidence: number | null;
  timestampUs: number | null;
}

/** Normalised, renderer-safe snapshot built in the main process from one decoded Metrics packet. */
export interface SayItMetrics {
  /** Event timestamp (microseconds) delivered with the SDK 'metrics' event. */
  eventTimestampUs: number;
  /** Wall-clock ms in the main process when the packet was received (for FPS/age display). */
  receivedAtMs: number;
  breathingRate: BreathingRateReading | null;
  /** Chest trace samples contained in this packet (may be empty). */
  chestTrace: TraceSample[];
  /** Abdomen trace samples contained in this packet (may be empty). */
  abdomenTrace: TraceSample[];
  talking: DetectionReading | null;
  blinking: DetectionReading | null;
  pulseRate: PulseRateReading | null;
}

export type ProcessingStatusName =
  | 'uninitialized'
  | 'idle'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'error'
  | 'unknown';

export interface SayItStatus {
  /** Raw ProcessingStatus integer from the SDK. */
  processingStatus: number;
  processingStatusName: ProcessingStatusName;
  sessionActive: boolean;
  /** Latest validationStatus code (ValidationCode) and SDK hint text. */
  validationCode: number | null;
  validationName: string | null;
  validationHint: string | null;
  /** Frames accepted by sendFrame since the session started. */
  framesAccepted: number;
  /** Frames rejected (sendFrame returned false or threw). */
  framesRejected: number;
  /** 'replay' while Judge Replay Mode drives the engine from a numeric recording. */
  mode?: 'live' | 'replay';
  /** Plain-English mapping of validationCode (electron/validationHints.ts). */
  validation?: ValidationHintInfo;
  validationSeverity?: HintSeverity;
  /** Measured camera / packet frame rate (null before any frames). */
  fps?: number | null;
  fpsHealth?: FpsHealthInfo;
  /** Combined validation + FPS pre-flight result. */
  preflight?: PreflightInfo;
  replay?: ReplayStatusInfo | null;
}

export interface SayItError {
  code: number | string | null;
  codeName: string | null;
  message: string;
  retryable: boolean;
  source: 'sdk' | 'start' | 'stop' | 'frame' | 'config';
}

export type ApiKeySource = 'env' | 'session' | 'encrypted' | 'none';

export interface SayItConfigStatus {
  apiKeySet: boolean;
  apiKeySource: ApiKeySource;
  platform: string;
  arch: string;
  sdkVersion: string | null;
  electronVersion: string;
  /** Always false: the main process constructs the SDK with enableTelemetry: false. */
  telemetryEnabled: false;
  /** MetricType codes the session will request. */
  requestedMetrics: number[];
  requestedMetricNames: string[];
  sdkLoaded: boolean;
  sdkLoadError: string | null;
}

/** Minimal, key-free environment report for the renderer. */
export interface SayItEnvStatus {
  hasApiKey: boolean;
  sdkReady: boolean;
  platform: string;
}

/** Pixel formats accepted by sendFrame (PixelFormat enum values). */
export type SayItPixelFormat = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface SayItFrame {
  /** Raw pixels. Canvas getImageData().data (RGBA) is the expected source. */
  data: Uint8Array | ArrayBuffer | Uint8ClampedArray;
  width: number;
  height: number;
  /** Row stride in bytes. Defaults to width * 4 for RGBA/BGRA, width * 3 for RGB/BGR. */
  stride?: number;
  /** Defaults to PixelFormat.kRGBA (2). */
  pixelFormat?: SayItPixelFormat;
}

export interface SayItResult {
  ok: boolean;
  error?: SayItError;
}

export interface SayItFrameResult extends SayItResult {
  accepted: boolean;
  timestampUs: number | null;
}

// ---------------------------------------------------------------------------
// Rehearsal engine
// ---------------------------------------------------------------------------

export type RehearsalPhase =
  | 'idle'
  | 'warming_up'
  | 'silent_settle'
  | 'unlocked_speak'
  | 'voiced_confirmed'
  | 'completed'
  | 'signal_check';

export type SignalQuality = 'warming' | 'good' | 'low_confidence' | 'talking_interrupted' | 'no_signal';

export type QuestionCategory =
  | 'medication-safety'
  | 'diagnosis-clarity'
  | 'second-opinion'
  | 'loved-one-advocacy'
  | 'custom';

export interface QuestionTemplate {
  id: string;
  category: Exclude<QuestionCategory, 'custom'>;
  title: string;
  /** The exact sentence to practise saying out loud. */
  prompt: string;
  whyItMatters: string;
  defaultHardest: boolean;
}

export interface QuestionCategoryInfo {
  id: Exclude<QuestionCategory, 'custom'>;
  label: string;
  description: string;
}

/** A question inside a rehearsal session (stored locally). */
export interface SessionQuestion {
  id: string;
  text: string;
  category: QuestionCategory;
  isCustom: boolean;
  isHardest: boolean;
  voiced: boolean;
  /** ISO timestamp when the question was stamped Voiced. */
  voicedAt: string | null;
  /** Seconds spent in silent_settle before the question unlocked (last successful settle). */
  settleSeconds: number | null;
  baselineBreathingBpm: number | null;
  baselinePulseBpm: number | null;
  /** Pulse during speaking minus calm baseline pulse (bpm). */
  speakPulseDeltaBpm: number | null;
  attempts: number;
  /** Speaking attempts that ended without reaching the sustained-speech threshold. */
  skipped?: boolean;
}

export interface RehearsalSession {
  id: string;
  visitTitle: string;
  specialistNote: string;
  createdAt: string;
  updatedAt: string;
  questions: SessionQuestion[];
  completedAt?: string | null;
}

export interface SessionQuestionInput {
  id?: string;
  text: string;
  category?: QuestionCategory;
  isCustom?: boolean;
  isHardest?: boolean;
  /** Pick a curated template by id (fills text/category). */
  templateId?: string;
}

export interface SessionInput {
  id?: string;
  visitTitle?: string;
  specialistNote?: string;
  questions: SessionQuestionInput[];
}

export interface ConsentRecord {
  accepted: boolean;
  acceptedAt: string | null;
  privacyVersion: string;
  cameraFramesNeverSaved: true;
  telemetryDisabled: true;
}

export interface LiveSignals {
  breathingBpm: number | null;
  breathingConfidence: number | null;
  breathingStable: boolean;
  pulseBpm: number | null;
  pulseStable: boolean;
  talking: boolean;
  blinking: boolean;
  /** ms since the last metrics packet, null if none received. */
  signalAgeMs: number | null;
}

export interface QuestionProgress {
  index: number;
  total: number;
  id: string;
  text: string;
  category: QuestionCategory;
  isHardest: boolean;
  voiced: boolean;
  voicedAt: string | null;
  attempts: number;
}

export interface VoicedSummary {
  questionId: string;
  voicedAt: string;
  attempts: number;
  voicedSpeechSeconds: number;
  settleSeconds: number | null;
  baselineBreathingBpm: number | null;
  baselinePulseBpm: number | null;
  speakPulseBpm: number | null;
  speakPulseDeltaBpm: number | null;
}

export interface SignalCheckSnapshot {
  active: boolean;
  elapsedSeconds: number;
  durationSeconds: number;
  done: boolean;
  upperTrace: TraceSample[];
  lowerTrace: TraceSample[];
  breathingBpm: number | null;
  breathingConfidence: number | null;
  breathingStable: boolean;
  pulseBpm: number | null;
  pulseStable: boolean;
  talking: boolean;
  blinking: boolean;
  fps: number;
  packetsReceived: number;
}

export interface RehearsalState {
  phase: RehearsalPhase;
  sessionId: string | null;
  /** 0..1 progress through the 30 s breathing warm-up. */
  warmupProgress: number;
  warmupSecondsRemaining: number;
  pulseWarmupComplete: boolean;
  breathingWarmupComplete: boolean;
  /** True once the 30 s breathing warm-up finished AND breathing is stable. */
  warmupReady: boolean;
  /** 0..1 progress of the sustained calm window in silent_settle. */
  settleProgress: number;
  settleSeconds: number;
  settleTargetSeconds: number;
  settleInterrupted: boolean;
  breathingScoringPaused: boolean;
  baselineBreathingBpm: number | null;
  baselinePulseBpm: number | null;
  /** Live pulse minus baseline pulse (bpm), mainly meaningful while speaking. */
  pulseDeltaBpm: number | null;
  /** Accumulated qualifying voiced speech in the current speaking attempt (seconds). */
  voicedSpeechSeconds: number;
  voicedSpeechTargetSeconds: number;
  attempts: number;
  signalQuality: SignalQuality;
  hint: string;
  signals: LiveSignals;
  currentQuestion: QuestionProgress | null;
  questions: QuestionProgress[];
  voicedCount: number;
  lastVoiced: VoicedSummary | null;
  signalCheck: SignalCheckSnapshot | null;
  updatedAtMs: number;
}

export interface VisitCardExportResult {
  ok: boolean;
  path?: string;
  canceled?: boolean;
  error?: string;
}


// ---------------------------------------------------------------------------
// Validation hints, recordings, replay, key vault
// ---------------------------------------------------------------------------

export type HintSeverity = 'ok' | 'warn' | 'blocking';

export interface ValidationHintInfo {
  code: number | null;
  name: string;
  severity: HintSeverity;
  hint: string;
}

export interface FpsHealthInfo {
  fps: number | null;
  level: 'ok' | 'warn' | 'blocking' | 'unknown';
  ok: boolean;
  hint: string;
  thresholds: { warnBelow: number; blockingBelow: number };
}

export interface PreflightInfo {
  ready: boolean;
  validation: ValidationHintInfo;
  fps: FpsHealthInfo;
  hints: string[];
}

export type RecordingSource = 'live' | 'sample' | 'imported';

export interface RecordedSampleInfo {
  relativeMs: number;
  breathingRate: number | null;
  breathingConfidence: number | null;
  breathingStable: boolean | null;
  upperTrace: number[];
  lowerTrace: number[];
  pulseRate: number | null;
  pulseConfidence: number | null;
  pulseStable: boolean | null;
  talkingDetected: boolean | null;
  talkingStable: boolean | null;
  blinkingDetected: boolean | null;
  blinkingStable: boolean | null;
  validationCode: number | null;
}

export interface SignalRecordingInfo {
  schemaVersion: number;
  id: string;
  label: string;
  source: RecordingSource;
  note: string;
  createdAt: string;
  durationMs: number;
  sampleCount: number;
  numericOnly: true;
  samples: RecordedSampleInfo[];
}

export interface RecordingMetaInfo {
  id: string;
  label: string;
  source: RecordingSource;
  note: string;
  createdAt: string;
  durationMs: number;
  sampleCount: number;
  bundled: boolean;
  numericOnly: true;
}

export interface RecordingRunStatus {
  recording: boolean;
  label: string | null;
  elapsedMs: number;
  sampleCount: number;
}

export type ReplaySpeedOption = 1 | 2 | 4 | 'instant';

export interface ReplayStatusInfo {
  active: boolean;
  finished: boolean;
  recordingId: string | null;
  label: string | null;
  source: string | null;
  note: string | null;
  speed: ReplaySpeedOption;
  positionMs: number;
  durationMs: number;
  progress: number;
  samplesPlayed: number;
  sampleCount: number;
}

export interface ReplayStartOptions {
  /** Defaults to 'sample-rehearsal' (the bundled sample). */
  recordingId?: string;
  /** 1 (default), 2, 4 or 'instant'. */
  speed?: ReplaySpeedOption | number | string;
  /** Optional stored session whose questions are rehearsed during replay. */
  sessionId?: string;
}

export interface ReplayStartResult {
  ok: boolean;
  replay: ReplayStatusInfo;
  state?: RehearsalState;
  error?: string;
}

export interface KeyVaultStatusInfo {
  available: boolean;
  saved: boolean;
  backend: 'safeStorage' | 'none';
}

export interface SaveKeyResult extends SayItResult {
  encrypted?: boolean;
  storage?: 'safeStorage' | 'env' | 'none';
  path?: string;
}

// ---------------------------------------------------------------------------
// Bridge
// ---------------------------------------------------------------------------

/** API exposed on window.sayIt by electron/preload.ts. */
export interface SayItBridge {
  // SmartSpectra session
  getConfigStatus(): Promise<SayItConfigStatus>;
  getEnvStatus(): Promise<SayItEnvStatus>;
  /** Store an API key in main-process memory for this run only. */
  setApiKey(key: string): Promise<SayItConfigStatus>;
  /** Explicit user action only: persist the in-memory/env key to the local .env file (gitignored). */
  saveApiKeyToEnv(): Promise<SayItResult & { path?: string }>;
  startSession(): Promise<SayItResult>;
  stopSession(): Promise<SayItResult>;
  sendFrame(frame: SayItFrame): Promise<SayItFrameResult>;
  getStatus(): Promise<SayItStatus>;
  onMetrics(cb: (metrics: SayItMetrics) => void): () => void;
  onStatus(cb: (status: SayItStatus) => void): () => void;
  onError(cb: (error: SayItError) => void): () => void;

  // Question bank
  getQuestionBank(): Promise<{ categories: QuestionCategoryInfo[]; questions: QuestionTemplate[] }>;

  // Consent + local sessions
  getConsent(): Promise<ConsentRecord>;
  setConsent(accepted: boolean): Promise<ConsentRecord>;
  listSessions(): Promise<RehearsalSession[]>;
  getSession(id: string): Promise<RehearsalSession | null>;
  /** Create or update a session. Returns the stored session. */
  saveSession(input: SessionInput | RehearsalSession): Promise<RehearsalSession>;
  deleteSession(id: string): Promise<{ ok: boolean }>;
  wipeAllData(): Promise<{ ok: boolean }>;

  // Rehearsal engine
  /** Begin a rehearsal for a stored session (starts in warming_up). */
  startRehearsal(sessionId: string): Promise<RehearsalState>;
  getRehearsalState(): Promise<RehearsalState>;
  /** From voiced_confirmed (or to skip the current question) move on; completes after the last question. */
  nextQuestion(options?: { skip?: boolean }): Promise<RehearsalState>;
  /** Re-rehearse the current question (returns to silent_settle). */
  retryQuestion(): Promise<RehearsalState>;
  /** Jump to a specific question index (returns to silent_settle). */
  selectQuestion(index: number): Promise<RehearsalState>;
  finishRehearsal(): Promise<RehearsalState>;
  resetRehearsal(): Promise<RehearsalState>;
  startSignalCheck(): Promise<RehearsalState>;
  stopSignalCheck(): Promise<RehearsalState>;
  /** Clear the last signal check so Signal Check opens fresh at 0 / 60s (called on page load). */
  resetSignalCheck(): Promise<RehearsalState>;
  onRehearsalState(cb: (state: RehearsalState) => void): () => void;

  // Visit Card
  getVisitCardText(sessionId: string): Promise<string>;
  getVisitCardHtml(sessionId: string): Promise<string>;
  /** Copy the plain-text Visit Card to the system clipboard. */
  copyVisitCard(sessionId: string): Promise<{ ok: boolean }>;
  /** Opens a save dialog unless outputPath is given. */
  exportVisitCardPdf(sessionId: string, outputPath?: string): Promise<VisitCardExportResult>;

  // Validation hints + pre-flight
  getValidationHints(): Promise<ValidationHintInfo[]>;
  getPreflight(): Promise<PreflightInfo>;

  // Numeric-only signal recorder
  listRecordings(): Promise<RecordingMetaInfo[]>;
  getRecording(id: string): Promise<SignalRecordingInfo | null>;
  startRecording(label?: string): Promise<{ ok: boolean; recording: boolean; label: string; startedAtMs: number; error?: string }>;
  stopRecording(): Promise<{ ok: boolean; recording: RecordingMetaInfo | null; error?: string }>;
  getRecordingStatus(): Promise<RecordingRunStatus>;
  deleteRecording(id: string): Promise<{ ok: boolean; error?: string }>;

  // Judge Replay Mode (no webcam, no API key)
  startReplay(options?: ReplayStartOptions): Promise<ReplayStartResult>;
  stopReplay(): Promise<{ ok: boolean; replay: ReplayStatusInfo; state: RehearsalState }>;
  getReplayStatus(): Promise<ReplayStatusInfo>;

  // Encrypted API key (Electron safeStorage)
  saveApiKeySecurely(key?: string): Promise<SaveKeyResult>;
  removeSavedApiKey(): Promise<{ ok: boolean; removed: boolean; hasApiKey: boolean }>;
  getKeyVaultStatus(): Promise<KeyVaultStatusInfo>;
}

export const SAYIT_CHANNELS = {
  getConfigStatus: 'sayit:get-config-status',
  getEnvStatus: 'sayit:get-env-status',
  setApiKey: 'sayit:set-api-key',
  saveApiKeyToEnv: 'sayit:save-api-key-to-env',
  startSession: 'sayit:start-session',
  stopSession: 'sayit:stop-session',
  sendFrame: 'sayit:send-frame',
  getStatus: 'sayit:get-status',
  metrics: 'sayit:metrics',
  status: 'sayit:status',
  error: 'sayit:error',
  getQuestionBank: 'sayit:get-question-bank',
  getConsent: 'sayit:get-consent',
  setConsent: 'sayit:set-consent',
  listSessions: 'sayit:list-sessions',
  getSession: 'sayit:get-session',
  saveSession: 'sayit:save-session',
  deleteSession: 'sayit:delete-session',
  wipeAllData: 'sayit:wipe-all-data',
  startRehearsal: 'sayit:start-rehearsal',
  getRehearsalState: 'sayit:get-rehearsal-state',
  nextQuestion: 'sayit:next-question',
  retryQuestion: 'sayit:retry-question',
  selectQuestion: 'sayit:select-question',
  finishRehearsal: 'sayit:finish-rehearsal',
  resetRehearsal: 'sayit:reset-rehearsal',
  startSignalCheck: 'sayit:start-signal-check',
  stopSignalCheck: 'sayit:stop-signal-check',
  resetSignalCheck: 'sayit:reset-signal-check',
  rehearsalState: 'sayit:rehearsal-state',
  getVisitCardText: 'sayit:get-visit-card-text',
  getVisitCardHtml: 'sayit:get-visit-card-html',
  copyVisitCard: 'sayit:copy-visit-card',
  exportVisitCardPdf: 'sayit:export-visit-card-pdf',
  getValidationHints: 'sayit:get-validation-hints',
  getPreflight: 'sayit:get-preflight',
  listRecordings: 'sayit:list-recordings',
  getRecording: 'sayit:get-recording',
  startRecording: 'sayit:start-recording',
  stopRecording: 'sayit:stop-recording',
  getRecordingStatus: 'sayit:get-recording-status',
  deleteRecording: 'sayit:delete-recording',
  startReplay: 'sayit:start-replay',
  stopReplay: 'sayit:stop-replay',
  getReplayStatus: 'sayit:get-replay-status',
  saveApiKeySecurely: 'sayit:save-api-key-securely',
  removeSavedApiKey: 'sayit:remove-saved-api-key',
  getKeyVaultStatus: 'sayit:get-key-vault-status',
} as const;
