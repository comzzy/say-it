import React, { useEffect, useRef, useState } from 'react';
import type { RehearsalState, SayItStatus } from '../types/sayIt';
import type { CameraStreamController } from '../hooks/useCameraStream';
import { BreathingWaveform } from './BreathingWaveform';
import { Reveal } from '../hooks/useRevealOnScroll';
import { PrivateCameraTile, usePrivatePreview } from './PrivateCameraTile';

interface SignalCheckScreenProps {
  rehearsalState: RehearsalState | null;
  sdkStatus: SayItStatus | null;
  camera: CameraStreamController;
  onStartLiveSignalCheck: () => Promise<void>;
  onStartReplaySignalCheck: () => Promise<void>;
  onStopSignalCheck: () => Promise<void>;
  onRedoSignalCheck: () => Promise<void>;
  signalCheckRanThisView?: boolean;
  previousSignalCheckNote?: string | null;
  errorMsg?: string | null;
  staticDemo?: boolean;
}

export const SignalCheckScreen: React.FC<SignalCheckScreenProps> = ({
  rehearsalState,
  sdkStatus,
  camera,
  onStartLiveSignalCheck,
  onStartReplaySignalCheck,
  onStopSignalCheck,
  onRedoSignalCheck,
  signalCheckRanThisView = false,
  previousSignalCheckNote = null,
  errorMsg = null,
  staticDemo = false,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [busy, setBusy] = useState<'live' | 'replay' | 'redo' | null>(null);
  const [privatePreview, setPrivatePreview] = usePrivatePreview();

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (camera.stream) {
      el.srcObject = camera.stream;
      el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [camera.stream]);

  const check = rehearsalState?.signalCheck ?? null;
  const isActive = rehearsalState?.phase === 'signal_check' || Boolean(check?.active);
  const isReplay = sdkStatus?.mode === 'replay' || Boolean(sdkStatus?.replay?.active);

  const severity = sdkStatus?.validationSeverity ?? sdkStatus?.validation?.severity ?? 'ok';
  const bannerClass =
    severity === 'blocking'
      ? 'hint-banner hint-banner--blocking'
      : severity === 'warn'
        ? 'hint-banner hint-banner--warn'
        : 'hint-banner hint-banner--ok';

  const validationHint =
    sdkStatus?.validation?.hint ??
    sdkStatus?.validationHint ??
    'Face your camera in steady light, or run Signal Check with Judge Replay.';

  const checkEnded = Boolean(check) && !isActive;
  const showRedo =
    busy === null &&
    (Boolean(check?.done) || checkEnded || (Boolean(errorMsg) && signalCheckRanThisView));

  const elapsed = Math.min(Math.round(check?.elapsedSeconds ?? 0), check?.durationSeconds ?? 60);
  const duration = check?.durationSeconds ?? 60;
  const fpsDisplay = check?.fps ?? sdkStatus?.fps ?? (camera.fps > 0 ? camera.fps : null);

  const handleLive = async () => {
    setBusy('live');
    try {
      await onStartLiveSignalCheck();
    } finally {
      setBusy(null);
    }
  };

  const handleRedo = async () => {
    setBusy('redo');
    try {
      await onRedoSignalCheck();
    } finally {
      setBusy(null);
    }
  };

  const handleReplay = async () => {
    setBusy('replay');
    try {
      await onStartReplaySignalCheck();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-labelledby="signal-check-heading" className="screen-stack">
      <div className="screen-header">
        <span className="step-kicker mono-metric">STEP 04 · SIGNAL CHECK</span>
        <h1 id="signal-check-heading" className="display-title display-title--sage">
          60-SECOND SIGNAL CHECK
        </h1>
        <p className="editorial-subtitle">
          Verify live breathing waveform, pulse lock, and talking detection before you rehearse.
        </p>
      </div>

      {/* Controls & Framing */}
      <div className="surface-card surface-card--sage">
        <div className="signal-controls-row">
          <div className="camera-frame camera-frame--compact">
            {isReplay ? (
              <div className="camera-placeholder">
                <span className="badge badge--sky">Replay Trace</span>
                <span className="muted-caption">No camera required</span>
              </div>
            ) : camera.stream ? (
              <PrivateCameraTile
                videoRef={videoRef}
                privatePreview={privatePreview}
                onChangePrivatePreview={setPrivatePreview}
              />
            ) : (
              <div className="camera-placeholder">
                <span className="badge">Camera Off</span>
                <span className="muted-caption">Stays in memory</span>
              </div>
            )}
          </div>

          <div className="signal-controls-meta">
            <div className="btn-row">
              {!staticDemo && (
                <button
                  type="button"
                  className="pill-btn pill-btn--primary"
                  onClick={handleLive}
                  disabled={busy !== null}
                >
                  {busy === 'live' ? 'Starting…' : 'Start Live 60s Check'}
                </button>
              )}
              <button
                type="button"
                className={`pill-btn ${staticDemo ? 'pill-btn--primary' : 'pill-btn--sky'}`}
                onClick={handleReplay}
                disabled={busy !== null}
              >
                {busy === 'replay' ? 'Starting Replay…' : 'Run Check with Judge Replay'}
              </button>
              {isActive && (
                <button type="button" className="pill-btn pill-btn--danger" onClick={onStopSignalCheck}>
                  Stop Check
                </button>
              )}
              {showRedo && (
                <button
                  type="button"
                  className="pill-btn pill-btn--primary"
                  onClick={handleRedo}
                  disabled={busy !== null}
                >
                  {busy === 'redo' ? 'Restarting…' : 'Redo 60s check ↺'}
                </button>
              )}
            </div>

            <div className="btn-row" style={{ gap: 8 }}>
              <span className="badge">{isReplay ? 'Replay Source' : 'Live Camera'}</span>
              <span className={`badge mono-metric ${check?.done ? 'badge--sage' : 'badge--butter'}`}>
                {String(elapsed).padStart(2, '0')} / {duration}s {check?.done ? '✓' : ''}
              </span>
            </div>

            <div className={bannerClass}>
              <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5 }}>{validationHint}</p>
            </div>

            {previousSignalCheckNote && !check && (
              <p className="muted-caption" style={{ margin: 0 }} role="note">
                {previousSignalCheckNote}
              </p>
            )}

            {staticDemo && (
              <p className="muted-caption" style={{ margin: 0 }}>
                Web demo mode: click <strong>Run Check with Judge Replay</strong> to stream the bundled SmartSpectra numeric trace—no camera or API key needed.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Live Waveform */}
      <Reveal>
        <BreathingWaveform
          upperTrace={check?.upperTrace ?? []}
          lowerTrace={check?.lowerTrace ?? []}
          title="Rolling Breathing Waveform"
          height={160}
        />
      </Reveal>

      {/* 6 Ink-Bordered Metric Tiles */}
      <Reveal delayMs={80}>
        <div className="metric-grid">
          <div className="metric-tile">
            <span className="metric-label">Breathing Rate</span>
            <span className="metric-value mono-metric">
              {check?.breathingBpm !== null && check?.breathingBpm !== undefined
                ? `${check.breathingBpm.toFixed(1)} bpm`
                : '—'}
            </span>
            <span className="metric-meta">{check?.breathingStable ? 'stable ✓' : 'warming'}</span>
          </div>

          <div className="metric-tile">
            <span className="metric-label">Pulse Rate</span>
            <span className="metric-value mono-metric">
              {check?.pulseBpm !== null && check?.pulseBpm !== undefined
                ? `${Math.round(check.pulseBpm)} bpm`
                : '—'}
            </span>
            <span className="metric-meta">{check?.pulseStable ? 'stable ✓' : 'warming'}</span>
          </div>

          <div className="metric-tile">
            <span className="metric-label">Talking</span>
            <span className="metric-value">{check?.talking ? 'Detected' : 'Silent'}</span>
            <span className="metric-meta">{check?.talking ? 'Speech active ●' : 'Listening'}</span>
          </div>

          <div className="metric-tile">
            <span className="metric-label">Blinking</span>
            <span className="metric-value">{check?.blinking ? 'Detected' : 'Open'}</span>
            <span className="metric-meta">Face landmarks</span>
          </div>

          <div className="metric-tile">
            <span className="metric-label">Camera FPS</span>
            <span className="metric-value mono-metric">
              {fpsDisplay && fpsDisplay > 0 ? fpsDisplay.toFixed(1) : '—'}
            </span>
            <span className="metric-meta mono-metric">Packets: {check?.packetsReceived ?? 0}</span>
          </div>

          <div className="metric-tile">
            <span className="metric-label">Progress</span>
            <span className="metric-value mono-metric">
              {String(elapsed).padStart(2, '0')} / {duration}s
            </span>
            <span className="metric-meta">
              {check?.done ? 'Complete ✓' : isActive ? 'Streaming' : 'Idle'}
            </span>
          </div>
        </div>
      </Reveal>
    </section>
  );
};
