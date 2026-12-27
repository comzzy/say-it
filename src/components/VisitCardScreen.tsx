import React, { useMemo, useState } from 'react';
import { Illustration } from './Illustration';
import { SayItLogo } from './SayItLogo';
import { Reveal } from '../hooks/useRevealOnScroll';
import type { RehearsalSession } from '../types/sayIt';

interface VisitCardScreenProps {
  session: RehearsalSession | null;
  isElectron: boolean;
  onExportPdf: () => Promise<{ ok: boolean; message: string }>;
  onCopyText: () => Promise<boolean>;
  onStartNewVisit: () => Promise<void>;
  onGoToPrepare: () => void;
}

export const VisitCardScreen: React.FC<VisitCardScreenProps> = ({
  session,
  isElectron,
  onExportPdf,
  onCopyText,
  onStartNewVisit,
  onGoToPrepare,
}) => {
  const [copied, setCopied] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<'pdf' | 'copy' | 'new' | null>(null);

  const snapshot = useMemo(() => {
    const qs = session?.questions ?? [];
    const voiced = qs.filter((q) => q.voiced);
    const breathVals = qs
      .map((q) => q.baselineBreathingBpm)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const pulseVals = qs
      .map((q) => q.baselinePulseBpm)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const avg = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
    return {
      total: qs.length,
      voicedCount: voiced.length,
      avgBaselineBreath: avg(breathVals),
      avgBaselinePulse: avg(pulseVals),
    };
  }, [session]);

  const handleExportPdf = async () => {
    setBusy('pdf');
    setExportNotice(null);
    try {
      const res = await onExportPdf();
      setExportNotice(res.message);
    } finally {
      setBusy(null);
    }
  };

  const handleCopy = async () => {
    setBusy('copy');
    try {
      const ok = await onCopyText();
      if (ok) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2400);
      } else {
        setExportNotice('Could not access clipboard. Try Print / Save as PDF instead.');
      }
    } finally {
      setBusy(null);
    }
  };

  const handleNewVisit = async () => {
    setBusy('new');
    try {
      await onStartNewVisit();
    } finally {
      setBusy(null);
    }
  };

  const dateLabel = session?.updatedAt
    ? new Date(session.updatedAt).toLocaleDateString(undefined, {
        weekday: 'short',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
    : new Date().toLocaleDateString();

  return (
    <section aria-labelledby="visit-card-heading" className="screen-stack">
      <div className="visit-intro no-print">
        <div className="visit-intro__copy">
          <span className="step-kicker mono-metric">STEP 05 · VISIT CARD</span>
          <h1 id="visit-card-heading" className="display-title display-title--butter">
            YOUR VISIT CARD
          </h1>
          <p className="editorial-subtitle">
            A clean, printable sheet for your appointment—with space for your clinician&apos;s answers.
          </p>

          <div className="btn-row">
            <button
              type="button"
              className="pill-btn pill-btn--primary"
              onClick={handleExportPdf}
              disabled={!session || session.questions.length === 0 || busy !== null}
            >
              {busy === 'pdf'
                ? 'Preparing PDF…'
                : isElectron
                  ? 'Export PDF'
                  : 'Print / Save PDF'}
            </button>

            <button
              type="button"
              className="pill-btn pill-btn--butter"
              onClick={handleCopy}
              disabled={!session || session.questions.length === 0 || busy !== null}
            >
              {copied ? 'Copied ✓' : 'Copy Text'}
            </button>

            <button
              type="button"
              className="pill-btn"
              onClick={handleNewVisit}
              disabled={busy !== null}
            >
              New Visit
            </button>
          </div>

          {exportNotice && (
            <p role="status" className="drawer-notice">
              {exportNotice}
            </p>
          )}
        </div>

        <div className="visit-intro__art" aria-hidden="true">
          <Illustration name="clinic" decorative />
        </div>
      </div>

      {/* Editorial Visit Card Sheet */}
      {!session || session.questions.length === 0 ? (
        <div className="surface-card surface-card--butter">
          <span className="step-kicker mono-metric">EMPTY CARD</span>
          <p style={{ margin: '10px 0 18px', fontSize: 15.5 }}>
            Add questions on Prepare to build your printable Visit Card.
          </p>
          <button type="button" className="pill-btn pill-btn--primary" onClick={onGoToPrepare}>
            Go to Prepare →
          </button>
        </div>
      ) : (
        <Reveal>
          <article className="visit-card-sheet" aria-label="Printable Visit Card">
            <div className="visit-card-sheet__header">
              <div>
                <span className="visit-card-brand">
                  <SayItLogo size={40} title="Say It logo" />
                  <span className="visit-card-brand__word">SAY IT</span>
                  <span className="visit-card-brand__sep" aria-hidden="true">·</span>
                  <span className="visit-card-brand__kind mono-metric">VISIT CARD</span>
                </span>
                <h2 style={{ margin: '4px 0 4px', fontSize: 26 }}>
                  {session.visitTitle?.trim() || 'Upcoming Clinic Visit'}
                </h2>
                {session.specialistNote?.trim() && (
                  <p style={{ margin: 0, fontSize: 15, color: 'var(--ink-soft)' }}>
                    {session.specialistNote}
                  </p>
                )}
              </div>

              <div className="visit-card-sheet__meta">
                <span className="mono-metric">{dateLabel}</span>
                <span className="badge badge--sage mono-metric">
                  {snapshot.voicedCount} / {snapshot.total} Voiced ✓
                </span>
              </div>
            </div>

            <div className="visit-snapshot-bar">
              <span className="badge badge--sage">
                Voiced Out Loud: <strong className="mono-metric">{snapshot.voicedCount}/{snapshot.total}</strong>
              </span>
              {snapshot.avgBaselineBreath !== null && (
                <span className="badge">
                  Calm Breath: <strong className="mono-metric">{snapshot.avgBaselineBreath.toFixed(1)} bpm</strong>
                </span>
              )}
              {snapshot.avgBaselinePulse !== null && (
                <span className="badge">
                  Calm Pulse: <strong className="mono-metric">{Math.round(snapshot.avgBaselinePulse)} bpm</strong>
                </span>
              )}
            </div>

            <div className="visit-card-questions">
              {session.questions.map((q, idx) => (
                <div key={q.id} className="visit-card-question">
                  <div className="btn-row btn-row--between" style={{ marginBottom: 8 }}>
                    <span className="step-kicker mono-metric">QUESTION {String(idx + 1).padStart(2, '0')}</span>
                    <div className="btn-row" style={{ gap: 6 }}>
                      {q.isHardest && <span className="badge badge--blush">Hardest</span>}
                      <span className={`badge ${q.voiced ? 'badge--sage' : 'badge--butter'}`}>
                        {q.voiced ? 'VOICED ✓' : 'To practice'}
                      </span>
                    </div>
                  </div>

                  <p className="visit-card-question__text">{q.text}</p>

                  <span className="notes-label">Clinician&apos;s answer / next steps</span>
                  <div className="notes-rule" />
                  <div className="notes-rule" />
                </div>
              ))}
            </div>

            <footer className="visit-card-sheet__footer">
              Prepared locally with Say It · Zero video saved · For personal appointment preparation only — not medical advice.
            </footer>
          </article>
        </Reveal>
      )}
    </section>
  );
};
