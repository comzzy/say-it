/**
 * Say It — Visit Card exporter (plain text, print HTML, PDF).
 *
 * Text/HTML builders are pure. PDF rendering lazily loads Electron and uses an
 * offscreen BrowserWindow + webContents.printToPDF(). Nothing is uploaded.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { RehearsalSession, SessionQuestion, VisitCardExportResult } from '../src/types/sayIt';

export const VISIT_CARD_FOOTER =
  'Generated locally on your device by Say It. No video recorded. Communication preparation only—not medical advice.';

const CATEGORY_LABELS: Record<string, string> = {
  'medication-safety': 'Medication safety',
  'diagnosis-clarity': 'Understanding the explanation',
  'second-opinion': 'Second opinion',
  'loved-one-advocacy': 'Loved-one advocacy',
  custom: 'My own question',
};

export function escapeHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(iso: string | undefined | null): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { year: 'numeric', month: 'long', day: 'numeric' });
}

function fmt(n: number | null | undefined, unit: string): string | null {
  return typeof n === 'number' && Number.isFinite(n) ? `${Math.round(n * 10) / 10} ${unit}` : null;
}

function avg(values: Array<number | null | undefined>): number | null {
  const v = values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

interface Snapshot {
  voiced: number;
  total: number;
  baselineBreathing: number | null;
  baselinePulse: number | null;
}

function snapshot(session: RehearsalSession): Snapshot {
  const qs = session.questions ?? [];
  return {
    voiced: qs.filter((q) => q.voiced).length,
    total: qs.length,
    baselineBreathing: avg(qs.map((q) => q.baselineBreathingBpm)),
    baselinePulse: avg(qs.map((q) => q.baselinePulseBpm)),
  };
}

function safeName(title: string): string {
  const base = (title || 'visit').replace(/[^a-z0-9-_ ]/gi, '').trim().replace(/\s+/g, '-').slice(0, 60);
  return `Say-It-Visit-Card-${base || 'visit'}.pdf`;
}

export function buildVisitCardText(session: RehearsalSession): string {
  const snap = snapshot(session);
  const lines: string[] = [];
  lines.push('SAY IT — VISIT CARD');
  lines.push(session.visitTitle || 'My visit');
  lines.push(`Date: ${formatDate(session.updatedAt || session.createdAt)}`);
  if (session.specialistNote) lines.push(`Specialist / clinic: ${session.specialistNote}`);
  lines.push('');
  lines.push('MY QUESTIONS');
  (session.questions ?? []).forEach((q: SessionQuestion, i: number) => {
    const badges = [q.voiced ? '[Voiced ✓]' : '[To practice]'];
    if (q.isHardest) badges.push('[Priority]');
    lines.push(`${i + 1}. ${q.text}  ${badges.join(' ')}`);
    lines.push('   Answer notes: ______________________________________________');
    lines.push('                 ______________________________________________');
    lines.push('');
  });
  lines.push('REHEARSAL SNAPSHOT (not a medical measurement)');
  lines.push(`- Questions voiced out loud: ${snap.voiced} of ${snap.total}`);
  const bb = fmt(snap.baselineBreathing, 'breaths/min');
  const bp = fmt(snap.baselinePulse, 'bpm');
  if (bb) lines.push(`- Calm baseline breathing during rehearsal: ${bb}`);
  if (bp) lines.push(`- Calm baseline pulse during rehearsal: ${bp}`);
  lines.push('');
  lines.push(VISIT_CARD_FOOTER);
  return lines.join('\n');
}

export function buildVisitCardHtml(session: RehearsalSession): string {
  const snap = snapshot(session);
  const title = escapeHtml(session.visitTitle || 'My visit');
  const note = session.specialistNote ? escapeHtml(session.specialistNote) : '';
  const date = escapeHtml(formatDate(session.updatedAt || session.createdAt));
  const items = (session.questions ?? []).map((q, i) => {
    const badge = q.voiced
      ? '<span class="badge voiced">Voiced ✓</span>'
      : '<span class="badge todo">To practice</span>';
    const priority = q.isHardest ? '<span class="badge priority">Priority</span>' : '';
    const cat = escapeHtml(CATEGORY_LABELS[q.category] ?? '');
    return `
      <li class="q">
        <div class="q-head">
          <span class="num">${i + 1}.</span>
          <span class="q-text">${escapeHtml(q.text)}</span>
        </div>
        <div class="badges">${badge}${priority}<span class="cat">${cat}</span></div>
        <div class="notes-label">Doctor's answer / notes</div>
        <div class="rule"></div>
        <div class="rule"></div>
      </li>`;
  }).join('');

  const snapLines: string[] = [`<li>Questions voiced out loud: <strong>${snap.voiced} of ${snap.total}</strong></li>`];
  const bb = fmt(snap.baselineBreathing, 'breaths/min');
  const bp = fmt(snap.baselinePulse, 'bpm');
  if (bb) snapLines.push(`<li>Calm baseline breathing during rehearsal: <strong>${escapeHtml(bb)}</strong></li>`);
  if (bp) snapLines.push(`<li>Calm baseline pulse during rehearsal: <strong>${escapeHtml(bp)}</strong></li>`);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Say It — Visit Card — ${title}</title>
<style>
  @page { size: A4; margin: 16mm; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; color: #111; background: #fff; margin: 0; font-size: 12pt; line-height: 1.4; }
  header { border-bottom: 2px solid #111; padding-bottom: 8px; margin-bottom: 14px; }
  .brand { font-size: 10pt; letter-spacing: 0.12em; text-transform: uppercase; }
  h1 { font-size: 20pt; margin: 4px 0; }
  .meta { font-size: 11pt; }
  h2 { font-size: 13pt; margin: 16px 0 8px; }
  ol.qs { list-style: none; padding: 0; margin: 0; }
  li.q { break-inside: avoid; page-break-inside: avoid; margin-bottom: 14px; }
  .q-head { display: flex; gap: 6px; font-size: 12.5pt; font-weight: 600; }
  .badges { margin: 3px 0 4px 22px; }
  .badge { display: inline-block; border: 1.5px solid #111; border-radius: 10px; padding: 0 8px; font-size: 9.5pt; margin-right: 6px; }
  .badge.voiced { background: #111; color: #fff; }
  .badge.priority { border-style: dashed; }
  .cat { font-size: 9.5pt; color: #333; }
  .notes-label { margin-left: 22px; font-size: 9pt; color: #333; }
  .rule { margin: 14px 0 0 22px; border-bottom: 1px solid #555; height: 0; }
  .snapshot { border: 1px solid #111; padding: 8px 12px; margin-top: 10px; break-inside: avoid; }
  .snapshot ul { margin: 4px 0 0 18px; padding: 0; }
  .snapshot .small { font-size: 9pt; }
  footer { margin-top: 18px; border-top: 1px solid #111; padding-top: 6px; font-size: 9pt; }
</style>
</head>
<body>
  <header>
    <div class="brand">Say It · Visit Card</div>
    <h1>${title}</h1>
    <div class="meta">Date: ${date}${note ? `<br />Specialist / clinic: ${note}` : ''}</div>
  </header>
  <h2>My questions</h2>
  <ol class="qs">${items}
  </ol>
  <section class="snapshot">
    <strong>Rehearsal Snapshot</strong> <span class="small">(from your practice session — not a medical measurement)</span>
    <ul>${snapLines.join('')}</ul>
  </section>
  <footer>${escapeHtml(VISIT_CARD_FOOTER)}</footer>
</body>
</html>`;
}

/**
 * Render the Visit Card to PDF with an offscreen BrowserWindow.
 * When outputPath is omitted, asks the user where to save via a save dialog.
 */
export async function exportVisitCardPdf(
  session: RehearsalSession,
  outputPath?: string,
  parent?: unknown,
): Promise<VisitCardExportResult> {
  // Lazy require keeps the pure builders usable from plain Node tests.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const electron = require('electron') as typeof import('electron');
  const { BrowserWindow, dialog } = electron;

  let target = outputPath;
  if (!target) {
    const opts = { title: 'Save Visit Card', defaultPath: safeName(session.visitTitle), filters: [{ name: 'PDF', extensions: ['pdf'] }] };
    const res = parent
      ? await dialog.showSaveDialog(parent as Electron.BrowserWindow, opts)
      : await dialog.showSaveDialog(opts);
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    target = res.filePath;
  }
  if (!/\.pdf$/i.test(target)) target += '.pdf';

  const pdfWin = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, offscreen: false },
  });
  try {
    const html = buildVisitCardHtml(session);
    await pdfWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const pdf = await pdfWin.webContents.printToPDF({ printBackground: true, pageSize: 'A4', preferCSSPageSize: true });
    fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
    fs.writeFileSync(target, pdf);
    return { ok: true, path: target };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (!pdfWin.isDestroyed()) pdfWin.destroy();
  }
}
