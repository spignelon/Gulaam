import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs';
import { dirname } from 'path';

/** The metrics kept, named as SonarQube Cloud names them (`/api/measures/component`). Values are percentages. */
export const COVERAGE_METRICS = ['coverage', 'line_coverage', 'branch_coverage'] as const;
export type CoverageMetric = (typeof COVERAGE_METRICS)[number];
export type CoverageMetrics = Partial<Record<CoverageMetric, number>>;

export type CoverageSource = 'sonar' | 'local';
export type CoveragePhase = 'start' | 'after-merge' | 'end';

const SOURCES: readonly string[] = ['sonar', 'local'];
const PHASES: readonly string[] = ['start', 'after-merge', 'end'];
const MAX_PERCENT = 100;

/** One reading of the target's overall coverage: one line of runs/coverage.jsonl. */
export interface CoverageReading {
  /** ISO-8601 with the local offset. */
  ts: string;
  source: CoverageSource;
  phase: CoveragePhase;
  metrics: CoverageMetrics;
  itemId?: string;
  /** The branch the numbers were measured on (local readings only: Vitest measures whatever is checked out). */
  ref?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPercent(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_PERCENT;
}

/** The known metrics of a raw object. Returns undefined when one is present but not a percentage, or none is present. */
function parseMetrics(raw: unknown): CoverageMetrics | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const metrics: CoverageMetrics = {};
  for (const key of COVERAGE_METRICS) {
    const value = raw[key];
    if (value === undefined) {
      continue;
    }
    if (!isPercent(value)) {
      return undefined;
    }
    metrics[key] = value;
  }
  return Object.keys(metrics).length === 0 ? undefined : metrics;
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** Validates one parsed JSON value. Returns undefined for anything that is not a complete, well-formed reading. */
export function toCoverageReading(raw: unknown): CoverageReading | undefined {
  if (!isRecord(raw) || !hasText(raw.ts) || Number.isNaN(Date.parse(raw.ts))) {
    return undefined;
  }
  const { source, phase } = raw;
  if (typeof source !== 'string' || !SOURCES.includes(source) || typeof phase !== 'string' || !PHASES.includes(phase)) {
    return undefined;
  }
  const metrics = parseMetrics(raw.metrics);
  if (metrics === undefined) {
    return undefined;
  }
  const reading: CoverageReading = { ts: raw.ts, source: source as CoverageSource, phase: phase as CoveragePhase, metrics };
  if (hasText(raw.itemId)) {
    reading.itemId = raw.itemId;
  }
  if (hasText(raw.ref)) {
    reading.ref = raw.ref;
  }
  return reading;
}

function parseLine(line: string): CoverageReading | undefined {
  try {
    return toCoverageReading(JSON.parse(line));
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  }
}

export interface CoverageFile {
  present: boolean;
  readings: CoverageReading[];
  /** Lines that were not a valid reading (a truncated last line after a crash, or damage). Skipped, never repaired. */
  unreadable: string[];
}

/** Reads runs/coverage.jsonl. A missing file is an empty one; a truncated or damaged line is skipped and reported. */
export function readCoverageFile(path: string): CoverageFile {
  if (!existsSync(path)) {
    return { present: false, readings: [], unreadable: [] };
  }
  const readings: CoverageReading[] = [];
  const unreadable: string[] = [];
  for (const line of readFileSync(path, { encoding: 'utf8' }).split('\n')) {
    if (line.trim() === '') {
      continue;
    }
    const reading = parseLine(line);
    if (reading === undefined) {
      unreadable.push(line);
    } else {
      readings.push(reading);
    }
  }
  return { present: true, readings, unreadable };
}

export interface CoverageJournal {
  /** Appends one line. Never rewrites or removes an earlier one. */
  append(reading: CoverageReading): void;
  readings(): CoverageReading[];
}

/**
 * runs/coverage.jsonl: one JSON line per reading, append-only. A last line cut short by a crash is left as it is; the
 * next append starts on a fresh line so the fragment stays recognisable as crash residue.
 */
export function createCoverageJournal({ path }: { path: string }): CoverageJournal {
  function endsMidLine(): boolean {
    if (!existsSync(path)) {
      return false;
    }
    const text = readFileSync(path, { encoding: 'utf8' });
    return text !== '' && !text.endsWith('\n');
  }

  return {
    append(reading) {
      mkdirSync(dirname(path), { recursive: true });
      const prefix = endsMidLine() ? '\n' : '';
      appendFileSync(path, `${prefix}${JSON.stringify(reading)}\n`, { encoding: 'utf8' });
    },
    readings: () => readCoverageFile(path).readings,
  };
}
