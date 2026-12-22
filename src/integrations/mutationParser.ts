import type { MutantSummary } from '../types.js';

/** Default number of surviving mutants kept for the Tirion retry prompt. */
export const DEFAULT_MAX_SURVIVORS = 10;
/** Longest original/mutated snippet kept, ellipsis included. */
export const SNIPPET_MAX_CHARS = 120;
const UNAVAILABLE_SNIPPET = '<source unavailable>';

export type SurvivingMutant = MutantSummary['survivingMutants'][number] & {
  file: string;
  /** True for a mutant no test reached (status NoCoverage), false for one that was run and survived. */
  noCoverage: boolean;
};

/**
 * Per-file mutation result. `total` counts every mutant Stryker reported for the file (any status).
 * `killRate` is a percentage with 2 decimals, or null when killed + survived + timeouts is 0.
 * `survivingMutants` holds at most the requested top N (Survived and NoCoverage), ordered by line.
 */
export interface MutationSummary extends Omit<MutantSummary, 'killRate' | 'survivingMutants'> {
  noCoverage: number;
  killRate: number | null;
  survivingMutants: SurvivingMutant[];
}

export type ParseResult = { ok: true; summary: MutationSummary } | { ok: false; reason: string };

export interface ParseOptions {
  maxSurvivors?: number;
}

interface Position {
  line: number;
  column: number;
}

interface RawMutant {
  mutatorName: string;
  replacement: string;
  status: string;
  start: Position;
  end: Position;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readPosition(value: unknown): Position | undefined {
  if (!isRecord(value) || typeof value.line !== 'number' || typeof value.column !== 'number') {
    return undefined;
  }
  return { line: value.line, column: value.column };
}

function readMutant(value: unknown): RawMutant | undefined {
  if (!isRecord(value) || typeof value.status !== 'string' || typeof value.mutatorName !== 'string') {
    return undefined;
  }
  if (value.replacement !== undefined && typeof value.replacement !== 'string') {
    return undefined;
  }
  const location = isRecord(value.location) ? value.location : undefined;
  const start = readPosition(location?.start);
  const end = readPosition(location?.end);
  if (start === undefined || end === undefined) {
    return undefined;
  }
  return { mutatorName: value.mutatorName, replacement: value.replacement ?? '', status: value.status, start, end };
}

function readMutants(list: unknown[]): RawMutant[] | undefined {
  const mutants: RawMutant[] = [];
  for (const entry of list) {
    const mutant = readMutant(entry);
    if (mutant === undefined) {
      return undefined;
    }
    mutants.push(mutant);
  }
  return mutants;
}

function normalisePath(path: string): string {
  const slashed = path.split('\\').join('/');
  return slashed.startsWith('./') ? slashed.slice(2) : slashed;
}

function findFileEntry(files: Record<string, unknown>, relativeFile: string): unknown {
  const wanted = normalisePath(relativeFile);
  const key = Object.keys(files).find((candidate) => normalisePath(candidate) === wanted);
  return key === undefined ? undefined : files[key];
}

/** killed / (killed + survived + timeouts) as a percentage rounded to 2 decimals; null when the denominator is 0. */
export function computeKillRate(killed: number, survived: number, timeouts: number): number | null {
  const denominator = killed + survived + timeouts;
  if (denominator === 0) {
    return null;
  }
  return Math.round((killed / denominator) * 10000) / 100;
}

export function truncateSnippet(text: string): string {
  const trimmed = text.trim();
  return trimmed.length <= SNIPPET_MAX_CHARS ? trimmed : `${trimmed.slice(0, SNIPPET_MAX_CHARS - 1)}…`;
}

/** Slices source by a Stryker location: 1-based line and column, end column exclusive. */
export function sliceSource(source: string, start: Position, end: Position): string | undefined {
  const lines = source.split('\r\n').join('\n').split('\n');
  const valid = start.line >= 1 && end.line >= start.line && end.line <= lines.length;
  if (!valid || start.column < 1 || end.column < 1) {
    return undefined;
  }
  const first = lines[start.line - 1] ?? '';
  const last = lines[end.line - 1] ?? '';
  if (start.line === end.line) {
    return first.slice(start.column - 1, end.column - 1);
  }
  const middle = lines.slice(start.line, end.line - 1);
  return [first.slice(start.column - 1), ...middle, last.slice(0, end.column - 1)].join('\n');
}

function toSurvivor(file: string, source: string, mutant: RawMutant): SurvivingMutant {
  const original = sliceSource(source, mutant.start, mutant.end);
  return {
    file,
    line: mutant.start.line,
    mutator: mutant.mutatorName,
    original: original === undefined ? UNAVAILABLE_SNIPPET : truncateSnippet(original),
    mutated: truncateSnippet(mutant.replacement),
    noCoverage: mutant.status === 'NoCoverage',
  };
}

function byPosition(a: RawMutant, b: RawMutant): number {
  return a.start.line - b.start.line || a.start.column - b.start.column;
}

function countStatus(mutants: readonly RawMutant[], status: string): number {
  return mutants.filter((mutant) => mutant.status === status).length;
}

function buildSummary(file: string, source: string, mutants: readonly RawMutant[], maxSurvivors: number): MutationSummary {
  const killed = countStatus(mutants, 'Killed');
  const survived = countStatus(mutants, 'Survived');
  const timeouts = countStatus(mutants, 'Timeout');
  const survivors = mutants
    .filter((mutant) => mutant.status === 'Survived' || mutant.status === 'NoCoverage')
    .sort(byPosition)
    .slice(0, Math.max(0, maxSurvivors))
    .map((mutant) => toSurvivor(file, source, mutant));
  return {
    file,
    total: mutants.length,
    killed,
    survived,
    timeouts,
    noCoverage: countStatus(mutants, 'NoCoverage'),
    killRate: computeKillRate(killed, survived, timeouts),
    survivingMutants: survivors,
  };
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false; reason: string } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `malformed JSON: ${message}` };
  }
}

/** Parses a Stryker (mutation-testing-report-schema) JSON report for one file. Never throws. */
export function parseStrykerReport(json: string, relativeFile: string, options: ParseOptions = {}): ParseResult {
  const parsed = parseJson(json);
  if (!parsed.ok) {
    return parsed;
  }
  if (!isRecord(parsed.value) || !isRecord(parsed.value.files)) {
    return { ok: false, reason: 'report has no "files" object' };
  }
  const entry = findFileEntry(parsed.value.files, relativeFile);
  if (entry === undefined) {
    return { ok: false, reason: `file ${relativeFile} is not in the report` };
  }
  if (!isRecord(entry) || typeof entry.source !== 'string' || !Array.isArray(entry.mutants)) {
    return { ok: false, reason: `report entry for ${relativeFile} has no source text or mutants array` };
  }
  const mutants = readMutants(entry.mutants);
  if (mutants === undefined) {
    return { ok: false, reason: `report entry for ${relativeFile} has a mutant that does not match the schema` };
  }
  const summary = buildSummary(relativeFile, entry.source, mutants, options.maxSurvivors ?? DEFAULT_MAX_SURVIVORS);
  return { ok: true, summary };
}

function describeSurvivor(survivor: SurvivingMutant, index: number): string {
  const label = survivor.noCoverage ? 'NOT COVERED by any test' : 'SURVIVED';
  return `${index + 1}. line ${survivor.line} [${survivor.mutator}] ${label}: \`${survivor.original}\` became \`${survivor.mutated}\``;
}

/** Plain text for the Tirion retry prompt. Empty string when nothing survived. */
export function formatSurvivorsForPrompt(summary: MutationSummary): string {
  if (summary.survivingMutants.length === 0) {
    return '';
  }
  const header =
    `Mutation testing of ${summary.file}: ${summary.survived} mutants survived and ` +
    `${summary.noCoverage} were not covered by any test (showing ${summary.survivingMutants.length}, ordered by line). ` +
    'Add or strengthen tests so each of these changes would make a test fail:';
  return [header, ...summary.survivingMutants.map((survivor, index) => describeSurvivor(survivor, index))].join('\n');
}
