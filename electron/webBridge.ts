/**
 * Say It — phone web-bridge server.
 *
 * Serves the built Vite frontend (dist/) and exposes the exact same
 * SayItBackend used by the Electron main process over:
 *   - REST JSON  /api/...   (full SayItApi surface)
 *   - WebSocket  /ws        (server -> client: metrics, status, error,
 *                            rehearsalState, frameResult; client -> server:
 *                            binary RGBA camera frames, JSON ping)
 *
 * Binary frame format (little-endian, 12-byte header + raw RGBA pixels):
 *   uint32 width | uint32 height | uint32 timestampMs | RGBA bytes
 *
 * The API key never leaves this process: no response, WebSocket message or
 * log line contains it. Camera frames stay in memory and are never written
 * to disk. The SDK runs with enableTelemetry: false (see sdkRunner.ts).
 */
import * as http from 'node:http';
import * as https from 'node:https';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import { SayItBackend, HttpError, type BackendEvent } from './sayItBackend';
import { envApiKey } from './sdkRunner';

export const FRAME_HEADER_BYTES = 12;
const MAX_JSON_BODY = 1024 * 1024;
const MAX_WS_MESSAGE = 64 * 1024 * 1024;

export interface WebBridgeOptions {
  dataDir: string;
  /** Project root holding bundled data/recordings (defaults to the repo root). */
  projectRoot?: string;
  envPath: string;
  /** Directory with the built frontend (dist/). Optional. */
  staticDir?: string;
  port?: number;
  host?: string;
  https?: boolean;
  tlsCertPath?: string;
  tlsKeyPath?: string;
  log?: (line: string) => void;
}

export interface WebBridgeAddress {
  port: number;
  protocol: 'http' | 'https';
  urls: string[];
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

/** Parse a binary camera frame message. Throws on malformed input. */
export function parseBinaryFrame(buf: Buffer): { width: number; height: number; timestampMs: number; data: Uint8Array } {
  if (buf.byteLength < FRAME_HEADER_BYTES) throw new Error('Frame message too short.');
  const width = buf.readUInt32LE(0);
  const height = buf.readUInt32LE(4);
  const timestampMs = buf.readUInt32LE(8);
  if (!(width > 0 && height > 0 && width <= 8192 && height <= 8192)) throw new Error('Invalid frame dimensions.');
  const expected = width * height * 4;
  const payload = buf.byteLength - FRAME_HEADER_BYTES;
  if (payload < expected) throw new Error('Frame buffer smaller than width * height * 4.');
  const data = new Uint8Array(buf.buffer, buf.byteOffset + FRAME_HEADER_BYTES, payload);
  return { width, height, timestampMs, data };
}

function ensureSelfSignedCert(dir: string): { cert: Buffer; key: Buffer } {
  const certPath = path.join(dir, 'sayit-selfsigned-cert.pem');
  const keyPath = path.join(dir, 'sayit-selfsigned-key.pem');
  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    return { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) };
  }
  fs.mkdirSync(dir, { recursive: true });
  const sans = ['DNS:localhost', 'IP:127.0.0.1', ...lanAddresses().map((a) => `IP:${a}`)].join(',');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '365',
    '-subj', '/CN=Say It local', '-addext', `subjectAltName=${sans}`,
    '-keyout', keyPath, '-out', certPath,
  ], { stdio: 'ignore' });
  try { fs.chmodSync(keyPath, 0o600); } catch { /* ignore */ }
  return { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) };
}

export class WebBridgeServer {
  readonly backend: SayItBackend;
  private readonly opts: WebBridgeOptions;
  private server: http.Server | https.Server | null = null;
  private wss: WebSocketServer | null = null;
  private protocol: 'http' | 'https' = 'http';
  private readonly clients = new Set<WebSocket>();
  private heartbeat: NodeJS.Timeout | null = null;

  constructor(opts: WebBridgeOptions) {
    this.opts = opts;
    this.backend = new SayItBackend({
      dataDir: opts.dataDir,
      envPath: opts.envPath,
      projectRoot: opts.projectRoot,
      electronVersion: '',
      emit: (event, payload) => this.broadcast(event, payload),
    });
  }

  // -------------------------------------------------------------------------
  // Key scrubbing: defence in depth so a key can never appear in output.
  // -------------------------------------------------------------------------

  private secrets(): string[] {
    const out: string[] = [];
    const active = this.backend.runner.activeApiKey().key;
    const env = envApiKey();
    if (active) out.push(active);
    if (env && env !== active) out.push(env);
    return out.filter((s) => s.length >= 8);
  }

  private scrub(text: string): string {
    let out = text;
    for (const s of this.secrets()) out = out.split(s).join('[redacted]');
    return out;
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  async start(): Promise<WebBridgeAddress> {
    const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
      this.handleHttp(req, res).catch((err) => {
        const status = err instanceof HttpError ? err.status : 500;
        this.sendJson(res, status, { ok: false, error: err instanceof Error ? err.message : String(err) });
      });
    };

    const wantHttps = !!this.opts.https || (!!this.opts.tlsCertPath && !!this.opts.tlsKeyPath);
    if (wantHttps) {
      let creds: { cert: Buffer; key: Buffer };
      if (this.opts.tlsCertPath && this.opts.tlsKeyPath) {
        creds = { cert: fs.readFileSync(this.opts.tlsCertPath), key: fs.readFileSync(this.opts.tlsKeyPath) };
      } else {
        creds = ensureSelfSignedCert(this.opts.dataDir);
      }
      this.server = https.createServer(creds, handler);
      this.protocol = 'https';
    } else {
      this.server = http.createServer(handler);
      this.protocol = 'http';
    }

    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_MESSAGE });
    this.server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/ws' || !this.originAllowed(req)) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss!.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws));
    });

    const port = this.opts.port ?? 3443;
    const host = this.opts.host ?? '0.0.0.0';
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(port, host, () => {
        this.server!.off('error', reject);
        resolve();
      });
    });

    this.heartbeat = setInterval(() => {
      for (const ws of this.clients) {
        const w = ws as WebSocket & { isAlive?: boolean };
        if (w.isAlive === false) { ws.terminate(); continue; }
        w.isAlive = false;
        try { ws.ping(); } catch { /* ignore */ }
      }
    }, 30_000);

    const addr = this.server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    const urls = [`${this.protocol}://localhost:${actualPort}`, ...lanAddresses().map((a) => `${this.protocol}://${a}:${actualPort}`)];
    return { port: actualPort, protocol: this.protocol, urls };
  }

  async stop(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    for (const ws of this.clients) ws.terminate();
    this.clients.clear();
    this.wss?.close();
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    }
    this.server = null;
    this.backend.dispose();
  }

  // -------------------------------------------------------------------------
  // WebSocket
  // -------------------------------------------------------------------------

  private originAllowed(req: http.IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      const o = new URL(origin);
      // Same host (any port) — covers the served page and a Vite dev proxy.
      return o.hostname === (req.headers.host ?? '').split(':')[0] || o.hostname === 'localhost' || o.hostname === '127.0.0.1';
    } catch {
      return false;
    }
  }

  private sendWs(ws: WebSocket, type: string, payload?: unknown): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(this.scrub(JSON.stringify(payload === undefined ? { type } : { type, payload })));
    } catch {
      /* ignore */
    }
  }

  private broadcast(event: BackendEvent, payload: unknown): void {
    if (this.clients.size === 0) return;
    const msg = this.scrub(JSON.stringify({ type: event, payload }));
    for (const ws of this.clients) {
      if (ws.readyState === WebSocket.OPEN) {
        try { ws.send(msg); } catch { /* ignore */ }
      }
    }
  }

  private onConnection(ws: WebSocket): void {
    this.clients.add(ws);
    const w = ws as WebSocket & { isAlive?: boolean };
    w.isAlive = true;
    ws.on('pong', () => { w.isAlive = true; });
    this.sendWs(ws, 'status', this.backend.getStatus());
    this.sendWs(ws, 'rehearsalState', this.backend.getRehearsalState());

    ws.on('message', (data: RawData, isBinary: boolean) => {
      try {
        if (isBinary) {
          const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          this.onBinaryFrame(ws, buf);
          return;
        }
        const text = Array.isArray(data) ? Buffer.concat(data).toString('utf8') : data.toString();
        let msg: { type?: string } = {};
        try { msg = JSON.parse(text) as { type?: string }; } catch { msg = {}; }
        if (msg.type === 'ping') this.sendWs(ws, 'pong');
        else if (msg.type === 'getStatus') this.sendWs(ws, 'status', this.backend.getStatus());
        else if (msg.type === 'getRehearsalState') this.sendWs(ws, 'rehearsalState', this.backend.getRehearsalState());
      } catch (err) {
        this.sendWs(ws, 'frameResult', {
          ok: false, accepted: false, timestampUs: null,
          error: { code: null, codeName: null, retryable: false, source: 'frame', message: err instanceof Error ? err.message : String(err) },
        });
      }
    });
    ws.on('close', () => this.clients.delete(ws));
    ws.on('error', () => this.clients.delete(ws));
  }

  private onBinaryFrame(ws: WebSocket, buf: Buffer): void {
    let result;
    try {
      const f = parseBinaryFrame(buf);
      // Pixels go straight to the SDK in memory; never written to disk.
      result = this.backend.sendFrame({ data: f.data, width: f.width, height: f.height, pixelFormat: 2 });
    } catch (err) {
      result = {
        ok: false, accepted: false, timestampUs: null,
        error: { code: null, codeName: null, retryable: false, source: 'frame' as const, message: err instanceof Error ? err.message : String(err) },
      };
    }
    this.sendWs(ws, 'frameResult', result);
  }

  // -------------------------------------------------------------------------
  // HTTP
  // -------------------------------------------------------------------------

  private sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    if (res.headersSent) return;
    const text = this.scrub(JSON.stringify(body ?? null));
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(text);
  }

  private sendText(res: http.ServerResponse, status: number, type: string, body: string, extra: Record<string, string> = {}): void {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(this.scrub(body));
  }

  private readJson(req: http.IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_JSON_BODY) {
          reject(new HttpError(413, 'Request body too large.'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) return resolve({});
        try { resolve(JSON.parse(raw)); } catch { reject(new HttpError(400, 'Invalid JSON body.')); }
      });
      req.on('error', reject);
    });
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const p = decodeURIComponent(url.pathname);

    if (p === '/api' || p.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD' && !this.originAllowed(req)) {
        return this.sendJson(res, 403, { ok: false, error: 'Cross-origin request refused.' });
      }
      return this.handleApi(method, p, req, res);
    }
    if (method === 'GET' || method === 'HEAD') return this.serveStatic(p, res);
    this.sendText(res, 405, 'text/plain; charset=utf-8', 'Method not allowed');
  }

  private async handleApi(method: string, p: string, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const b = this.backend;
    const route = (m: string, pattern: RegExp) => (method === m ? pattern.exec(p) : null);
    let m: RegExpExecArray | null;

    try {
      if (route('GET', /^\/api\/health\/?$/) || route('HEAD', /^\/api\/health\/?$/)) {
        // Lets the browser client tell the local web bridge apart from a static host.
        return this.sendJson(res, 200, { ok: true, bridge: true, service: 'say-it' });
      }
      if (route('GET', /^\/api\/env\/?$/)) {
        return this.sendJson(res, 200, { ...b.getEnvStatus(), mode: 'web' });
      }
      if (route('GET', /^\/api\/config\/?$/)) return this.sendJson(res, 200, b.getConfigStatus());
      if (route('POST', /^\/api\/config\/api-key\/?$/)) {
        const body = (await this.readJson(req)) as { key?: unknown };
        // Session-only, in memory. The key is never echoed back.
        return this.sendJson(res, 200, b.setApiKey(body?.key));
      }
      if (route('POST', /^\/api\/config\/save-api-key\/?$/)) return this.sendJson(res, 200, b.saveApiKeyToEnv());

      if (route('GET', /^\/api\/questions\/?$/)) return this.sendJson(res, 200, b.getQuestionBank());

      if (route('GET', /^\/api\/consent\/?$/)) return this.sendJson(res, 200, b.getConsent());
      if (route('POST', /^\/api\/consent\/?$/)) {
        const body = (await this.readJson(req)) as { accepted?: unknown };
        return this.sendJson(res, 200, b.setConsent(body?.accepted));
      }

      if (route('GET', /^\/api\/sessions\/?$/)) return this.sendJson(res, 200, b.listSessions());
      if (route('POST', /^\/api\/sessions\/?$/)) {
        const body = await this.readJson(req);
        return this.sendJson(res, 200, b.saveSession(body as never));
      }
      if (route('POST', /^\/api\/wipe\/?$/)) return this.sendJson(res, 200, b.wipeAllData());

      if ((m = route('GET', /^\/api\/sessions\/([^/]+)\/visit-card\.txt$/))) {
        const text = b.getVisitCardText(m[1]);
        return this.sendText(res, 200, 'text/plain; charset=utf-8', text, {
          'Content-Disposition': 'inline; filename="say-it-visit-card.txt"',
        });
      }
      if ((m = route('GET', /^\/api\/sessions\/([^/]+)\/visit-card\.html$/))) {
        const html = b.getVisitCardHtml(m[1]);
        return this.sendText(res, 200, 'text/html; charset=utf-8', html);
      }
      if ((m = route('GET', /^\/api\/sessions\/([^/]+)$/))) return this.sendJson(res, 200, b.getSession(m[1]));
      if ((m = route('DELETE', /^\/api\/sessions\/([^/]+)$/))) return this.sendJson(res, 200, b.deleteSession(m[1]));

      if (route('GET', /^\/api\/rehearsal\/state\/?$/)) return this.sendJson(res, 200, b.getRehearsalState());
      if (route('POST', /^\/api\/rehearsal\/start\/?$/)) {
        const body = (await this.readJson(req)) as { sessionId?: unknown };
        return this.sendJson(res, 200, b.startRehearsal(body?.sessionId));
      }
      if (route('POST', /^\/api\/rehearsal\/next\/?$/)) {
        const body = await this.readJson(req);
        return this.sendJson(res, 200, b.nextQuestion(body));
      }
      if (route('POST', /^\/api\/rehearsal\/retry\/?$/)) return this.sendJson(res, 200, b.retryQuestion());
      if (route('POST', /^\/api\/rehearsal\/select\/?$/)) {
        const body = (await this.readJson(req)) as { index?: unknown };
        return this.sendJson(res, 200, b.selectQuestion(body?.index));
      }
      if (route('POST', /^\/api\/rehearsal\/finish\/?$/)) return this.sendJson(res, 200, b.finishRehearsal());
      if (route('POST', /^\/api\/rehearsal\/reset\/?$/)) return this.sendJson(res, 200, b.resetRehearsal());

      if (route('POST', /^\/api\/signal-check\/start\/?$/)) return this.sendJson(res, 200, b.startSignalCheck());
      if (route('POST', /^\/api\/signal-check\/stop\/?$/)) return this.sendJson(res, 200, b.stopSignalCheck());
      if (route('POST', /^\/api\/signal-check\/reset\/?$/)) return this.sendJson(res, 200, b.resetSignalCheck());

      if (route('POST', /^\/api\/sdk\/start\/?$/)) return this.sendJson(res, 200, await b.startSession());
      if (route('POST', /^\/api\/sdk\/stop\/?$/)) return this.sendJson(res, 200, await b.stopSession());
      if (route('GET', /^\/api\/sdk\/status\/?$/)) return this.sendJson(res, 200, b.getStatus());

      // Validation hints + pre-flight
      if (route('GET', /^\/api\/validation-hints\/?$/)) return this.sendJson(res, 200, b.getValidationHints());
      if (route('GET', /^\/api\/preflight\/?$/)) return this.sendJson(res, 200, b.getPreflight());

      // Encrypted key vault (unavailable in standalone web mode: falls back cleanly)
      if (route('GET', /^\/api\/config\/key-vault\/?$/)) return this.sendJson(res, 200, b.getKeyVaultStatus());
      if (route('POST', /^\/api\/config\/save-api-key-securely\/?$/)) {
        const body = (await this.readJson(req)) as { key?: unknown };
        return this.sendJson(res, 200, b.saveApiKeySecurely(body?.key));
      }
      if (route('POST', /^\/api\/config\/remove-saved-api-key\/?$/) || route('DELETE', /^\/api\/config\/saved-api-key\/?$/)) {
        return this.sendJson(res, 200, b.removeSavedApiKey());
      }

      // Numeric-only signal recorder
      if (route('GET', /^\/api\/recordings\/?$/)) return this.sendJson(res, 200, b.listRecordings());
      if (route('POST', /^\/api\/recordings\/start\/?$/)) {
        const body = (await this.readJson(req)) as { label?: unknown };
        return this.sendJson(res, 200, b.startRecording(body?.label));
      }
      if (route('POST', /^\/api\/recordings\/stop\/?$/)) return this.sendJson(res, 200, b.stopRecording());
      if (route('GET', /^\/api\/recordings\/status\/?$/)) return this.sendJson(res, 200, b.getRecordingStatus());
      if ((m = route('GET', /^\/api\/recordings\/([^/]+)$/))) {
        const rec = b.getRecording(m[1]);
        return rec ? this.sendJson(res, 200, rec) : this.sendJson(res, 404, { ok: false, error: 'Recording not found.' });
      }
      if ((m = route('DELETE', /^\/api\/recordings\/([^/]+)$/))) return this.sendJson(res, 200, b.deleteRecording(m[1]));

      // Judge Replay Mode
      if (route('POST', /^\/api\/replay\/start\/?$/)) {
        const body = await this.readJson(req);
        const r = b.startReplay(body);
        return this.sendJson(res, r.ok ? 200 : (r.error === 'Recording not found.' || r.error === 'Session not found.' ? 404 : 400), r);
      }
      if (route('POST', /^\/api\/replay\/stop\/?$/)) return this.sendJson(res, 200, b.stopReplay());
      if (route('GET', /^\/api\/replay\/status\/?$/)) return this.sendJson(res, 200, b.getReplayStatus());

      return this.sendJson(res, 404, { ok: false, error: 'Unknown API route.' });
    } catch (err) {
      if (err instanceof HttpError) return this.sendJson(res, err.status, { ok: false, error: err.message });
      const message = err instanceof Error ? err.message : String(err);
      // Validation errors from the store/engine are client errors.
      return this.sendJson(res, 400, { ok: false, error: message });
    }
  }

  private serveStatic(pathname: string, res: http.ServerResponse): void {
    const dir = this.opts.staticDir;
    const index = dir ? path.join(dir, 'index.html') : null;
    if (!dir || !index || !fs.existsSync(index)) {
      return this.sendText(res, 503, 'text/plain; charset=utf-8',
        'Say It web UI is not built yet. Run "npm run build" first, then restart "npm run start:web".');
    }
    const root = path.resolve(dir);
    let rel = pathname.replace(/^\/+/, '');
    if (rel === '') rel = 'index.html';
    const target = path.resolve(root, rel);
    if (target !== root && !target.startsWith(root + path.sep)) {
      return this.sendText(res, 403, 'text/plain; charset=utf-8', 'Forbidden');
    }
    let file = target;
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      // SPA fallback (only for extension-less routes).
      if (path.extname(rel)) return this.sendText(res, 404, 'text/plain; charset=utf-8', 'Not found');
      file = index;
    }
    const ext = path.extname(file).toLowerCase();
    const headers: Record<string, string> = {
      'Content-Type': MIME[ext] ?? 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    };
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  }
}
