#!/usr/bin/env node
/**
 * Say It web-bridge integration tests (node:test).
 * Run as part of: npm run test:backend
 * Starts WebBridgeServer on an ephemeral port with a temp data dir.
 * No real API key is used; a dummy key checks that keys are never leaked.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const { WebBridgeServer, parseBinaryFrame, FRAME_HEADER_BYTES } = require(path.join(root, 'dist-electron/electron/webBridge.js'));
const WebSocket = require(path.join(root, 'node_modules/ws'));

const DUMMY_KEY = 'dummy-test-key-' + 'x'.repeat(28); // 40 chars, not a real key
const savedEnvKey = process.env.PRESAGE_API_KEY;

let server;
let base;
let dataDir;
const logs = [];

async function j(method, p, body) {
  const res = await fetch(base + p, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text, headers: res.headers };
}

function connectWs() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws');
    const events = [];
    const waiters = [];
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      events.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(msg)) { waiters[i].resolve(msg); waiters.splice(i, 1); }
      }
    });
    ws.on('open', () => resolve({
      ws,
      events,
      waitFor(pred, ms = 3000) {
        const found = events.find(pred);
        if (found) return Promise.resolve(found);
        return new Promise((res, rej) => {
          const t = setTimeout(() => rej(new Error('timeout waiting for ws event')), ms);
          waiters.push({ pred, resolve: (m) => { clearTimeout(t); res(m); } });
        });
      },
    }));
    ws.on('error', reject);
  });
}

function binaryFrame(width, height, fill = 128) {
  const buf = Buffer.alloc(FRAME_HEADER_BYTES + width * height * 4, fill);
  buf.writeUInt32LE(width, 0);
  buf.writeUInt32LE(height, 4);
  buf.writeUInt32LE(Date.now() >>> 0, 8);
  return buf;
}

before(async () => {
  process.env.PRESAGE_API_KEY = DUMMY_KEY;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sayit-web-'));
  server = new WebBridgeServer({
    dataDir,
    envPath: path.join(dataDir, '.env'),
    staticDir: path.join(root, 'dist'),
    port: 0,
    host: '127.0.0.1',
    log: (l) => logs.push(l),
  });
  const addr = await server.start();
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) await server.stop();
  if (savedEnvKey === undefined) delete process.env.PRESAGE_API_KEY;
  else process.env.PRESAGE_API_KEY = savedEnvKey;
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('web bridge: env + config', () => {
  test('GET /api/env reports status and never leaks the key', async () => {
    const r = await j('GET', '/api/env');
    assert.equal(r.status, 200);
    assert.equal(typeof r.data.hasApiKey, 'boolean');
    assert.equal(r.data.hasApiKey, true);
    assert.equal(typeof r.data.sdkReady, 'boolean');
    assert.equal(typeof r.data.platform, 'string');
    assert.equal(r.data.mode, 'web');
    assert.ok(!r.text.includes(DUMMY_KEY));
    assert.ok(!r.text.includes('PRESAGE'));
  });

  test('GET /api/config never leaks the key; session key is accepted but not returned', async () => {
    const c = await j('GET', '/api/config');
    assert.equal(c.status, 200);
    assert.equal(c.data.telemetryEnabled, false);
    assert.deepEqual(c.data.requestedMetrics, [0, 1, 2, 15, 13, 12]);
    assert.ok(!c.text.includes(DUMMY_KEY));

    const other = 'another-dummy-' + 'y'.repeat(26);
    const s = await j('POST', '/api/config/api-key', { key: other });
    assert.equal(s.status, 200);
    assert.equal(s.data.apiKeySource, 'session');
    assert.ok(!s.text.includes(other));
    const c2 = await j('GET', '/api/config');
    assert.ok(!c2.text.includes(other) && !c2.text.includes(DUMMY_KEY));
    // clear session key -> back to env
    const cleared = await j('POST', '/api/config/api-key', { key: '' });
    assert.equal(cleared.data.apiKeySource, 'env');
  });
});

describe('web bridge: questions, consent, sessions, visit card', () => {
  let sessionId;

  test('GET /api/questions returns 16 questions across 4 categories', async () => {
    const r = await j('GET', '/api/questions');
    assert.equal(r.status, 200);
    assert.equal(r.data.questions.length, 16);
    assert.equal(r.data.categories.length, 4);
    assert.equal(new Set(r.data.questions.map((q) => q.category)).size, 4);
  });

  test('consent round trip', async () => {
    const before = await j('GET', '/api/consent');
    assert.equal(before.data.accepted, false);
    const set = await j('POST', '/api/consent', { accepted: true });
    assert.equal(set.data.accepted, true);
    assert.equal(set.data.cameraFramesNeverSaved, true);
    const after = await j('GET', '/api/consent');
    assert.equal(after.data.accepted, true);
  });

  test('session CRUD', async () => {
    const created = await j('POST', '/api/sessions', {
      visitTitle: 'Cardiology follow-up',
      specialistNote: 'Dr <b>Test</b>',
      questions: [
        { templateId: undefined, text: 'What are the side effects of this medicine?', category: 'medication-safety', isHardest: true },
        { text: 'Can I get a second opinion?' },
      ],
    });
    assert.equal(created.status, 200);
    sessionId = created.data.id;
    assert.ok(sessionId);
    assert.equal(created.data.questions.length, 2);

    const list = await j('GET', '/api/sessions');
    assert.equal(list.data.length, 1);
    const one = await j('GET', `/api/sessions/${sessionId}`);
    assert.equal(one.data.visitTitle, 'Cardiology follow-up');
    const missing = await j('GET', '/api/sessions/does-not-exist');
    assert.equal(missing.data, null);

    const bad = await j('POST', '/api/sessions', { questions: [] });
    assert.equal(bad.status, 400);
  });

  test('Visit Card .txt and .html endpoints', async () => {
    const txt = await j('GET', `/api/sessions/${sessionId}/visit-card.txt`);
    assert.equal(txt.status, 200);
    assert.match(txt.headers.get('content-type'), /text\/plain; charset=utf-8/);
    assert.match(txt.text, /Can I get a second opinion\?/);
    assert.match(txt.text, /not medical advice/);

    const html = await j('GET', `/api/sessions/${sessionId}/visit-card.html`);
    assert.equal(html.status, 200);
    assert.match(html.headers.get('content-type'), /text\/html; charset=utf-8/);
    assert.match(html.text, /@page/);
    assert.ok(html.text.includes('Dr &lt;b&gt;Test&lt;\/b&gt;'));
    assert.ok(!html.text.includes(DUMMY_KEY));

    const nope = await j('GET', '/api/sessions/nope/visit-card.txt');
    assert.equal(nope.status, 404);
  });

  test('rehearsal over REST broadcasts rehearsalState over WebSocket', async () => {
    const client = await connectWs();
    await client.waitFor((m) => m.type === 'rehearsalState');
    await client.waitFor((m) => m.type === 'status');

    const idle = await j('GET', '/api/rehearsal/state');
    assert.equal(idle.data.phase, 'idle');

    const started = await j('POST', '/api/rehearsal/start', { sessionId });
    assert.equal(started.status, 200);
    assert.equal(started.data.phase, 'warming_up');
    const ev = await client.waitFor((m) => m.type === 'rehearsalState' && m.payload.phase === 'warming_up');
    assert.equal(ev.payload.sessionId, sessionId);

    const missing = await j('POST', '/api/rehearsal/start', { sessionId: 'nope' });
    assert.equal(missing.status, 404);

    const next = await j('POST', '/api/rehearsal/next', { skip: true });
    assert.equal(next.status, 200);
    const retry = await j('POST', '/api/rehearsal/retry');
    assert.equal(retry.status, 200);
    const sel = await j('POST', '/api/rehearsal/select', { index: 1 });
    assert.equal(sel.status, 200);

    const check = await j('POST', '/api/signal-check/start');
    assert.equal(check.data.phase, 'signal_check');
    await client.waitFor((m) => m.type === 'rehearsalState' && m.payload.phase === 'signal_check');
    const stopCheck = await j('POST', '/api/signal-check/stop');
    assert.notEqual(stopCheck.data.phase, 'signal_check');

    const finished = await j('POST', '/api/rehearsal/finish');
    assert.equal(finished.data.phase, 'completed');
    await client.waitFor((m) => m.type === 'rehearsalState' && m.payload.phase === 'completed');

    const reset = await j('POST', '/api/rehearsal/reset');
    assert.equal(reset.data.phase, 'idle');

    // ping control message
    client.ws.send(JSON.stringify({ type: 'ping' }));
    await client.waitFor((m) => m.type === 'pong');

    for (const m of client.events) assert.ok(!JSON.stringify(m).includes(DUMMY_KEY));
    client.ws.close();
  });

  test('binary RGBA frames are parsed and rejected cleanly when no SDK session', async () => {
    const client = await connectWs();
    const status = await j('GET', '/api/sdk/status');
    assert.equal(status.data.sessionActive, false);

    client.ws.send(binaryFrame(32, 24));
    const r = await client.waitFor((m) => m.type === 'frameResult');
    assert.equal(r.payload.ok, false);
    assert.equal(r.payload.accepted, false);
    assert.equal(r.payload.error.source, 'frame');
    assert.match(r.payload.error.message, /No active SmartSpectra session/);

    client.events.length = 0;
    client.ws.send(Buffer.from([1, 2, 3]));
    const short = await client.waitFor((m) => m.type === 'frameResult');
    assert.equal(short.payload.ok, false);
    assert.match(short.payload.error.message, /too short/);

    client.events.length = 0;
    const truncated = binaryFrame(32, 24).subarray(0, FRAME_HEADER_BYTES + 10);
    client.ws.send(truncated);
    const small = await client.waitFor((m) => m.type === 'frameResult');
    assert.equal(small.payload.ok, false);
    assert.match(small.payload.error.message, /smaller/);

    // server still alive
    const alive = await j('GET', '/api/env');
    assert.equal(alive.status, 200);
    client.ws.close();

    const parsed = parseBinaryFrame(binaryFrame(4, 3));
    assert.equal(parsed.width, 4);
    assert.equal(parsed.height, 3);
    assert.equal(parsed.data.byteLength, 48);
  });

  test('delete session and wipe', async () => {
    const del = await j('DELETE', `/api/sessions/${sessionId}`);
    assert.equal(del.data.ok, true);
    assert.equal((await j('GET', '/api/sessions')).data.length, 0);

    await j('POST', '/api/sessions', { questions: [{ text: 'Another question?' }] });
    const wipe = await j('POST', '/api/wipe');
    assert.equal(wipe.data.ok, true);
    assert.equal((await j('GET', '/api/sessions')).data.length, 0);
    assert.equal((await j('GET', '/api/consent')).data.accepted, false);
    assert.equal((await j('GET', '/api/rehearsal/state')).data.phase, 'idle');
  });
});

describe('web bridge: static frontend + guards', () => {
  test('serves dist/index.html with SPA fallback', async () => {
    if (!fs.existsSync(path.join(root, 'dist/index.html'))) return;
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /<div id="root">/);
    const spa = await fetch(base + '/some/client/route');
    assert.equal(spa.status, 200);
    const traversal = await fetch(base + '/..%2f..%2fpackage.json');
    assert.ok(traversal.status === 403 || traversal.status === 404 || !(await traversal.text()).includes('"name"'));
  });

  test('unknown API route is 404 JSON', async () => {
    const r = await j('GET', '/api/nope');
    assert.equal(r.status, 404);
  });

  test('cross-origin POST is refused', async () => {
    const res = await fetch(base + '/api/wipe', { method: 'POST', headers: { Origin: 'http://evil.example' } });
    assert.equal(res.status, 403);
  });

  test('web sources never write frames to disk and keep telemetry off', () => {
    for (const f of ['electron/webBridge.ts', 'electron/sdkRunner.ts', 'electron/sayItBackend.ts', 'electron/webServer.ts']) {
      const src = fs.readFileSync(path.join(root, f), 'utf8');
      assert.ok(!/writeFileSync\([^)]*frame/i.test(src), f);
      assert.ok(!/enableTelemetry:\s*true/.test(src), f);
      assert.ok(!/console\.(log|error)\([^)]*PRESAGE_API_KEY/.test(src), f);
    }
    const runner = fs.readFileSync(path.join(root, 'electron/sdkRunner.ts'), 'utf8');
    assert.match(runner, /enableTelemetry:\s*false/);
    assert.ok(!logs.some((l) => l.includes(DUMMY_KEY)));
  });
});
