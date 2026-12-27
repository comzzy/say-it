/**
 * Say It — private, local-only session store.
 *
 * One JSON file in Electron's userData directory (or a custom baseDir for
 * tests). No network, no video, no frames. wipeAllData() removes the file.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  ConsentRecord,
  QuestionCategory,
  RehearsalSession,
  SessionInput,
  SessionQuestion,
  SessionQuestionInput,
} from '../src/types/sayIt';
import { findTemplate } from './questionBank';

export const PRIVACY_VERSION = '1.0';
const STORE_FILE = 'say-it-store.json';
const CATEGORIES: QuestionCategory[] = ['medication-safety', 'diagnosis-clarity', 'second-opinion', 'loved-one-advocacy', 'custom'];

interface StoreShape {
  version: 1;
  consent: ConsentRecord;
  sessions: RehearsalSession[];
}

function defaultConsent(): ConsentRecord {
  return {
    accepted: false,
    acceptedAt: null,
    privacyVersion: PRIVACY_VERSION,
    cameraFramesNeverSaved: true,
    telemetryDisabled: true,
  };
}

function emptyStore(): StoreShape {
  return { version: 1, consent: defaultConsent(), sessions: [] };
}

function str(v: unknown, max = 2000): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function normaliseQuestion(input: SessionQuestionInput | SessionQuestion, i: number): SessionQuestion {
  const raw = input as Partial<SessionQuestion> & SessionQuestionInput;
  const tpl = raw.templateId ? findTemplate(raw.templateId) : undefined;
  const text = str(raw.text, 1000).trim() || (tpl ? tpl.prompt : '');
  if (!text) throw new Error(`Question ${i + 1} has no text.`);
  let category: QuestionCategory = tpl ? tpl.category : 'custom';
  if (raw.category && CATEGORIES.includes(raw.category)) category = raw.category;
  const isCustom = typeof raw.isCustom === 'boolean' ? raw.isCustom : !tpl && category === 'custom';
  const existing = raw as Partial<SessionQuestion>;
  return {
    id: str(raw.id, 100) || (tpl ? `${tpl.id}-${randomUUID().slice(0, 8)}` : randomUUID()),
    text,
    category,
    isCustom,
    isHardest: typeof raw.isHardest === 'boolean' ? raw.isHardest : !!tpl?.defaultHardest,
    voiced: existing.voiced === true,
    voicedAt: typeof existing.voicedAt === 'string' ? existing.voicedAt : null,
    settleSeconds: numOrNull(existing.settleSeconds),
    baselineBreathingBpm: numOrNull(existing.baselineBreathingBpm),
    baselinePulseBpm: numOrNull(existing.baselinePulseBpm),
    speakPulseDeltaBpm: numOrNull(existing.speakPulseDeltaBpm),
    attempts: typeof existing.attempts === 'number' && existing.attempts >= 0 ? Math.floor(existing.attempts) : 0,
    skipped: existing.skipped === true,
  };
}

export class LocalStore {
  private readonly dir: string;
  private readonly file: string;
  private data: StoreShape | null = null;

  constructor(baseDir: string) {
    this.dir = baseDir;
    this.file = path.join(baseDir, STORE_FILE);
  }

  get filePath(): string { return this.file; }

  private load(): StoreShape {
    if (this.data) return this.data;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<StoreShape>;
      this.data = {
        version: 1,
        consent: { ...defaultConsent(), ...(parsed.consent ?? {}), cameraFramesNeverSaved: true, telemetryDisabled: true },
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      };
    } catch {
      this.data = emptyStore();
    }
    return this.data;
  }

  private persist(): void {
    const data = this.load();
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  getConsent(): ConsentRecord {
    return { ...this.load().consent };
  }

  setConsent(accepted: boolean, now: Date = new Date()): ConsentRecord {
    const data = this.load();
    data.consent = {
      ...defaultConsent(),
      accepted: accepted === true,
      acceptedAt: accepted === true ? now.toISOString() : null,
    };
    this.persist();
    return { ...data.consent };
  }

  listSessions(): RehearsalSession[] {
    return this.load().sessions
      .map((s) => structuredClone(s))
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  getSession(id: string): RehearsalSession | null {
    const s = this.load().sessions.find((x) => x.id === id);
    return s ? structuredClone(s) : null;
  }

  /** Create (no id / unknown id) or update an existing session. */
  saveSession(input: SessionInput | RehearsalSession, now: Date = new Date()): RehearsalSession {
    if (!input || !Array.isArray(input.questions)) throw new Error('A session needs a questions list.');
    if (input.questions.length === 0) throw new Error('A session needs at least one question.');
    if (input.questions.length > 50) throw new Error('A session can hold at most 50 questions.');
    const data = this.load();
    const iso = now.toISOString();
    const questions = input.questions.map((q, i) => normaliseQuestion(q, i));
    const idx = input.id ? data.sessions.findIndex((s) => s.id === input.id) : -1;
    const completedAt = (input as Partial<RehearsalSession>).completedAt;
    let session: RehearsalSession;
    if (idx >= 0) {
      const prev = data.sessions[idx];
      session = {
        ...prev,
        visitTitle: input.visitTitle !== undefined ? str(input.visitTitle, 200).trim() : prev.visitTitle,
        specialistNote: input.specialistNote !== undefined ? str(input.specialistNote, 500).trim() : prev.specialistNote,
        updatedAt: iso,
        questions,
        completedAt: completedAt !== undefined ? completedAt : prev.completedAt ?? null,
      };
      data.sessions[idx] = session;
    } else {
      session = {
        id: str(input.id, 100) || randomUUID(),
        visitTitle: str(input.visitTitle, 200).trim() || 'My visit',
        specialistNote: str(input.specialistNote, 500).trim(),
        createdAt: iso,
        updatedAt: iso,
        questions,
        completedAt: completedAt ?? null,
      };
      data.sessions.push(session);
    }
    this.persist();
    return structuredClone(session);
  }

  /** Merge rehearsal results into a stored session's questions (matched by id). */
  applyResults(
    sessionId: string,
    results: Array<Partial<SessionQuestion> & { id: string }>,
    completed: boolean,
    now: Date = new Date(),
  ): RehearsalSession | null {
    const data = this.load();
    const s = data.sessions.find((x) => x.id === sessionId);
    if (!s) return null;
    for (const r of results) {
      const q = s.questions.find((x) => x.id === r.id);
      if (!q) continue;
      if (r.voiced !== undefined) q.voiced = r.voiced;
      if (r.voicedAt !== undefined) q.voicedAt = r.voicedAt;
      if (r.settleSeconds !== undefined && r.settleSeconds !== null) q.settleSeconds = r.settleSeconds;
      if (r.baselineBreathingBpm !== undefined && r.baselineBreathingBpm !== null) q.baselineBreathingBpm = r.baselineBreathingBpm;
      if (r.baselinePulseBpm !== undefined && r.baselinePulseBpm !== null) q.baselinePulseBpm = r.baselinePulseBpm;
      if (r.speakPulseDeltaBpm !== undefined && r.speakPulseDeltaBpm !== null) q.speakPulseDeltaBpm = r.speakPulseDeltaBpm;
      if (r.attempts !== undefined) q.attempts = Math.max(q.attempts ?? 0, r.attempts);
      if (r.skipped !== undefined) q.skipped = r.skipped;
    }
    s.updatedAt = now.toISOString();
    if (completed) s.completedAt = now.toISOString();
    this.persist();
    return structuredClone(s);
  }

  deleteSession(id: string): boolean {
    const data = this.load();
    const before = data.sessions.length;
    data.sessions = data.sessions.filter((s) => s.id !== id);
    if (data.sessions.length !== before) this.persist();
    return data.sessions.length !== before;
  }

  /** Delete the store file (and any temp file) and reset in-memory state. */
  wipeAllData(): void {
    for (const f of [this.file, this.file + '.tmp']) {
      try { fs.rmSync(f, { force: true }); } catch { /* ignore */ }
    }
    this.data = emptyStore();
  }
}
