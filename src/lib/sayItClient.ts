/**
 * Say It — unified frontend client.
 *
 *   const sayIt = getSayItClient();
 *
 * In Electron this is window.sayIt (the preload IPC bridge). In a phone or
 * desktop browser it is a SayItApi implementation backed by the web-bridge
 * server: REST (/api/...) for calls and an auto-reconnecting WebSocket (/ws)
 * for live metrics, status, errors and rehearsal state. Camera frames are
 * sent as compact binary messages (12-byte header + raw RGBA), never base64.
 */
import type {
  RehearsalState,
  SayItBridge,
  SayItConfigStatus,
  SayItEnvStatus,
  SayItError,
  SayItFrame,
  SayItFrameResult,
  SayItMetrics,
  SayItResult,
  SayItStatus,
} from '../types/sayIt';

/** Same surface as the Electron bridge. */
export type SayItApi = SayItBridge;

export const FRAME_HEADER_BYTES = 12;

export function isElectronRuntime(): boolean {
  return typeof window !== 'undefined' && typeof window.sayIt !== 'undefined';
}

type Listener<T> = (payload: T) => void;

function frameBytes(frame: SayItFrame): Uint8Array {
  const d = frame.data;
  if (d instanceof Uint8Array) return d;
  if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  return new Uint8Array(d);
}

/** Encode a frame as [uint32LE width][uint32LE height][uint32LE timestampMs][RGBA...]. */
export function encodeBinaryFrame(frame: SayItFrame, timestampMs = Date.now()): ArrayBuffer {
  const width = Math.floor(frame.width);
  const height = Math.floor(frame.height);
  const src = frameBytes(frame);
  const stride = frame.stride ?? width * 4;
  let pixels: Uint8Array;
  if (stride === width * 4) {
    pixels = src.subarray(0, width * height * 4);
  } else {
    // Repack padded rows into tightly packed RGBA.
    pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      pixels.set(src.subarray(y * stride, y * stride + width * 4), y * width * 4);
    }
  }
  const out = new ArrayBuffer(FRAME_HEADER_BYTES + pixels.byteLength);
  const view = new DataView(out);
  view.setUint32(0, width, true);
  view.setUint32(4, height, true);
  view.setUint32(8, timestampMs >>> 0, true);
  new Uint8Array(out, FRAME_HEADER_BYTES).set(pixels);
  return out;
}

async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = data && typeof data === 'object' && 'error' in data ? String((data as { error: unknown }).error) : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

async function apiText(url: string): Promise<string> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

const sessionPath = (id: string) => `/api/sessions/${encodeURIComponent(String(id))}`;

class WebSayItClient implements SayItApi {
  private ws: WebSocket | null = null;
  private reconnectDelay = 500;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private readonly metricsListeners = new Set<Listener<SayItMetrics>>();
  private readonly statusListeners = new Set<Listener<SayItStatus>>();
  private readonly errorListeners = new Set<Listener<SayItError>>();
  private readonly stateListeners = new Set<Listener<RehearsalState>>();
  private readonly frameWaiters: Array<(r: SayItFrameResult) => void> = [];

  constructor() {
    this.connect();
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.connect());
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') this.connect();
      });
    }
  }

  private connect(): void {
    if (this.closed || typeof WebSocket === 'undefined') return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${proto}//${location.host}/ws`);
    } catch {
      this.scheduleReconnect();
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => { this.reconnectDelay = 500; };
    ws.onmessage = (ev) => this.onMessage(ev.data);
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      this.flushFrameWaiters();
      this.scheduleReconnect();
    };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 8000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private flushFrameWaiters(): void {
    while (this.frameWaiters.length) {
      this.frameWaiters.shift()!({
        ok: false, accepted: false, timestampUs: null,
        error: { code: null, codeName: null, retryable: true, source: 'frame', message: 'Connection to Say It server closed.' },
      });
    }
  }

  private onMessage(data: unknown): void {
    if (typeof data !== 'string') return;
    let msg: { type?: string; payload?: unknown };
    try { msg = JSON.parse(data); } catch { return; }
    switch (msg.type) {
      case 'metrics':
        for (const cb of this.metricsListeners) cb(msg.payload as SayItMetrics);
        break;
      case 'status':
        for (const cb of this.statusListeners) cb(msg.payload as SayItStatus);
        break;
      case 'error':
        for (const cb of this.errorListeners) cb(msg.payload as SayItError);
        break;
      case 'rehearsalState':
        for (const cb of this.stateListeners) cb(msg.payload as RehearsalState);
        break;
      case 'frameResult': {
        const waiter = this.frameWaiters.shift();
        if (waiter) waiter(msg.payload as SayItFrameResult);
        break;
      }
      default:
        break;
    }
  }

  private subscribe<T>(set: Set<Listener<T>>, cb: Listener<T>): () => void {
    set.add(cb);
    this.connect();
    return () => { set.delete(cb); };
  }

  // SmartSpectra session
  getConfigStatus = () => api<SayItConfigStatus>('GET', '/api/config');
  getEnvStatus = () => api<SayItEnvStatus>('GET', '/api/env');
  setApiKey = (key: string) => api<SayItConfigStatus>('POST', '/api/config/api-key', { key });
  saveApiKeyToEnv = () => api<SayItResult & { path?: string }>('POST', '/api/config/save-api-key', {});
  startSession = () => api<SayItResult>('POST', '/api/sdk/start', {});
  stopSession = () => api<SayItResult>('POST', '/api/sdk/stop', {});
  getStatus = () => api<SayItStatus>('GET', '/api/sdk/status');

  sendFrame = (frame: SayItFrame): Promise<SayItFrameResult> => {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      this.connect();
      return Promise.resolve({
        ok: false, accepted: false, timestampUs: null,
        error: { code: null, codeName: null, retryable: true, source: 'frame', message: 'Not connected to the Say It server.' },
      });
    }
    // Drop frames if the socket is backed up (keeps latency low on phones).
    if (ws.bufferedAmount > 4 * 1024 * 1024) {
      return Promise.resolve({ ok: true, accepted: false, timestampUs: null });
    }
    return new Promise<SayItFrameResult>((resolve) => {
      const timer = setTimeout(() => {
        const i = this.frameWaiters.indexOf(wrapped);
        if (i >= 0) this.frameWaiters.splice(i, 1);
        resolve({ ok: false, accepted: false, timestampUs: null, error: { code: null, codeName: null, retryable: true, source: 'frame', message: 'Frame result timed out.' } });
      }, 5000);
      const wrapped = (r: SayItFrameResult) => { clearTimeout(timer); resolve(r); };
      this.frameWaiters.push(wrapped);
      try {
        ws.send(encodeBinaryFrame(frame));
      } catch (err) {
        wrapped({ ok: false, accepted: false, timestampUs: null, error: { code: null, codeName: null, retryable: true, source: 'frame', message: err instanceof Error ? err.message : String(err) } });
      }
    });
  };

  onMetrics = (cb: Listener<SayItMetrics>) => this.subscribe(this.metricsListeners, cb);
  onStatus = (cb: Listener<SayItStatus>) => this.subscribe(this.statusListeners, cb);
  onError = (cb: Listener<SayItError>) => this.subscribe(this.errorListeners, cb);

  // Question bank
  getQuestionBank = () => api<Awaited<ReturnType<SayItApi['getQuestionBank']>>>('GET', '/api/questions');

  // Consent + local sessions
  getConsent = () => api<Awaited<ReturnType<SayItApi['getConsent']>>>('GET', '/api/consent');
  setConsent = (accepted: boolean) => api<Awaited<ReturnType<SayItApi['setConsent']>>>('POST', '/api/consent', { accepted });
  listSessions = () => api<Awaited<ReturnType<SayItApi['listSessions']>>>('GET', '/api/sessions');
  getSession = async (id: string) => {
    try { return await api<Awaited<ReturnType<SayItApi['getSession']>>>('GET', sessionPath(id)); }
    catch { return null; }
  };
  saveSession = (input: Parameters<SayItApi['saveSession']>[0]) =>
    api<Awaited<ReturnType<SayItApi['saveSession']>>>('POST', '/api/sessions', input);
  deleteSession = (id: string) => api<{ ok: boolean }>('DELETE', sessionPath(id));
  wipeAllData = () => api<{ ok: boolean }>('POST', '/api/wipe', {});

  // Rehearsal engine
  startRehearsal = (sessionId: string) => api<RehearsalState>('POST', '/api/rehearsal/start', { sessionId });
  getRehearsalState = () => api<RehearsalState>('GET', '/api/rehearsal/state');
  nextQuestion = (options?: { skip?: boolean }) => api<RehearsalState>('POST', '/api/rehearsal/next', { skip: !!options?.skip });
  retryQuestion = () => api<RehearsalState>('POST', '/api/rehearsal/retry', {});
  selectQuestion = (index: number) => api<RehearsalState>('POST', '/api/rehearsal/select', { index });
  finishRehearsal = () => api<RehearsalState>('POST', '/api/rehearsal/finish', {});
  resetRehearsal = () => api<RehearsalState>('POST', '/api/rehearsal/reset', {});
  startSignalCheck = () => api<RehearsalState>('POST', '/api/signal-check/start', {});
  stopSignalCheck = () => api<RehearsalState>('POST', '/api/signal-check/stop', {});
  resetSignalCheck = () => api<RehearsalState>('POST', '/api/signal-check/reset', {});
  onRehearsalState = (cb: Listener<RehearsalState>) => this.subscribe(this.stateListeners, cb);

  // Visit Card
  getVisitCardText = (id: string) => apiText(`${sessionPath(id)}/visit-card.txt`);
  getVisitCardHtml = (id: string) => apiText(`${sessionPath(id)}/visit-card.html`);

  copyVisitCard = async (id: string): Promise<{ ok: boolean }> => {
    let text: string;
    try { text = await this.getVisitCardText(id); } catch { return { ok: false }; }
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return { ok: true };
      }
    } catch { /* fall through to legacy copy */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return { ok };
    } catch {
      return { ok: false };
    }
  };

  /**
   * Mobile browsers have no Electron printToPDF. Open the print-ready Visit
   * Card page; the user saves it as PDF via Share / Print -> Save as PDF.
   */
  exportVisitCardPdf = async (id: string): Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }> => {
    const url = `${sessionPath(id)}/visit-card.html`;
    try {
      const res = await fetch(url, { cache: 'no-store' }).catch(() => null);
      if (res && !res.ok) return { ok: false, error: 'Session not found.' };
      const opened = window.open(url, '_blank');
      if (!opened) window.location.assign(url);
      return { ok: true, path: url };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  // Validation hints + pre-flight
  getValidationHints = () => api<Awaited<ReturnType<SayItApi['getValidationHints']>>>('GET', '/api/validation-hints');
  getPreflight = () => api<Awaited<ReturnType<SayItApi['getPreflight']>>>('GET', '/api/preflight');

  // Numeric-only signal recorder
  listRecordings = () => api<Awaited<ReturnType<SayItApi['listRecordings']>>>('GET', '/api/recordings');
  getRecording = async (id: string) => {
    try { return await api<Awaited<ReturnType<SayItApi['getRecording']>>>('GET', `/api/recordings/${encodeURIComponent(String(id))}`); }
    catch { return null; }
  };
  startRecording = (label?: string) =>
    api<Awaited<ReturnType<SayItApi['startRecording']>>>('POST', '/api/recordings/start', { label: typeof label === 'string' ? label : undefined });
  stopRecording = () => api<Awaited<ReturnType<SayItApi['stopRecording']>>>('POST', '/api/recordings/stop', {});
  getRecordingStatus = () => api<Awaited<ReturnType<SayItApi['getRecordingStatus']>>>('GET', '/api/recordings/status');
  deleteRecording = (id: string) =>
    api<{ ok: boolean; error?: string }>('DELETE', `/api/recordings/${encodeURIComponent(String(id))}`);

  // Judge Replay Mode (no webcam, no API key)
  startReplay = (options?: Parameters<SayItApi['startReplay']>[0]) =>
    api<Awaited<ReturnType<SayItApi['startReplay']>>>('POST', '/api/replay/start', options ?? {});
  stopReplay = () => api<Awaited<ReturnType<SayItApi['stopReplay']>>>('POST', '/api/replay/stop', {});
  getReplayStatus = () => api<Awaited<ReturnType<SayItApi['getReplayStatus']>>>('GET', '/api/replay/status');

  // Encrypted API key (Electron safeStorage; reports unavailable in web mode)
  saveApiKeySecurely = (key?: string) =>
    api<Awaited<ReturnType<SayItApi['saveApiKeySecurely']>>>('POST', '/api/config/save-api-key-securely', typeof key === 'string' ? { key } : {});
  removeSavedApiKey = () => api<Awaited<ReturnType<SayItApi['removeSavedApiKey']>>>('POST', '/api/config/remove-saved-api-key', {});
  getKeyVaultStatus = () => api<Awaited<ReturnType<SayItApi['getKeyVaultStatus']>>>('GET', '/api/config/key-vault');
}

// ---------------------------------------------------------------------------
// Runtime selection
//
//   1. Electron desktop        -> window.sayIt (preload IPC bridge)
//   2. Local web bridge        -> /api + /ws ("npm run start:web")
//   3. Static host (Vercel)    -> in-browser static demo (localStorage +
//                                 bundled question bank + bundled replay trace)
//
// The browser client is a thin proxy: it asks GET /api/health once, then
// forwards every call to the web-bridge client or the static demo client.
// The WebSocket is only opened after the bridge has confirmed itself, so a
// static host never produces failed /api or /ws requests.
// ---------------------------------------------------------------------------

export type SayItRuntimeMode = 'electron' | 'web-bridge' | 'static-demo';

let runtimeMode: SayItRuntimeMode | null = null;
const runtimeWaiters: Array<(mode: SayItRuntimeMode) => void> = [];

function setRuntimeMode(mode: SayItRuntimeMode): void {
  runtimeMode = mode;
  while (runtimeWaiters.length) runtimeWaiters.shift()!(mode);
}

/** Resolves once the runtime is known (immediately in Electron). */
export function detectSayItRuntime(): Promise<SayItRuntimeMode> {
  if (isElectronRuntime()) return Promise.resolve('electron');
  if (runtimeMode) return Promise.resolve(runtimeMode);
  return new Promise((resolve) => runtimeWaiters.push(resolve));
}

async function probeBridge(): Promise<SayItRuntimeMode> {
  if (typeof fetch !== 'function') return 'static-demo';
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 6000) : null;
  try {
    const res = await fetch('/api/health', {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    });
    if (!res.ok) return 'static-demo';
    const type = res.headers.get('content-type') ?? '';
    if (!type.includes('application/json')) return 'static-demo';
    const data = (await res.json()) as { ok?: unknown; bridge?: unknown } | null;
    return data && data.ok === true && data.bridge === true ? 'web-bridge' : 'static-demo';
  } catch {
    return 'static-demo';
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const EVENT_METHODS = new Set(['onMetrics', 'onStatus', 'onError', 'onRehearsalState']);

/**
 * Proxy that resolves the real browser client lazily. Method calls wait for
 * detection; event subscriptions attach as soon as the client exists.
 */
function createBrowserProxy(): SayItApi {
  let resolveTarget!: (client: SayItApi) => void;
  const target = new Promise<SayItApi>((resolve) => { resolveTarget = resolve; });

  void probeBridge().then(async (mode) => {
    let client: SayItApi;
    if (mode === 'web-bridge') {
      client = new WebSayItClient();
    } else {
      const { StaticDemoClient } = await import('./staticDemoClient');
      client = new StaticDemoClient();
    }
    resolveTarget(client);
    setRuntimeMode(mode);
  });

  return new Proxy({} as SayItApi, {
    get(_obj, prop) {
      if (typeof prop !== 'string') return undefined;
      if (EVENT_METHODS.has(prop)) {
        return (cb: unknown) => {
          let off: (() => void) | null = null;
          let cancelled = false;
          void target.then((client) => {
            if (cancelled) return;
            off = (client as unknown as Record<string, (cb: unknown) => () => void>)[prop](cb);
          });
          return () => {
            cancelled = true;
            off?.();
          };
        };
      }
      return (...args: unknown[]) =>
        target.then((client) =>
          (client as unknown as Record<string, (...a: unknown[]) => unknown>)[prop](...args),
        );
    },
  });
}

let cached: SayItApi | null = null;

/**
 * Returns window.sayIt inside Electron; in a browser, a proxy that uses the
 * local web bridge when /api/health answers, otherwise the static demo client.
 */
export function getSayItClient(): SayItApi {
  if (typeof window !== 'undefined' && window.sayIt) return window.sayIt;
  if (!cached) cached = createBrowserProxy();
  return cached;
}
