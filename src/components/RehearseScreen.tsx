import React, { useEffect, useRef, useState } from 'react';
import type {
  RecordingRunStatus,
  RehearsalSession,
  RehearsalState,
  ReplaySpeedOption,
  SayItStatus,
  TraceSample,
} from '../types/sayIt';
import type { CameraStreamController } from '../hooks/useCameraStream';
import { BreathingWaveform } from './BreathingWaveform';
import { Illustration } from './Illustration';
import { Reveal } from '../hooks/useRevealOnScroll';
import { PrivateCameraTile, usePrivatePreview } from './PrivateCameraTile';

interface RehearseScreenProps {
  session: RehearsalSession | null;
  rehearsalState: RehearsalState | null;
  sdkStatus: SayItStatus | null;
  camera: CameraStreamController;
  isElectron: boolean;
  upperTrace: TraceSample[];
  lowerTrace: TraceSample[];
  recordingStatus: RecordingRunStatus | null;
  replaySpeed: ReplaySpeedOption;
  onChangeReplaySpeed: (speed: ReplaySpeedOption) => void;
  replayRecordingId: string;
  onChangeReplayRecording: (id: string) => void;
  onStartLiveRehearsal: () => Promise<void>;
  onStartJudgeReplay: (speed: ReplaySpeedOption) => Promise<void>;
  onStopAll: () => Promise<void>;
  onNextQuestion: (skip?: boolean) => Promise<void>;
  onRetryQuestion: () => Promise<void>;
  onSelectQuestion: (index: number) => Promise<void>;
  onToggleRecording: () => Promise<void>;
  onGoToVisitCard: () => void;
  onGoToPrepare: () => void;
}

const SPEED_OPTIONS: ReplaySpeedOption[] = [1, 2, 4];

const REPLAY_TRACES: { id: string; label: string; title: string }[] = [
  {
    id: 'sample-rehearsal',
    label: 'Guided sample (full rehearsal)',
    title: 'Bundled guided sample trace: warm-up, settle, speak and Voiced ✓',
  },
  {
    id: 'live-macbook-2026-12-27',
    label: 'Live MacBook Air trace',
    title: 'Real live SmartSpectra numeric trace recorded on the MacBook Air on 27 Dec 2026',
  },
];

export const RehearseScreen: React.FC<RehearseScreenProps> = ({
  session,
  rehearsalState,
  sdkStatus,
  camera,
  isElectron,
  upperTrace,
  lowerTrace,
  recordingStatus,
  replaySpeed,
  onChangeReplaySpeed,
  replayRecordingId,
  onChangeReplayRecording,
  onStartLiveRehearsal,
  onStartJudgeReplay,
  onStopAll,
  onNextQuestion,
  onRetryQuestion,
  onSelectQuestion,
  onToggleRecording,
  onGoToVisitCard,
  onGoToPrepare,
}) => {
  const videoPreviewRef = useRef<HTMLVideoElement | null>(null);
  const [busy, setBusy] = useState<'live' | 'replay' | 'record' | 'restart' | null>(null);
  const [privatePreview, setPrivatePreview] = usePrivatePreview();

  useEffect(() => {
    const el = videoPreviewRef.current;
    if (!el) return;
    if (camera.stream) {
      el.srcObject = camera.stream;
      el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [camera.stream]);

  const phase = rehearsalState?.phase ?? 'idle';
  const isReplay = sdkStatus?.mode === 'replay' || Boolean(sdkStatus?.replay?.active);
  const isLiveRunning = camera.state === 'on' || (Boolean(sdkStatus?.sessionActive) && !isReplay);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if ((e.key === ' ' || e.key === 'Enter') && phase === 'voiced_confirmed') {
        e.preventDefault();
        onNextQuestion(false);
      } else if ((e.key === 'r' || e.key === 'R') && (phase === 'voiced_confirmed' || phase === 'unlocked_speak')) {
        e.preventDefault();
        onRetryQuestion();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [phase, onNextQuestion, onRetryQuestion]);

  const severity = sdkStatus?.validationSeverity ?? sdkStatus?.validation?.severity ?? 'ok';
  const bannerClass =
    severity === 'blocking'
      ? 'hint-banner hint-banner--blocking'
      : severity === 'warn'
        ? 'hint-banner hint-banner--warn'
        : 'hint-banner hint-banner--ok';

  const coachingHint =
    sdkStatus?.validation?.hint ??
    sdkStatus?.validationHint ??
    rehearsalState?.hint ??
    'Start Live Rehearsal with your camera, or run 1-Click Judge Replay.';

  const measuredFps = sdkStatus?.fps ?? (camera.fps > 0 ? camera.fps : null);
  const connectionMode = isReplay ? 'Replay' : isElectron ? 'Desktop' : 'Web';

  const currentQ = rehearsalState?.currentQuestion ?? null;
  const railQuestions = rehearsalState?.questions?.length
    ? rehearsalState.questions
    : (session?.questions ?? []).map((q, idx, arr) => ({
        index: idx,
        total: arr.length,
        id: q.id,
        text: q.text,
        category: q.category,
        isHardest: q.isHardest,
        voiced: q.voiced,
        voicedAt: q.voicedAt,
        attempts: q.attempts,
      }));

  const breathCycleSec =
    rehearsalState?.signals?.breathingBpm &&
    rehearsalState.signals.breathingBpm >= 6 &&
    rehearsalState.signals.breathingBpm <= 30
      ? Math.round((60 / rehearsalState.signals.breathingBpm) * 10) / 10
      : 4.8;

  const handleStartLive = async () => {
    setBusy('live');
    try {
      await onStartLiveRehearsal();
    } finally {
      setBusy(null);
    }
  };

  const handleStartReplay = async () => {
    setBusy('replay');
    try {
      await onStartJudgeReplay(replaySpeed);
    } finally {
      setBusy(null);
    }
  };

  const handleRecord = async () => {
    setBusy('record');
    try {
      await onToggleRecording();
    } finally {
      setBusy(null);
    }
  };

  const handleRestartLive = async () => {
    setBusy('restart');
    try {
      await onStopAll();
      await onStartLiveRehearsal();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-labelledby="rehearse-heading" className="screen-stack">
      <div className="screen-header">
        <span className="step-kicker mono-metric">STEP 03 · REHEARSE</span>
        <h1 id="rehearse-heading" className="display-title display-title--sage">
          REHEARSE OUT LOUD
        </h1>
        <p className="editorial-subtitle">
          Settle your breath until your question unlocks—breathing scoring pauses while you speak it out loud.
        </p>
      </div>

      {/* Top Status Strip */}
      <div className="status-strip">
        <div className="camera-frame" aria-label={isReplay ? 'Judge Replay Mode' : 'Live camera preview'}>
          {isReplay ? (
            <div className="camera-placeholder camera-placeholder--replay">
              <Illustration name="speak" decorative className="replay-illo" />
              <span className="badge badge--sky">Replay Mode</span>
              <span className="muted-caption">
                {sdkStatus?.replay?.recordingId === 'live-macbook-2026-12-27'
                  ? 'Live MacBook Air trace · Numeric only · No video'
                  : 'Numeric trace · No video'}
              </span>
            </div>
          ) : camera.stream ? (
            <PrivateCameraTile
              videoRef={videoPreviewRef}
              privatePreview={privatePreview}
              onChangePrivatePreview={setPrivatePreview}
            />
          ) : (
            <div className="camera-placeholder">
              <span className="badge">Camera Off</span>
              <span className="muted-caption">Frames stay in memory</span>
            </div>
          )}
        </div>

        <div className={bannerClass}>
          <div className="btn-row btn-row--between" style={{ gap: 8 }}>
            <div className="btn-row" style={{ gap: 8 }}>
              <span className="badge badge--sky">{connectionMode}</span>
              <span className="badge mono-metric">
                FPS {measuredFps !== null ? measuredFps.toFixed(1) : '—'}
              </span>
              {rehearsalState?.signals?.breathingBpm !== null &&
                rehearsalState?.signals?.breathingBpm !== undefined && (
                  <span
                    className={`badge mono-metric ${rehearsalState.signals.breathingStable ? 'badge--sage' : 'badge--butter'}`}
                  >
                    {rehearsalState.signals.breathingBpm.toFixed(1)} bpm breath
                  </span>
                )}
              {rehearsalState?.signals?.pulseBpm !== null &&
                rehearsalState?.signals?.pulseBpm !== undefined && (
                  <span className="badge mono-metric">
                    {Math.round(rehearsalState.signals.pulseBpm)} bpm pulse
                  </span>
                )}
            </div>

            <div className="btn-row" style={{ gap: 8 }}>
              {isLiveRunning && !isReplay && (
                <button
                  type="button"
                  className={`pill-btn pill-btn--sm ${recordingStatus?.recording ? 'pill-btn--danger' : 'pill-btn--butter'}`}
                  onClick={handleRecord}
                  disabled={busy === 'record'}
                >
                  {recordingStatus?.recording
                    ? `Stop Trace (${recordingStatus.sampleCount})`
                    : 'Record Trace'}
                </button>
              )}
              {(isLiveRunning || isReplay || phase !== 'idle') && (
                <>
                  <button
                    type="button"
                    className="pill-btn pill-btn--sm pill-btn--sage"
                    onClick={handleRestartLive}
                    disabled={busy === 'restart' || busy === 'live'}
                  >
                    {busy === 'restart' ? 'Restarting…' : 'Restart Live ↺'}
                  </button>
                  <button
                    type="button"
                    className="pill-btn pill-btn--sm"
                    onClick={() => void onStopAll()}
                    disabled={busy === 'restart'}
                  >
                    Stop
                  </button>
                </>
              )}
            </div>
          </div>

          <p className="coaching-line">{coachingHint}</p>
        </div>
      </div>

      <div className="grid-rehearse">
        {/* Center Stage */}
        <div aria-live="polite" aria-atomic="true">
          {phase === 'idle' || phase === 'signal_check' ? (
            <div className="surface-card surface-card--butter idle-card">
              <div className="idle-card__copy">
                <span className="step-kicker mono-metric">READY TO REHEARSE</span>
                <h2 className="section-heading" style={{ marginTop: 6, marginBottom: 10 }}>
                  {session?.visitTitle?.trim() || 'Your Visit Questions'}
                </h2>
                <p className="card-body-copy">
                  {railQuestions.length > 0
                    ? `${railQuestions.length} question${railQuestions.length === 1 ? '' : 's'} queued. Start Live Rehearsal or test immediately with 1-Click Judge Replay.`
                    : 'Add questions on Prepare, or test immediately with 1-Click Judge Replay.'}
                </p>

                <div className="btn-row" style={{ marginBottom: 18 }}>
                  <span className="step-kicker mono-metric">REPLAY SPEED</span>
                  {SPEED_OPTIONS.map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      className={`pill-btn pill-btn--xs mono-metric${replaySpeed === sp ? ' pill-btn--ink' : ''}`}
                      onClick={() => onChangeReplaySpeed(sp)}
                    >
                      {sp}x
                    </button>
                  ))}
                </div>

                <div className="btn-row" style={{ marginBottom: 18 }} role="group" aria-label="Judge Replay trace">
                  <span className="step-kicker mono-metric">REPLAY TRACE</span>
                  {REPLAY_TRACES.map((trace) => (
                    <button
                      key={trace.id}
                      type="button"
                      title={trace.title}
                      aria-pressed={replayRecordingId === trace.id}
                      className={`pill-btn pill-btn--xs${replayRecordingId === trace.id ? ' pill-btn--ink' : ''}`}
                      onClick={() => onChangeReplayRecording(trace.id)}
                    >
                      {trace.label}
                    </button>
                  ))}
                </div>

                <div className="btn-row">
                  <button
                    type="button"
                    className="pill-btn pill-btn--primary"
                    onClick={handleStartLive}
                    disabled={railQuestions.length === 0 || busy !== null}
                  >
                    {busy === 'live' ? 'Starting…' : 'Start Live Rehearsal'}
                  </button>
                  <button
                    type="button"
                    className="pill-btn pill-btn--sky"
                    onClick={handleStartReplay}
                    disabled={busy !== null}
                  >
                    {busy === 'replay' ? 'Starting Replay…' : `1-Click Judge Replay (${replaySpeed}x)`}
                  </button>
                  {railQuestions.length === 0 && (
                    <button type="button" className="pill-btn" onClick={onGoToPrepare}>
                      Pick Questions →
                    </button>
                  )}
                </div>
              </div>
              <div className="idle-card__art">
                <Illustration name="speak" decorative />
              </div>
            </div>
          ) : phase === 'warming_up' && rehearsalState ? (() => {
            const warmupDone =
              rehearsalState.warmupSecondsRemaining <= 0 || rehearsalState.breathingWarmupComplete;
            return (
            <div
              className={`surface-card ${warmupDone ? 'surface-card--sage' : 'surface-card--sky'} phase-enter`}
              key="phase-warming"
            >
              <div className="btn-row btn-row--between" style={{ marginBottom: 12 }}>
                <span className={`badge ${warmupDone ? 'badge--sage' : 'badge--sky'}`}>
                  {warmupDone ? 'Phase 0 · Calibration Complete ✓' : 'Phase 0 · SmartSpectra Warm-Up'}
                </span>
                <span className="mono-metric step-kicker">
                  {warmupDone ? 'Done ✓' : `${Math.ceil(rehearsalState.warmupSecondsRemaining)}s left`}
                </span>
              </div>
              <h2 className="section-heading" style={{ marginBottom: 8 }}>
                {warmupDone
                  ? 'Calibration complete ✓ — locking steady breath'
                  : 'Calibrating breathing & pulse…'}
              </h2>
              <p className="card-body-copy">
                {warmupDone
                  ? 'Breathing and pulse calibration is done. Hold still and take one slow, steady breath so your first question unlocks.'
                  : 'Sit comfortably facing the camera in steady light (~12s pulse lock, ~30s breathing stability).'}
              </p>

              <div className="progress-track" style={{ marginBottom: 16 }}>
                <div
                  className={`progress-fill ${warmupDone ? 'progress-fill--sage' : 'progress-fill--sky'}`}
                  style={{ width: `${Math.round(rehearsalState.warmupProgress * 100)}%` }}
                />
              </div>

              <div className="btn-row">
                <span className={`badge ${rehearsalState.pulseWarmupComplete ? 'badge--sage' : ''}`}>
                  {rehearsalState.pulseWarmupComplete ? 'Pulse Ready ✓' : 'Pulse (~12s)'}
                </span>
                <span className={`badge ${rehearsalState.breathingWarmupComplete ? 'badge--sage' : ''}`}>
                  {rehearsalState.breathingWarmupComplete ? 'Breath Ready ✓' : 'Breath (~30s)'}
                </span>
                <span className={`badge ${rehearsalState.signals.breathingStable ? 'badge--sage' : 'badge--butter'}`}>
                  {rehearsalState.signals.breathingStable ? 'Stable Lock ✓' : 'Settling'}
                </span>
              </div>
            </div>
            );
          })() : phase === 'silent_settle' && rehearsalState ? (
            <div className="surface-card surface-card--sage phase-enter" key="phase-settle">
              <div className="btn-row btn-row--between" style={{ marginBottom: 14 }}>
                <span className="badge badge--sage">Phase 1 · Silent Settle</span>
                <div className="btn-row" style={{ gap: 8 }}>
                  {currentQ?.isHardest && <span className="badge badge--blush">Hardest</span>}
                  <span
                    className={`badge mono-metric ${rehearsalState.signals.breathingStable ? 'badge--sage' : 'badge--butter'}`}
                  >
                    Conf{' '}
                    {rehearsalState.signals.breathingConfidence !== null
                      ? Math.round(rehearsalState.signals.breathingConfidence)
                      : '—'}
                  </span>
                </div>
              </div>

              <div className="settle-header">
                <div
                  className="breath-ring"
                  style={{ ['--breath-cycle' as string]: `${breathCycleSec}s` }}
                  aria-hidden="true"
                >
                  <div className="breath-ring-outer" />
                  <div className="breath-ring-core mono-metric">
                    {rehearsalState.signals.breathingBpm !== null
                      ? Math.round(rehearsalState.signals.breathingBpm)
                      : '···'}
                  </div>
                </div>
                <div style={{ flex: 1 }}>
                  <span className="step-kicker mono-metric">STAY SILENT UNTIL STEADY</span>
                  <p className="locked-question-preview">
                    “{currentQ?.text ?? 'Preparing question…'}”
                  </p>
                </div>
              </div>

              <div style={{ margin: '18px 0 14px' }}>
                <div className="btn-row btn-row--between" style={{ marginBottom: 6 }}>
                  <span className="step-kicker mono-metric">
                    SETTLE {rehearsalState.settleSeconds.toFixed(1)}s / {rehearsalState.settleTargetSeconds}s
                  </span>
                  <span className="step-kicker mono-metric">
                    {Math.round(rehearsalState.settleProgress * 100)}%
                  </span>
                </div>
                <div className="progress-track">
                  <div
                    className="progress-fill progress-fill--sage"
                    style={{ width: `${Math.round(rehearsalState.settleProgress * 100)}%` }}
                  />
                </div>
              </div>

              {rehearsalState.settleInterrupted && (
                <p className="badge badge--blush" style={{ marginBottom: 12 }}>
                  Settle reset: {rehearsalState.hint}
                </p>
              )}

              <BreathingWaveform
                upperTrace={upperTrace}
                lowerTrace={lowerTrace}
                title="Live Breathing Trace"
                height={112}
              />
            </div>
          ) : phase === 'unlocked_speak' && rehearsalState ? (
            <div className="surface-card surface-card--butter unlock-reveal" key={`phase-speak-${currentQ?.id ?? ''}`}>
              <div className="btn-row btn-row--between" style={{ marginBottom: 12 }}>
                <span className="badge badge--butter">Phase 2 · Say It Out Loud</span>
                <span className="badge badge--sage">Breath scoring paused</span>
              </div>

              {currentQ?.isHardest && (
                <span className="badge badge--blush" style={{ marginBottom: 8 }}>
                  Hardest Question
                </span>
              )}

              <p className="spoken-question">“{currentQ?.text}”</p>

              <div style={{ marginBottom: 16 }}>
                <div className="btn-row btn-row--between" style={{ marginBottom: 6 }}>
                  <span className="step-kicker mono-metric">
                    SPEECH {rehearsalState.voicedSpeechSeconds.toFixed(1)}s /{' '}
                    {rehearsalState.voicedSpeechTargetSeconds.toFixed(1)}s
                  </span>
                  <span className={`badge ${rehearsalState.signals.talking ? 'badge--sage' : ''}`}>
                    {rehearsalState.signals.talking ? 'Speaking ●' : 'Listening…'}
                  </span>
                </div>
                <div className="progress-track">
                  <div
                    className="progress-fill progress-fill--sage"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          (rehearsalState.voicedSpeechSeconds /
                            Math.max(rehearsalState.voicedSpeechTargetSeconds, 0.1)) *
                            100,
                        ),
                      )}%`,
                    }}
                  />
                </div>
              </div>

              <div className="btn-row btn-row--between">
                <div className="btn-row" style={{ gap: 8 }}>
                  <span className="badge mono-metric">
                    Pulse{' '}
                    {rehearsalState.baselinePulseBpm !== null
                      ? `${Math.round(rehearsalState.baselinePulseBpm)} bpm`
                      : '—'}
                  </span>
                  <span className="badge badge--sky mono-metric">
                    Shift{' '}
                    {rehearsalState.pulseDeltaBpm !== null
                      ? `${rehearsalState.pulseDeltaBpm >= 0 ? '+' : ''}${rehearsalState.pulseDeltaBpm.toFixed(1)}`
                      : '—'}
                  </span>
                </div>

                <div className="btn-row" style={{ gap: 8 }}>
                  <button type="button" className="pill-btn pill-btn--sm" onClick={() => onRetryQuestion()}>
                    Re-Settle (R)
                  </button>
                  <button type="button" className="pill-btn pill-btn--sm" onClick={() => onNextQuestion(true)}>
                    Skip
                  </button>
                </div>
              </div>
            </div>
          ) : phase === 'voiced_confirmed' && rehearsalState ? (
            <div className="surface-card surface-card--sage phase-enter" key={`phase-voiced-${currentQ?.id ?? ''}`}>
              <div className="btn-row btn-row--between" style={{ marginBottom: 14 }}>
                <span className="voiced-stamp stamp-settle mono-metric">VOICED ✓</span>
                <span className="badge mono-metric">
                  Attempt #{rehearsalState.lastVoiced?.attempts ?? rehearsalState.attempts}
                </span>
              </div>

              <p className="spoken-question" style={{ marginTop: 6 }}>
                “{currentQ?.text}”
              </p>

              <div className="btn-row" style={{ marginBottom: 20, gap: 8 }}>
                <span className="badge badge--sage mono-metric">
                  Settled{' '}
                  {rehearsalState.lastVoiced?.settleSeconds !== null &&
                  rehearsalState.lastVoiced?.settleSeconds !== undefined
                    ? `${rehearsalState.lastVoiced.settleSeconds.toFixed(1)}s`
                    : '—'}
                </span>
                <span className="badge badge--sky mono-metric">
                  Shift{' '}
                  {rehearsalState.lastVoiced?.speakPulseDeltaBpm !== null &&
                  rehearsalState.lastVoiced?.speakPulseDeltaBpm !== undefined
                    ? `${rehearsalState.lastVoiced.speakPulseDeltaBpm >= 0 ? '+' : ''}${rehearsalState.lastVoiced.speakPulseDeltaBpm.toFixed(1)} bpm`
                    : '—'}
                </span>
                <span className="badge mono-metric">
                  Spoke {(rehearsalState.lastVoiced?.voicedSpeechSeconds ?? 2.5).toFixed(1)}s
                </span>
              </div>

              <div className="btn-row">
                <button
                  type="button"
                  className="pill-btn pill-btn--primary"
                  onClick={() => onNextQuestion(false)}
                >
                  {currentQ && currentQ.index + 1 >= currentQ.total
                    ? 'Finish Rehearsal (Space)'
                    : 'Next Question (Space)'}
                </button>
                <button type="button" className="pill-btn" onClick={() => onRetryQuestion()}>
                  Practice Again (R)
                </button>
                <button type="button" className="pill-btn pill-btn--butter" onClick={onGoToVisitCard}>
                  Open Visit Card
                </button>
              </div>
            </div>
          ) : (
            <div className="surface-card surface-card--sage phase-enter" key="phase-complete">
              <span className="voiced-stamp stamp-settle mono-metric" style={{ marginBottom: 14 }}>
                REHEARSAL COMPLETE ✓
              </span>
              <h2 className="section-heading" style={{ marginBottom: 10 }}>
                {rehearsalState?.voicedCount ?? 0} of {railQuestions.length} questions voiced out loud
              </h2>
              <p className="card-body-copy">
                Your printable Visit Card is ready for the exam room.
              </p>
              <div className="btn-row">
                <button type="button" className="pill-btn pill-btn--primary" onClick={onGoToVisitCard}>
                  View Visit Card →
                </button>
                <button type="button" className="pill-btn" onClick={onStopAll}>
                  Stop Camera / Replay
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right: Question Progress Rail */}
        <Reveal as="div">
          <aside className="surface-card surface-card--white">
            <div className="btn-row btn-row--between" style={{ marginBottom: 14 }}>
              <span className="step-kicker mono-metric">SESSION PROGRESS</span>
              <span className="badge badge--sage mono-metric">
                {rehearsalState?.voicedCount ?? railQuestions.filter((q) => q.voiced).length} / {railQuestions.length}
              </span>
            </div>

            <ol className="queue-list">
              {railQuestions.map((q) => {
                const isActive = currentQ?.id === q.id && phase !== 'idle' && phase !== 'completed';
                return (
                  <li
                    key={q.id}
                    className={`queue-item${isActive ? ' queue-item--active' : q.voiced ? ' queue-item--voiced' : ''}`}
                  >
                    <div className="btn-row btn-row--between" style={{ gap: 6 }}>
                      <span className="step-kicker mono-metric">
                        #{String(q.index + 1).padStart(2, '0')} {isActive ? '· ACTIVE' : ''}
                      </span>
                      <div className="btn-row" style={{ gap: 6 }}>
                        {q.voiced && <span className="badge badge--sage">Voiced ✓</span>}
                        {q.isHardest && <span className="badge badge--blush">Hardest</span>}
                      </div>
                    </div>
                    <p className="queue-item__text">{q.text}</p>
                    {phase !== 'idle' && phase !== 'completed' && !isActive && (
                      <button
                        type="button"
                        className="pill-btn pill-btn--xs"
                        style={{ alignSelf: 'flex-start' }}
                        onClick={() => onSelectQuestion(q.index)}
                      >
                        Practice Next
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>

            <p className="shortcut-hint mono-metric">
              Esc stop · Space next · R retry
            </p>
          </aside>
        </Reveal>
      </div>
    </section>
  );
};
