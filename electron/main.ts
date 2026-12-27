/**
 * Say It — Electron main process.
 *
 * Owns the SmartSpectra SDK session through the shared SdkRunner /
 * SayItBackend (also used by the phone web-bridge server). The renderer
 * captures webcam frames and pushes them here through the typed preload
 * bridge; decoded metrics flow back as plain objects. The API key never
 * leaves the main process.
 *
 * Camera frames are passed straight to the SDK and are never written to disk.
 * The SDK is always constructed with enableTelemetry: false (see sdkRunner.ts).
 */
import { app, BrowserWindow, clipboard, ipcMain, safeStorage, session, type IpcMainInvokeEvent } from 'electron';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as os from 'node:os';
import dotenv from 'dotenv';
import {
  SAYIT_CHANNELS,
  type RehearsalSession,
  type SayItFrame,
  type SessionInput,
  type VisitCardExportResult,
} from '../src/types/sayIt';
import { SayItBackend, type BackendEvent } from './sayItBackend';
import { exportVisitCardPdf } from './visitCardExporter';
import { KeyVault, KEY_FILE_NAME } from './keyVault';

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

const projectRoot = app.isPackaged ? path.dirname(app.getPath('exe')) : path.resolve(__dirname, '..', '..');
const envPath = app.isPackaged
  ? path.join(app.getPath('userData'), '.env')
  : path.join(projectRoot, '.env');

dotenv.config({ path: path.join(projectRoot, '.env'), quiet: true });
if (envPath !== path.join(projectRoot, '.env')) dotenv.config({ path: envPath, quiet: true });

// ---------------------------------------------------------------------------
// Window + shared backend
// ---------------------------------------------------------------------------

let win: BrowserWindow | null = null;

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

const EVENT_CHANNELS: Record<BackendEvent, string> = {
  metrics: SAYIT_CHANNELS.metrics,
  status: SAYIT_CHANNELS.status,
  error: SAYIT_CHANNELS.error,
  rehearsalState: SAYIT_CHANNELS.rehearsalState,
};

let backendInstance: SayItBackend | null = null;
function backend(): SayItBackend {
  if (!backendInstance) {
    backendInstance = new SayItBackend({
      dataDir: app.getPath('userData'),
      envPath,
      electronVersion: process.versions.electron ?? '',
      projectRoot,
      keyCipher: safeStorage,
      keyVaultDir: app.getPath('userData'),
      emit: (event, payload) => send(EVENT_CHANNELS[event], payload),
    });
  }
  return backendInstance;
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function fromOurWindow(event: IpcMainInvokeEvent): boolean {
  return !!win && !win.isDestroyed() && event.sender === win.webContents;
}

function registerIpc(): void {
  ipcMain.handle(SAYIT_CHANNELS.getConfigStatus, (e) => (fromOurWindow(e) ? backend().getConfigStatus() : null));
  ipcMain.handle(SAYIT_CHANNELS.getEnvStatus, (e) => (fromOurWindow(e) ? backend().getEnvStatus() : null));
  ipcMain.handle(SAYIT_CHANNELS.getStatus, (e) => (fromOurWindow(e) ? backend().getStatus() : null));

  ipcMain.handle(SAYIT_CHANNELS.setApiKey, (e, key: unknown) => {
    if (!fromOurWindow(e)) return null;
    return backend().setApiKey(key);
  });

  ipcMain.handle(SAYIT_CHANNELS.saveApiKeyToEnv, (e) => {
    if (!fromOurWindow(e)) return { ok: false };
    return backend().saveApiKeyToEnv();
  });

  ipcMain.handle(SAYIT_CHANNELS.startSession, (e) => (fromOurWindow(e) ? backend().startSession() : { ok: false }));
  ipcMain.handle(SAYIT_CHANNELS.stopSession, (e) => (fromOurWindow(e) ? backend().stopSession() : { ok: false }));
  ipcMain.handle(SAYIT_CHANNELS.sendFrame, (e, frame: SayItFrame) =>
    fromOurWindow(e) ? backend().sendFrame(frame) : { ok: false, accepted: false, timestampUs: null });

  // Question bank
  ipcMain.handle(SAYIT_CHANNELS.getQuestionBank, (e) => (fromOurWindow(e) ? backend().getQuestionBank() : null));

  // Consent + local sessions
  ipcMain.handle(SAYIT_CHANNELS.getConsent, (e) => (fromOurWindow(e) ? backend().getConsent() : null));
  ipcMain.handle(SAYIT_CHANNELS.setConsent, (e, accepted: unknown) =>
    fromOurWindow(e) ? backend().setConsent(accepted) : null);
  ipcMain.handle(SAYIT_CHANNELS.listSessions, (e) => (fromOurWindow(e) ? backend().listSessions() : []));
  ipcMain.handle(SAYIT_CHANNELS.getSession, (e, id: unknown) =>
    fromOurWindow(e) && typeof id === 'string' ? backend().getSession(id) : null);
  ipcMain.handle(SAYIT_CHANNELS.saveSession, (e, input: SessionInput | RehearsalSession) => {
    if (!fromOurWindow(e)) throw new Error('Unauthorized sender.');
    return backend().saveSession(input);
  });
  ipcMain.handle(SAYIT_CHANNELS.deleteSession, (e, id: unknown) => {
    if (!fromOurWindow(e) || typeof id !== 'string') return { ok: false };
    return backend().deleteSession(id);
  });
  ipcMain.handle(SAYIT_CHANNELS.wipeAllData, (e) => {
    if (!fromOurWindow(e)) return { ok: false };
    return backend().wipeAllData();
  });

  // Rehearsal engine
  ipcMain.handle(SAYIT_CHANNELS.startRehearsal, (e, sessionId: unknown) => {
    if (!fromOurWindow(e)) throw new Error('Unauthorized sender.');
    return backend().startRehearsal(sessionId);
  });
  ipcMain.handle(SAYIT_CHANNELS.getRehearsalState, (e) => (fromOurWindow(e) ? backend().getRehearsalState() : null));
  ipcMain.handle(SAYIT_CHANNELS.nextQuestion, (e, options: unknown) => {
    if (!fromOurWindow(e)) return null;
    return backend().nextQuestion(options);
  });
  ipcMain.handle(SAYIT_CHANNELS.retryQuestion, (e) => (fromOurWindow(e) ? backend().retryQuestion() : null));
  ipcMain.handle(SAYIT_CHANNELS.selectQuestion, (e, index: unknown) =>
    fromOurWindow(e) ? backend().selectQuestion(index) : null);
  ipcMain.handle(SAYIT_CHANNELS.finishRehearsal, (e) => (fromOurWindow(e) ? backend().finishRehearsal() : null));
  ipcMain.handle(SAYIT_CHANNELS.resetRehearsal, (e) => (fromOurWindow(e) ? backend().resetRehearsal() : null));
  ipcMain.handle(SAYIT_CHANNELS.startSignalCheck, (e) => {
    if (!fromOurWindow(e)) return null;
    return backend().startSignalCheck();
  });
  ipcMain.handle(SAYIT_CHANNELS.stopSignalCheck, (e) => (fromOurWindow(e) ? backend().stopSignalCheck() : null));
  ipcMain.handle(SAYIT_CHANNELS.resetSignalCheck, (e) => (fromOurWindow(e) ? backend().resetSignalCheck() : null));

  // Validation hints + pre-flight
  ipcMain.handle(SAYIT_CHANNELS.getValidationHints, (e) => (fromOurWindow(e) ? backend().getValidationHints() : []));
  ipcMain.handle(SAYIT_CHANNELS.getPreflight, (e) => (fromOurWindow(e) ? backend().getPreflight() : null));

  // Numeric-only signal recorder
  ipcMain.handle(SAYIT_CHANNELS.listRecordings, (e) => (fromOurWindow(e) ? backend().listRecordings() : []));
  ipcMain.handle(SAYIT_CHANNELS.getRecording, (e, id: unknown) => (fromOurWindow(e) ? backend().getRecording(id) : null));
  ipcMain.handle(SAYIT_CHANNELS.startRecording, (e, label: unknown) =>
    fromOurWindow(e) ? backend().startRecording(typeof label === 'string' ? label : undefined) : { ok: false });
  ipcMain.handle(SAYIT_CHANNELS.stopRecording, (e) => (fromOurWindow(e) ? backend().stopRecording() : { ok: false, recording: null }));
  ipcMain.handle(SAYIT_CHANNELS.getRecordingStatus, (e) => (fromOurWindow(e) ? backend().getRecordingStatus() : null));
  ipcMain.handle(SAYIT_CHANNELS.deleteRecording, (e, id: unknown) => (fromOurWindow(e) ? backend().deleteRecording(id) : { ok: false }));

  // Judge Replay Mode (no webcam, no API key)
  ipcMain.handle(SAYIT_CHANNELS.startReplay, (e, options: unknown) => (fromOurWindow(e) ? backend().startReplay(options) : { ok: false }));
  ipcMain.handle(SAYIT_CHANNELS.stopReplay, (e) => (fromOurWindow(e) ? backend().stopReplay() : { ok: false }));
  ipcMain.handle(SAYIT_CHANNELS.getReplayStatus, (e) => (fromOurWindow(e) ? backend().getReplayStatus() : null));

  // Encrypted API key (safeStorage). The key itself is never returned.
  ipcMain.handle(SAYIT_CHANNELS.saveApiKeySecurely, (e, key: unknown) =>
    fromOurWindow(e) ? backend().saveApiKeySecurely(key) : { ok: false });
  ipcMain.handle(SAYIT_CHANNELS.removeSavedApiKey, (e) =>
    fromOurWindow(e) ? backend().removeSavedApiKey() : { ok: false, removed: false, hasApiKey: false });
  ipcMain.handle(SAYIT_CHANNELS.getKeyVaultStatus, (e) => (fromOurWindow(e) ? backend().getKeyVaultStatus() : null));

  // Visit Card
  ipcMain.handle(SAYIT_CHANNELS.getVisitCardText, (e, id: unknown) => (fromOurWindow(e) ? backend().getVisitCardText(id) : ''));
  ipcMain.handle(SAYIT_CHANNELS.getVisitCardHtml, (e, id: unknown) => (fromOurWindow(e) ? backend().getVisitCardHtml(id) : ''));
  ipcMain.handle(SAYIT_CHANNELS.copyVisitCard, (e, id: unknown) => {
    if (!fromOurWindow(e)) return { ok: false };
    clipboard.writeText(backend().getVisitCardText(id));
    return { ok: true };
  });
  ipcMain.handle(SAYIT_CHANNELS.exportVisitCardPdf, async (e, id: unknown, outputPath: unknown): Promise<VisitCardExportResult> => {
    if (!fromOurWindow(e)) return { ok: false, error: 'Unauthorized sender.' };
    try {
      const s = backend().requireSession(id);
      const out = typeof outputPath === 'string' && outputPath.trim() ? outputPath : undefined;
      return await exportVisitCardPdf(s, out, win ?? undefined);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

function createWindow(): void {
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 640,
    title: 'Say It',
    backgroundColor: '#F7F4EE',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (!app.isPackaged && devUrl) void win.loadURL(devUrl);
  else void win.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'));

  win.on('closed', () => {
    win = null;
    void backend().stopSession();
  });
}

// ---------------------------------------------------------------------------
// Optional headless smoke test: SAYIT_SMOKE_TEST=1 boots, checks the bridge
// from the renderer, prints a JSON result, and exits. Never prints the key.
// ---------------------------------------------------------------------------

/**
 * Real Electron safeStorage round trip in an isolated temp directory, using a
 * dummy value that is never printed. Does not touch the user's api-key.enc.
 */
function smokeSafeStorageCheck(): Record<string, unknown> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sayit-safestorage-'));
  try {
    const vault = new KeyVault(dir, safeStorage);
    const available = vault.isAvailable();
    if (!available) return { available: false, roundTrip: null, note: 'safeStorage encryption unavailable on this machine' };
    const dummy = 'smoke-dummy-' + 'k'.repeat(29);
    const saved = vault.save(dummy);
    const file = path.join(dir, KEY_FILE_NAME);
    const bytes = fs.readFileSync(file);
    const mode = (fs.statSync(file).mode & 0o777).toString(8);
    const plaintextOnDisk = bytes.includes(Buffer.from(dummy, 'utf8'));
    const roundTrip = vault.load() === dummy;
    const removed = vault.remove();
    return {
      available: true,
      saved: saved.ok,
      roundTrip,
      fileMode: mode,
      plaintextOnDisk,
      removed: removed.removed && !fs.existsSync(file),
    };
  } catch (err) {
    return { available: null, roundTrip: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runSmokeTest(target: BrowserWindow): void {
  const timeout = setTimeout(() => {
    console.log('SAYIT_SMOKE ' + JSON.stringify({ ok: false, error: 'timeout' }));
    app.exit(1);
  }, 30_000);
  target.webContents.once('did-fail-load', (_e, code, desc) => {
    clearTimeout(timeout);
    console.log('SAYIT_SMOKE ' + JSON.stringify({ ok: false, error: `load failed ${code} ${desc}` }));
    app.exit(1);
  });
  target.webContents.once('did-finish-load', async () => {
    try {
      const result = await target.webContents.executeJavaScript(`(async () => {
        const s = window.sayIt;
        if (!s) return { bridge: false };
        const env = await s.getEnvStatus();
        const bank = await s.getQuestionBank();
        const consent = await s.getConsent();
        const state = await s.getRehearsalState();
        const sessions = await s.listSessions();
        const recordings = await s.listRecordings();
        const hints = await s.getValidationHints();
        const vault = await s.getKeyVaultStatus();
        const replay = await s.startReplay({ speed: 'instant' });
        const replayState = await s.getRehearsalState();
        const replayStatus = await s.getStatus();
        await s.resetRehearsal();
        return {
          bridge: true,
          methods: Object.keys(s).sort(),
          env,
          envLeaksKey: JSON.stringify(env).includes('PRESAGE') || Object.values(env).some((v) => typeof v === 'string' && v.length > 40),
          bankCount: bank.questions.length,
          categories: bank.categories.map((c) => c.id),
          consent,
          phase: state.phase,
          sessions: sessions.length,
          recordings: recordings.map((r) => r.id),
          hintCount: hints.length,
          vault,
          replayOk: replay.ok,
          replayPhase: replayState.phase,
          replayVoiced: replayState.voicedCount,
          replayMode: replayStatus.mode,
          replayLeaksKey: JSON.stringify([replay, replayState, replayStatus]).includes('PRESAGE'),
          nodeLeaked: typeof window.require !== 'undefined' || typeof window.process !== 'undefined',
        };
      })()`, true);
      clearTimeout(timeout);
      result.safeStorage = smokeSafeStorageCheck();
      const ok = !!result.bridge && !result.nodeLeaked && !result.envLeaksKey && result.bankCount >= 12 && result.replayOk && result.replayPhase === 'voiced_confirmed' && !result.replayLeaksKey;
      console.log('SAYIT_SMOKE ' + JSON.stringify({ ok, ...result }));
      app.exit(ok ? 0 : 1);
    } catch (err) {
      clearTimeout(timeout);
      console.log('SAYIT_SMOKE ' + JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      app.exit(1);
    }
  });
}

process.on('uncaughtException', (err) => {
  console.error('[say-it] uncaught exception:', err instanceof Error ? err.message : String(err));
  if (process.env.SAYIT_SMOKE_TEST === '1') {
    console.log('SAYIT_SMOKE ' + JSON.stringify({ ok: false, error: 'uncaughtException' }));
    app.exit(1);
  }
});

app.whenReady().then(() => {
  // Grant camera (media) permission only to our own bundled/dev page.
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const url = (details && details.requestingUrl) || wc.getURL() || '';
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    const own = url.startsWith('file://') || (!!devUrl && url.startsWith(devUrl));
    callback(permission === 'media' && own);
  });

  registerIpc();
  // Load the safeStorage-encrypted API key if PRESAGE_API_KEY is not set. Never logged.
  try { backend().loadSavedApiKey(); } catch { /* key vault unavailable */ }
  createWindow();
  if (process.env.SAYIT_SMOKE_TEST === '1' && win) runSmokeTest(win);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  backendInstance?.dispose();
});
