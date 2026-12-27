import React, { useMemo, useState } from 'react';
import { Reveal } from '../hooks/useRevealOnScroll';
import type {
  QuestionCategoryInfo,
  QuestionTemplate,
  RehearsalSession,
  SessionQuestion,
} from '../types/sayIt';

interface PrepareScreenProps {
  categories: QuestionCategoryInfo[];
  templates: QuestionTemplate[];
  session: RehearsalSession | null;
  saving: boolean;
  onUpdateSessionMeta: (visitTitle: string, specialistNote: string) => void;
  onToggleTemplate: (template: QuestionTemplate) => void;
  onAddCustomQuestion: (text: string, isHardest: boolean) => void;
  onToggleHardest: (questionId: string) => void;
  onMoveQuestion: (index: number, direction: -1 | 1) => void;
  onRemoveQuestion: (questionId: string) => void;
  onStartLiveRehearsal: () => Promise<void>;
  onStartJudgeReplay: () => Promise<void>;
  onOpenSignalCheck: () => void;
}

export const PrepareScreen: React.FC<PrepareScreenProps> = ({
  categories,
  templates,
  session,
  saving,
  onUpdateSessionMeta,
  onToggleTemplate,
  onAddCustomQuestion,
  onToggleHardest,
  onMoveQuestion,
  onRemoveQuestion,
  onStartLiveRehearsal,
  onStartJudgeReplay,
  onOpenSignalCheck,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [customText, setCustomText] = useState('');
  const [customHardest, setCustomHardest] = useState(true);
  const [starting, setStarting] = useState<'live' | 'replay' | null>(null);

  const questions: SessionQuestion[] = session?.questions ?? [];

  const filteredTemplates = useMemo(() => {
    if (selectedCategory === 'all') return templates;
    return templates.filter((t) => t.category === selectedCategory);
  }, [selectedCategory, templates]);

  const selectedTexts = useMemo(() => {
    return new Set(questions.map((q) => q.text.trim().toLowerCase()));
  }, [questions]);

  const handleAddCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customText.trim();
    if (!trimmed) return;
    onAddCustomQuestion(trimmed, customHardest);
    setCustomText('');
    setCustomHardest(true);
  };

  const handleLive = async () => {
    setStarting('live');
    try {
      await onStartLiveRehearsal();
    } finally {
      setStarting(null);
    }
  };

  const handleReplay = async () => {
    setStarting('replay');
    try {
      await onStartJudgeReplay();
    } finally {
      setStarting(null);
    }
  };

  return (
    <section aria-labelledby="prepare-heading" className="screen-stack">
      <div className="screen-header">
        <span className="step-kicker mono-metric">STEP 02 · PREPARE</span>
        <h1 id="prepare-heading" className="display-title display-title--sky">
          PREPARE YOUR VISIT
        </h1>
        <p className="editorial-subtitle">
          Pick the exact questions you want to voice in the exam room and flag the hardest ones.
        </p>
      </div>

      {/* Visit Metadata */}
      <div className="surface-card surface-card--sky">
        <div className="grid-2">
          <div className="field-group">
            <label htmlFor="visit-title-input" className="field-label">
              Visit Title
            </label>
            <input
              id="visit-title-input"
              type="text"
              className="input"
              placeholder="e.g. Cardiology follow-up"
              value={session?.visitTitle ?? ''}
              onChange={(e) => onUpdateSessionMeta(e.target.value, session?.specialistNote ?? '')}
            />
          </div>

          <div className="field-group">
            <label htmlFor="specialist-note-input" className="field-label">
              Clinician / Note (Optional)
            </label>
            <input
              id="specialist-note-input"
              type="text"
              className="input"
              placeholder="e.g. Dr. Okafor · Bring medication list"
              value={session?.specialistNote ?? ''}
              onChange={(e) => onUpdateSessionMeta(session?.visitTitle ?? '', e.target.value)}
            />
          </div>
        </div>
      </div>

      <div className="grid-prepare">
        {/* Left: Custom Question + Curated Bank */}
        <div className="prepare-left">
          <form className="surface-card surface-card--butter" onSubmit={handleAddCustom}>
            <span className="step-kicker mono-metric">CUSTOM QUESTION</span>
            <div className="field-group" style={{ marginTop: 10, marginBottom: 14 }}>
              <label htmlFor="custom-question-input" className="sr-only">
                Custom question
              </label>
              <textarea
                id="custom-question-input"
                className="textarea"
                placeholder="Write the exact sentence you want to say out loud…"
                value={customText}
                onChange={(e) => setCustomText(e.target.value)}
              />
            </div>

            <div className="btn-row btn-row--between">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={customHardest}
                  onChange={(e) => setCustomHardest(e.target.checked)}
                />
                <span>Mark as Hardest</span>
              </label>

              <button
                type="submit"
                className="pill-btn pill-btn--butter pill-btn--sm"
                disabled={!customText.trim()}
              >
                + Add Question
              </button>
            </div>
          </form>

          {/* Category Filter Pills */}
          <div className="bank-section">
            <div className="bank-section__head">
              <span className="step-kicker mono-metric">QUESTION BANK · {templates.length}</span>
            </div>
            <div className="category-pills" role="tablist" aria-label="Question categories">
              <button
                type="button"
                role="tab"
                aria-selected={selectedCategory === 'all'}
                className={`pill-btn pill-btn--sm${selectedCategory === 'all' ? ' pill-btn--ink' : ''}`}
                onClick={() => setSelectedCategory('all')}
              >
                All
              </button>
              {categories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={selectedCategory === cat.id}
                  className={`pill-btn pill-btn--sm${selectedCategory === cat.id ? ' pill-btn--ink' : ''}`}
                  onClick={() => setSelectedCategory(cat.id)}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            <div className="question-bank-list">
              {filteredTemplates.map((tpl, idx) => {
                const added = selectedTexts.has(tpl.prompt.trim().toLowerCase());
                return (
                  <Reveal key={tpl.id} delayMs={Math.min(idx * 45, 220)}>
                    <article className={`question-card${added ? ' question-card--selected' : ''}`}>
                      <div className="question-card__body">
                        <p className="question-card__text">{tpl.prompt}</p>
                        {tpl.defaultHardest && <span className="badge badge--blush">Hardest</span>}
                      </div>
                      <button
                        type="button"
                        className={`pill-btn pill-btn--sm${added ? ' pill-btn--primary' : ''}`}
                        onClick={() => onToggleTemplate(tpl)}
                      >
                        {added ? 'Added ✓' : '+ Add'}
                      </button>
                    </article>
                  </Reveal>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right: Ordered Visit Queue */}
        <aside className="surface-card surface-card--white prepare-queue">
          <div className="surface-card__head" style={{ marginBottom: 16 }}>
            <div>
              <span className="step-kicker mono-metric">YOUR QUEUE</span>
              <h2 className="section-heading" style={{ fontSize: 20 }}>
                {questions.length} {questions.length === 1 ? 'Question' : 'Questions'}
              </h2>
            </div>
            <span className="badge badge--sage">
              {saving ? 'Saving…' : 'Saved locally'}
            </span>
          </div>

          {questions.length === 0 ? (
            <p className="empty-hint">
              Pick questions from the bank or write your own to build your rehearsal list.
            </p>
          ) : (
            <ol className="queue-list">
              {questions.map((q, idx) => (
                <li key={q.id} className={`queue-item${q.voiced ? ' queue-item--voiced' : ''}`}>
                  <div className="btn-row btn-row--between" style={{ gap: 6 }}>
                    <span className="mono-metric step-kicker">#{String(idx + 1).padStart(2, '0')}</span>
                    <div className="btn-row" style={{ gap: 6 }}>
                      {q.voiced && <span className="badge badge--sage">Voiced ✓</span>}
                      <button
                        type="button"
                        className={`badge-btn${q.isHardest ? ' badge-btn--active' : ''}`}
                        onClick={() => onToggleHardest(q.id)}
                      >
                        {q.isHardest ? '★ Hardest' : '☆ Hardest'}
                      </button>
                    </div>
                  </div>

                  <p className="queue-item__text">{q.text}</p>

                  <div className="btn-row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="pill-btn pill-btn--xs"
                      onClick={() => onMoveQuestion(idx, -1)}
                      disabled={idx === 0}
                      aria-label="Move question up"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="pill-btn pill-btn--xs"
                      onClick={() => onMoveQuestion(idx, 1)}
                      disabled={idx === questions.length - 1}
                      aria-label="Move question down"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="pill-btn pill-btn--xs"
                      onClick={() => onRemoveQuestion(q.id)}
                    >
                      Remove
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          )}

          <div className="queue-actions">
            <button
              type="button"
              className="pill-btn pill-btn--primary"
              onClick={handleLive}
              disabled={questions.length === 0 || starting !== null}
            >
              {starting === 'live' ? 'Starting…' : 'Start Live Rehearsal'}
            </button>
            <button
              type="button"
              className="pill-btn pill-btn--sky"
              onClick={handleReplay}
              disabled={starting !== null}
            >
              {starting === 'replay' ? 'Starting Replay…' : 'Try 1-Click Judge Replay'}
            </button>
            <button type="button" className="pill-btn pill-btn--sm" onClick={onOpenSignalCheck}>
              Run Signal Check
            </button>
          </div>
        </aside>
      </div>
    </section>
  );
};
