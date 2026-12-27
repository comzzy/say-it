import React from 'react';
import type { TraceSample } from '../types/sayIt';

interface BreathingWaveformProps {
  upperTrace: TraceSample[];
  lowerTrace: TraceSample[];
  title?: string;
  height?: number;
  paused?: boolean;
}

function buildPath(samples: TraceSample[], width: number, height: number): string {
  const valid = samples
    .map((s, idx) => ({ idx, val: s.value }))
    .filter((p): p is { idx: number; val: number } => typeof p.val === 'number' && Number.isFinite(p.val));

  if (valid.length < 2) return '';

  let min = Infinity;
  let max = -Infinity;
  for (const p of valid) {
    if (p.val < min) min = p.val;
    if (p.val > max) max = p.val;
  }
  const span = max - min || 1;
  const padY = 12;
  const usableH = height - padY * 2;
  const totalSlots = Math.max(samples.length - 1, 1);

  return valid
    .map((p, i) => {
      const x = (p.idx / totalSlots) * width;
      const norm = (p.val - min) / span;
      const y = height - padY - norm * usableH;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

export const BreathingWaveform: React.FC<BreathingWaveformProps> = ({
  upperTrace,
  lowerTrace,
  title = 'Live Breathing Waveform',
  height = 132,
  paused = false,
}) => {
  const width = 640;
  const upperPath = buildPath(upperTrace, width, height);
  const lowerPath = buildPath(lowerTrace, width, height);
  const hasData = Boolean(upperPath || lowerPath);

  return (
    <div className="waveform-box">
      <div className="waveform-header">
        <span className="section-label" style={{ margin: 0 }}>
          {title} {paused ? '· SCORING PAUSED' : ''}
        </span>
        <div className="waveform-legend">
          <span>
            <span className="legend-swatch" style={{ background: '#6fa694' }} />
            Upper trace
          </span>
          <span>
            <span
              className="legend-swatch"
              style={{
                background: 'repeating-linear-gradient(90deg, #5e8ec6 0 6px, transparent 6px 10px)',
              }}
            />
            Lower trace
          </span>
        </div>
      </div>

      {hasData ? (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          width="100%"
          height={height}
          role="img"
          aria-label="Live upper and lower breathing traces"
          style={{ display: 'block', borderRadius: 12, background: '#fafcfb', border: '1px solid rgba(20,24,31,0.16)' }}
        >
          <line x1="0" y1={height / 2} x2={width} y2={height / 2} stroke="rgba(20,24,31,0.14)" strokeDasharray="4 4" />
          {lowerPath && (
            <path
              d={lowerPath}
              fill="none"
              stroke="#5e8ec6"
              strokeWidth="2.2"
              strokeDasharray="6 4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {upperPath && (
            <path
              d={upperPath}
              fill="none"
              stroke="#4f8f7b"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
        </svg>
      ) : (
        <div
          style={{
            height,
            borderRadius: 12,
            border: '1px dashed rgba(20,24,31,0.35)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontFamily: 'var(--font-mono)',
            fontSize: 12,
            color: 'var(--ink-soft)',
            padding: 16,
            textAlign: 'center',
          }}
        >
          Waiting for live SmartSpectra breathing trace samples…
        </div>
      )}
    </div>
  );
};
