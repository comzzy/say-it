/**
 * Say It — shared SmartSpectra SDK runner.
 *
 * One implementation of the @smartspectra/node-sdk custom-input lifecycle,
 * used by BOTH the Electron main process (electron/main.ts) and the phone
 * web-bridge server (electron/webBridge.ts), so desktop and phone run the
 * exact same verified SDK setup:
 *   - requestedMetrics: CHEST_BREATHING(0), ABDOMEN_BREATHING(1),
 *     BREATHING_RATE(2), PULSE_RATE(15), TALKING(13), BLINKING(12)
 *   - enableTelemetry: false
 *   - useCustomInput(), monotonic microsecond timestamps
 *   - serialised start/stop and safe destroy
 *
 * Also owns API-key handling (memory-only session key unless the user
 * explicitly saves to .env). The key is never returned by any status call.
 *
 * Verified against @smartspectra/node-sdk@3.5.0 (js/index.d.ts).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  ApiKeySource,
  ProcessingStatusName,
  SayItConfigStatus,
  SayItEnvStatus,
  SayItError,
  SayItFrame,
  SayItFrameResult,
  SayItMetrics,
  SayItResult,
  SayItStatus,
  TraceSample,
} from '../src/types/sayIt';
import { describeSdkError } from './validationHints';

// ---------------------------------------------------------------------------
// SDK loading (lazy + guarded so the app/server still opens if the native runtime fails)
// ---------------------------------------------------------------------------

type SdkModule = typeof import('@smartspectra/node-sdk');
let sdkModule: SdkModule | null = null;
let sdkLoadError: string | null = null;

export function loadSdk(): SdkModule | null {
  if (sdkModule) return sdkModule;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    sdkModule = require('@smartspectra/node-sdk') as SdkModule;
    sdkLoadError = null;
  } catch (err) {
    sdkLoadError = err instanceof Error ? err.message : String(err);
    sdkModule = null;
  }
  return sdkModule;
}

export function getSdkLoadError(): string | null {
  return sdkLoadError;
}

// ---------------------------------------------------------------------------
// Metric selection — only verified, available MetricType codes.
// Never request BREATHING_AMPLITUDE(3), APNEA(4), RESPIRATORY_LINE_LENGTH(5),
// BASELINE(6), INHALE_EXHALE_RATIO(7): they make start() throw kConfigurationFailed.
// ---------------------------------------------------------------------------

export const REQUESTED_METRIC_NAMES = [
  'CHEST_BREATHING',
  'ABDOMEN_BREATHING',
  'BREATHING_RATE',
  'PULSE_RATE',
  'TALKING',
  'BLINKING',
] as const;

export function requestedMetrics(): number[] {
  const sdk = loadSdk();
  if (!sdk) return [0, 1, 2, 15, 13, 12];
  return REQUESTED_METRIC_NAMES.map((n) => sdk.MetricType[n] as number);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function statusName(code: number): ProcessingStatusName {
  switch (code) {
    case 0: return 'uninitialized';
    case 1: return 'idle';
    case 2: return 'starting';
    case 3: return 'running';
    case 4: return 'stopping';
    case 5: return 'error';
    default: return 'unknown';
  }
}

export function enumName(table: Record<string, number> | undefined, code: number | null): string | null {
  if (!table || code === null) return null;
  for (const [k, v] of Object.entries(table)) if (v === code) return k;
  return null;
}

export function toSayItError(err: unknown, source: SayItError['source']): SayItError {
  const e = err as { code?: number | string; message?: string; retryable?: boolean } | null;
  const code = e && (typeof e.code === 'number' || typeof e.code === 'string') ? e.code : null;
  const sdkMod = loadSdk();
  return {
    code,
    codeName: typeof code === 'number'
      ? enumName(sdkMod?.SmartSpectraErrorCode as unknown as Record<string, number>, code)
      : null,
    message:
      source === 'sdk' || source === 'start'
        ? describeSdkError(typeof code === 'number' ? code : null, e?.message ?? String(err))
        : (e?.message ?? String(err)),
    retryable: !!e?.retryable,
    source,
  };
}


function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'object' && typeof (v as { toNumber?: () => number }).toNumber === 'function') {
    return (v as { toNumber: () => number }).toNumber();
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function bool(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null;
}

function last<T>(arr: T[] | null | undefined): T | null {
  return Array.isArray(arr) && arr.length > 0 ? arr[arr.length - 1] : null;
}

interface RawMeasurement { value?: number | null; stable?: boolean | null; confidence?: number | null; timestamp?: unknown }
interface RawDetection { detected?: boolean | null; stable?: boolean | null; timestamp?: unknown }
interface RawMetrics {
  breathing?: { rate?: RawMeasurement[] | null; upperTrace?: RawMeasurement[] | null; lowerTrace?: RawMeasurement[] | null } | null;
  face?: { talking?: RawDetection[] | null; blinking?: RawDetection[] | null } | null;
  cardio?: { pulseRate?: RawMeasurement[] | null } | null;
}

function trace(arr: RawMeasurement[] | null | undefined): TraceSample[] {
  if (!Array.isArray(arr)) return [];
  return arr.map((s) => ({ value: num(s.value), stable: bool(s.stable), timestampUs: num(s.timestamp) }));
}

export function normaliseMetrics(raw: RawMetrics, eventTimestampUs: number): SayItMetrics {
  const rate = last(raw.breathing?.rate);
  const talking = last(raw.face?.talking);
  const blinking = last(raw.face?.blinking);
  const pulse = last(raw.cardio?.pulseRate);
  return {
    eventTimestampUs,
    receivedAtMs: Date.now(),
    breathingRate: rate
      ? { value: num(rate.value), stable: bool(rate.stable), confidence: num(rate.confidence), timestampUs: num(rate.timestamp) }
      : null,
    chestTrace: trace(raw.breathing?.upperTrace),
    abdomenTrace: trace(raw.breathing?.lowerTrace),
    talking: talking ? { detected: bool(talking.detected), stable: bool(talking.stable), timestampUs: num(talking.timestamp) } : null,
    blinking: blinking ? { detected: bool(blinking.detected), stable: bool(blinking.stable), timestampUs: num(blinking.timestamp) } : null,
    pulseRate: pulse
      ? { value: num(pulse.value), stable: bool(pulse.stable), confidence: num(pulse.confidence), timestampUs: num(pulse.timestamp) }
      : null,
  };
}

export function envApiKey(): string | null {
  const k = (process.env.PRESAGE_API_KEY ?? '').trim();
  if (!k || k === 'your_api_key_here') return null;
  return k;
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

export interface SdkRunnerEvents {
  onMetrics?: (metrics: SayItMetrics) => void;
  onStatus?: (status: SayItStatus) => void;
  onError?: (error: SayItError) => void;
  /** Called when the SDK accepted a frame (used for signal-check FPS). */
  onFrameAccepted?: (nowMs: number) => void;
}

export interface SdkRunnerOptions extends SdkRunnerEvents {
  /** Where saveApiKeyToEnv() writes. */
  envPath: string;
  /** Reported in config status ('' outside Electron). */
  electronVersion?: string;
}

type SdkInstance = InstanceType<SdkModule['SmartSpectraSDK']>;


// ---------------------------------------------------------------------------
// Native log capture.
//
// When Presage authorization fails or times out, the native SDK writes lines
// such as "Connection timed out after 3002 milliseconds" and
// "Metrics authorization failed" straight to file descriptor 2. Those writes
// bypass process.stderr.write, and the SDK does not always deliver an 'error'
// event, so the UI would otherwise sit on "Waiting for the camera signal".
//
// We duplicate the real stderr, point fd 2 at a pipe, and run a small reader
// thread that copies every byte back to the real stderr unchanged while
// scanning for those phrases. Only a match signal is reported back to JS;
// log text is never forwarded to the UI and nothing is written to disk.
// ---------------------------------------------------------------------------

type SdkLogListener = (kind: string) => void;
const sdkLogListeners = new Set<SdkLogListener>();
let sdkLogCaptureStarted = false;

const STDERR_READER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const readFd = workerData.readFd;
const outFd = workerData.outFd;
const buf = Buffer.alloc(16384);
let tail = '';
const matches = (text) => {
  const lower = text.toLowerCase();
  return (
    lower.includes('metrics authorization failed') ||
    lower.includes('operation_timedout') ||
    lower.includes('connection timed out after') ||
    lower.includes('authentication failed')
  );
};
for (;;) {
  let n = 0;
  try {
    n = fs.readSync(readFd, buf, 0, buf.length, null);
  } catch (err) {
    if (err && (err.code === 'EAGAIN' || err.code === 'EINTR')) continue;
    break;
  }
  if (n <= 0) break;
  let off = 0;
  while (off < n) {
    try {
      off += fs.writeSync(outFd, buf, off, n - off);
    } catch {
      off = n;
    }
  }
  const text = tail + buf.toString('utf8', 0, n);
  if (matches(text)) parentPort.postMessage(text.toLowerCase().includes('timed out') || text.toLowerCase().includes('timedout') ? 'timeout' : 'auth-failure');
  tail = text.slice(-256);
}
`;

function startSdkLogCapture(): void {
  if (sdkLogCaptureStarted) return;
  sdkLogCaptureStarted = true;
  if (process.platform !== 'darwin' && process.platform !== 'linux') return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi') as typeof import('koffi');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Worker } = require('node:worker_threads') as typeof import('node:worker_threads');
    const libc = koffi.load(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
    const dup = libc.func('int dup(int fd)');
    const dup2 = libc.func('int dup2(int fd, int fd2)');
    const closeFd = libc.func('int close(int fd)');
    const pipeFn = libc.func('int pipe(int *fds)');

    const savedStderr: number = dup(2);
    if (savedStderr < 0) return;
    // koffi only writes back through allocated buffers, not plain JS arrays.
    const fdsBuf = koffi.alloc('int', 2);
    if (pipeFn(fdsBuf) !== 0) {
      closeFd(savedStderr);
      return;
    }
    const fds = Array.from(koffi.decode(fdsBuf, 'int', 2) as ArrayLike<number>);
    const [readFd, writeFd] = fds;
    if (dup2(writeFd, 2) < 0) {
      closeFd(readFd);
      closeFd(writeFd);
      closeFd(savedStderr);
      return;
    }
    closeFd(writeFd);

    const worker = new Worker(STDERR_READER_SOURCE, {
      eval: true,
      workerData: { readFd, outFd: savedStderr },
    });
    worker.on('message', (kind: string) => {
      for (const listener of sdkLogListeners) {
        try {
          listener(kind);
        } catch {
          /* listener errors must not break logging */
        }
      }
    });
    worker.on('error', () => {});
    worker.unref();
  } catch {
    /* If capture is unavailable, SDK 'error' events still reach the UI. */
  }
}

export class SdkRunner {
  private readonly opts: SdkRunnerOptions;
  private sdk: SdkInstance | null = null;
  private sessionActive = false;
  private lastTimestampUs = 0n;
  private framesAccepted = 0;
  private framesRejected = 0;
  private processingStatus = 0;
  private validationCode: number | null = null;
  private validationHint: string | null = null;
  private opChain: Promise<unknown> = Promise.resolve();
  private sessionApiKey: string | null = null;
  private storedApiKey: string | null = null;
  private logListener: SdkLogListener | null = null;
  private lastLogErrorAtMs = 0;

  constructor(opts: SdkRunnerOptions) {
    this.opts = opts;
  }

  get envPath(): string { return this.opts.envPath; }
  get isSessionActive(): boolean { return this.sessionActive && !!this.sdk; }

  /** Serialise start/stop so native sessions never overlap (SDK state is process-global). */
  private serialise<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(fn, fn);
    this.opChain = next.catch(() => undefined);
    return next;
  }

  // --- API key (never returned) ---------------------------------------------

  activeApiKey(): { key: string | null; source: ApiKeySource } {
    if (this.sessionApiKey) return { key: this.sessionApiKey, source: 'session' };
    const e = envApiKey();
    if (e) return { key: e, source: 'env' };
    if (this.storedApiKey) return { key: this.storedApiKey, source: 'encrypted' };
    return { key: null, source: 'none' };
  }

  /** Store a key in memory for this run only. Empty string clears the session key. */
  setApiKey(key: unknown): SayItConfigStatus {
    const k = typeof key === 'string' ? key.trim() : '';
    this.sessionApiKey = k.length > 0 ? k : null;
    return this.getConfigStatus();
  }

  /** Key loaded from the encrypted safeStorage vault (lowest priority after session + env). */
  setStoredApiKey(key: string | null): void {
    const k = typeof key === 'string' ? key.trim() : '';
    this.storedApiKey = k.length > 0 ? k : null;
  }

  hasStoredApiKey(): boolean { return this.storedApiKey !== null; }

  /** Clear the in-memory session key and the loaded encrypted key. */
  clearSessionAndStoredKeys(): void {
    this.sessionApiKey = null;
    this.storedApiKey = null;
  }

  getValidationCode(): number | null { return this.validationCode; }

  /** Explicit user action only: persist the active key to the local .env file (gitignored). */
  saveApiKeyToEnv(): SayItResult & { path?: string } {
    const { key } = this.activeApiKey();
    if (!key) return { ok: false, error: { code: null, codeName: null, retryable: false, source: 'config', message: 'No API key to save.' } };
    try {
      let existing = '';
      if (fs.existsSync(this.opts.envPath)) existing = fs.readFileSync(this.opts.envPath, 'utf8');
      const line = `PRESAGE_API_KEY=${key}`;
      const next = /^PRESAGE_API_KEY=.*$/m.test(existing)
        ? existing.replace(/^PRESAGE_API_KEY=.*$/m, line)
        : (existing && !existing.endsWith('\n') ? existing + '\n' : existing) + line + '\n';
      fs.mkdirSync(path.dirname(this.opts.envPath), { recursive: true });
      fs.writeFileSync(this.opts.envPath, next, { mode: 0o600 });
      return { ok: true, path: this.opts.envPath };
    } catch (err) {
      return { ok: false, error: toSayItError(err, 'config') };
    }
  }

  // --- status ----------------------------------------------------------------

  getStatus(): SayItStatus {
    const sdkMod = loadSdk();
    return {
      processingStatus: this.processingStatus,
      processingStatusName: statusName(this.processingStatus),
      sessionActive: this.sessionActive,
      validationCode: this.validationCode,
      validationName: enumName(sdkMod?.ValidationCode as unknown as Record<string, number>, this.validationCode),
      validationHint: this.validationHint,
      framesAccepted: this.framesAccepted,
      framesRejected: this.framesRejected,
    };
  }

  getConfigStatus(): SayItConfigStatus {
    const sdkMod = loadSdk();
    const { source } = this.activeApiKey();
    return {
      apiKeySet: source !== 'none',
      apiKeySource: source,
      platform: process.platform,
      arch: process.arch,
      sdkVersion: sdkMod ? String(sdkMod.SmartSpectraSDK.version) : null,
      electronVersion: this.opts.electronVersion ?? process.versions.electron ?? '',
      telemetryEnabled: false,
      requestedMetrics: requestedMetrics(),
      requestedMetricNames: [...REQUESTED_METRIC_NAMES],
      sdkLoaded: !!sdkMod,
      sdkLoadError,
    };
  }

  getEnvStatus(): SayItEnvStatus {
    return {
      hasApiKey: this.activeApiKey().key !== null,
      sdkReady: loadSdk() !== null,
      platform: process.platform,
    };
  }

  private emitStatus(): void {
    this.opts.onStatus?.(this.getStatus());
  }

  private emitError(error: SayItError): void {
    this.opts.onError?.(error);
  }

  private watchSdkLogs(): void {
    startSdkLogCapture();
    if (this.logListener) return;
    this.logListener = (kind: string) => {
      if (!this.sessionActive) return;
      const now = Date.now();
      if (now - this.lastLogErrorAtMs < 5000) return; // collapse repeated log lines
      this.lastLogErrorAtMs = now;
      this.emitError({
        code: null,
        codeName: null,
        retryable: true,
        source: 'sdk',
        message:
          kind === 'timeout'
            ? describeSdkError(null, 'Connection timed out')
            : 'Presage could not authorize this session — check your internet connection and API key, then click Start again.',
      });
    };
    sdkLogListeners.add(this.logListener);
  }

  private unwatchSdkLogs(): void {
    if (!this.logListener) return;
    sdkLogListeners.delete(this.logListener);
    this.logListener = null;
  }

  // --- session control -------------------------------------------------------

  private async destroySdk(): Promise<void> {
    const current = this.sdk;
    this.sdk = null;
    this.sessionActive = false;
    this.unwatchSdkLogs();
    if (!current) return;
    try {
      await current.stopAsync();
    } catch {
      /* already stopped or errored */
    }
    try {
      await current.destroy();
    } catch {
      /* ignore */
    }
  }

  startSession(): Promise<SayItResult> {
    return this.serialise(async () => {
      const sdkMod = loadSdk();
      if (!sdkMod) {
        const error = toSayItError(new Error(`SmartSpectra SDK failed to load: ${sdkLoadError}`), 'start');
        this.emitError(error);
        return { ok: false, error };
      }
      const { key } = this.activeApiKey();
      if (!key) {
        const error: SayItError = {
          code: null, codeName: null, retryable: false, source: 'config',
          message: 'No Presage API key set. Add PRESAGE_API_KEY to .env or enter it in the app.',
        };
        this.emitError(error);
        return { ok: false, error };
      }
      if (this.sessionActive && this.sdk) return { ok: true };

      await this.destroySdk();
      this.framesAccepted = 0;
      this.framesRejected = 0;
      this.lastTimestampUs = 0n;
      this.validationCode = null;
      this.validationHint = null;

      try {
        const instance = new sdkMod.SmartSpectraSDK({
          apiKey: key,
          requestedMetrics: requestedMetrics(),
          enableTelemetry: false,
        });
        instance.on('processingStatus', (status) => {
          this.processingStatus = status;
          this.emitStatus();
        });
        instance.on('validationStatus', (code, _ts, hint) => {
          this.validationCode = code;
          this.validationHint = hint || null;
          this.emitStatus();
        });
        instance.on('metrics', (buf, ts) => {
          try {
            const decoded = sdkMod.decodeMetrics(buf) as RawMetrics;
            const metrics = normaliseMetrics(decoded ?? {}, num(ts) ?? 0);
            this.opts.onMetrics?.(metrics);
          } catch (err) {
            this.emitError(toSayItError(err, 'sdk'));
          }
        });
        instance.on('error', (code, message, retryable) => {
          this.emitError(toSayItError({ code, message, retryable }, 'sdk'));
        });
        instance.useCustomInput();
        this.sdk = instance;
        this.sessionActive = true;
        this.lastLogErrorAtMs = 0;
        this.watchSdkLogs();
        instance.start();
        this.emitStatus();
        return { ok: true };
      } catch (err) {
        const error = toSayItError(err, 'start');
        this.emitError(error);
        await this.destroySdk();
        this.emitStatus();
        return { ok: false, error };
      }
    });
  }

  stopSession(): Promise<SayItResult> {
    return this.serialise(async () => {
      try {
        await this.destroySdk();
        this.processingStatus = 1;
        this.emitStatus();
        return { ok: true };
      } catch (err) {
        const error = toSayItError(err, 'stop');
        this.emitError(error);
        return { ok: false, error };
      }
    });
  }

  private nextTimestampUs(): bigint {
    // Monotonic microseconds (SDK troubleshooting: use process.hrtime.bigint() / 1000n).
    let ts = process.hrtime.bigint() / 1000n;
    if (ts <= this.lastTimestampUs) ts = this.lastTimestampUs + 1n;
    this.lastTimestampUs = ts;
    return ts;
  }

  /** Pass one camera frame straight to the SDK. Frames are never stored or written to disk. */
  sendFrame(frame: SayItFrame): SayItFrameResult {
    const sdkMod = loadSdk();
    if (!this.sdk || !this.sessionActive || !sdkMod) {
      this.framesRejected += 1;
      return { ok: false, accepted: false, timestampUs: null, error: { code: null, codeName: null, retryable: false, source: 'frame', message: 'No active SmartSpectra session.' } };
    }
    try {
      const width = Math.floor(frame.width);
      const height = Math.floor(frame.height);
      if (!(width > 0 && height > 0 && width <= 8192 && height <= 8192)) throw new Error('Invalid frame dimensions.');
      const pixelFormat = (frame.pixelFormat ?? sdkMod.PixelFormat.kRGBA) as number;
      const bytesPerPixel = pixelFormat === sdkMod.PixelFormat.kRGB || pixelFormat === sdkMod.PixelFormat.kBGR ? 3 : 4;
      const stride = frame.stride ?? width * bytesPerPixel;
      let data: Uint8Array;
      if (frame.data instanceof Uint8Array) data = frame.data;
      else if (frame.data instanceof ArrayBuffer) data = new Uint8Array(frame.data);
      else if (ArrayBuffer.isView(frame.data)) {
        const v = frame.data as ArrayBufferView;
        data = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      } else throw new Error('Frame data must be a typed array or ArrayBuffer.');
      if (data.byteLength < stride * height) throw new Error('Frame buffer smaller than stride * height.');

      const ts = this.nextTimestampUs();
      // Frame pixels go straight to the SDK; they are never stored or written to disk.
      const accepted = this.sdk.sendFrame(data, width, height, stride, pixelFormat as never, Number(ts));
      if (accepted) {
        this.framesAccepted += 1;
        this.opts.onFrameAccepted?.(Date.now());
      } else this.framesRejected += 1;
      return { ok: true, accepted, timestampUs: Number(ts) };
    } catch (err) {
      this.framesRejected += 1;
      const error = toSayItError(err, 'frame');
      return { ok: false, accepted: false, timestampUs: null, error };
    }
  }
}
