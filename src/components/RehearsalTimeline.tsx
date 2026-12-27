import React, { useEffect, useRef, useState } from 'react';
import { Reveal } from '../hooks/useRevealOnScroll';

/**
 * "One rehearsal, start to finish" — a looping timeline of a single question:
 *   01 settle (breathing scored) → 02 say it out loud (breathing scoring pauses)
 *   → 03 VOICED ✓ after ~2.5 s of sustained speech.
 * Pure CSS/SVG motion; pauses when off-screen and rests on the finished state
 * when the user prefers reduced motion.
 */

const CYCLE_MS = 11000;
const SETTLE_END = 0.46; // playhead reaches the speech phase
const SPEAK_END = 0.8; // VOICED stamp lands

type Phase = 'settle' | 'speak' | 'voiced';

const STATUS: Record<Phase, string> = {
  settle: 'Settling · breathing scored',
  speak: 'Speaking · breathing scoring paused',
  voiced: 'VOICED ✓ · stamped',
};

// Breathing sine wave, x 0 → 460
const BREATH_PATH =
  'M 0 60 C 28 26, 62 26, 90 60 C 118 94, 152 94, 180 60 C 208 26, 242 26, 270 60 C 298 94, 332 94, 360 60 C 388 26, 422 26, 450 60 L 460 60';

// Speech envelope bars, x 492 → 678 (leaves room on the right for the VOICED stamp)
const SPEECH_BARS: { x: number; h: number }[] = (() => {
  const heights = [10, 24, 38, 18, 46, 30, 52, 26, 42, 54, 32, 20, 44, 28, 36, 16];
  return heights.map((h, i) => ({ x: 492 + i * 12.4, h }));
})();

export const RehearsalTimeline: React.FC = () => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [runId, setRunId] = useState(0);
  const [phase, setPhase] = useState<Phase>('settle');
  const [inView, setInView] = useState(true);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener?.('change', update);
    return () => mq.removeEventListener?.('change', update);
  }, []);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => setInView(entries.some((e) => e.isIntersecting)),
      { threshold: 0.2 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (reduced) {
      setPhase('voiced');
      return;
    }
    setPhase('settle');
    const t1 = window.setTimeout(() => setPhase('speak'), CYCLE_MS * SETTLE_END);
    const t2 = window.setTimeout(() => setPhase('voiced'), CYCLE_MS * SPEAK_END);
    const t3 = window.setTimeout(() => setRunId((n) => n + 1), CYCLE_MS);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
    };
  }, [runId, reduced]);

  const paused = !inView && !reduced;

  return (
    <Reveal className="rtl-section">
      <div
        ref={rootRef}
        className={`rtl rtl--${phase}${paused ? ' rtl--paused' : ''}${reduced ? ' rtl--static' : ''}`}
      >
        <div className="rtl__head">
          <div>
            <span className="step-kicker mono-metric">ONE REHEARSAL · START TO FINISH</span>
            <h2 className="section-heading">Settle first. Then say it out loud.</h2>
          </div>
          <div className="rtl__controls">
            <span className={`rtl__status rtl__status--${phase}`} aria-live="off">
              <span className="rtl__status-dot" aria-hidden="true" />
              {STATUS[phase]}
            </span>
            {!reduced && (
              <button
                type="button"
                className="rtl__replay"
                onClick={() => setRunId((n) => n + 1)}
                aria-label="Replay the rehearsal timeline"
              >
                Replay ↺
              </button>
            )}
          </div>
        </div>

        <div className="rtl__stage" key={runId} aria-hidden="true">
          <svg className="rtl__svg" viewBox="0 0 1000 120" preserveAspectRatio="none" role="presentation">
            <line x1="0" y1="60" x2="1000" y2="60" stroke="rgba(20,24,31,0.14)" strokeWidth="1.5" strokeDasharray="3 7" vectorEffect="non-scaling-stroke" />
            {/* Phase divider: settle → speak */}
            <line className="rtl__divider" x1="472" y1="8" x2="472" y2="112" stroke="rgba(20,24,31,0.35)" strokeWidth="1.5" strokeDasharray="4 5" vectorEffect="non-scaling-stroke" />

            {/* 01 breathing wave draws in */}
            <path
              className="rtl__breath"
              d={BREATH_PATH}
              pathLength={1}
              fill="none"
              stroke="#2d7a64"
              strokeWidth="3"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />

            {/* 02 speech envelope */}
            <g className="rtl__speech">
              {SPEECH_BARS.map((b, i) => (
                <line
                  key={b.x}
                  className="rtl__bar"
                  x1={b.x}
                  y1={60 - b.h}
                  x2={b.x}
                  y2={60 + b.h}
                  stroke="#2b6cb0"
                  strokeWidth="5"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                  style={{ animationDelay: `${(CYCLE_MS * (SETTLE_END + 0.02 + i * 0.018)) / 1000}s` }}
                />
              ))}
            </g>
          </svg>

          {/* Playhead */}
          <span className="rtl__playhead">
            <span className="rtl__playhead-tag mono-metric">T</span>
          </span>

          {/* 03 VOICED stamp */}
          <span className="rtl__stamp mono-metric">VOICED ✓</span>
        </div>

        <ol className="rtl__phases">
          <li className={`rtl__phase${phase === 'settle' ? ' is-active' : ' is-done'}`}>
            <span className="rtl__phase-num mono-metric">01</span>
            <span className="rtl__phase-title">Settle your breath</span>
            <span className="rtl__phase-text">Stay quiet and breathe steadily. SmartSpectra scores your breathing.</span>
          </li>
          <li className={`rtl__phase${phase === 'speak' ? ' is-active' : phase === 'voiced' ? ' is-done' : ''}`}>
            <span className="rtl__phase-num mono-metric">02</span>
            <span className="rtl__phase-title">Say it out loud</span>
            <span className="rtl__phase-text">Breathing naturally pauses while you talk, so breathing scoring pauses too.</span>
          </li>
          <li className={`rtl__phase${phase === 'voiced' ? ' is-active' : ''}`}>
            <span className="rtl__phase-num mono-metric">03</span>
            <span className="rtl__phase-title">VOICED ✓</span>
            <span className="rtl__phase-text">About 2.5 seconds of sustained speech stamps the question as voiced.</span>
          </li>
        </ol>
      </div>
    </Reveal>
  );
};
