import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ConsentRecord,
  KeyVaultStatusInfo,
  QuestionCategoryInfo,
  QuestionTemplate,
  RecordingRunStatus,
  RehearsalSession,
  RehearsalState,
  ReplaySpeedOption,
  SayItConfigStatus,
  SayItMetrics,
  SayItStatus,
  TraceSample,
} from './types/sayIt';
import { detectSayItRuntime, getSayItClient, isElectronRuntime, type SayItRuntimeMode } from './lib/sayItClient';
import { useCameraStream } from './hooks/useCameraStream';
import { NAV_ORDER, TopBar, type NavTab } from './components/TopBar';
import { SayItLogo } from './components/SayItLogo';
import { ConsentPrivacyScreen } from './components/ConsentPrivacyScreen';
import { PrepareScreen } from './components/PrepareScreen';
import { RehearseScreen } from './components/RehearseScreen';
import { SignalCheckScreen } from './components/SignalCheckScreen';
import { VisitCardScreen } from './components/VisitCardScreen';

const MAX_TRACE_POINTS = 180;

const TAB_TO_PATH: Record<NavTab, string> = {
  privacy: '/',
  prepare: '/prepare',
  rehearse: '/rehearse',
  'signal-check': '/signal-check',
  'visit-card': '/visit-card',
};

function pathToTab(pathname: string): NavTab {
  const clean = pathname.replace(/^#/, '').replace(/\/+$/, '') || '/';
  switch (clean) {
    case '/prepare':
      return 'prepare';
    case '/rehearse':
      return 'rehearse';
    case '/signal-check':
      return 'signal-check';
    case '/visit-card':
      return 'visit-card';
    case '/privacy':
    case '/':
    default:
      return 'privacy';
  }
}

function getInitialTabFromLocation(): NavTab {
  if (typeof window === 'undefined') return 'privacy';
  if (window.location.protocol === 'file:') {
    return pathToTab(window.location.hash || '/');
  }
  return pathToTab(window.location.pathname || '/');
}

export default function App() {
  const client = useMemo(() => getSayItClient(), []);
  const isElectron = useMemo(() => isElectronRuntime(), []);
  const [runtimeMode, setRuntimeMode] = useState<SayItRuntimeMode>(isElectron ? 'electron' : 'web-bridge');
  const staticDemo = runtimeMode === 'static-demo';
  const camera = useCameraStream(client);

  const [activeTab, setActiveTab] = useState<NavTab>(() => getInitialTabFromLocation());
  const [transitionDir, setTransitionDir] = useState<'forward' | 'backward'>('forward');
  const [pendingLiveAction, setPendingLiveAction] = useState<'rehearse' | 'signal-check' | null>(null);

  const [config, setConfig] = useState<SayItConfigStatus | null>(null);
  const [keyVault, setKeyVault] = useState<KeyVaultStatusInfo | null>(null);
  const [consent, setConsent] = useState<ConsentRecord | null>(null);
  const [categories, setCategories] = useState<QuestionCategoryInfo[]>([]);
  const [templates, setTemplates] = useState<QuestionTemplate[]>([]);
  const [session, setSession] = useState<RehearsalSession | null>(null);
  const [rehearsalState, setRehearsalState] = useState<RehearsalState | null>(null);
  const [sdkStatus, setSdkStatus] = useState<SayItStatus | null>(null);
  const [recordingStatus, setRecordingStatus] = useState<RecordingRunStatus | null>(null);
  const [replaySpeed, setReplaySpeed] = useState<ReplaySpeedOption>(2);
  const [replayRecordingId, setReplayRecordingId] = useState<string>('sample-rehearsal');
  const [upperTrace, setUpperTrace] = useState<TraceSample[]>([]);
  const [lowerTrace, setLowerTrace] = useState<TraceSample[]>([]);
  const [savingSession, setSavingSession] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const saveTimerRef = useRef<number | null>(null);
  // Which source drove the most recent Signal Check in this page view (for 1-click Redo).
  const lastSignalCheckModeRef = useRef<'live' | 'replay' | null>(null);
  const [signalCheckRanThisView, setSignalCheckRanThisView] = useState(false);
  const [previousSignalCheckNote, setPreviousSignalCheckNote] = useState<string | null>(null);

  // Real client-side route navigation (History API on http/https, hash on file://)
  const navigateTo = useCallback((nextTab: NavTab) => {
    setActiveTab((prev) => {
      if (prev === nextTab) return prev;
      const prevIdx = NAV_ORDER.indexOf(prev);
      const nextIdx = NAV_ORDER.indexOf(nextTab);
      setTransitionDir(nextIdx >= prevIdx ? 'forward' : 'backward');
      return nextTab;
    });

    if (typeof window !== 'undefined') {
      const targetPath = TAB_TO_PATH[nextTab];
      if (window.location.protocol === 'file:') {
        const nextHash = `#${targetPath}`;
        if (window.location.hash !== nextHash) {
          window.location.hash = nextHash;
        }
      } else {
        if (window.location.pathname !== targetPath) {
          window.history.pushState({ tab: nextTab }, '', targetPath);
        }
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  // Sync browser Back/Forward & hashchange
  useEffect(() => {
    const syncFromLocation = () => {
      const next = getInitialTabFromLocation();
      setActiveTab((prev) => {
        if (prev === next) return prev;
        const prevIdx = NAV_ORDER.indexOf(prev);
        const nextIdx = NAV_ORDER.indexOf(next);
        setTransitionDir(nextIdx >= prevIdx ? 'forward' : 'backward');
        return next;
      });
    };
    window.addEventListener('popstate', syncFromLocation);
    window.addEventListener('hashchange', syncFromLocation);
    return () => {
      window.removeEventListener('popstate', syncFromLocation);
      window.removeEventListener('hashchange', syncFromLocation);
    };
  }, []);

  const refreshConfigAndVault = useCallback(async () => {
    const [cfg, vault] = await Promise.all([
      client.getConfigStatus().catch(() => null),
      client.getKeyVaultStatus().catch(() => null),
    ]);
    if (cfg) setConfig(cfg);
    if (vault) setKeyVault(vault);
  }, [client]);

  const createDefaultSession = useCallback(
    async (bankTemplates: QuestionTemplate[]): Promise<RehearsalSession> => {
      const defaults = bankTemplates.filter((t) => t.defaultHardest).slice(0, 3);
      const picked = defaults.length > 0 ? defaults : bankTemplates.slice(0, 3);
      const saved = await client.saveSession({
        visitTitle: 'Upcoming Clinic Visit',
        specialistNote: '',
        questions: picked.map((t) => ({
          text: t.prompt,
          category: t.category,
          isCustom: false,
          isHardest: t.defaultHardest,
          templateId: t.id,
        })),
      });
      setSession(saved);
      return saved;
    },
    [client],
  );

  // Initial hydration (respects current URL route—never force-redirects!)
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [cfg, vault, cons, bank, sessions, st, rState, rec] = await Promise.all([
          client.getConfigStatus().catch(() => null),
          client.getKeyVaultStatus().catch(() => null),
          client.getConsent().catch(() => null),
          client.getQuestionBank().catch(() => ({ categories: [], questions: [] })),
          client.listSessions().catch(() => []),
          client.getStatus().catch(() => null),
          client.getRehearsalState().catch(() => null),
          client.getRecordingStatus().catch(() => null),
        ]);
        if (!mounted) return;
        if (cfg) setConfig(cfg);
        if (vault) setKeyVault(vault);
        if (cons) setConsent(cons);
        setCategories(bank.categories);
        setTemplates(bank.questions);
        if (st) setSdkStatus(st);
        // A fresh page load / window reload always opens Signal Check at 0 / 60s.
        // In Electron the backend process outlives a renderer reload, so an old
        // finished check (60 / 60s) would otherwise be hydrated back in.
        let hydrated = rState;
        if (rState?.signalCheck) {
          const prev = rState.signalCheck;
          const wasRunning = rState.phase === 'signal_check';
          if (wasRunning) {
            await client.stopReplay().catch(() => null);
            await client.stopSession().catch(() => null);
          }
          const cleared = await client.resetSignalCheck().catch(() => null);
          if (cleared) hydrated = cleared;
          const duration = prev.durationSeconds ?? 60;
          const prevElapsed = Math.min(Math.round(prev.elapsedSeconds ?? 0), duration);
          setPreviousSignalCheckNote(
            prev.done
              ? 'Your previous ' + duration + 's check finished (' + prevElapsed + ' / ' + duration + 's). This screen starts fresh at 0 / ' + duration + 's.'
              : 'Your previous check was cleared on reload. This screen starts fresh at 0 / ' + duration + 's.',
          );
        }
        if (hydrated) setRehearsalState(hydrated);
        if (rec) setRecordingStatus(rec);

        if (sessions.length > 0) {
          setSession(sessions[0]);
        } else if (bank.questions.length > 0) {
          await createDefaultSession(bank.questions);
        }
      } catch (err) {
        if (mounted) {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to initialize Say It.');
        }
      }
    })();
    return () => {
      mounted = false;
    };
  }, [client, createDefaultSession]);

  useEffect(() => {
    let mounted = true;
    void detectSayItRuntime().then((mode) => {
      if (mounted) setRuntimeMode(mode);
    });
    return () => {
      mounted = false;
    };
  }, []);

  // Live subscriptions
  useEffect(() => {
    const offState = client.onRehearsalState((next) => {
      setRehearsalState(next);
      if (next.phase === 'voiced_confirmed' || next.phase === 'completed') {
        if (next.sessionId) {
          client.getSession(next.sessionId).then((s) => {
            if (s) setSession(s);
          }).catch(() => {});
        }
      }
    });

    const offStatus = client.onStatus((st) => setSdkStatus(st));

    const offMetrics = client.onMetrics((m: SayItMetrics) => {
      setErrorMsg(null);
      setRecordingStatus((prev) =>
        prev && prev.recording ? { ...prev, sampleCount: prev.sampleCount + 1 } : prev
      );
      if (m.chestTrace && m.chestTrace.length > 0) {
        setUpperTrace((prev) => [...prev, ...m.chestTrace].slice(-MAX_TRACE_POINTS));
      }
      if (m.abdomenTrace && m.abdomenTrace.length > 0) {
        setLowerTrace((prev) => [...prev, ...m.abdomenTrace].slice(-MAX_TRACE_POINTS));
      }
    });

    const offError = client.onError((err) => setErrorMsg(err.message));

    return () => {
      offState();
      offStatus();
      offMetrics();
      offError();
    };
  }, [client]);

  useEffect(() => {
    if (camera.error) setErrorMsg(camera.error);
  }, [camera.error]);

  const stopAllActive = useCallback(async () => {
    camera.stop();
    try {
      const rec = await client.getRecordingStatus().catch(() => null);
      if (rec?.recording) {
        await client.stopRecording().catch(() => null);
      }
      await client.stopReplay().catch(() => null);
      await client.stopSession().catch(() => null);
      const nextSt = await client.getStatus().catch(() => null);
      if (nextSt) setSdkStatus(nextSt);
      const nextRec = await client.getRecordingStatus().catch(() => null);
      if (nextRec) setRecordingStatus(nextRec);
    } catch {
      // ignore teardown errors
    }
  }, [camera, client]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingLiveAction) {
          setPendingLiveAction(null);
          return;
        }
        const isReplay = sdkStatus?.mode === 'replay' || Boolean(sdkStatus?.replay?.active);
        if (camera.state === 'on' || camera.state === 'starting' || sdkStatus?.sessionActive || isReplay) {
          e.preventDefault();
          void stopAllActive();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [camera.state, sdkStatus, stopAllActive, pendingLiveAction]);

  const persistSession = useCallback(
    (next: RehearsalSession, immediate = false) => {
      setSession(next);
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const runSave = async () => {
        setSavingSession(true);
        try {
          const saved = await client.saveSession(next);
          setSession(saved);
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Could not save visit session.');
        } finally {
          setSavingSession(false);
        }
      };
      if (immediate) {
        void runSave();
      } else {
        saveTimerRef.current = window.setTimeout(() => {
          saveTimerRef.current = null;
          void runSave();
        }, 280);
      }
    },
    [client],
  );

  const handleAcceptAndContinue = async () => {
    const updated = await client.setConsent(true);
    setConsent(updated);
    navigateTo('prepare');
  };

  const ensureSessionSaved = async (): Promise<RehearsalSession> => {
    if (session && session.questions.length > 0) {
      const saved = await client.saveSession(session);
      setSession(saved);
      return saved;
    }
    return createDefaultSession(templates);
  };

  const runLiveRehearsal = async () => {
    setErrorMsg(null);
    const activeSession = await ensureSessionSaved();
    setUpperTrace([]);
    setLowerTrace([]);
    await client.stopReplay().catch(() => null);
    const started = await client.startSession();
    if (!started.ok) {
      setErrorMsg(
        started.error?.message ??
          'SmartSpectra could not start. Check your API key on Home, or try 1-Click Judge Replay.',
      );
      return;
    }
    const camOk = await camera.start();
    if (!camOk) {
      await client.stopSession().catch(() => null);
      return;
    }
    const st = await client.startRehearsal(activeSession.id);
    setRehearsalState(st);
    navigateTo('rehearse');
  };

  const handleStartLiveRehearsal = async () => {
    if (!consent?.accepted) {
      setPendingLiveAction('rehearse');
      return;
    }
    await runLiveRehearsal();
  };

  const handleStartJudgeReplay = async (speed: ReplaySpeedOption = replaySpeed) => {
    setErrorMsg(null);
    camera.stop();
    await client.stopSession().catch(() => null);
    setUpperTrace([]);
    setLowerTrace([]);
    const activeSession = await ensureSessionSaved();
    const res = await client.startReplay({
      recordingId: replayRecordingId,
      speed,
      sessionId: activeSession.id,
    });
    if (!res.ok) {
      setErrorMsg(res.error ?? 'Could not start Judge Replay Mode.');
      return;
    }
    if (res.state) setRehearsalState(res.state);
    const st = await client.getStatus().catch(() => null);
    if (st) setSdkStatus(st);
    navigateTo('rehearse');
  };

  const runLiveSignalCheck = async () => {
    setErrorMsg(null);
    setPreviousSignalCheckNote(null);
    lastSignalCheckModeRef.current = 'live';
    setSignalCheckRanThisView(true);
    // Always begin from a clean 0 / 60s, even if an earlier check is still shown.
    const clearedBeforeLive = await client.resetSignalCheck().catch(() => null);
    if (clearedBeforeLive) setRehearsalState(clearedBeforeLive);
    await client.stopReplay().catch(() => null);
    const started = await client.startSession();
    if (!started.ok) {
      setErrorMsg(
        started.error?.message ??
          'SmartSpectra could not start. Check your API key on Home, or run Check with Judge Replay.',
      );
      return;
    }
    const camOk = await camera.start();
    if (!camOk) {
      await client.stopSession().catch(() => null);
      return;
    }
    const st = await client.startSignalCheck();
    setRehearsalState(st);
  };

  const handleStartLiveSignalCheck = async () => {
    if (!consent?.accepted) {
      setPendingLiveAction('signal-check');
      return;
    }
    await runLiveSignalCheck();
  };

  const handleConfirmLiveConsent = async () => {
    const action = pendingLiveAction;
    setPendingLiveAction(null);
    const updated = await client.setConsent(true);
    setConsent(updated);
    if (action === 'rehearse') {
      await runLiveRehearsal();
    } else if (action === 'signal-check') {
      await runLiveSignalCheck();
    }
  };

  const handleStartReplaySignalCheck = async () => {
    setErrorMsg(null);
    setPreviousSignalCheckNote(null);
    lastSignalCheckModeRef.current = 'replay';
    setSignalCheckRanThisView(true);
    const clearedBeforeReplay = await client.resetSignalCheck().catch(() => null);
    if (clearedBeforeReplay) setRehearsalState(clearedBeforeReplay);
    camera.stop();
    await client.stopSession().catch(() => null);
    const res = await client.startReplay({
      recordingId: 'sample-rehearsal',
      speed: 2,
    });
    if (!res.ok) {
      setErrorMsg(res.error ?? 'Could not start Replay Signal Check.');
      return;
    }
    const st = await client.startSignalCheck();
    setRehearsalState(st);
    const sdk = await client.getStatus().catch(() => null);
    if (sdk) setSdkStatus(sdk);
  };

  const handleRedoSignalCheck = async () => {
    setErrorMsg(null);
    camera.clearError();
    // Stop whatever is running, clear the old result back to 0 / 60s, then start again.
    const stopped = await client.stopSignalCheck().catch(() => null);
    if (stopped) setRehearsalState(stopped);
    await stopAllActive();
    const cleared = await client.resetSignalCheck().catch(() => null);
    if (cleared) setRehearsalState(cleared);
    const mode = lastSignalCheckModeRef.current ?? (staticDemo ? 'replay' : 'live');
    if (mode === 'replay') await handleStartReplaySignalCheck();
    else await handleStartLiveSignalCheck();
  };

  const handleStopSignalCheck = async () => {
    const st = await client.stopSignalCheck().catch(() => null);
    if (st) setRehearsalState(st);
    await stopAllActive();
  };

  const handleSaveApiKey = async (
    key: string,
    mode: 'secure' | 'env' | 'session',
  ): Promise<{ ok: boolean; message: string }> => {
    try {
      if (mode === 'secure') {
        const res = await client.saveApiKeySecurely(key);
        await refreshConfigAndVault();
        return {
          ok: res.ok,
          message: res.ok
            ? 'API key encrypted and saved in OS Keychain.'
            : res.error?.message ?? 'Could not encrypt key.',
        };
      }
      await client.setApiKey(key);
      if (mode === 'env') {
        const envRes = await client.saveApiKeyToEnv();
        await refreshConfigAndVault();
        return {
          ok: envRes.ok,
          message: envRes.ok
            ? 'API key saved to local .env (gitignored).'
            : envRes.error?.message ?? 'Could not save to .env.',
        };
      }
      await refreshConfigAndVault();
      return { ok: true, message: 'API key active in memory for this run only.' };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'Failed to save API key.' };
    }
  };

  const handleRemoveSavedKey = async (): Promise<{ ok: boolean; message: string }> => {
    try {
      const res = await client.removeSavedApiKey();
      await refreshConfigAndVault();
      return {
        ok: res.ok,
        message: res.removed
          ? 'Saved key removed.'
          : 'No saved encrypted key to remove.',
      };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'Failed to remove key.' };
    }
  };

  const handleWipeAllData = async () => {
    await stopAllActive();
    await client.wipeAllData();
    const cons = await client.getConsent().catch(() => null);
    setConsent(cons);
    setSession(null);
    setRehearsalState(null);
    navigateTo('privacy');
  };

  const handleUpdateSessionMeta = (visitTitle: string, specialistNote: string) => {
    const base: RehearsalSession = session ?? {
      id: '',
      visitTitle: '',
      specialistNote: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      questions: [],
    };
    persistSession({ ...base, visitTitle, specialistNote });
  };

  const handleToggleTemplate = (tpl: QuestionTemplate) => {
    const base: RehearsalSession = session ?? {
      id: '',
      visitTitle: 'Upcoming Clinic Visit',
      specialistNote: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      questions: [],
    };
    const exists = base.questions.some((q) => q.text.trim().toLowerCase() === tpl.prompt.trim().toLowerCase());
    const nextQuestions = exists
      ? base.questions.filter((q) => q.text.trim().toLowerCase() !== tpl.prompt.trim().toLowerCase())
      : [
          ...base.questions,
          {
            id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            text: tpl.prompt,
            category: tpl.category,
            isCustom: false,
            isHardest: tpl.defaultHardest,
            voiced: false,
            voicedAt: null,
            settleSeconds: null,
            baselineBreathingBpm: null,
            baselinePulseBpm: null,
            speakPulseDeltaBpm: null,
            attempts: 0,
          },
        ];
    persistSession({ ...base, questions: nextQuestions }, true);
  };

  const handleAddCustomQuestion = (text: string, isHardest: boolean) => {
    const base: RehearsalSession = session ?? {
      id: '',
      visitTitle: 'Upcoming Clinic Visit',
      specialistNote: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      questions: [],
    };
    const nextQuestions = [
      ...base.questions,
      {
        id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        text,
        category: 'custom' as const,
        isCustom: true,
        isHardest,
        voiced: false,
        voicedAt: null,
        settleSeconds: null,
        baselineBreathingBpm: null,
        baselinePulseBpm: null,
        speakPulseDeltaBpm: null,
        attempts: 0,
      },
    ];
    persistSession({ ...base, questions: nextQuestions }, true);
  };

  const handleToggleHardest = (questionId: string) => {
    if (!session) return;
    const nextQuestions = session.questions.map((q) =>
      q.id === questionId ? { ...q, isHardest: !q.isHardest } : q,
    );
    persistSession({ ...session, questions: nextQuestions }, true);
  };

  const handleMoveQuestion = (index: number, direction: -1 | 1) => {
    if (!session) return;
    const target = index + direction;
    if (target < 0 || target >= session.questions.length) return;
    const copy = [...session.questions];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    persistSession({ ...session, questions: copy }, true);
  };

  const handleRemoveQuestion = (questionId: string) => {
    if (!session) return;
    persistSession(
      { ...session, questions: session.questions.filter((q) => q.id !== questionId) },
      true,
    );
  };

  const handleToggleRecording = async () => {
    if (recordingStatus?.recording) {
      await client.stopRecording();
    } else {
      await client.startRecording(`Live rehearsal ${new Date().toLocaleTimeString()}`);
    }
    const status = await client.getRecordingStatus().catch(() => null);
    if (status) setRecordingStatus(status);
  };

  const handleExportPdf = async (): Promise<{ ok: boolean; message: string }> => {
    if (!session) return { ok: false, message: 'No active visit session to export.' };
    const saved = await client.saveSession(session);
    setSession(saved);
    const res = await client.exportVisitCardPdf(saved.id);
    if (res.canceled) return { ok: false, message: 'PDF export canceled.' };
    if (!res.ok) return { ok: false, message: res.error ?? 'PDF export failed.' };
    return {
      ok: true,
      message:
        isElectron && res.path
          ? `Saved PDF Visit Card to ${res.path}`
          : staticDemo
            ? 'Opened print dialog—choose Save as PDF to keep a copy.'
            : 'Opened print-ready Visit Card.',
    };
  };

  const handleCopyText = async (): Promise<boolean> => {
    if (!session) return false;
    const saved = await client.saveSession(session);
    setSession(saved);
    const res = await client.copyVisitCard(saved.id);
    return res.ok;
  };

  const handleStartNewVisit = async () => {
    await stopAllActive();
    await client.resetRehearsal().catch(() => null);
    const fresh = await client.saveSession({
      visitTitle: 'New Clinic Visit',
      specialistNote: '',
      questions: [],
    });
    setSession(fresh);
    navigateTo('prepare');
  };

  const replayActive = sdkStatus?.mode === 'replay' || Boolean(sdkStatus?.replay?.active);
  const cameraActive = camera.state === 'on' || camera.state === 'starting';

  const shellThemeClass = (() => {
    if (activeTab === 'signal-check') return 'sayit-shell--sage';
    if (activeTab === 'rehearse') {
      if (rehearsalState?.phase === 'unlocked_speak') return 'sayit-shell--butter';
      if (rehearsalState?.phase === 'silent_settle' || rehearsalState?.phase === 'voiced_confirmed') {
        return 'sayit-shell--sage';
      }
      return 'sayit-shell--sky';
    }
    if (activeTab === 'visit-card') return 'sayit-shell--butter';
    return 'sayit-shell--sky';
  })();

  return (
    <div className={`sayit-shell ${shellThemeClass}`}>
      <TopBar
        activeTab={activeTab}
        onSelectTab={navigateTo}
        cameraActive={cameraActive}
        replayActive={replayActive}
        onStopActive={() => void stopAllActive()}
      />

      <main className="main-content">
        {errorMsg && (
          <div className="error-banner" role="alert">
            <span>{errorMsg}</span>
            <button
              type="button"
              className="pill-btn pill-btn--xs"
              onClick={() => {
                setErrorMsg(null);
                camera.clearError();
              }}
            >
              Dismiss
            </button>
          </div>
        )}

        <div
          key={activeTab}
          className={`route-stage route-stage--${transitionDir}`}
        >
          {activeTab === 'privacy' && (
            <ConsentPrivacyScreen
              consent={consent}
              config={config}
              keyVault={keyVault}
              isElectron={isElectron}
              onAcceptAndContinue={handleAcceptAndContinue}
              onStartJudgeReplay={() => handleStartJudgeReplay(replaySpeed)}
              onSaveApiKey={handleSaveApiKey}
              onRemoveSavedKey={handleRemoveSavedKey}
              onWipeAllData={handleWipeAllData}
            />
          )}

          {activeTab === 'prepare' && (
            <PrepareScreen
              categories={categories}
              templates={templates}
              session={session}
              saving={savingSession}
              onUpdateSessionMeta={handleUpdateSessionMeta}
              onToggleTemplate={handleToggleTemplate}
              onAddCustomQuestion={handleAddCustomQuestion}
              onToggleHardest={handleToggleHardest}
              onMoveQuestion={handleMoveQuestion}
              onRemoveQuestion={handleRemoveQuestion}
              onStartLiveRehearsal={handleStartLiveRehearsal}
              onStartJudgeReplay={() => handleStartJudgeReplay(replaySpeed)}
              onOpenSignalCheck={() => navigateTo('signal-check')}
            />
          )}

          {activeTab === 'rehearse' && (
            <RehearseScreen
              session={session}
              rehearsalState={rehearsalState}
              sdkStatus={sdkStatus}
              camera={camera}
              isElectron={isElectron}
              upperTrace={upperTrace}
              lowerTrace={lowerTrace}
              recordingStatus={recordingStatus}
              replaySpeed={replaySpeed}
              onChangeReplaySpeed={setReplaySpeed}
              replayRecordingId={replayRecordingId}
              onChangeReplayRecording={setReplayRecordingId}
              onStartLiveRehearsal={handleStartLiveRehearsal}
              onStartJudgeReplay={handleStartJudgeReplay}
              onStopAll={stopAllActive}
              onNextQuestion={(skip) => client.nextQuestion({ skip: Boolean(skip) }).then(setRehearsalState)}
              onRetryQuestion={() => client.retryQuestion().then(setRehearsalState)}
              onSelectQuestion={(idx) => client.selectQuestion(idx).then(setRehearsalState)}
              onToggleRecording={handleToggleRecording}
              onGoToVisitCard={() => navigateTo('visit-card')}
              onGoToPrepare={() => navigateTo('prepare')}
            />
          )}

          {activeTab === 'signal-check' && (
            <SignalCheckScreen
              rehearsalState={rehearsalState}
              sdkStatus={sdkStatus}
              camera={camera}
              onStartLiveSignalCheck={handleStartLiveSignalCheck}
              onStartReplaySignalCheck={handleStartReplaySignalCheck}
              onStopSignalCheck={handleStopSignalCheck}
              onRedoSignalCheck={handleRedoSignalCheck}
              signalCheckRanThisView={signalCheckRanThisView}
              previousSignalCheckNote={previousSignalCheckNote}
              errorMsg={errorMsg}
              staticDemo={staticDemo}
            />
          )}

          {activeTab === 'visit-card' && (
            <VisitCardScreen
              session={session}
              isElectron={isElectron}
              onExportPdf={handleExportPdf}
              onCopyText={handleCopyText}
              onStartNewVisit={handleStartNewVisit}
              onGoToPrepare={() => navigateTo('prepare')}
            />
          )}
        </div>
      </main>

      {/* Lightweight local camera consent modal — only shown when starting Live Camera */}
      {pendingLiveAction && (
        <div
          className="consent-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="camera-consent-title"
        >
          <div className="consent-modal">
            <span className="step-kicker mono-metric">LOCAL CAMERA CONSENT</span>
            <h2 id="camera-consent-title" className="section-heading" style={{ margin: '6px 0 10px' }}>
              Ready to use your camera locally?
            </h2>
            <p className="card-body-copy" style={{ marginBottom: 18 }}>
              SmartSpectra reads live breathing, pulse, and talking signals in memory. Zero video or images are ever saved or uploaded, and telemetry is off.
            </p>
            <div className="btn-row">
              <button
                type="button"
                className="pill-btn pill-btn--primary"
                onClick={() => void handleConfirmLiveConsent()}
              >
                I Agree &amp; Start Camera
              </button>
              <button
                type="button"
                className="pill-btn"
                onClick={() => setPendingLiveAction(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <footer className="sayit-footer no-print">
        <div className="sayit-footer-inner">
          <span className="sayit-footer-brand">
            <SayItLogo size={28} />
            <span className="sayit-footer-brand__word">SAY IT</span>
            <span className="sayit-footer-brand__note">Local-only appointment prep · Not medical advice · Telemetry off</span>
          </span>
          <span className="mono-metric">
            {isElectron ? 'Electron' : staticDemo ? 'Web Demo · Replay' : 'Web Bridge'}
          </span>
        </div>
      </footer>
    </div>
  );
}
