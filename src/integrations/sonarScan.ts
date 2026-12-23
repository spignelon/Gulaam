import { readFileSync, statSync } from 'fs';
import { join } from 'path';
import type { CommandRunner } from './commandRunner.js';
import { SonarScanError } from './errors.js';
import type { PollOptions, SonarClient } from './sonarClient.js';

/** Verified: `sonar-scanner-npm [options]` with `-D, --define <property=value...>`. */
export const SCANNER_PACKAGE = '@sonar/scan@5.1.0';
export const DEFAULT_SCAN_TIMEOUT_MS = 15 * 60 * 1000;
const STDERR_TAIL_CHARS = 500;

export interface PullRequestScan {
  key: string;
  branch: string;
  base: string;
}

export interface ScanOptions {
  targetRepoPath: string;
  hostUrl: string;
  token: string;
  organization: string;
  projectKey: string;
  /**
   * Absolute directory for the scanner's working files (`sonar.working.directory`, report-task.txt included). Must be
   * outside the target, whose tree has to stay clean: the scanner's default is `.scannerwork` in the project base dir.
   */
  workingDir: string;
  /** Omit for a plain branch scan (for example main). */
  pullRequest?: PullRequestScan;
  sources?: string;
  lcovPath?: string;
  timeoutMs?: number;
  /** `sonar.tests`: directories that exist in the target (see existingTestDirs). Empty: no test classification. */
  tests?: readonly string[];
  /** `sonar.test.inclusions`: which files under `tests` are test files. */
  testInclusions?: readonly string[];
  /** `sonar.exclusions`: test-file patterns only, so a test file is never indexed as both source and test. */
  sourceExclusions?: readonly string[];
}

/** The configured test directories that really exist in the target; the scanner fails on a missing one. */
export function existingTestDirs(
  targetRepoPath: string,
  dirs: readonly string[],
  isDirectory: (path: string) => boolean = (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true,
): string[] {
  return dirs.filter((dir) => isDirectory(join(targetRepoPath, dir)));
}

/**
 * Standard Sonar test classification. A file under both sonar.sources and sonar.tests must be taken out of the sources
 * (sonar.exclusions) and put into the tests (sonar.test.inclusions); otherwise the scanner rejects it. Nothing here
 * excludes a non-test file, touches coverage exclusions or changes a rule or the gate.
 */
function testClassificationArgs(opts: ScanOptions): string[] {
  const { tests = [], testInclusions = [], sourceExclusions = [] } = opts;
  if (tests.length === 0) {
    return [];
  }
  const args = [`-Dsonar.tests=${tests.join(',')}`];
  if (testInclusions.length > 0) {
    args.push(`-Dsonar.test.inclusions=${testInclusions.join(',')}`);
  }
  if (sourceExclusions.length > 0) {
    args.push(`-Dsonar.exclusions=${sourceExclusions.join(',')}`);
  }
  return args;
}

export type ReadReport = (path: string) => string;

export function buildScanArgs(opts: ScanOptions): string[] {
  const args = [
    '--yes',
    SCANNER_PACKAGE,
    `-Dsonar.organization=${opts.organization}`,
    `-Dsonar.projectKey=${opts.projectKey}`,
    `-Dsonar.host.url=${opts.hostUrl}`,
    `-Dsonar.working.directory=${opts.workingDir}`,
    `-Dsonar.sources=${opts.sources ?? 'src'}`,
    `-Dsonar.javascript.lcov.reportPaths=${opts.lcovPath ?? 'coverage/lcov.info'}`,
    ...testClassificationArgs(opts),
  ];
  if (opts.pullRequest !== undefined) {
    args.push(
      `-Dsonar.pullrequest.key=${opts.pullRequest.key}`,
      `-Dsonar.pullrequest.branch=${opts.pullRequest.branch}`,
      `-Dsonar.pullrequest.base=${opts.pullRequest.base}`,
    );
  }
  return args;
}

/** Extracts ceTaskId from the scanner's report-task.txt (key=value lines). */
export function parseReportTask(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const separator = line.indexOf('=');
    if (separator > 0 && line.slice(0, separator).trim() === 'ceTaskId') {
      const value = line.slice(separator + 1).trim();
      if (value !== '') {
        return value;
      }
    }
  }
  throw new SonarScanError('report-task.txt has no ceTaskId');
}

function scrub(text: string, token: string): string {
  const cleaned = token === '' ? text : text.split(token).join('***');
  return cleaned.slice(-STDERR_TAIL_CHARS).trim();
}

/** The scanner writes its errors to stdout: use the scrubbed stderr tail, else the scrubbed stdout tail. */
function failureDetail(result: { stdout: string; stderr: string }, token: string): string {
  const fromStderr = scrub(result.stderr, token);
  return fromStderr === '' ? scrub(result.stdout, token) : fromStderr;
}

function readReportFile(path: string): string {
  return readFileSync(path, { encoding: 'utf8' });
}

/** Runs the scanner in the target and returns the compute-engine task id. */
export async function runSonarScan(
  run: CommandRunner,
  opts: ScanOptions,
  readReport: ReadReport = readReportFile,
): Promise<string> {
  const result = await run('npx', buildScanArgs(opts), {
    cwd: opts.targetRepoPath,
    env: { SONAR_TOKEN: opts.token },
    timeoutMs: opts.timeoutMs ?? DEFAULT_SCAN_TIMEOUT_MS,
  });
  if (result.code !== 0) {
    throw new SonarScanError(`scanner exited with code ${result.code}: ${failureDetail(result, opts.token)}`);
  }
  const reportPath = join(opts.workingDir, 'report-task.txt');
  let text: string;
  try {
    text = readReport(reportPath);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new SonarScanError(`cannot read ${reportPath}: ${detail}`);
  }
  return parseReportTask(text);
}

/** Scan, then wait for the analysis task to succeed. Returns the task id. */
export async function scanAndWait(
  run: CommandRunner,
  client: Pick<SonarClient, 'waitForTask'>,
  opts: ScanOptions,
  pollOptions: PollOptions = {},
  readReport: ReadReport = readReportFile,
): Promise<string> {
  const ceTaskId = await runSonarScan(run, opts, readReport);
  await client.waitForTask(ceTaskId, pollOptions);
  return ceTaskId;
}
