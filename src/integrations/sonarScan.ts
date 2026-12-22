import { readFileSync } from 'fs';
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
  /** Omit for a plain branch scan (for example main). */
  pullRequest?: PullRequestScan;
  sources?: string;
  lcovPath?: string;
  timeoutMs?: number;
}

export type ReadReport = (path: string) => string;

export function buildScanArgs(opts: ScanOptions): string[] {
  const args = [
    '--yes',
    SCANNER_PACKAGE,
    `-Dsonar.organization=${opts.organization}`,
    `-Dsonar.projectKey=${opts.projectKey}`,
    `-Dsonar.host.url=${opts.hostUrl}`,
    `-Dsonar.sources=${opts.sources ?? 'src'}`,
    `-Dsonar.javascript.lcov.reportPaths=${opts.lcovPath ?? 'coverage/lcov.info'}`,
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

/** Extracts ceTaskId from .scannerwork/report-task.txt (key=value lines). */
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
    throw new SonarScanError(`scanner exited with code ${result.code}: ${scrub(result.stderr, opts.token)}`);
  }
  const reportPath = join(opts.targetRepoPath, '.scannerwork', 'report-task.txt');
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
