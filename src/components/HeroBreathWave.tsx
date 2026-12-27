import React from 'react';

export const HeroBreathWave: React.FC = () => {
  return (
    <div className="hero-wave" aria-label="Calm 6 breaths per minute breathing guide">
      <div className="hero-wave__track" aria-hidden="true">
        <svg
          className="hero-wave__svg"
          viewBox="0 0 640 52"
          preserveAspectRatio="none"
          role="presentation"
        >
          {/* Subtle center baseline */}
          <line
            x1="0"
            y1="26"
            x2="640"
            y2="26"
            stroke="rgba(20, 24, 31, 0.1)"
            strokeDasharray="4 6"
            strokeWidth="1"
          />
          {/* Secondary sky-blue breath harmonic (scrolling smoothly) */}
          <g className="hero-wave__layer hero-wave__layer--back">
            <path
              d="M 0 26 C 40 8, 120 8, 160 26 C 200 44, 280 44, 320 26 C 360 8, 440 8, 480 26 C 520 44, 600 44, 640 26 C 680 8, 760 8, 800 26 C 840 44, 920 44, 960 26"
              fill="none"
              stroke="#6ca0dc"
              strokeWidth="2"
              strokeDasharray="5 5"
              strokeLinecap="round"
            />
          </g>
          {/* Primary sage-mint breathing sine wave */}
          <g className="hero-wave__layer hero-wave__layer--front">
            <path
              d="M 0 26 C 40 6, 120 6, 160 26 C 200 46, 280 46, 320 26 C 360 6, 440 6, 480 26 C 520 46, 600 46, 640 26 C 680 6, 760 6, 800 26 C 840 46, 920 46, 960 26"
              fill="none"
              stroke="#2d7a64"
              strokeWidth="2.8"
              strokeLinecap="round"
            />
          </g>
        </svg>
        <span className="hero-wave__pulse-dot" />
      </div>
      <div className="hero-wave__meta">
        <span className="hero-wave__dot" aria-hidden="true" />
        <span className="mono-metric">6 BPM · CALM BREATHING PACE</span>
      </div>
    </div>
  );
};
