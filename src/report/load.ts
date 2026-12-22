import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { parseTirionResult } from '../integrations/tirionWorker.js';
import { readManifestLenient, type ShiftManifest } from '../logging/manifest.js';
import { readCoverageFile } from '../state/coverageJournal.js';
import { createQuarantineMemory } from '../state/quarantineMemory.js';
import { parseQueueItem } from '../state/itemLedger.js';
import type { QueueItem } from '../types.js';
import { truncate } from './escape.js';
import type {
  CoverageData,
  EffectRecordLine,
  EffectsData,
  ItemsData,
  LogData,
  LogEvent,
  ManifestData,
  QuarantineData,
  ReportState,
  TirionData,
  TirionRecord,
  TraceSpanRow,
  TracesData,
  Unreadable,
} from './model.js';

const MAX_SAMPLES = 3;
const SAMPLE_CHARS = 100;
const RECOVERY_MARKER_KEY = 'recovered';
const CHECKPOINT_SKIP_TEXT = 'skipped (checkpoint)';

/** Where T08 may keep the quarantine store, relative to runs/. The first directory holding the store file wins. */
const QUARANTINE_DIRS = ['memory', 'quarantine', '.'];
const QUARANTINE_FILE = 'quarantine.memory.json';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function emptyUnreadable(): Unreadable {
  return { count: 0, samples: [] };
}

function noteUnreadable(into: Unreadable, sample: string): void {
  into.count += 1;
  if (into.samples.length < MAX_SAMPLES) {
    into.samples.push(truncate(sample, SAMPLE_CHARS));
  }
}

function readBytesOrUndefined(path: string, into: Unreadable): Buffer | undefined {
  if (!existsSync(path)) {
    return undefined;
  }
  try {
    return readFileSync(path);
  } catch (error) {
    noteUnreadable(into, `${path}: ${reasonOf(error)}`);
    return undefined;
  }
}

function nonBlankLines(text: string): string[] {
  return text.split('\n').filter((line) => line.trim().length > 0);
}

/** Parses `<ISO> [STAGE] item=<id> <message>`. Returns undefined for anything that does not fit. */
export function parseLogLine(line: string, index: number): LogEvent | undefined {
  const firstSpace = line.indexOf(' ');
  const atMs = firstSpace < 0 ? Number.NaN : Date.parse(line.slice(0, firstSpace));
  const rest = firstSpace < 0 ? '' : line.slice(firstSpace + 1);
  const close = rest.indexOf(']');
  if (Number.isNaN(atMs) || !rest.startsWith('[') || close < 0) {
    return undefined;
  }
  const afterStage = rest.slice(close + 1).trimStart();
  if (!afterStage.startsWith('item=')) {
    return undefined;
  }
  const space = afterStage.indexOf(' ');
  return {
    index,
    at: line.slice(0, firstSpace),
    atMs,
    stage: rest.slice(1, close),
    itemId: space < 0 ? afterStage.slice('item='.length) : afterStage.slice('item='.length, space),
    message: space < 0 ? '' : afterStage.slice(space + 1),
  };
}

export function loadLog(runsDir: string): LogData {
  const path = join(runsDir, 'night-shift.log');
  const unreadable = emptyUnreadable();
  const bytes = readBytesOrUndefined(path, unreadable);
  const text = bytes?.toString('utf8');
  const lines = text === undefined ? [] : nonBlankLines(text);
  const events: LogEvent[] = [];
  lines.forEach((line, index) => {
    const event = parseLogLine(line, index);
    if (event === undefined) {
      noteUnreadable(unreadable, line);
    } else {
      events.push(event);
    }
  });
  return {
    present: text !== undefined,
    lineCount: lines.length,
    events,
    unreadable,
    skippedCheckpointLines: lines.filter((line) => line.includes(CHECKPOINT_SKIP_TEXT)).length,
    computedSha256: bytes === undefined ? undefined : createHash('sha256').update(bytes).digest('hex'),
  };
}

function parseEffectLine(line: string): EffectRecordLine | 'marker' | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(raw)) {
    return undefined;
  }
  if (typeof raw.key !== 'string' || raw.key === '') {
    return RECOVERY_MARKER_KEY in raw ? 'marker' : undefined;
  }
  return { key: raw.key, at: typeof raw.at === 'string' ? raw.at : '', meta: isRecord(raw.meta) ? raw.meta : {} };
}

export function loadEffects(runsDir: string): EffectsData {
  const unreadable = emptyUnreadable();
  const text = readBytesOrUndefined(join(runsDir, 'effects.jsonl'), unreadable)?.toString('utf8');
  const entries: EffectRecordLine[] = [];
  let recoveryMarkers = 0;
  for (const line of text === undefined ? [] : nonBlankLines(text)) {
    const parsed = parseEffectLine(line);
    if (parsed === 'marker') {
      recoveryMarkers += 1;
    } else if (parsed === undefined) {
      noteUnreadable(unreadable, line);
    } else {
      entries.push(parsed);
    }
  }
  return { present: text !== undefined, entries, unreadable, recoveryMarkers };
}

function jsonFilesIn(dir: string, into: Unreadable): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .sort((a, b) => a.localeCompare(b));
  } catch (error) {
    noteUnreadable(into, `${dir}: ${reasonOf(error)}`);
    return [];
  }
}

function readItemFile(path: string, name: string, items: QueueItem[], unreadable: Unreadable): void {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, { encoding: 'utf8' }));
  } catch (error) {
    noteUnreadable(unreadable, `${name}: ${reasonOf(error)}`);
    return;
  }
  const { item, problem } = parseQueueItem(raw);
  if (item === undefined) {
    noteUnreadable(unreadable, `${name}: ${problem ?? 'invalid item'}`);
  } else {
    items.push(item);
  }
}

export function loadItems(runsDir: string): ItemsData {
  const dir = join(runsDir, 'items');
  const unreadable = emptyUnreadable();
  const items: QueueItem[] = [];
  for (const name of jsonFilesIn(dir, unreadable)) {
    readItemFile(join(dir, name), name, items, unreadable);
  }
  items.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return { present: existsSync(dir), items, unreadable };
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Result files are `<encodeURIComponent(itemId)>-<attempt>.json`. */
export function splitResultName(name: string): { itemId: string; attempt: number } {
  const base = name.endsWith('.json') ? name.slice(0, -'.json'.length) : name;
  const dash = base.lastIndexOf('-');
  const attempt = dash < 0 ? Number.NaN : Number(base.slice(dash + 1));
  if (!Number.isInteger(attempt) || attempt < 1) {
    return { itemId: decodeSafe(base), attempt: 1 };
  }
  return { itemId: decodeSafe(base.slice(0, dash)), attempt };
}

function readTirionFile(path: string, name: string, records: TirionRecord[], unreadable: Unreadable): void {
  try {
    const result = parseTirionResult(path, JSON.parse(readFileSync(path, { encoding: 'utf8' })), 0);
    records.push({
      ...splitResultName(name),
      sessionId: result.sessionId,
      exitCode: result.exitCode,
      classification: result.classification,
      requests: result.requests,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
    });
  } catch (error) {
    noteUnreadable(unreadable, `${name}: ${reasonOf(error)}`);
  }
}

export function loadTirion(runsDir: string): TirionData {
  const dir = join(runsDir, 'tirion');
  const unreadable = emptyUnreadable();
  const records: TirionRecord[] = [];
  for (const name of jsonFilesIn(dir, unreadable)) {
    readTirionFile(join(dir, name), name, records, unreadable);
  }
  return { present: existsSync(dir), records, unreadable };
}

export function loadManifest(runsDir: string): ManifestData {
  const path = join(runsDir, 'shift-manifest.json');
  if (!existsSync(path)) {
    return { present: false };
  }
  try {
    return manifestFields(readManifestLenient(path));
  } catch (error) {
    return { present: true, problem: reasonOf(error) };
  }
}

function manifestFields(raw: Partial<ShiftManifest>): ManifestData {
  if (!isRecord(raw)) {
    throw new Error('shift manifest is not a JSON object');
  }
  const data: ManifestData = { present: true };
  if (typeof raw.start === 'string') {
    data.start = raw.start;
  }
  if (typeof raw.end === 'string' || raw.end === null) {
    data.end = raw.end;
  }
  if (typeof raw.pid === 'number') {
    data.pid = raw.pid;
  }
  if (typeof raw.nodeVersion === 'string') {
    data.nodeVersion = raw.nodeVersion;
  }
  if (typeof raw.gitSha === 'string') {
    data.gitSha = raw.gitSha;
  }
  if (typeof raw.restartCount === 'number') {
    data.restartCount = raw.restartCount;
  }
  if (typeof raw.logSha256 === 'string' || raw.logSha256 === null) {
    data.logSha256 = raw.logSha256;
  }
  return data;
}

function findQuarantineDir(runsDir: string): string | undefined {
  return QUARANTINE_DIRS.map((dir) => join(runsDir, dir)).find((dir) => existsSync(join(dir, QUARANTINE_FILE)));
}

export async function loadQuarantine(runsDir: string): Promise<QuarantineData> {
  const dir = findQuarantineDir(runsDir);
  if (dir === undefined) {
    return { present: false, entries: [] };
  }
  try {
    return { present: true, entries: await createQuarantineMemory({ dir }).list() };
  } catch (error) {
    return { present: true, entries: [], problem: `quarantine memory in ${dir} is unreadable: ${reasonOf(error)}` };
  }
}

/** runs/coverage.jsonl. A missing file is an empty one; damaged or truncated lines are counted and skipped. */
export function loadCoverage(runsDir: string): CoverageData {
  const unreadable = emptyUnreadable();
  try {
    const file = readCoverageFile(join(runsDir, 'coverage.jsonl'));
    file.unreadable.forEach((line) => noteUnreadable(unreadable, line));
    return { present: file.present, readings: file.readings, unreadable };
  } catch (error) {
    noteUnreadable(unreadable, `coverage.jsonl: ${reasonOf(error)}`);
    return { present: true, readings: [], unreadable };
  }
}

const TRACE_EVENT_KIND = 'span.custom';
const TRACE_SPAN_KIND_KEY = 'omega.span.kind';

/** One line of runs/omega/traces.jsonl: an Omega `span.custom` event whose data carries name, durationMs and the span kind. */
export function parseSpanLine(line: string): TraceSpanRow | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return undefined;
  }
  const data = isRecord(raw) && raw.kind === TRACE_EVENT_KIND ? raw.data : undefined;
  if (!isRecord(data) || typeof data.name !== 'string' || typeof data.durationMs !== 'number') {
    return undefined;
  }
  if (!Number.isFinite(data.durationMs) || data.durationMs < 0) {
    return undefined;
  }
  const kind = isRecord(data.attributes) ? data.attributes[TRACE_SPAN_KIND_KEY] : undefined;
  return { name: data.name, kind: typeof kind === 'string' ? kind : 'unknown', durationMs: data.durationMs };
}

/** A truncated last line (a kill mid-write) or any other unparseable line is counted as unreadable, never fatal. */
export function loadTraces(runsDir: string): TracesData {
  const unreadable = emptyUnreadable();
  const text = readBytesOrUndefined(join(runsDir, 'omega', 'traces.jsonl'), unreadable)?.toString('utf8');
  const spans: TraceSpanRow[] = [];
  for (const line of text === undefined ? [] : nonBlankLines(text)) {
    const span = parseSpanLine(line);
    if (span === undefined) {
      noteUnreadable(unreadable, line);
    } else {
      spans.push(span);
    }
  }
  return { present: text !== undefined, spans, unreadable };
}

export async function loadReportState(runsDir: string): Promise<ReportState> {
  return {
    log: loadLog(runsDir),
    effects: loadEffects(runsDir),
    items: loadItems(runsDir),
    tirion: loadTirion(runsDir),
    manifest: loadManifest(runsDir),
    quarantine: await loadQuarantine(runsDir),
    coverage: loadCoverage(runsDir),
    traces: loadTraces(runsDir),
  };
}
