import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname, isAbsolute, join, relative } from 'path';
import type { CommandRunner } from './commandRunner.js';
import type { CoverageMetrics } from '../state/coverageJournal.js';
import { isExcluded, isTestFile } from './glob.js';
import type { SonarClient, UncoveredFile } from './sonarClient.js';

const COVERAGE_TIMEOUT_MS = 15 * 60 * 1000;
const LCOV_RELATIVE_PATH = 'coverage/lcov.info';

/** The three Sonar calls Scout and Gatekeeper make. In RUN_MODE=local the gate is never reached. */
export type LocalSonar = Pick<SonarClient, 'getUncoveredFiles' | 'getOpenIssues' | 'evaluateGate'>;

export interface LcovFile {
  path: string;
  linesFound: number;
  linesHit: number;
  branchesFound: number;
  branchesHit: number;
}

function parseCount(value: string, field: string, path: string): number {
  const n = Number(value);
  if (value.trim() === '' || !Number.isInteger(n) || n < 0) {
    throw new Error(`lcov record for ${path}: ${field} must be a non-negative integer, got "${value}"`);
  }
  return n;
}

function emptyRecord(path: string): LcovFile {
  return { path, linesFound: 0, linesHit: 0, branchesFound: 0, branchesHit: 0 };
}

function applyField(record: LcovFile, key: string, value: string): void {
  switch (key) {
    case 'LF':
      record.linesFound = parseCount(value, key, record.path);
      break;
    case 'LH':
      record.linesHit = parseCount(value, key, record.path);
      break;
    case 'BRF':
      record.branchesFound = parseCount(value, key, record.path);
      break;
    case 'BRH':
      record.branchesHit = parseCount(value, key, record.path);
      break;
    default:
      break;
  }
}

/** Reads the per-file totals of an lcov report (SF, LF, LH, BRF, BRH). Other fields are ignored. */
export function parseLcov(text: string): LcovFile[] {
  const files: LcovFile[] = [];
  let current: LcovFile | undefined;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      current = emptyRecord(line.slice(3));
    } else if (line === 'end_of_record' && current !== undefined) {
      files.push(current);
      current = undefined;
    } else if (current !== undefined) {
      const separator = line.indexOf(':');
      if (separator > 0) {
        applyField(current, line.slice(0, separator), line.slice(separator + 1));
      }
    }
  }
  return files;
}

function repoRelative(targetRepoPath: string, path: string): string {
  const relativePath = isAbsolute(path) ? relative(targetRepoPath, path) : path;
  return relativePath.replace(/\\/g, '/');
}

/**
 * Complexity is not in an lcov report, so the number of branches stands in for it (at least 1). Same ranking
 * formula as Sonar's: (uncovered lines + uncovered conditions) x max(1, complexity).
 */
export function toUncoveredFiles(targetRepoPath: string, files: readonly LcovFile[]): UncoveredFile[] {
  const result: UncoveredFile[] = [];
  for (const file of files) {
    const uncoveredLines = Math.max(0, file.linesFound - file.linesHit);
    const uncoveredConditions = Math.max(0, file.branchesFound - file.branchesHit);
    const complexity = Math.max(1, file.branchesFound);
    if (uncoveredLines + uncoveredConditions > 0) {
      result.push({
        path: repoRelative(targetRepoPath, file.path),
        uncoveredLines,
        uncoveredConditions,
        complexity,
        score: (uncoveredLines + uncoveredConditions) * complexity,
      });
    }
  }
  return result.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUncoveredFile(value: unknown): value is UncoveredFile {
  return (
    isRecord(value) &&
    typeof value.path === 'string' &&
    [value.uncoveredLines, value.uncoveredConditions, value.complexity, value.score].every(
      (n) => typeof n === 'number' && Number.isFinite(n),
    )
  );
}

/** Returns the cached ranking, or undefined when there is none. Throws on a cache that is present but invalid. */
function readCache(cachePath: string): UncoveredFile[] | undefined {
  if (!existsSync(cachePath)) {
    return undefined;
  }
  const parsed: unknown = JSON.parse(readFileSync(cachePath, { encoding: 'utf8' }));
  if (!Array.isArray(parsed) || !parsed.every(isUncoveredFile)) {
    throw new Error(`local coverage baseline ${cachePath} is not a list of uncovered files; delete it to measure again`);
  }
  return parsed;
}

function writeCache(cachePath: string, files: readonly UncoveredFile[]): void {
  mkdirSync(dirname(cachePath), { recursive: true });
  const tmp = `${cachePath}.tmp.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(files, null, 2)}\n`, { encoding: 'utf8' });
  renameSync(tmp, cachePath);
}

export interface LocalCoverageOptions {
  run: CommandRunner;
  targetRepoPath: string;
  /**
   * Where the first measurement is kept. Scout runs while an item's branch may be checked out, so the ranking is
   * measured once on the clean base branch and reused, never re-measured on a half-finished item.
   */
  cachePath?: string;
}

/** Runs the target's Vitest with lcov coverage and returns the per-file totals it wrote. */
async function measureLcov(options: LocalCoverageOptions): Promise<LcovFile[]> {
  const { run, targetRepoPath } = options;
  const result = await run('npx', ['vitest', 'run', '--coverage', '--coverage.reporter=lcov'], {
    cwd: targetRepoPath,
    timeoutMs: COVERAGE_TIMEOUT_MS,
  });
  if (result.code !== 0) {
    throw new Error(`coverage run in ${targetRepoPath} exited with code ${result.code}: ${result.stderr.trim().slice(-500)}`);
  }
  const lcovPath = join(targetRepoPath, LCOV_RELATIVE_PATH);
  if (!existsSync(lcovPath)) {
    throw new Error(`coverage run produced no ${LCOV_RELATIVE_PATH} in ${targetRepoPath}`);
  }
  return parseLcov(readFileSync(lcovPath, { encoding: 'utf8' }));
}

async function measure(options: LocalCoverageOptions): Promise<UncoveredFile[]> {
  return toUncoveredFiles(options.targetRepoPath, await measureLcov(options));
}

function percent(hit: number, found: number): number | undefined {
  return found === 0 ? undefined : Math.round((hit / found) * 10_000) / 100;
}

/**
 * The overall figures Sonar would show, from lcov totals over the source files (test files left out):
 * line_coverage = lines hit / lines found, branch_coverage = branches hit / branches found, and coverage =
 * (lines hit + branches hit) / (lines found + branches found), Sonar's own formula. A metric with nothing to cover
 * is left out rather than reported as 0 or 100.
 */
export function overallCoverage(files: readonly LcovFile[]): CoverageMetrics {
  const source = files.filter((file) => !isTestFile(file.path));
  const total = (pick: (file: LcovFile) => number): number => source.reduce((sum, file) => sum + pick(file), 0);
  const linesFound = total((file) => file.linesFound);
  const linesHit = total((file) => file.linesHit);
  const branchesFound = total((file) => file.branchesFound);
  const branchesHit = total((file) => file.branchesHit);
  const metrics: CoverageMetrics = {};
  const entries: Array<[keyof CoverageMetrics, number | undefined]> = [
    ['coverage', percent(linesHit + branchesHit, linesFound + branchesFound)],
    ['line_coverage', percent(linesHit, linesFound)],
    ['branch_coverage', percent(branchesHit, branchesFound)],
  ];
  for (const [key, value] of entries) {
    if (value !== undefined) {
      metrics[key] = value;
    }
  }
  return metrics;
}

/** What a fresh coverage run measured: the figures, and the branch that was checked out while it ran. */
export interface LocalCoverageSample {
  metrics: CoverageMetrics;
  ref?: string;
}

async function checkedOutBranch(options: LocalCoverageOptions): Promise<string | undefined> {
  const result = await options.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: options.targetRepoPath });
  const name = result.stdout.trim();
  return result.code === 0 && name !== '' ? name : undefined;
}

/**
 * Measures the target's overall coverage now, with a fresh Vitest run (never the cached ranking). It is the tree as it
 * is checked out, so the branch is reported with it.
 */
export async function measureLocalCoverage(options: LocalCoverageOptions): Promise<LocalCoverageSample> {
  const metrics = overallCoverage(await measureLcov(options));
  if (Object.keys(metrics).length === 0) {
    throw new Error(`the coverage run in ${options.targetRepoPath} reported no lines or branches to cover`);
  }
  const ref = await checkedOutBranch(options);
  return { metrics, ...(ref === undefined ? {} : { ref }) };
}

/**
 * Scout input for RUN_MODE=local (the demo target has no Sonar project): the target's own Vitest coverage, no
 * network. There are no Sonar issues and no gate to read.
 */
export function createLocalCoverageSource(options: LocalCoverageOptions): LocalSonar {
  async function ranking(): Promise<UncoveredFile[]> {
    const cached = options.cachePath === undefined ? undefined : readCache(options.cachePath);
    if (cached !== undefined) {
      return cached;
    }
    const measured = await measure(options);
    if (options.cachePath !== undefined) {
      writeCache(options.cachePath, measured);
    }
    return measured;
  }

  return {
    async getUncoveredFiles(excludeGlobs = []) {
      return (await ranking()).filter((file) => !isTestFile(file.path) && !isExcluded(file.path, excludeGlobs));
    },
    getOpenIssues: async () => [],
    evaluateGate: async () => {
      throw new Error('the Sonar gate is not available in RUN_MODE=local');
    },
  };
}
