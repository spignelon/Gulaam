import { readFileSync, rmSync } from 'fs';
import { resolve } from 'path';
import { EXIT_TIMED_OUT, type CommandResult, type CommandRunner } from './commandRunner.js';
import {
  DEFAULT_MAX_SURVIVORS,
  formatSurvivorsForPrompt,
  parseStrykerReport,
  type MutationSummary,
} from './mutationParser.js';

export {
  computeKillRate,
  formatSurvivorsForPrompt,
  parseStrykerReport,
  type MutationSummary,
  type ParseResult,
  type SurvivingMutant,
} from './mutationParser.js';

export const DEFAULT_VITEST_TIMEOUT_MS = 300_000;
export const DEFAULT_STRYKER_TIMEOUT_MS = 900_000;
export const DEFAULT_REPORT_PATH = 'reports/mutation/mutation.json';
const STRYKER_CONFIG_FILE = 'stryker.config.json';
const OUTPUT_TAIL_CHARS = 500;

export type MutationReason =
  | 'ok'
  | 'tests-failed'
  | 'no-mutants'
  | 'below-threshold'
  | 'tests-timeout'
  | 'stryker-failed'
  | 'stryker-timeout'
  | 'report-missing'
  | 'report-invalid';

export interface MutationVerdict {
  pass: boolean;
  reason: MutationReason;
  killRate: number | null;
}

export interface JudgeInput {
  testsPassed: boolean;
  summary: MutationSummary | undefined;
  minScore: number;
}

/** Pass iff the tests are green and killRate >= minScore. A null kill-rate (no mutants) always fails. */
export function judgeMutation(input: JudgeInput): MutationVerdict {
  const killRate = input.summary?.killRate ?? null;
  if (!input.testsPassed) {
    return { pass: false, reason: 'tests-failed', killRate };
  }
  if (killRate === null) {
    return { pass: false, reason: 'no-mutants', killRate };
  }
  if (killRate < input.minScore) {
    return { pass: false, reason: 'below-threshold', killRate };
  }
  return { pass: true, reason: 'ok', killRate };
}

export interface MutationCheckResult extends MutationVerdict {
  /** Human-readable explanation, including the tail of failing command output. */
  detail: string;
  summary?: MutationSummary;
  /** Plain-text surviving mutants for the Tirion retry prompt; empty when there is nothing to report. */
  survivorsText: string;
}

export interface MutationCheckDeps {
  run: CommandRunner;
  targetRepoPath: string;
  /** Source file under test, relative to the target repo (for example src/sdk/events.ts). */
  relativeFile: string;
  /** New test file, relative to the target repo. Omit to run the full Vitest suite. */
  relativeTestFile?: string;
  minScore: number;
  maxSurvivors?: number;
  vitestTimeoutMs?: number;
  strykerTimeoutMs?: number;
  /** Throws when the file cannot be read. Defaults to fs.readFileSync. */
  readFile?: (path: string) => string;
  /** Must not throw when the file is absent. Defaults to fs.rmSync with force. */
  removeFile?: (path: string) => void;
}

function defaultReadFile(path: string): string {
  return readFileSync(path, 'utf8');
}

function defaultRemoveFile(path: string): void {
  rmSync(path, { force: true });
}

function tail(text: string): string {
  const trimmed = text.trim();
  return trimmed.length <= OUTPUT_TAIL_CHARS ? trimmed : `…${trimmed.slice(-OUTPUT_TAIL_CHARS)}`;
}

function describeFailure(program: string, result: CommandResult): string {
  const output = tail(result.stderr === '' ? result.stdout : `${result.stderr}\n${result.stdout}`);
  return `${program} exited with code ${result.code}${output === '' ? '' : `: ${output}`}`;
}

function failure(reason: MutationReason, detail: string, summary?: MutationSummary): MutationCheckResult {
  const result: MutationCheckResult = { pass: false, reason, killRate: summary?.killRate ?? null, detail, survivorsText: '' };
  if (summary !== undefined) {
    result.summary = summary;
    result.survivorsText = formatSurvivorsForPrompt(summary);
  }
  return result;
}

/** Reads jsonReporter.fileName from the target's stryker.config.json, falling back to the default path. */
export function resolveReportPath(targetRepoPath: string, readFile: (path: string) => string): string {
  const fallback = resolve(targetRepoPath, DEFAULT_REPORT_PATH);
  let config: unknown;
  try {
    config = JSON.parse(readFile(resolve(targetRepoPath, STRYKER_CONFIG_FILE))) as unknown;
  } catch {
    // A missing or unreadable stryker.config.json is fine: Stryker then uses its default report path.
    return fallback;
  }
  const reporter = isObject(config) ? config.jsonReporter : undefined;
  const fileName = isObject(reporter) ? reporter.fileName : undefined;
  return typeof fileName === 'string' && fileName !== '' ? resolve(targetRepoPath, fileName) : fallback;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function vitestFailure(result: CommandResult): MutationCheckResult | undefined {
  if (result.code === 0) {
    return undefined;
  }
  const reason = result.code === EXIT_TIMED_OUT ? 'tests-timeout' : 'tests-failed';
  return failure(reason, describeFailure('vitest', result));
}

function strykerFailure(result: CommandResult): MutationCheckResult | undefined {
  if (result.code === EXIT_TIMED_OUT) {
    return failure('stryker-timeout', describeFailure('stryker', result));
  }
  return result.code < 0 ? failure('stryker-failed', describeFailure('stryker', result)) : undefined;
}

function readReport(path: string, readFile: (path: string) => string): string | undefined {
  try {
    return readFile(path);
  } catch {
    // Unreadable means missing; the caller turns that into a typed failure.
    return undefined;
  }
}

function judgeReport(deps: MutationCheckDeps, reportText: string): MutationCheckResult {
  const parsed = parseStrykerReport(reportText, deps.relativeFile, { maxSurvivors: deps.maxSurvivors ?? DEFAULT_MAX_SURVIVORS });
  if (!parsed.ok) {
    return failure('report-invalid', parsed.reason);
  }
  const verdict = judgeMutation({ testsPassed: true, summary: parsed.summary, minScore: deps.minScore });
  return { ...verdict, detail: describeVerdict(verdict, parsed.summary, deps.minScore), summary: parsed.summary, survivorsText: formatSurvivorsForPrompt(parsed.summary) };
}

function describeVerdict(verdict: MutationVerdict, summary: MutationSummary, minScore: number): string {
  const counts = `killed ${summary.killed}, survived ${summary.survived}, timeout ${summary.timeouts}, no coverage ${summary.noCoverage}`;
  if (verdict.reason === 'no-mutants') {
    return `no killed, survived or timed-out mutants for ${summary.file} (${counts})`;
  }
  return `kill-rate ${verdict.killRate}% against minimum ${minScore}% (${counts})`;
}

/**
 * Deletes any stale report, runs Vitest (fast fail), then Stryker for one file, then parses the report and
 * judges it. Every failure is a typed result; nothing here throws for a failed command or a bad report.
 */
export async function runMutationCheck(deps: MutationCheckDeps): Promise<MutationCheckResult> {
  const readFile = deps.readFile ?? defaultReadFile;
  const removeFile = deps.removeFile ?? defaultRemoveFile;
  const reportPath = resolveReportPath(deps.targetRepoPath, readFile);
  removeFile(reportPath);

  const vitestArgs = deps.relativeTestFile === undefined ? ['vitest', 'run'] : ['vitest', 'run', deps.relativeTestFile];
  const vitest = await deps.run('npx', vitestArgs, {
    cwd: deps.targetRepoPath,
    timeoutMs: deps.vitestTimeoutMs ?? DEFAULT_VITEST_TIMEOUT_MS,
  });
  const testsFailed = vitestFailure(vitest);
  if (testsFailed !== undefined) {
    return testsFailed;
  }

  const stryker = await deps.run('npx', ['stryker', 'run', '-m', deps.relativeFile, '--reporters', 'json'], {
    cwd: deps.targetRepoPath,
    timeoutMs: deps.strykerTimeoutMs ?? DEFAULT_STRYKER_TIMEOUT_MS,
  });
  const strykerBroke = strykerFailure(stryker);
  if (strykerBroke !== undefined) {
    return strykerBroke;
  }

  const reportText = readReport(reportPath, readFile);
  if (reportText === undefined) {
    // A non-zero exit with no fresh report means Stryker itself failed; exit 0 with no report is a missing report.
    return stryker.code === 0
      ? failure('report-missing', `Stryker exited 0 but ${reportPath} was not written`)
      : failure('stryker-failed', describeFailure('stryker', stryker));
  }
  return judgeReport(deps, reportText);
}
