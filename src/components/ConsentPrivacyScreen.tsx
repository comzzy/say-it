import React, { useState } from 'react';
import { Illustration } from './Illustration';
import { HeroBreathWave } from './HeroBreathWave';
import { RehearsalTimeline } from './RehearsalTimeline';
import { Reveal } from '../hooks/useRevealOnScroll';
import type { ConsentRecord, KeyVaultStatusInfo, SayItConfigStatus } from '../types/sayIt';

interface ConsentPrivacyScreenProps {
  consent: ConsentRecord | null;
  config: SayItConfigStatus | null;
  keyVault: KeyVaultStatusInfo | null;
  isElectron: boolean;
  onAcceptAndContinue: () => Promise<void>;
  onStartJudgeReplay: () => Promise<void>;
  onSaveApiKey: (key: string, persistMode: 'secure' | 'env' | 'session') => Promise<{ ok: boolean; message: string }>;
  onRemoveSavedKey: () => Promise<{ ok: boolean; message: string }>;
  onWipeAllData: () => Promise<void>;
}

const SOURCE_LABELS: Record<string, string> = {
  env: 'Environment (.env / vault)',
  encrypted: 'Encrypted OS Keychain',
  session: 'Memory only (this run)',
  none: 'Not configured',
};

export const ConsentPrivacyScreen: React.FC<ConsentPrivacyScreenProps> = ({
  consent,
  config,
  keyVault,
  isElectron,
  onAcceptAndContinue,
  onStartJudgeReplay,
  onSaveApiKey,
  onRemoveSavedKey,
  onWipeAllData,
}) => {
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyNotice, setKeyNotice] = useState<string | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [savedConfirmation, setSavedConfirmation] = useState<string | null>(null);
  const [replaceKeyOpen, setReplaceKeyOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<'agree' | 'replay' | 'wipe' | null>(null);

  const handleAgree = async () => {
    setBusyAction('agree');
    try {
      await onAcceptAndContinue();
    } finally {
      setBusyAction(null);
    }
  };

  const handleReplay = async () => {
    setBusyAction('replay');
    try {
      await onStartJudgeReplay();
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveKey = async (mode: 'secure' | 'env' | 'session') => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setKeyNotice('Paste your Presage Physiology API key first.');
      return;
    }
    setKeyBusy(true);
    setKeyNotice(null);
    setSavedConfirmation(null);
    try {
      const res = await onSaveApiKey(trimmed, mode);
      if (res.ok) {
        setApiKeyInput('');
        setReplaceKeyOpen(false);
        setSavedConfirmation(
          mode === 'secure'
            ? 'Key Saved ✓ — Encrypted in OS Keychain'
            : mode === 'env'
              ? 'Key Saved ✓ — Saved to local .env file'
              : 'Key Saved ✓ — Kept in memory for this run only',
        );
        setKeyNotice(null);
      } else {
        setKeyNotice(res.message);
      }
    } finally {
      setKeyBusy(false);
    }
  };

  const handleRemoveKey = async () => {
    setKeyBusy(true);
    setKeyNotice(null);
    try {
      const res = await onRemoveSavedKey();
      setKeyNotice(res.message);
      setSavedConfirmation(null);
      setReplaceKeyOpen(false);
    } finally {
      setKeyBusy(false);
    }
  };

  const handleWipe = async () => {
    setBusyAction('wipe');
    try {
      await onWipeAllData();
      setConfirmWipe(false);
      setKeyNotice('All local sessions and consent state were wiped.');
    } finally {
      setBusyAction(null);
    }
  };

  const apiKeySet = Boolean(config?.apiKeySet);
  const apiKeySource = config?.apiKeySource ?? 'none';
  // Hide the paste field once a key is configured, unless the user chooses Replace Key.
  const showKeyInput = !apiKeySet || replaceKeyOpen;
  const existingKeyLabel =
    apiKeySource === 'encrypted'
      ? 'Key Saved ✓ — Encrypted in OS Keychain'
      : apiKeySource === 'env'
        ? 'Key Saved ✓ — Loaded from environment'
        : 'Key Saved ✓ — Kept in memory for this run only';

  return (
    <section aria-labelledby="consent-hero-heading" className="home-stack">
      {/* SECTION 1 — Clean Editorial Hero */}
      <div className="hero-split">
        <div className="hero-split__copy">
          <h1 id="consent-hero-heading" className="display-title display-title--sage">
            SAY IT BEFORE YOU GO{' '}IN
          </h1>
          <p className="editorial-subtitle">
            Rehearse your hardest clinic questions until your breath settles—then say them out loud before you walk into the room.
          </p>

          <HeroBreathWave />

          <div className="hero-ctas">
            <button
              type="button"
              className="pill-btn pill-btn--primary pill-btn--lg"
              onClick={handleAgree}
              disabled={busyAction !== null}
            >
              {busyAction === 'agree'
                ? 'Opening Setup…'
                : consent?.accepted
                  ? 'Set Up My Visit →'
                  : 'I Agree — Set Up My Visit'}
            </button>
            <button
              type="button"
              className="pill-btn pill-btn--sky pill-btn--lg"
              onClick={handleReplay}
              disabled={busyAction !== null}
            >
              {busyAction === 'replay' ? 'Starting Replay…' : 'Try 1-Click Judge Replay'}
            </button>
          </div>
        </div>

        <div className="hero-split__art">
          <div className="hero-art-stage">
            <span className="hero-art-halo" aria-hidden="true" />
            <Illustration name="rehearse" eager className="hero-art-float" />
          </div>
        </div>
      </div>

      {/* SECTION 1b — One rehearsal, start to finish (animated timeline) */}
      <RehearsalTimeline />

      {/* SECTION 2 — 3-Step Story Strip (Scroll-Revealed with 110ms Stagger) */}
      <div className="how-strip" aria-labelledby="how-sayit-heading">
        <Reveal className="how-strip__head">
          <span className="step-kicker mono-metric">HOW IT WORKS</span>
          <h2 id="how-sayit-heading" className="section-heading">
            Three calm steps, one steady voice
          </h2>
        </Reveal>

        <ol className="how-strip__grid">
          <Reveal as="li" delayMs={0} className="how-card">
            <div className="how-card__art how-card__art--sage">
              <Illustration name="rehearse" decorative />
            </div>
            <div className="how-card__body">
              <span className="how-card__step mono-metric">01 · BREATHE STEADY</span>
              <h3 className="how-card__title">Settle your breath</h3>
              <p className="how-card__text">
                Hold a quiet, steady breathing rhythm until SmartSpectra unlocks your next question.
              </p>
            </div>
          </Reveal>

          <Reveal as="li" delayMs={110} className="how-card">
            <div className="how-card__art how-card__art--butter">
              <Illustration name="speak" decorative />
            </div>
            <div className="how-card__body">
              <span className="how-card__step mono-metric">02 · SAY IT OUT LOUD</span>
              <h3 className="how-card__title">Voice the hard question</h3>
              <p className="how-card__text">
                Breathing scoring pauses while you speak. Sustained speech stamps it <strong>VOICED ✓</strong>.
              </p>
            </div>
          </Reveal>

          <Reveal as="li" delayMs={220} className="how-card">
            <div className="how-card__art how-card__art--sky">
              <Illustration name="clinic" decorative />
            </div>
            <div className="how-card__body">
              <span className="how-card__step mono-metric">03 · WALK IN READY</span>
              <h3 className="how-card__title">Bring your Visit Card</h3>
              <p className="how-card__text">
                Print or copy your private Visit Card with room to write your clinician&apos;s answers.
              </p>
            </div>
          </Reveal>
        </ol>
      </div>

      {/* SECTION 3 — Compact Privacy Promise & Collapsible Drawer */}
      <Reveal className="privacy-section">
        <div className="surface-card surface-card--butter">
          <div className="surface-card__head">
            <div>
              <span className="step-kicker mono-metric">LOCAL-FIRST PRIVACY</span>
              <h2 className="section-heading">Built to stay on your device</h2>
            </div>
            <span className={`badge ${consent?.accepted ? 'badge--sage' : 'badge--butter'}`}>
              {consent?.accepted ? 'Consent Active ✓' : 'Camera Consent Optional Until Live'}
            </span>
          </div>

          <ul className="privacy-pledge-grid">
            <li className="privacy-pledge-item">
              <span className="pledge-dot pledge-dot--sage" aria-hidden="true" />
              <div>
                <strong>Zero video saved</strong>
                <span>Camera frames stay in memory and are never recorded or uploaded.</span>
              </div>
            </li>
            <li className="privacy-pledge-item">
              <span className="pledge-dot pledge-dot--sky" aria-hidden="true" />
              <div>
                <strong>Telemetry off</strong>
                <span>SmartSpectra telemetry is hard-disabled at initialization.</span>
              </div>
            </li>
            <li className="privacy-pledge-item">
              <span className="pledge-dot pledge-dot--butter" aria-hidden="true" />
              <div>
                <strong>Local-only engine</strong>
                <span>Deterministic rehearsal logic with zero cloud AI or LLMs at runtime.</span>
              </div>
            </li>
            <li className="privacy-pledge-item">
              <span className="pledge-dot pledge-dot--blush" aria-hidden="true" />
              <div>
                <strong>Not a medical tool</strong>
                <span>Personal appointment preparation only—never clinical advice or diagnosis.</span>
              </div>
            </li>
          </ul>

          {/* Collapsible Drawer for API Key & Local Data Controls */}
          <details className="privacy-drawer">
            <summary className="privacy-drawer__summary">
              <span>API Key &amp; Local Data Controls</span>
              <span className="privacy-drawer__meta">
                <span className={`badge ${apiKeySet ? 'badge--sage' : 'badge--butter'}`}>
                  {apiKeySet ? 'Key Ready ✓' : 'Key Not Set'}
                </span>
                <span className="privacy-drawer__chev" aria-hidden="true">▾</span>
              </span>
            </summary>

            <div className="privacy-drawer__body">
              <div className="drawer-split">
                <div>
                  <p className="drawer-title">SmartSpectra API Key</p>
                  <p className="drawer-meta">
                    Source: <strong>{SOURCE_LABELS[apiKeySource] ?? apiKeySource}</strong> · Runtime:{' '}
                    <strong>{isElectron ? 'Desktop Electron' : 'Web'}</strong>
                  </p>

                  {(savedConfirmation || apiKeySet) && (
                    <p role="status" aria-live="polite" className="key-saved-pill">
                      <span className="key-saved-pill__dot" aria-hidden="true" />
                      <span>{savedConfirmation ?? existingKeyLabel}</span>
                    </p>
                  )}

                  {showKeyInput && (
                  <div className="field-group" style={{ marginBottom: 12 }}>
                    <label htmlFor="sayit-api-key" className="field-label">
                      {apiKeySet ? 'Replace API Key' : 'Set API Key'}
                    </label>
                    <input
                      id="sayit-api-key"
                      type="password"
                      className="input"
                      placeholder="Paste Presage Physiology API key…"
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                      autoComplete="off"
                    />
                  </div>
                  )}

                  <div className="btn-row">
                    {!showKeyInput && (
                      <button
                        type="button"
                        className="pill-btn pill-btn--sm"
                        onClick={() => {
                          setReplaceKeyOpen(true);
                          setSavedConfirmation(null);
                        }}
                        disabled={keyBusy}
                      >
                        Replace Key
                      </button>
                    )}
                    {showKeyInput && (<>
                    {keyVault?.available ? (
                      <button
                        type="button"
                        className="pill-btn pill-btn--primary pill-btn--sm"
                        onClick={() => handleSaveKey('secure')}
                        disabled={keyBusy}
                      >
                        Save Encrypted
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="pill-btn pill-btn--primary pill-btn--sm"
                        onClick={() => handleSaveKey('env')}
                        disabled={keyBusy}
                      >
                        Save to .env
                      </button>
                    )}

                    <button
                      type="button"
                      className="pill-btn pill-btn--sm"
                      onClick={() => handleSaveKey('session')}
                      disabled={keyBusy}
                    >
                      This Run Only
                    </button>

                    </>)} 
                    {showKeyInput && apiKeySet && replaceKeyOpen && (
                      <button
                        type="button"
                        className="pill-btn pill-btn--sm"
                        onClick={() => {
                          setReplaceKeyOpen(false);
                          setApiKeyInput('');
                        }}
                        disabled={keyBusy}
                      >
                        Cancel
                      </button>
                    )}

                    {apiKeySet && (
                      <button
                        type="button"
                        className="pill-btn pill-btn--sm"
                        onClick={handleRemoveKey}
                        disabled={keyBusy}
                      >
                        Remove Key
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <p className="drawer-title">Local Data &amp; Instant Wipe</p>
                  <p className="drawer-meta">
                    Visit titles, questions, and rehearsal marks live only in local storage—never in the cloud.
                  </p>

                  {!confirmWipe ? (
                    <button
                      type="button"
                      className="pill-btn pill-btn--danger pill-btn--sm"
                      onClick={() => setConfirmWipe(true)}
                    >
                      Wipe All Local Data
                    </button>
                  ) : (
                    <div className="btn-row">
                      <button
                        type="button"
                        className="pill-btn pill-btn--danger pill-btn--sm"
                        onClick={handleWipe}
                        disabled={busyAction === 'wipe'}
                      >
                        {busyAction === 'wipe' ? 'Wiping…' : 'Confirm Wipe'}
                      </button>
                      <button
                        type="button"
                        className="pill-btn pill-btn--sm"
                        onClick={() => setConfirmWipe(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {keyNotice && (
                <p role="status" className="drawer-notice">
                  {keyNotice}
                </p>
              )}
            </div>
          </details>
        </div>
      </Reveal>
    </section>
  );
};
