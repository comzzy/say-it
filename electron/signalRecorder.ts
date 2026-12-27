/**
 * Say It — numeric-only signal recorder.
 *
 * Records a live session's decoded SmartSpectra signals as numbers and
 * booleans with relative timestamps, so a real session can be replayed later
 * (Judge Replay Mode) and reused in tests.
 *
 * Privacy: recordings contain ONLY numeric physiological signals, timestamps
 * and status codes. Any binary, image, pixel, frame or buffer field is
 * stripped before a sample is kept, and the saved JSON is re-checked so no
 * string other than metadata can slip in. Camera frames never reach this file.
 *
 * Locations:
 *   - user recordings:    <dataDir>/recordings/<id>.json
 *   - bundled recordings: <projectRoot>/data/recordings/<id>.json
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SayItMetrics, TraceSample } from '../src/types/sayIt';

export const RECORDING_SCHEMA_VERSION = 1;
export const MAX_RECORDING_SAMPLES = 200_000;

export type RecordingSource = 'live' | 'sample' | 'imported';

/** One recorded metrics packet. Numbers / booleans / null only. */
export interface RecordedSample {
  relativeMs: number;
  breathingRate: number | null;
  breathingConfidence: number | null;
  breathingStable: boolean | null;
  /** Chest (upper) breathing trace values in this packet. */
  upperTrace: number[];
  /** Abdomen (lower) breathing trace values in this packet. */
  lowerTrace: number[];
  pulseRate: number | null;
  pulseConfidence: number | null;
  pulseStable: boolean | null;
  talkingDetected: boolean | null;
  talkingStable: boolean | null;
  blinkingDetected: boolean | null;
  blinkingStable: boolean | null;
  validationCode: number | null;
}

export interface SignalRecording {
  schemaVersion: number;
  id: string;
  label: string;
  source: RecordingSource;
  note: string;
  createdAt: string;
  durationMs: number;
  sampleCount: number;
  /** Always true: recordings never contain video, images or pixels. */
  numericOnly: true;
  samples: RecordedSample[];
}

export interface RecordingMeta {
  id: string;
  label: string;
  source: RecordingSource;
  note: string;
  createdAt: string;
  durationMs: number;
  sampleCount: number;
  bundled: boolean;
  numericOnly: true;
}

export const SAMPLE_FIELDS = [
  'relativeMs',
  'breathingRate',
  'breathingConfidence',
  'breathingStable',
  'upperTrace',
  'lowerTrace',
  'pulseRate',
  'pulseConfidence',
  'pulseStable',
  'talkingDetected',
  'talkingStable',
  'blinkingDetected',
  'blinkingStable',
  'validationCode',
] as const;

const FORBIDDEN_KEY = /(pixel|image|video|frame|buffer|bitmap|rgba|rgb|jpeg|jpg|png|photo|snapshot|thumbnail|data|bytes|blob)/i;

function finiteOrNull(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'bigint') return Number(v);
  return null;
}

function boolOrNull(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  if (v === 0 || v === 1) return v === 1;
  return null;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Trace -> plain numbers. Accepts number[] or TraceSample[]; drops anything else (binary, strings, objects). */
export function numericTrace(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  const out: number[] = [];
  for (const item of v) {
    if (typeof item === 'number') {
      if (Number.isFinite(item)) out.push(round3(item));
    } else if (item && typeof item === 'object' && !ArrayBuffer.isView(item) && !(item instanceof ArrayBuffer)) {
      const n = finiteOrNull((item as TraceSample).value);
      if (n !== null) out.push(round3(n));
    }
  }
  return out;
}

/** True if the object carries any binary / image-like field (used by tests and sanitising). */
export function hasBinaryFields(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  if (ArrayBuffer.isView(obj) || obj instanceof ArrayBuffer) return true;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (FORBIDDEN_KEY.test(k)) return true;
    if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return true;
    if (typeof v === 'string' && /^data:(image|video)/i.test(v)) return true;
  }
  return false;
}

/**
 * Keep only the whitelisted numeric/boolean fields of a sample. Everything
 * else (including pixel buffers, images, strings) is dropped.
 */
export function sanitizeSample(raw: unknown, fallbackRelativeMs = 0): RecordedSample | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const rel = finiteOrNull(o.relativeMs);
  return {
    relativeMs: Math.max(0, Math.round(rel ?? fallbackRelativeMs)),
    breathingRate: finiteOrNull(o.breathingRate),
    breathingConfidence: finiteOrNull(o.breathingConfidence),
    breathingStable: boolOrNull(o.breathingStable),
    upperTrace: numericTrace(o.upperTrace),
    lowerTrace: numericTrace(o.lowerTrace),
    pulseRate: finiteOrNull(o.pulseRate),
    pulseConfidence: finiteOrNull(o.pulseConfidence),
    pulseStable: boolOrNull(o.pulseStable),
    talkingDetected: boolOrNull(o.talkingDetected),
    talkingStable: boolOrNull(o.talkingStable),
    blinkingDetected: boolOrNull(o.blinkingDetected),
    blinkingStable: boolOrNull(o.blinkingStable),
    validationCode: finiteOrNull(o.validationCode),
  };
}

/** Convert one decoded, normalised SDK metrics packet into a recorded sample. */
export function sampleFromMetrics(metrics: SayItMetrics, relativeMs: number, validationCode: number | null): RecordedSample {
  return sanitizeSample({
    relativeMs,
    breathingRate: metrics.breathingRate?.value ?? null,
    breathingConfidence: metrics.breathingRate?.confidence ?? null,
    breathingStable: metrics.breathingRate?.stable ?? null,
    upperTrace: metrics.chestTrace,
    lowerTrace: metrics.abdomenTrace,
    pulseRate: metrics.pulseRate?.value ?? null,
    pulseConfidence: metrics.pulseRate?.confidence ?? null,
    pulseStable: metrics.pulseRate?.stable ?? null,
    talkingDetected: metrics.talking?.detected ?? null,
    talkingStable: metrics.talking?.stable ?? null,
    blinkingDetected: metrics.blinking?.detected ?? null,
    blinkingStable: metrics.blinking?.stable ?? null,
    validationCode,
  })!;
}

/** Rebuild a renderer-safe SayItMetrics packet from a recorded sample (for replay). */
export function metricsFromSample(s: RecordedSample, atMs: number): SayItMetrics {
  const ts = s.relativeMs * 1000;
  const trace = (vals: number[]): TraceSample[] => vals.map((v) => ({ value: v, stable: null, timestampUs: ts }));
  return {
    eventTimestampUs: ts,
    receivedAtMs: atMs,
    breathingRate: s.breathingRate === null && s.breathingConfidence === null && s.breathingStable === null
      ? null
      : { value: s.breathingRate, stable: s.breathingStable, confidence: s.breathingConfidence, timestampUs: ts },
    chestTrace: trace(s.upperTrace),
    abdomenTrace: trace(s.lowerTrace),
    talking: s.talkingDetected === null && s.talkingStable === null
      ? null
      : { detected: s.talkingDetected, stable: s.talkingStable, timestampUs: ts },
    blinking: s.blinkingDetected === null && s.blinkingStable === null
      ? null
      : { detected: s.blinkingDetected, stable: s.blinkingStable, timestampUs: ts },
    pulseRate: s.pulseRate === null && s.pulseStable === null && s.pulseConfidence === null
      ? null
      : { value: s.pulseRate, stable: s.pulseStable, confidence: s.pulseConfidence, timestampUs: ts },
  };
}

function cleanText(v: unknown, max: number, fallback: string): string {
  if (typeof v !== 'string') return fallback;
  const t = v.replace(/[\u0000-\u001f]/g, ' ').trim();
  return t ? t.slice(0, max) : fallback;
}

export function isSafeRecordingId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(id);
}

/** Parse + sanitise a recording loaded from disk or passed in. Throws if unusable. */
export function sanitizeRecording(raw: unknown, fallbackId: string): SignalRecording {
  if (!raw || typeof raw !== 'object') throw new Error('Recording is not a JSON object.');
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.samples)) throw new Error('Recording has no samples array.');
  const samples: RecordedSample[] = [];
  let prev = 0;
  for (const s of o.samples.slice(0, MAX_RECORDING_SAMPLES)) {
    const clean = sanitizeSample(s, prev);
    if (!clean) continue;
    if (clean.relativeMs < prev) clean.relativeMs = prev; // keep monotonic
    prev = clean.relativeMs;
    samples.push(clean);
  }
  const id = isSafeRecordingId(o.id) ? o.id : fallbackId;
  const source: RecordingSource = o.source === 'sample' || o.source === 'imported' ? o.source : 'live';
  const last = samples.length ? samples[samples.length - 1].relativeMs : 0;
  const duration = finiteOrNull(o.durationMs);
  return {
    schemaVersion: RECORDING_SCHEMA_VERSION,
    id,
    label: cleanText(o.label, 120, id),
    source,
    note: cleanText(o.note, 400, ''),
    createdAt: typeof o.createdAt === 'string' && !Number.isNaN(Date.parse(o.createdAt)) ? o.createdAt : new Date(0).toISOString(),
    durationMs: Math.max(last, duration ?? 0),
    sampleCount: samples.length,
    numericOnly: true,
    samples,
  };
}

/** Final guard before writing: every sample value must be a number, boolean, null or number array. */
export function assertNumericOnly(rec: SignalRecording): void {
  for (const s of rec.samples) {
    for (const [k, v] of Object.entries(s)) {
      if (!(SAMPLE_FIELDS as readonly string[]).includes(k)) throw new Error(`Unexpected recording field: ${k}`);
      if (Array.isArray(v)) {
        if (!v.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new Error(`Non-numeric trace value in ${k}`);
      } else if (!(v === null || typeof v === 'number' || typeof v === 'boolean')) {
        throw new Error(`Non-numeric recording value in ${k}`);
      }
    }
  }
}

export function toMeta(rec: SignalRecording, bundled: boolean): RecordingMeta {
  return {
    id: rec.id,
    label: rec.label,
    source: rec.source,
    note: rec.note,
    createdAt: rec.createdAt,
    durationMs: rec.durationMs,
    sampleCount: rec.sampleCount,
    bundled,
    numericOnly: true,
  };
}

export interface SignalRecorderOptions {
  /** User data directory (recordings saved under <dataDir>/recordings). */
  dataDir: string;
  /** Directories holding bundled read-only recordings. */
  bundledDirs: string[];
  clock?: () => number;
}

interface ActiveRecording {
  label: string;
  startedAtMs: number;
  samples: RecordedSample[];
}

export class SignalRecorder {
  private readonly userDir: string;
  private readonly bundledDirs: string[];
  private readonly clock: () => number;
  private active: ActiveRecording | null = null;

  constructor(opts: SignalRecorderOptions) {
    this.userDir = path.join(opts.dataDir, 'recordings');
    this.bundledDirs = opts.bundledDirs;
    this.clock = opts.clock ?? (() => Date.now());
  }

  get isRecording(): boolean { return this.active !== null; }

  getRecordingStatus(): { recording: boolean; label: string | null; elapsedMs: number; sampleCount: number } {
    if (!this.active) return { recording: false, label: null, elapsedMs: 0, sampleCount: 0 };
    return {
      recording: true,
      label: this.active.label,
      elapsedMs: Math.max(0, this.clock() - this.active.startedAtMs),
      sampleCount: this.active.samples.length,
    };
  }

  startRecording(label?: unknown): { ok: boolean; recording: boolean; label: string; startedAtMs: number; error?: string } {
    if (this.active) {
      return { ok: false, recording: true, label: this.active.label, startedAtMs: this.active.startedAtMs, error: 'A recording is already running.' };
    }
    const startedAtMs = this.clock();
    this.active = { label: cleanText(label, 120, 'Live SmartSpectra session'), startedAtMs, samples: [] };
    return { ok: true, recording: true, label: this.active.label, startedAtMs };
  }

  /** Append one decoded metrics packet (numeric fields only). Ignored when not recording. */
  recordMetrics(metrics: SayItMetrics, validationCode: number | null, nowMs?: number): void {
    if (!this.active) return;
    if (this.active.samples.length >= MAX_RECORDING_SAMPLES) return;
    const now = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : this.clock();
    const rel = Math.max(0, now - this.active.startedAtMs);
    const prev = this.active.samples.length ? this.active.samples[this.active.samples.length - 1].relativeMs : 0;
    this.active.samples.push(sampleFromMetrics(metrics, Math.max(prev, rel), validationCode));
  }

  stopRecording(): { ok: boolean; recording: RecordingMeta | null; error?: string } {
    if (!this.active) return { ok: false, recording: null, error: 'No recording is running.' };
    const a = this.active;
    this.active = null;
    const createdAt = new Date(a.startedAtMs).toISOString();
    const stamp = createdAt.replace(/[:.]/g, '-');
    let id = `live-${stamp}`;
    let n = 2;
    while (this.findFile(id)) id = `live-${stamp}-${n++}`;
    const last = a.samples.length ? a.samples[a.samples.length - 1].relativeMs : 0;
    const rec: SignalRecording = {
      schemaVersion: RECORDING_SCHEMA_VERSION,
      id,
      label: a.label,
      source: 'live',
      note: 'Live SmartSpectra session recorded by Say It. Numeric signals, timestamps and status codes only; no video or images.',
      createdAt,
      durationMs: Math.max(last, Math.round(this.clock() - a.startedAtMs)),
      sampleCount: a.samples.length,
      numericOnly: true,
      samples: a.samples,
    };
    assertNumericOnly(rec);
    fs.mkdirSync(this.userDir, { recursive: true });
    const file = path.join(this.userDir, `${id}.json`);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(rec, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return { ok: true, recording: toMeta(rec, false) };
  }

  cancelRecording(): { ok: boolean } {
    const had = this.active !== null;
    this.active = null;
    return { ok: had };
  }

  private readFile(file: string, fallbackId: string): SignalRecording | null {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      return sanitizeRecording(raw, fallbackId);
    } catch {
      return null;
    }
  }

  private listDir(dir: string): string[] {
    try {
      return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter(isSafeRecordingId);
    } catch {
      return [];
    }
  }

  private findFile(id: string): { file: string; bundled: boolean } | null {
    if (!isSafeRecordingId(id)) return null;
    const user = path.join(this.userDir, `${id}.json`);
    if (fs.existsSync(user)) return { file: user, bundled: false };
    for (const dir of this.bundledDirs) {
      const f = path.join(dir, `${id}.json`);
      if (fs.existsSync(f)) return { file: f, bundled: true };
    }
    return null;
  }

  listRecordings(): RecordingMeta[] {
    const out: RecordingMeta[] = [];
    const seen = new Set<string>();
    for (const dir of this.bundledDirs) {
      for (const id of this.listDir(dir)) {
        if (seen.has(id)) continue;
        const rec = this.readFile(path.join(dir, `${id}.json`), id);
        if (!rec) continue;
        seen.add(id);
        out.push(toMeta({ ...rec, id }, true));
      }
    }
    for (const id of this.listDir(this.userDir)) {
      if (seen.has(id)) continue;
      const rec = this.readFile(path.join(this.userDir, `${id}.json`), id);
      if (!rec) continue;
      seen.add(id);
      out.push(toMeta({ ...rec, id }, false));
    }
    return out.sort((a, b) => (a.bundled === b.bundled ? b.createdAt.localeCompare(a.createdAt) : a.bundled ? -1 : 1));
  }

  getRecording(id: unknown): SignalRecording | null {
    if (!isSafeRecordingId(id)) return null;
    const found = this.findFile(id);
    if (!found) return null;
    const rec = this.readFile(found.file, id);
    return rec ? { ...rec, id } : null;
  }

  isBundled(id: unknown): boolean {
    if (!isSafeRecordingId(id)) return false;
    const found = this.findFile(id);
    return !!found && found.bundled;
  }

  /** Delete a user recording. Bundled recordings are read-only. */
  deleteRecording(id: unknown): { ok: boolean; error?: string } {
    if (!isSafeRecordingId(id)) return { ok: false, error: 'Invalid recording id.' };
    const found = this.findFile(id);
    if (!found) return { ok: false, error: 'Recording not found.' };
    if (found.bundled) return { ok: false, error: 'Bundled recordings cannot be deleted.' };
    try {
      fs.rmSync(found.file, { force: true });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Remove all user recordings (used by wipe). */
  deleteAllUserRecordings(): void {
    try { fs.rmSync(this.userDir, { recursive: true, force: true }); } catch { /* ignore */ }
    this.active = null;
  }
}
