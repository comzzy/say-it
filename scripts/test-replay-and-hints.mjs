#!/usr/bin/env node
/**
 * Say It tests: validation hints, numeric-only signal recorder, Judge Replay
 * Mode, encrypted key vault, and web-bridge replay endpoints.
 * Run as part of: npm run test:backend
 * No API key and no camera are used. Dummy key values only; never printed.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const hints = require(path.join(root, 'dist-electron/electron/validationHints.js'));
const rec = require(path.join(root, 'dist-electron/electron/signalRecorder.js'));
const { KeyVault } = require(path.join(root, 'dist-electron/electron/keyVault.js'));
const { SayItBackend } = require(path.join(root, 'dist-electron/electron/sayItBackend.js'));
const { WebBridgeServer } = require(path.join(root, 'dist-electron/electron/webBridge.js'));
const sdk = require(path.join(root, 'node_modules/@smartspectra/node-sdk'));
const WebSocket = require(path.join(root, 'node_modules/ws'));

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sayit-replay-'));

function makeBackend(dataDir, extra = {}) {
  const events = [];
  const b = new SayItBackend({
    dataDir,
    envPath: path.join(dataDir, '.env'),
    projectRoot: root,
    keyCipher: null,
    emit: (event, payload) => events.push({ event, payload }),
    ...extra,
  });
  return { b, events };
}

function phaseSequence(events) {
  const seq = [];
  for (const e of events) {
    if (e.event !== 'rehearsalState') continue;
    if (seq[seq.length - 1] !== e.payload.phase) seq.push(e.payload.phase);
  }
  return seq;
}

// ---------------------------------------------------------------------------

describe('validation hints', () => {
  test('every ValidationCode exported by the SDK maps to a non-empty plain-English hint', () => {
    const codes = Object.entries(sdk.ValidationCode);
    assert.ok(codes.length >= 16, 'SDK exports the validation codes');
    for (const [name, code] of codes) {
      const h = hints.mapValidationStatus(code);
      assert.equal(h.code, code, name);
      assert.equal(h.name, name, `name for ${code}`);
      assert.ok(['ok', 'warn', 'blocking'].includes(h.severity), name);
      assert.ok(typeof h.hint === 'string' && h.hint.trim().length > 15, `hint for ${name}`);
      assert.ok(!/k[A-Z]/.test(h.hint), `hint for ${name} should be plain English`);
    }
    assert.equal(hints.listValidationHints().length, codes.length);
    assert.equal(hints.mapValidationStatus(0).severity, 'ok');
    assert.equal(hints.mapValidationStatus(5).severity, 'blocking');
    assert.match(hints.mapValidationStatus(15).hint, /too high in the frame/);
    assert.match(hints.mapValidationStatus(5).hint, /dim or backlit/);
    assert.match(hints.mapValidationStatus(12).hint, /Hold still/);
  });

  test('unknown / null codes get a safe fallback', () => {
    for (const c of [null, undefined, 8, 9, 99, NaN]) {
      const h = hints.mapValidationStatus(c);
      assert.ok(h.hint.length > 10);
      assert.notEqual(h.severity, 'ok');
    }
  });

  test('every SmartSpectraErrorCode maps to a hint, including kSustainedLowFrameRate', () => {
    for (const [name, code] of Object.entries(sdk.SmartSpectraErrorCode)) {
      const h = hints.mapSdkError(code);
      assert.ok(h && h.hint.length > 10, name);
    }
    assert.equal(hints.mapSdkError(14).name, 'kSustainedLowFrameRate');
    assert.equal(hints.mapSdkError(14).severity, 'blocking');
  });

  test('FPS health thresholds: < 20 warn, < 15 blocking', () => {
    assert.equal(hints.evaluateFpsHealth(30).level, 'ok');
    assert.equal(hints.evaluateFpsHealth(20).level, 'ok');
    assert.equal(hints.evaluateFpsHealth(19.9).level, 'warn');
    assert.equal(hints.evaluateFpsHealth(15).level, 'warn');
    assert.equal(hints.evaluateFpsHealth(14.9).level, 'blocking');
    assert.equal(hints.evaluateFpsHealth(0).level, 'unknown');
    assert.equal(hints.evaluateFpsHealth(null).level, 'unknown');
    assert.equal(hints.evaluateFpsHealth(30).ok, true);
    assert.equal(hints.evaluatePreflight(0, 30).ready, true);
    assert.equal(hints.evaluatePreflight(0, 12).ready, false);
    assert.equal(hints.evaluatePreflight(1, 30).ready, false);
    assert.ok(hints.evaluatePreflight(5, 10).hints.length === 2);
  });

  test('backend status carries plain-English validation + FPS hints', () => {
    const dir = tmp();
    const { b } = makeBackend(dir);
    const s = b.getStatus();
    assert.equal(s.mode, 'live');
    assert.ok(s.validation && typeof s.validation.hint === 'string' && s.validation.hint.length > 10);
    assert.ok(s.fpsHealth && typeof s.fpsHealth.hint === 'string');
    assert.ok(s.preflight && Array.isArray(s.preflight.hints));
    assert.equal(b.getValidationHints().length, Object.keys(sdk.ValidationCode).length);
    b.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

// ---------------------------------------------------------------------------

describe('numeric-only signal recorder', () => {
  test('sanitizeSample strips binary / image / pixel fields', () => {
    const dirty = {
      relativeMs: 250,
      breathingRate: 14.2,
      breathingStable: true,
      upperTrace: [0.1, { value: 0.2 }, 'x', null],
      pixels: new Uint8Array([1, 2, 3]),
      image: 'data:image/png;base64,AAAA',
      frame: Buffer.from([9, 9]),
      video: { blob: true },
      note: 'should be dropped',
    };
    assert.equal(rec.hasBinaryFields(dirty), true);
    const clean = rec.sanitizeSample(dirty);
    assert.deepEqual(Object.keys(clean).sort(), [...rec.SAMPLE_FIELDS].sort());
    assert.deepEqual(clean.upperTrace, [0.1, 0.2]);
    const json = JSON.stringify(clean);
    for (const bad of ['pixels', 'image', 'frame', 'video', 'data:', 'note']) assert.ok(!json.includes(bad), bad);
  });

  test('records live metrics, saves ONLY numeric/boolean fields, reloads cleanly', () => {
    const dir = tmp();
    let clock = 1_000_000;
    const r = new rec.SignalRecorder({ dataDir: dir, bundledDirs: [path.join(root, 'data', 'recordings')], clock: () => clock });
    assert.equal(r.startRecording('MacBook test').ok, true);
    assert.equal(r.startRecording('again').ok, false);
    for (let i = 0; i < 8; i++) {
      clock += 250;
      r.recordMetrics({
        eventTimestampUs: i * 250000,
        receivedAtMs: clock,
        breathingRate: { value: 14 + i * 0.1, stable: true, confidence: 80, timestampUs: 0 },
        chestTrace: [{ value: 0.5, stable: true, timestampUs: 0 }],
        abdomenTrace: [{ value: -0.3, stable: true, timestampUs: 0 }],
        talking: { detected: i > 5, stable: true, timestampUs: 0 },
        blinking: { detected: false, stable: true, timestampUs: 0 },
        pulseRate: { value: 71, stable: true, confidence: 90, timestampUs: 0 },
        // Hostile extras that must never be persisted:
        pixels: new Uint8Array(16),
        imageData: 'data:image/jpeg;base64,/9j/',
      }, 0, clock);
    }
    const stopped = r.stopRecording();
    assert.equal(stopped.ok, true);
    assert.equal(stopped.recording.sampleCount, 8);
    assert.equal(stopped.recording.source, 'live');
    assert.equal(stopped.recording.bundled, false);
    assert.equal(r.isRecording, false);

    const file = path.join(dir, 'recordings', stopped.recording.id + '.json');
    assert.ok(fs.existsSync(file));
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(!/pixel|image|jpeg|video|frame|base64/i.test(JSON.stringify(raw.samples)));
    for (const s of raw.samples) {
      for (const [k, v] of Object.entries(s)) {
        assert.ok(rec.SAMPLE_FIELDS.includes(k), k);
        if (Array.isArray(v)) assert.ok(v.every((x) => typeof x === 'number'));
        else assert.ok(v === null || typeof v === 'number' || typeof v === 'boolean', `${k}=${typeof v}`);
      }
    }
    assert.equal(raw.samples[0].relativeMs, 250);
    assert.equal(raw.samples[6].talkingDetected, true);

    const loaded = r.getRecording(stopped.recording.id);
    assert.equal(loaded.sampleCount, 8);
    assert.deepEqual(loaded.samples[0].upperTrace, [0.5]);

    const list = r.listRecordings();
    assert.ok(list.some((m) => m.id === 'sample-rehearsal' && m.bundled));
    assert.ok(list.some((m) => m.id === stopped.recording.id && !m.bundled));

    assert.equal(r.deleteRecording('sample-rehearsal').ok, false, 'bundled recordings are read-only');
    assert.equal(r.deleteRecording('../../etc/passwd').ok, false);
    assert.equal(r.getRecording('../secret'), null);
    assert.equal(r.deleteRecording(stopped.recording.id).ok, true);
    assert.equal(r.getRecording(stopped.recording.id), null);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('bundled sample recording is numeric-only and labelled as a sample', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(root, 'data', 'recordings', 'sample-rehearsal.json'), 'utf8'));
    assert.equal(raw.source, 'sample');
    assert.equal(raw.note, 'Sample rehearsal trace for zero-API-key testing (replace with live MacBook SmartSpectra recording before final submission)');
    for (const s of raw.samples) {
      for (const v of Object.values(s)) {
        if (Array.isArray(v)) assert.ok(v.every((x) => typeof x === 'number'));
        else assert.ok(v === null || typeof v === 'number' || typeof v === 'boolean');
      }
    }
  });
});

// ---------------------------------------------------------------------------

describe('Judge Replay Mode', () => {
  test('replays sample-rehearsal through the real engine with NO API key and NO camera to Voiced', () => {
    const savedKey = process.env.PRESAGE_API_KEY;
    delete process.env.PRESAGE_API_KEY;
    const dir = tmp();
    try {
      const { b, events } = makeBackend(dir);
      assert.equal(b.getConfigStatus().apiKeySet, false, 'no API key configured');
      const r = b.startReplay({ speed: 'instant' });
      assert.equal(r.ok, true, r.error);
      const seq = phaseSequence(events);
      const want = ['warming_up', 'silent_settle', 'unlocked_speak', 'voiced_confirmed'];
      let i = 0;
      for (const p of seq) if (p === want[i]) i++;
      assert.equal(i, want.length, 'phase order: ' + seq.join(' -> '));
      const st = b.getRehearsalState();
      assert.equal(st.phase, 'voiced_confirmed');
      assert.equal(st.voicedCount, 1);
      assert.ok(st.questions[0].voiced);
      assert.ok(st.lastVoiced && st.lastVoiced.voicedSpeechSeconds >= 2.5);
      assert.equal(r.replay.finished, true);
      assert.equal(r.replay.samplesPlayed, r.replay.sampleCount);
      const status = b.getStatus();
      assert.equal(status.mode, 'replay');
      assert.equal(status.validation.severity, 'ok');
      assert.ok(events.some((e) => e.event === 'metrics'), 'metrics emitted during replay');
      assert.ok(events.some((e) => e.event === 'status' && e.payload.mode === 'replay'));
      // Replay results are not written into the user's session store.
      assert.equal(b.listSessions().length, 0);
      b.resetRehearsal();
      assert.equal(b.getStatus().mode, 'live');
      b.dispose();
    } finally {
      if (savedKey === undefined) delete process.env.PRESAGE_API_KEY;
      else process.env.PRESAGE_API_KEY = savedKey;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('timed replay at speed 4 reaches Voiced and can be stopped', async () => {
    const dir = tmp();
    const { b, events } = makeBackend(dir);
    const r = b.startReplay({ recordingId: 'sample-rehearsal', speed: 4 });
    assert.equal(r.ok, true);
    assert.equal(r.replay.active, true);
    assert.equal(r.replay.speed, 4);
    const deadline = Date.now() + 20_000;
    while (!b.getReplayStatus().finished && Date.now() < deadline) await new Promise((res) => setTimeout(res, 100));
    assert.equal(b.getReplayStatus().finished, true);
    const seq = phaseSequence(events);
    for (const p of ['warming_up', 'silent_settle', 'unlocked_speak', 'voiced_confirmed']) assert.ok(seq.includes(p), p + ' in ' + seq.join(' -> '));
    assert.equal(b.stopReplay().ok, true);
    b.dispose();

    const second = makeBackend(dir);
    second.b.startReplay({ speed: 1 });
    await new Promise((res) => setTimeout(res, 300));
    const stopped = second.b.stopReplay();
    assert.equal(stopped.replay.active, false);
    assert.ok(stopped.replay.positionMs < stopped.replay.durationMs);
    second.b.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('unknown recording is refused cleanly', () => {
    const dir = tmp();
    const { b } = makeBackend(dir);
    assert.equal(b.startReplay({ recordingId: 'does-not-exist' }).ok, false);
    assert.equal(b.startReplay({ recordingId: '../x' }).ok, false);
    b.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

// ---------------------------------------------------------------------------

describe('encrypted key vault', () => {
  // Mock cipher: XOR with a fixed byte + prefix, enough to prove the file is not plaintext.
  const mockCipher = (available = true) => ({
    isEncryptionAvailable: () => available,
    encryptString: (s) => Buffer.concat([Buffer.from('MOCK'), Buffer.from(Buffer.from(s, 'utf8').map((x) => x ^ 0x5a))]),
    decryptString: (buf) => Buffer.from(buf.subarray(4).map((x) => x ^ 0x5a)).toString('utf8'),
  });
  const DUMMY = 'dummy-vault-key-' + 'q'.repeat(24);

  test('save / load / remove round trip writes ciphertext with mode 0600', () => {
    const dir = tmp();
    const v = new KeyVault(dir, mockCipher());
    assert.equal(v.isAvailable(), true);
    assert.equal(v.hasSavedKey(), false);
    assert.equal(v.save(DUMMY).ok, true);
    const file = path.join(dir, 'api-key.enc');
    const bytes = fs.readFileSync(file);
    assert.equal(bytes.includes(Buffer.from(DUMMY)), false, 'not plaintext');
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(v.load() === DUMMY, true);
    assert.deepEqual(v.getStatus(), { available: true, saved: true, backend: 'safeStorage' });
    const rm = v.remove();
    assert.equal(rm.ok, true);
    assert.equal(rm.removed, true);
    assert.equal(fs.existsSync(file), false);
    assert.equal(v.load(), null);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('unavailable cipher / non-Electron falls back cleanly', () => {
    const dir = tmp();
    for (const cipher of [null, mockCipher(false)]) {
      const v = new KeyVault(dir, cipher);
      assert.equal(v.isAvailable(), false);
      assert.equal(v.save(DUMMY).ok, false);
      assert.equal(v.load(), null);
      assert.equal(v.remove().ok, true);
    }
    const { b } = makeBackend(dir);
    const saved = b.saveApiKeySecurely(DUMMY);
    assert.equal(saved.ok, false);
    assert.equal(saved.encrypted, false);
    assert.ok(!JSON.stringify(saved).includes(DUMMY));
    assert.equal(b.getKeyVaultStatus().available, false);
    assert.equal(b.removeSavedApiKey().ok, true);
    b.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('backend loads encrypted key on startup only when PRESAGE_API_KEY is not set; remove clears it', () => {
    const savedKey = process.env.PRESAGE_API_KEY;
    const dir = tmp();
    try {
      delete process.env.PRESAGE_API_KEY;
      const cipher = mockCipher();
      const first = makeBackend(dir, { keyCipher: cipher }).b;
      const saved = first.saveApiKeySecurely(DUMMY);
      assert.equal(saved.ok, true);
      assert.equal(saved.storage, 'safeStorage');
      assert.ok(!JSON.stringify(saved).includes(DUMMY));
      first.dispose();

      const second = makeBackend(dir, { keyCipher: cipher }).b;
      assert.equal(second.getEnvStatus().hasApiKey, false);
      assert.equal(second.loadSavedApiKey().loaded, true);
      assert.equal(second.getEnvStatus().hasApiKey, true);
      assert.equal(second.getConfigStatus().apiKeySource, 'encrypted');
      const removed = second.removeSavedApiKey();
      assert.equal(removed.removed, true);
      assert.equal(removed.hasApiKey, false);
      assert.equal(second.getKeyVaultStatus().saved, false);
      second.dispose();

      new KeyVault(dir, cipher).save(DUMMY);
      process.env.PRESAGE_API_KEY = 'env-dummy-' + 'z'.repeat(30);
      const third = makeBackend(dir, { keyCipher: cipher }).b;
      assert.equal(third.loadSavedApiKey().loaded, false, 'env key wins');
      assert.equal(third.getConfigStatus().apiKeySource, 'env');
      third.dispose();
    } finally {
      if (savedKey === undefined) delete process.env.PRESAGE_API_KEY;
      else process.env.PRESAGE_API_KEY = savedKey;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------

describe('web bridge: recordings + replay without an API key', () => {
  let server;
  let base;
  let dir;
  const savedKey = process.env.PRESAGE_API_KEY;

  before(async () => {
    delete process.env.PRESAGE_API_KEY;
    dir = tmp();
    server = new WebBridgeServer({ dataDir: dir, envPath: path.join(dir, '.env'), projectRoot: root, staticDir: path.join(root, 'dist'), port: 0, host: '127.0.0.1' });
    const addr = await server.start();
    base = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) await server.stop();
    if (savedKey === undefined) delete process.env.PRESAGE_API_KEY;
    else process.env.PRESAGE_API_KEY = savedKey;
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  async function j(method, p, body) {
    const res = await fetch(base + p, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, text };
  }

  function connectWs() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws');
      const events = [];
      ws.on('message', (d) => events.push(JSON.parse(d.toString())));
      ws.on('open', () => resolve({ ws, events }));
      ws.on('error', reject);
    });
  }

  test('recordings endpoints list the bundled sample and record numeric-only data', async () => {
    const env = await j('GET', '/api/env');
    assert.equal(env.data.hasApiKey, false);
    const list = await j('GET', '/api/recordings');
    assert.equal(list.status, 200);
    assert.ok(list.data.some((m) => m.id === 'sample-rehearsal' && m.source === 'sample'));
    const one = await j('GET', '/api/recordings/sample-rehearsal');
    assert.equal(one.status, 200);
    assert.equal(one.data.numericOnly, true);
    assert.equal((await j('GET', '/api/recordings/missing')).status, 404);

    const start = await j('POST', '/api/recordings/start', { label: 'web test' });
    assert.equal(start.data.ok, true);
    const st = await j('GET', '/api/recordings/status');
    assert.equal(st.data.recording, true);
    const stop = await j('POST', '/api/recordings/stop', {});
    assert.equal(stop.data.ok, true);
    const id = stop.data.recording.id;
    const del = await j('DELETE', '/api/recordings/' + id);
    assert.equal(del.data.ok, true);
    assert.equal((await j('DELETE', '/api/recordings/sample-rehearsal')).data.ok, false);

    const hintsRes = await j('GET', '/api/validation-hints');
    assert.equal(hintsRes.data.length, Object.keys(sdk.ValidationCode).length);
    const pre = await j('GET', '/api/preflight');
    assert.equal(typeof pre.data.ready, 'boolean');
    const vault = await j('GET', '/api/config/key-vault');
    assert.equal(vault.data.available, false, 'no safeStorage in standalone web mode');
  });

  test('POST /api/replay/start streams replay status + full rehearsal flow over WebSocket', async () => {
    const client = await connectWs();
    const r = await j('POST', '/api/replay/start', { speed: 'instant' });
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, true);
    await new Promise((res) => setTimeout(res, 200));
    const seq = [];
    for (const e of client.events) {
      if (e.type !== 'rehearsalState') continue;
      if (seq[seq.length - 1] !== e.payload.phase) seq.push(e.payload.phase);
    }
    for (const p of ['warming_up', 'silent_settle', 'unlocked_speak', 'voiced_confirmed']) assert.ok(seq.includes(p), p + ' in ' + seq.join(' -> '));
    assert.ok(client.events.some((e) => e.type === 'status' && e.payload.mode === 'replay'));
    assert.ok(client.events.some((e) => e.type === 'metrics'));
    const state = await j('GET', '/api/rehearsal/state');
    assert.equal(state.data.phase, 'voiced_confirmed');
    assert.equal(state.data.voicedCount, 1);
    const rs = await j('GET', '/api/replay/status');
    assert.equal(rs.data.finished, true);
    const stop = await j('POST', '/api/replay/stop', {});
    assert.equal(stop.data.ok, true);
    const missing = await j('POST', '/api/replay/start', { recordingId: 'nope' });
    assert.equal(missing.status, 404);
    await j('POST', '/api/rehearsal/reset', {});
    client.ws.close();
  });
});
