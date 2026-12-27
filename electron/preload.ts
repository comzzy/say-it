/**
 * Say It — preload bridge. Exposes window.sayIt (typed in src/types/sayIt.ts).
 * Sandboxed preload: only 'electron' may be required, so the channel names are
 * inlined here (they must match SAYIT_CHANNELS in src/types/sayIt.ts).
 * No Node APIs, file paths, or the API key are exposed to the renderer.
 */
const SAYIT_CHANNELS = {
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
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type {
  RehearsalSession,
  RehearsalState,
  SayItBridge,
  SayItError,
  SayItFrame,
  SayItMetrics,
  SayItStatus,
  SessionInput,
} from '../src/types/sayIt';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const bridge: SayItBridge = {
  getConfigStatus: () => ipcRenderer.invoke(SAYIT_CHANNELS.getConfigStatus),
  getEnvStatus: () => ipcRenderer.invoke(SAYIT_CHANNELS.getEnvStatus),
  setApiKey: (key: string) => ipcRenderer.invoke(SAYIT_CHANNELS.setApiKey, key),
  saveApiKeyToEnv: () => ipcRenderer.invoke(SAYIT_CHANNELS.saveApiKeyToEnv),
  startSession: () => ipcRenderer.invoke(SAYIT_CHANNELS.startSession),
  stopSession: () => ipcRenderer.invoke(SAYIT_CHANNELS.stopSession),
  sendFrame: (frame: SayItFrame) => {
    // Send a plain Uint8Array view so structured clone carries the pixels.
    const d = frame.data;
    const data = d instanceof Uint8Array ? d : ArrayBuffer.isView(d)
      ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
      : new Uint8Array(d);
    return ipcRenderer.invoke(SAYIT_CHANNELS.sendFrame, { ...frame, data });
  },
  getStatus: () => ipcRenderer.invoke(SAYIT_CHANNELS.getStatus),
  onMetrics: (cb) => subscribe<SayItMetrics>(SAYIT_CHANNELS.metrics, cb),
  onStatus: (cb) => subscribe<SayItStatus>(SAYIT_CHANNELS.status, cb),
  onError: (cb) => subscribe<SayItError>(SAYIT_CHANNELS.error, cb),

  getQuestionBank: () => ipcRenderer.invoke(SAYIT_CHANNELS.getQuestionBank),

  getConsent: () => ipcRenderer.invoke(SAYIT_CHANNELS.getConsent),
  setConsent: (accepted: boolean) => ipcRenderer.invoke(SAYIT_CHANNELS.setConsent, accepted === true),
  listSessions: () => ipcRenderer.invoke(SAYIT_CHANNELS.listSessions),
  getSession: (id: string) => ipcRenderer.invoke(SAYIT_CHANNELS.getSession, String(id)),
  saveSession: (input: SessionInput | RehearsalSession) => ipcRenderer.invoke(SAYIT_CHANNELS.saveSession, input),
  deleteSession: (id: string) => ipcRenderer.invoke(SAYIT_CHANNELS.deleteSession, String(id)),
  wipeAllData: () => ipcRenderer.invoke(SAYIT_CHANNELS.wipeAllData),

  startRehearsal: (sessionId: string) => ipcRenderer.invoke(SAYIT_CHANNELS.startRehearsal, String(sessionId)),
  getRehearsalState: () => ipcRenderer.invoke(SAYIT_CHANNELS.getRehearsalState),
  nextQuestion: (options) => ipcRenderer.invoke(SAYIT_CHANNELS.nextQuestion, { skip: options?.skip === true }),
  retryQuestion: () => ipcRenderer.invoke(SAYIT_CHANNELS.retryQuestion),
  selectQuestion: (index: number) => ipcRenderer.invoke(SAYIT_CHANNELS.selectQuestion, Number(index)),
  finishRehearsal: () => ipcRenderer.invoke(SAYIT_CHANNELS.finishRehearsal),
  resetRehearsal: () => ipcRenderer.invoke(SAYIT_CHANNELS.resetRehearsal),
  startSignalCheck: () => ipcRenderer.invoke(SAYIT_CHANNELS.startSignalCheck),
  stopSignalCheck: () => ipcRenderer.invoke(SAYIT_CHANNELS.stopSignalCheck),
  resetSignalCheck: () => ipcRenderer.invoke(SAYIT_CHANNELS.resetSignalCheck),
  onRehearsalState: (cb) => subscribe<RehearsalState>(SAYIT_CHANNELS.rehearsalState, cb),

  getVisitCardText: (sessionId: string) => ipcRenderer.invoke(SAYIT_CHANNELS.getVisitCardText, String(sessionId)),
  getVisitCardHtml: (sessionId: string) => ipcRenderer.invoke(SAYIT_CHANNELS.getVisitCardHtml, String(sessionId)),
  copyVisitCard: (sessionId: string) => ipcRenderer.invoke(SAYIT_CHANNELS.copyVisitCard, String(sessionId)),
  exportVisitCardPdf: (sessionId: string, outputPath?: string) =>
    ipcRenderer.invoke(
      SAYIT_CHANNELS.exportVisitCardPdf,
      String(sessionId),
      typeof outputPath === 'string' ? outputPath : undefined,
    ),

  getValidationHints: () => ipcRenderer.invoke(SAYIT_CHANNELS.getValidationHints),
  getPreflight: () => ipcRenderer.invoke(SAYIT_CHANNELS.getPreflight),

  listRecordings: () => ipcRenderer.invoke(SAYIT_CHANNELS.listRecordings),
  getRecording: (id: string) => ipcRenderer.invoke(SAYIT_CHANNELS.getRecording, String(id)),
  startRecording: (label?: string) => ipcRenderer.invoke(SAYIT_CHANNELS.startRecording, typeof label === 'string' ? label : undefined),
  stopRecording: () => ipcRenderer.invoke(SAYIT_CHANNELS.stopRecording),
  getRecordingStatus: () => ipcRenderer.invoke(SAYIT_CHANNELS.getRecordingStatus),
  deleteRecording: (id: string) => ipcRenderer.invoke(SAYIT_CHANNELS.deleteRecording, String(id)),

  startReplay: (options) => ipcRenderer.invoke(SAYIT_CHANNELS.startReplay, options && typeof options === 'object' ? options : {}),
  stopReplay: () => ipcRenderer.invoke(SAYIT_CHANNELS.stopReplay),
  getReplayStatus: () => ipcRenderer.invoke(SAYIT_CHANNELS.getReplayStatus),

  saveApiKeySecurely: (key?: string) => ipcRenderer.invoke(SAYIT_CHANNELS.saveApiKeySecurely, typeof key === 'string' ? key : undefined),
  removeSavedApiKey: () => ipcRenderer.invoke(SAYIT_CHANNELS.removeSavedApiKey),
  getKeyVaultStatus: () => ipcRenderer.invoke(SAYIT_CHANNELS.getKeyVaultStatus),
};

contextBridge.exposeInMainWorld('sayIt', bridge);
