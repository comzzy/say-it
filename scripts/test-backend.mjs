#!/usr/bin/env node
/**
 * Say It backend tests (node:test). Run: npm run test:backend
 * Uses the compiled CommonJS modules in dist-electron/. No API key, no camera.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const { RehearsalEngine } = require(path.join(root, 'dist-electron/electron/rehearsalEngine.js'));
const { QUESTION_BANK, QUESTION_CATEGORIES, getQuestionBank } = require(path.join(root, 'dist-electron/electron/questionBank.js'));
const { LocalStore } = require(path.join(root, 'dist-electron/electron/localStore.js'));
const { buildVisitCardText, buildVisitCardHtml, VISIT_CARD_FOOTER } = require(path.join(root, 'dist-electron/electron/visitCardExporter.js'));

const STEP = 250; // ms between simulated metrics packets

function packet(t, o = {}) {
  const conf = o.confidence ?? 80;
  return {
    eventTimestampUs: t * 1000,
    receivedAtMs: t,
    breathingRate: o.noBreathing ? null : {
      value: o.breathing ?? 14,
      stable: o.stable ?? conf >= 45,
      confidence: conf,
      timestampUs: t * 1000,
    },
    chestTrace: o.trace === false ? [] : [{ value: Math.sin(t / 1000), stable: true, timestampUs: t * 1000 }],
    abdomenTrace: o.trace === false ? [] : [{ value: Math.cos(t / 1000), stable: true, timestampUs: t * 1000 }],
    talking: { detected: !!o.talking, stable: true, timestampUs: t * 1000 },
    blinking: { detected: !!o.blinking, stable: true, timestampUs: t * 1000 },
    pulseRate: o.noPulse ? null : { value: o.pulse ?? 70, stable: true, confidence: 90, timestampUs: t * 1000 },
  };
}

/** Feed packets every STEP ms from t (exclusive) to end (inclusive). Returns end. */
function feed(engine, from, to, o = {}) {
  let s;
  for (let t = from + STEP; t <= to; t += STEP) s = engine.ingest(packet(t, typeof o === 'function' ? o(t) : o), t);
  return { t: to, state: s ?? engine.getState(to) };
}

const QS = [
  { id: 'q1', text: 'Question one?', category: 'medication-safety', isHardest: true },
  { id: 'q2', text: 'Question two?', category: 'second-opinion', isHardest: false },
];

/** Drive engine from start through warm-up + settle into unlocked_speak. Returns time. */
function toUnlocked(engine, start = 0) {
  engine.startRehearsal('s1', QS, start);
  let r = feed(engine, start, start + 30_000);
  assert.equal(r.state.phase, 'silent_settle', 'should enter silent_settle after 30s stable warm-up');
  r = feed(engine, r.t, r.t + 8_500);
  assert.equal(r.state.phase, 'unlocked_speak', 'should unlock after sustained calm window');
  return r.t;
}

describe('rehearsal engine', () => {
  test('starts idle and enters warming_up', () => {
    const e = new RehearsalEngine();
    assert.equal(e.getState(0).phase, 'idle');
    const s = e.startRehearsal('s1', QS, 0);
    assert.equal(s.phase, 'warming_up');
    assert.equal(s.currentQuestion.id, 'q1');
  });

  test('cannot unlock before 30s breathing warm-up completes, even if stable', () => {
    const e = new RehearsalEngine();
    e.startRehearsal('s1', QS, 0);
    let r = feed(e, 0, 20_000);
    assert.equal(r.state.phase, 'warming_up');
    assert.equal(r.state.pulseWarmupComplete, true, 'pulse warm-up (12s) done');
    assert.equal(r.state.breathingWarmupComplete, false);
    assert.ok(r.state.warmupProgress > 0.6 && r.state.warmupProgress < 0.7);
    assert.equal(r.state.warmupSecondsRemaining, 10);
    assert.equal(r.state.signalQuality, 'warming');
    r = feed(e, r.t, 29_750);
    assert.equal(r.state.phase, 'warming_up');
    // long stable silence after warm-up moves on
    r = feed(e, r.t, 30_000);
    assert.equal(r.state.phase, 'silent_settle');
  });

  test('cannot unlock when breathing stable is false (confidence < 45)', () => {
    const e = new RehearsalEngine();
    e.startRehearsal('s1', QS, 0);
    let r = feed(e, 0, 45_000, { confidence: 30, stable: false });
    assert.equal(r.state.phase, 'warming_up');
    assert.equal(r.state.breathingWarmupComplete, true);
    assert.equal(r.state.warmupReady, false);
    assert.equal(r.state.signalQuality, 'low_confidence');
    // stable flag true but confidence below 45 is still not stable
    r = feed(e, r.t, 50_000, { confidence: 40, stable: true });
    assert.equal(r.state.phase, 'warming_up');
    r = feed(e, r.t, 50_500, { confidence: 70 });
    assert.equal(r.state.phase, 'silent_settle');
  });

  test('signal drop during silent_settle resets settle progress honestly', () => {
    const e = new RehearsalEngine();
    e.startRehearsal('s1', QS, 0);
    let r = feed(e, 0, 30_000);
    r = feed(e, r.t, r.t + 5_000);
    assert.equal(r.state.phase, 'silent_settle');
    assert.ok(r.state.settleProgress > 0.5 && r.state.settleProgress < 0.75, 'progress ' + r.state.settleProgress);
    r = feed(e, r.t, r.t + 1_000, { confidence: 20, stable: false });
    assert.equal(r.state.phase, 'silent_settle');
    assert.equal(r.state.settleProgress, 0);
    assert.equal(r.state.settleInterrupted, true);
    assert.equal(r.state.signalQuality, 'low_confidence');
    // 5 more seconds is not enough because the window restarted
    const drop = r.t;
    r = feed(e, r.t, drop + 5_000);
    assert.equal(r.state.phase, 'silent_settle');
    r = feed(e, r.t, drop + 8_500);
    assert.equal(r.state.phase, 'unlocked_speak');
  });

  test('no telemetry for a while during settle resets progress (tick)', () => {
    const e = new RehearsalEngine();
    e.startRehearsal('s1', QS, 0);
    let r = feed(e, 0, 30_000);
    r = feed(e, r.t, r.t + 4_000);
    assert.ok(r.state.settleProgress > 0.3);
    const s = e.tick(r.t + 5_000);
    assert.equal(s.settleProgress, 0);
    assert.equal(s.signalQuality, 'no_signal');
  });

  test('premature talking during silent_settle resets settle progress', () => {
    const e = new RehearsalEngine();
    e.startRehearsal('s1', QS, 0);
    let r = feed(e, 0, 30_000);
    r = feed(e, r.t, r.t + 6_000);
    assert.ok(r.state.settleProgress > 0.6);
    r = feed(e, r.t, r.t + 1_000, { talking: true });
    assert.equal(r.state.phase, 'silent_settle');
    assert.equal(r.state.settleProgress, 0);
    assert.equal(r.state.settleInterrupted, true);
    assert.equal(r.state.signalQuality, 'talking_interrupted');
    const spoke = r.t;
    r = feed(e, r.t, spoke + 7_500);
    assert.equal(r.state.phase, 'silent_settle', 'needs a fresh full calm window');
    r = feed(e, r.t, spoke + 8_500);
    assert.equal(r.state.phase, 'unlocked_speak');
  });

  test('unsteady breathing cadence restarts the calm window', () => {
    const e = new RehearsalEngine();
    e.startRehearsal('s1', QS, 0);
    let r = feed(e, 0, 30_000);
    r = feed(e, r.t, r.t + 6_000);
    r = feed(e, r.t, r.t + 500, { breathing: 24 });
    assert.equal(r.state.phase, 'silent_settle');
    assert.ok(r.state.settleProgress < 0.2);
  });

  test('sustained stable silent breathing unlocks speaking and pauses breathing scoring', () => {
    const e = new RehearsalEngine();
    const t = toUnlocked(e);
    const s = e.getState(t);
    assert.equal(s.breathingScoringPaused, true);
    assert.ok(s.baselineBreathingBpm > 13 && s.baselineBreathingBpm < 15);
    assert.ok(s.baselinePulseBpm > 69 && s.baselinePulseBpm < 71);
    assert.match(s.hint, /out loud/);
  });

  test('brief <0.5s talking glitch/cough does NOT stamp Voiced', () => {
    const e = new RehearsalEngine();
    let t = toUnlocked(e);
    // repeated 250ms blips with gaps
    for (let i = 0; i < 12; i += 1) {
      let r = feed(e, t, t + 250, { talking: true });
      r = feed(e, r.t, r.t + 1_000, { talking: false });
      t = r.t;
      assert.equal(r.state.phase, 'unlocked_speak');
      assert.equal(r.state.currentQuestion.voiced, false);
    }
    const s = e.getState(t);
    assert.equal(s.voicedSpeechSeconds, 0);
    assert.equal(s.attempts, 0, 'glitches are not counted as attempts');
  });

  test('a 2s utterance is not enough; sustained >= 2.5s stamps Voiced and computes pulseDeltaBpm', () => {
    const e = new RehearsalEngine();
    let t = toUnlocked(e);
    let r = feed(e, t, t + 2_000, { talking: true, pulse: 78 });
    assert.equal(r.state.phase, 'unlocked_speak');
    r = feed(e, r.t, r.t + 2_000, { talking: false });
    assert.equal(r.state.phase, 'unlocked_speak');
    assert.equal(r.state.attempts, 1, 'short attempt counted');

    r = feed(e, r.t, r.t + 3_000, { talking: true, pulse: 80 });
    assert.equal(r.state.phase, 'voiced_confirmed');
    const s = r.state;
    assert.equal(s.currentQuestion.voiced, true);
    assert.ok(s.currentQuestion.voicedAt);
    assert.equal(s.breathingScoringPaused, false);
    assert.ok(s.lastVoiced);
    assert.equal(s.lastVoiced.questionId, 'q1');
    assert.equal(s.lastVoiced.attempts, 2);
    assert.ok(Math.abs(s.lastVoiced.baselinePulseBpm - 70) < 0.5);
    assert.ok(s.lastVoiced.speakPulseDeltaBpm >= 8 && s.lastVoiced.speakPulseDeltaBpm <= 10, 'delta ' + s.lastVoiced.speakPulseDeltaBpm);
    assert.ok(s.lastVoiced.voicedSpeechSeconds >= 2.5);
    assert.equal(s.voicedCount, 1);
    const res = e.getResults()[0];
    assert.equal(res.voiced, true);
    assert.ok(res.settleSeconds >= 8);
  });

  test('speech with short pauses between phrases accumulates within one attempt', () => {
    const e = new RehearsalEngine();
    let t = toUnlocked(e);
    let r = feed(e, t, t + 1_500, { talking: true });
    r = feed(e, r.t, r.t + 750, { talking: false }); // brief pause < attempt gap
    assert.equal(r.state.phase, 'unlocked_speak');
    r = feed(e, r.t, r.t + 1_500, { talking: true });
    assert.equal(r.state.phase, 'voiced_confirmed');
  });

  test('multi-question progression through to completed, results persist shape', () => {
    const e = new RehearsalEngine();
    let t = toUnlocked(e);
    let r = feed(e, t, t + 3_000, { talking: true });
    assert.equal(r.state.phase, 'voiced_confirmed');
    // nextQuestion without skip is ignored outside voiced_confirmed; here it is allowed
    r = { t: r.t, state: e.nextQuestion(r.t) };
    assert.equal(r.state.phase, 'silent_settle', 'second question skips warm-up when signal still ready');
    assert.equal(r.state.currentQuestion.id, 'q2');
    assert.equal(r.state.breathingScoringPaused, false);
    r = feed(e, r.t, r.t + 8_500);
    assert.equal(r.state.phase, 'unlocked_speak');
    // retry goes back to settle
    const retry = e.retryQuestion(r.t);
    assert.equal(retry.phase, 'silent_settle');
    r = feed(e, r.t, r.t + 8_500);
    r = feed(e, r.t, r.t + 3_000, { talking: true });
    assert.equal(r.state.phase, 'voiced_confirmed');
    r = { t: r.t, state: e.nextQuestion(r.t) };
    assert.equal(r.state.phase, 'completed');
    assert.equal(r.state.voicedCount, 2);
    assert.match(r.state.hint, /Visit Card/);
  });

  test('skipping a question and finishing early', () => {
    const e = new RehearsalEngine();
    e.startRehearsal('s1', QS, 0);
    let s = e.nextQuestion(0);
    assert.equal(s.phase, 'warming_up', 'cannot advance without voiced unless skipping');
    s = e.nextQuestion(0, { skip: true });
    assert.equal(s.currentQuestion.id, 'q2');
    s = e.finish(0);
    assert.equal(s.phase, 'completed');
  });

  test('60-second Signal Check buffers waveform traces and tracks elapsed time', () => {
    const e = new RehearsalEngine();
    let s = e.startSignalCheck(0);
    assert.equal(s.phase, 'signal_check');
    let r = feed(e, 0, 10_000, { blinking: true });
    s = r.state;
    assert.equal(s.signalCheck.elapsedSeconds, 10);
    assert.equal(s.signalCheck.active, true);
    assert.ok(s.signalCheck.upperTrace.length > 30);
    assert.equal(s.signalCheck.breathingBpm, 14);
    assert.equal(s.signalCheck.breathingStable, true);
    assert.equal(s.signalCheck.pulseBpm, 70);
    assert.equal(s.signalCheck.blinking, true);
    assert.ok(s.signalCheck.fps > 0);
    r = feed(e, r.t, 70_000);
    s = r.state;
    assert.ok(s.signalCheck.upperTrace.length <= 180, 'ring buffer bounded');
    assert.ok(s.signalCheck.lowerTrace.length <= 180);
    assert.equal(s.signalCheck.upperTrace.length, 180);
    assert.equal(s.signalCheck.elapsedSeconds, 60, 'elapsed capped at 60');
    assert.equal(s.signalCheck.done, true);
    assert.equal(s.signalCheck.packetsReceived, 280);
    s = e.stopSignalCheck(70_000);
    assert.equal(s.phase, 'idle');
  });

  test('resetSignalCheck clears a finished or running check back to a fresh 0 / 60s', () => {
    const e = new RehearsalEngine();
    e.startSignalCheck(0);
    let r = feed(e, 0, 70_000);
    let s = r.state;
    assert.equal(s.signalCheck.done, true);
    s = e.resetSignalCheck(71_000);
    assert.equal(s.signalCheck, null, 'finished check forgotten');
    assert.equal(s.phase, 'idle');
    s = e.startSignalCheck(72_000);
    assert.equal(s.signalCheck.elapsedSeconds, 0);
    s = e.resetSignalCheck(80_000);
    assert.equal(s.signalCheck, null, 'running check forgotten');
    assert.equal(s.phase, 'idle', 'running check returns to the previous phase');
  });

  test('signal check started mid-rehearsal returns to the rehearsal afterwards', () => {
    const e = new RehearsalEngine();
    const t = toUnlocked(e);
    e.startSignalCheck(t);
    const s = e.stopSignalCheck(t + 5_000);
    assert.equal(s.phase, 'unlocked_speak');
  });
});

describe('question bank', () => {
  test('has all 4 categories, 12-16 questions, complete fields', () => {
    const cats = ['medication-safety', 'diagnosis-clarity', 'second-opinion', 'loved-one-advocacy'];
    assert.deepEqual(QUESTION_CATEGORIES.map((c) => c.id).sort(), [...cats].sort());
    assert.ok(QUESTION_BANK.length >= 12 && QUESTION_BANK.length <= 16, 'count ' + QUESTION_BANK.length);
    const ids = new Set();
    for (const c of cats) assert.ok(QUESTION_BANK.filter((q) => q.category === c).length >= 3, c);
    for (const q of QUESTION_BANK) {
      for (const k of ['id', 'category', 'title', 'prompt', 'whyItMatters']) assert.ok(typeof q[k] === 'string' && q[k].trim(), q.id + ' ' + k);
      assert.equal(typeof q.defaultHardest, 'boolean');
      assert.ok(!ids.has(q.id), 'duplicate id ' + q.id);
      ids.add(q.id);
    }
    assert.ok(QUESTION_BANK.some((q) => q.defaultHardest));
    const copy = getQuestionBank();
    copy.questions[0].prompt = 'mutated';
    assert.notEqual(QUESTION_BANK[0].prompt, 'mutated');
  });

  test('contains no diagnostic or treatment claims', () => {
    const banned = [/you have (cancer|diabetes|a disease)/i, /diagnos(e|is) (you|your)/i, /we recommend/i, /you should take/i, /cure/i, /prescri(be|ption) for you/i, /interview/i];
    for (const q of QUESTION_BANK) {
      const text = [q.title, q.prompt, q.whyItMatters].join(' ');
      for (const re of banned) assert.ok(!re.test(text), q.id + ' matched ' + re);
    }
  });
});

describe('local store', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sayit-store-'));

  test('consent defaults and recording', () => {
    const s = new LocalStore(dir);
    const c0 = s.getConsent();
    assert.equal(c0.accepted, false);
    assert.equal(c0.cameraFramesNeverSaved, true);
    assert.equal(c0.telemetryDisabled, true);
    const c1 = s.setConsent(true, new Date('2026-12-27T10:00:00Z'));
    assert.equal(c1.accepted, true);
    assert.equal(c1.acceptedAt, '2026-12-27T10:00:00.000Z');
    assert.ok(c1.privacyVersion);
    const reloaded = new LocalStore(dir).getConsent();
    assert.equal(reloaded.accepted, true);
  });

  test('session CRUD, template resolution, results merge', () => {
    const s = new LocalStore(dir);
    const created = s.saveSession({
      visitTitle: 'Cardiology follow-up',
      specialistNote: 'Dr A, City Clinic',
      questions: [
        { templateId: 'med-02' },
        { text: 'Can my daughter join the call?', isHardest: false },
      ],
    });
    assert.ok(created.id);
    assert.equal(created.questions.length, 2);
    assert.equal(created.questions[0].category, 'medication-safety');
    assert.equal(created.questions[0].isHardest, true);
    assert.equal(created.questions[1].isCustom, true);
    assert.equal(created.questions[1].voiced, false);
    assert.equal(s.listSessions().length, 1);
    assert.deepEqual(s.getSession(created.id).visitTitle, 'Cardiology follow-up');

    const updated = s.saveSession({ ...created, visitTitle: 'Cardiology follow-up 2' });
    assert.equal(updated.id, created.id);
    assert.equal(s.listSessions().length, 1);
    assert.equal(s.getSession(created.id).visitTitle, 'Cardiology follow-up 2');

    const merged = s.applyResults(created.id, [{ id: created.questions[0].id, voiced: true, voicedAt: 'x', attempts: 2, speakPulseDeltaBpm: 6 }], false);
    assert.equal(merged.questions[0].voiced, true);
    assert.equal(merged.questions[0].attempts, 2);

    assert.throws(() => s.saveSession({ questions: [] }));
    assert.equal(s.deleteSession(created.id), true);
    assert.equal(s.getSession(created.id), null);
    assert.equal(s.deleteSession('nope'), false);
  });

  test('wipeAllData removes the file and resets memory', () => {
    const s = new LocalStore(dir);
    s.setConsent(true);
    s.saveSession({ questions: [{ text: 'Q?' }] });
    assert.ok(fs.existsSync(s.filePath));
    s.wipeAllData();
    assert.equal(fs.existsSync(s.filePath), false);
    assert.equal(s.getConsent().accepted, false);
    assert.equal(s.listSessions().length, 0);
    assert.equal(new LocalStore(dir).listSessions().length, 0);
  });
});

describe('visit card', () => {
  const session = {
    id: 's',
    visitTitle: 'Visit <script>alert(1)</script>',
    specialistNote: 'Dr "B" & clinic',
    createdAt: '2026-12-27T09:00:00Z',
    updatedAt: '2026-12-27T09:00:00Z',
    questions: [
      { id: 'a', text: 'Why this <b>medicine</b>?', category: 'medication-safety', isCustom: false, isHardest: true, voiced: true, voicedAt: 'x', settleSeconds: 8, baselineBreathingBpm: 14, baselinePulseBpm: 70, speakPulseDeltaBpm: 5, attempts: 1 },
      { id: 'b', text: 'Can I get copies?', category: 'second-opinion', isCustom: false, isHardest: false, voiced: false, voicedAt: null, settleSeconds: null, baselineBreathingBpm: null, baselinePulseBpm: null, speakPulseDeltaBpm: null, attempts: 0 },
    ],
  };

  test('plain text card', () => {
    const txt = buildVisitCardText(session);
    assert.match(txt, /Voiced ✓/);
    assert.match(txt, /To practice/);
    assert.match(txt, /\[Priority\]/);
    assert.match(txt, /Answer notes: ____/);
    assert.match(txt, /Questions voiced out loud: 1 of 2/);
    assert.match(txt, /14 breaths\/min/);
    assert.ok(txt.includes(VISIT_CARD_FOOTER));
    assert.match(txt, /not medical advice/);
  });

  test('HTML card escapes user input and has print layout', () => {
    const html = buildVisitCardHtml(session);
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;b&gt;medicine&lt;/b&gt;'));
    assert.ok(html.includes('Dr &quot;B&quot; &amp; clinic'));
    assert.match(html, /Voiced ✓/);
    assert.match(html, /To practice/);
    assert.match(html, /Priority/);
    assert.match(html, /class="rule"/);
    assert.match(html, /Rehearsal Snapshot/);
    assert.match(html, /@page/);
    assert.ok(html.includes('No video recorded'));
    assert.ok(html.includes('not medical advice'));
  });
});

describe('privacy guards', () => {
  test('main process keeps telemetry off and never writes frames', () => {
    const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
    // SDK construction moved to the shared runner used by Electron and the web bridge.
    const runner = fs.readFileSync(path.join(root, 'electron/sdkRunner.ts'), 'utf8');
    assert.match(main + runner, /enableTelemetry:\s*false/);
    assert.ok(!/enableTelemetry:\s*true/.test(main + runner));
    assert.ok(!/writeFileSync\([^)]*frame/i.test(main));
    const preload = fs.readFileSync(path.join(root, 'electron/preload.ts'), 'utf8');
    assert.ok(!/PRESAGE_API_KEY/.test(preload));
    assert.ok(!/require\(['"](node:)?fs/.test(preload));
  });
});
