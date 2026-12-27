import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { SayItLogo } from './SayItLogo';

export type NavTab = 'privacy' | 'prepare' | 'rehearse' | 'signal-check' | 'visit-card';

export const NAV_ORDER: NavTab[] = ['privacy', 'prepare', 'rehearse', 'signal-check', 'visit-card'];

export const NAV_ITEMS: { id: NavTab; label: string; shortLabel: string; step: string; path: string }[] = [
  { id: 'privacy', label: 'Home', shortLabel: 'Home', step: '01', path: '/' },
  { id: 'prepare', label: 'Prepare', shortLabel: 'Prepare', step: '02', path: '/prepare' },
  { id: 'rehearse', label: 'Rehearse', shortLabel: 'Rehearse', step: '03', path: '/rehearse' },
  { id: 'signal-check', label: 'Signal Check', shortLabel: 'Check', step: '04', path: '/signal-check' },
  { id: 'visit-card', label: 'Visit Card', shortLabel: 'Card', step: '05', path: '/visit-card' },
];

interface TopBarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  cameraActive: boolean;
  replayActive: boolean;
  onStopActive: () => void;
}

const NavIcon: React.FC<{ id: NavTab }> = ({ id }) => {
  switch (id) {
    case 'privacy':
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 10.5L12 3l9 7.5" />
          <path d="M5.5 9.5V20h13V9.5" />
        </svg>
      );
    case 'prepare':
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9 6h11M9 12h11M9 18h11" />
          <circle cx="4.5" cy="6" r="1.2" fill="currentColor" />
          <circle cx="4.5" cy="12" r="1.2" fill="currentColor" />
          <circle cx="4.5" cy="18" r="1.2" fill="currentColor" />
        </svg>
      );
    case 'rehearse':
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 12c2.5-5 5.5-5 8 0s5.5 5 8 0c1.2-2.4 2.6-3.4 4-3.4" />
        </svg>
      );
    case 'signal-check':
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />
        </svg>
      );
    case 'visit-card':
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="4" y="3" width="16" height="18" rx="2.5" />
          <path d="M8 8h8M8 12.5h8M8 17h5" />
        </svg>
      );
  }
};

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  onSelectTab,
  cameraActive,
  replayActive,
  onStopActive,
}) => {
  const navRef = useRef<HTMLElement | null>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [indicator, setIndicator] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  const activeIdx = Math.max(0, NAV_ORDER.indexOf(activeTab));
  const activeItem = NAV_ITEMS[activeIdx] ?? NAV_ITEMS[0];
  const measureIndicator = () => {
    const navEl = navRef.current;
    const activeBtn = btnRefs.current[activeTab];
    if (!navEl || !activeBtn) return;
    const navRect = navEl.getBoundingClientRect();
    const btnRect = activeBtn.getBoundingClientRect();
    if (btnRect.width === 0) return;
    setIndicator({
      left: btnRect.left - navRect.left,
      width: btnRect.width,
      ready: true,
    });
  };

  useLayoutEffect(() => {
    measureIndicator();
  }, [activeTab]);

  useEffect(() => {
    const onResize = () => measureIndicator();
    window.addEventListener('resize', onResize);
    const id = window.setTimeout(measureIndicator, 120);
    return () => {
      window.removeEventListener('resize', onResize);
      window.clearTimeout(id);
    };
  }, [activeTab]);

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <button
            type="button"
            className="brand-pill"
            onClick={() => onSelectTab('privacy')}
            aria-label="Say It home"
          >
            <SayItLogo size={26} className="brand-pill__logo" />
            <span className="brand-pill__word">SAY IT</span>
          </button>

          {/* Desktop single-row pill navigation with animated sliding active pill */}
          <nav ref={navRef} className="topbar-nav" aria-label="Primary navigation">
            <span
              className={`topbar-nav__slider${indicator.ready ? ' is-ready' : ''}`}
              style={{
                transform: `translateX(${indicator.left}px)`,
                width: `${indicator.width}px`,
              }}
              aria-hidden="true"
            />
            {NAV_ITEMS.map((item) => {
              const isCurrent = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    btnRefs.current[item.id] = el;
                  }}
                  type="button"
                  className={`nav-link${isCurrent ? ' nav-link--active' : ''}`}
                  onClick={() => onSelectTab(item.id)}
                  aria-current={isCurrent ? 'page' : undefined}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Mobile compact step badge (shown <= 768px when no kill pill) */}
          <div className="topbar-right">
            {cameraActive || replayActive ? (
              <button
                type="button"
                className={`kill-pill${replayActive && !cameraActive ? ' kill-pill--replay' : ''}`}
                onClick={onStopActive}
                aria-label={
                  replayActive && !cameraActive
                    ? 'Stop Judge Replay (Escape)'
                    : 'Stop camera immediately (Escape)'
                }
              >
                <span className="live-dot live-dot--pulse" aria-hidden="true" />
                {replayActive && !cameraActive ? 'REPLAY · ESC' : 'CAMERA · ESC'}
              </button>
            ) : (
              <span className="mobile-step-pill" aria-hidden="true">
                <span className="mono-metric">{activeItem.step}/05</span>
                <span>{activeItem.shortLabel}</span>
              </span>
            )}
          </div>
        </div>
      </header>

      {/* Mobile sticky bottom navigation bar (<= 768px) */}
      <nav className="mobile-bottom-nav no-print" aria-label="Mobile navigation">
        {NAV_ITEMS.map((item) => {
          const isCurrent = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`mobile-nav-btn${isCurrent ? ' mobile-nav-btn--active' : ''}`}
              onClick={() => onSelectTab(item.id)}
              aria-current={isCurrent ? 'page' : undefined}
            >
              <span className="mobile-nav-btn__icon">
                <NavIcon id={item.id} />
              </span>
              <span className="mobile-nav-btn__label">{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
};
