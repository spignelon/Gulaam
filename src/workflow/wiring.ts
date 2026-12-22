import { mkdirSync } from 'fs';
import type { GulaamConfig } from '../config.js';
import type { CommandRunner } from '../integrations/commandRunner.js';
import { SonarScanError } from '../integrations/errors.js';
import { runMutationCheck } from '../integrations/mutationRunner.js';
import type { PollOptions, SonarClient } from '../integrations/sonarClient.js';
import { existingTestDirs, scanAndWait, type PullRequestScan } from '../integrations/sonarScan.js';
import { runTirion, type TirionDeps } from '../integrations/tirionWorker.js';
import { traceSpan } from '../tracing/omegaTraces.js';
import type { MutationInvoker, ScanInvoker, TirionInvoker } from './types.js';

const COVERAGE_TIMEOUT_MS = 15 * 60 * 1000;
const MS_PER_MINUTE = 60_000;

/** One Omega SDK span per headless Tirion invocation (the whole supervised child process, retries included). */
export function createTirionInvoker(deps: TirionDeps = {}): TirionInvoker {
  return (options) =>
    traceSpan('tirion.invoke', 'chain', { item: options.accountLabel ?? '-', resultFile: options.resultFile }, () =>
      runTirion(options, deps),
    );
}

/** Traces only the Stryker command (`npx stryker ...`); the fast-fail Vitest run before it is not a Stryker run. */
function traceStryker(run: CommandRunner, file: string): CommandRunner {
  return (program, args, options) =>
    args[0] === 'stryker'
      ? traceSpan('stryker.run', 'tool', { file }, () => run(program, args, options), { captureOutput: true })
      : run(program, args, options);
}

export function createMutationInvoker(
  run: CommandRunner,
  config: Pick<GulaamConfig, 'targetRepoPath' | 'minMutationScore' | 'strykerTimeoutMinutes'>,
): MutationInvoker {
  return (relativeFile) =>
    runMutationCheck({
      run: traceStryker(run, relativeFile),
      targetRepoPath: config.targetRepoPath,
      relativeFile,
      minScore: config.minMutationScore,
      strykerTimeoutMs: config.strykerTimeoutMinutes * MS_PER_MINUTE,
    });
}

type ScanConfig = Pick<
  GulaamConfig,
  | 'targetRepoPath'
  | 'sonarHostUrl'
  | 'sonarToken'
  | 'sonarTargetOrg'
  | 'sonarTargetProjectKey'
  | 'sonarTargetTests'
  | 'sonarTargetTestInclusions'
  | 'sonarTargetSourceExclusions'
>;

/**
 * The real Sonar scan: Vitest with lcov coverage in the target (the scanner needs it), then `@sonar/scan` through
 * npx with an argument array, then wait for the compute-engine task. SONAR_TOKEN is passed in the child env only.
 * `workingDir` (absolute, under Gulaam's runs dir) receives the scanner's working files so the target stays clean.
 */
export function createScanInvoker(
  run: CommandRunner,
  client: Pick<SonarClient, 'waitForTask'>,
  config: ScanConfig,
  workingDir: string,
  poll: PollOptions = {},
): ScanInvoker {
  return ({ pullRequest }) =>
    traceSpan(
      'sonar.scan',
      'tool',
      { scope: pullRequest === undefined ? 'branch' : `pr-${pullRequest.key}` },
      () => scanInTarget(run, client, config, workingDir, poll, pullRequest),
      { captureOutput: true },
    );
}

async function scanInTarget(
  run: CommandRunner,
  client: Pick<SonarClient, 'waitForTask'>,
  config: ScanConfig,
  workingDir: string,
  poll: PollOptions,
  pullRequest: PullRequestScan | undefined,
): Promise<string> {
  const coverage = await run('npx', ['vitest', 'run', '--coverage', '--coverage.reporter=lcov'], {
    cwd: config.targetRepoPath,
    timeoutMs: COVERAGE_TIMEOUT_MS,
  });
  if (coverage.code !== 0) {
    throw new SonarScanError(`coverage run in the target exited with code ${coverage.code}`);
  }
  mkdirSync(workingDir, { recursive: true });
  return scanAndWait(
    run,
    client,
    {
      targetRepoPath: config.targetRepoPath,
      workingDir,
      hostUrl: config.sonarHostUrl,
      token: config.sonarToken,
      organization: config.sonarTargetOrg,
      projectKey: config.sonarTargetProjectKey,
      tests: existingTestDirs(config.targetRepoPath, config.sonarTargetTests),
      testInclusions: config.sonarTargetTestInclusions,
      sourceExclusions: config.sonarTargetSourceExclusions,
      ...(pullRequest === undefined ? {} : { pullRequest }),
    },
    poll,
  );
}

/**
 * The Sonar client with its gate wait (`evaluateGate`: poll until the analysis has a verdict) traced as one `sonar.gate`
 * span. Everything else on the client is passed through untouched.
 */
export function traceSonarGate<S extends Pick<SonarClient, 'evaluateGate'>>(sonar: S): S {
  return {
    ...sonar,
    evaluateGate: (scope, changedFiles, options) =>
      traceSpan(
        'sonar.gate',
        'tool',
        { scope: 'pullRequest' in scope ? `pr-${scope.pullRequest}` : `branch-${scope.branch}` },
        () => sonar.evaluateGate(scope, changedFiles, options),
        { captureOutput: true },
      ),
  };
}
