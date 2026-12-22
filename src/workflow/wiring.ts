import type { GulaamConfig } from '../config.js';
import type { CommandRunner } from '../integrations/commandRunner.js';
import { SonarScanError } from '../integrations/errors.js';
import { runMutationCheck } from '../integrations/mutationRunner.js';
import type { PollOptions, SonarClient } from '../integrations/sonarClient.js';
import { existingTestDirs, scanAndWait } from '../integrations/sonarScan.js';
import { runTirion, type TirionDeps } from '../integrations/tirionWorker.js';
import type { MutationInvoker, ScanInvoker, TirionInvoker } from './types.js';

const COVERAGE_TIMEOUT_MS = 15 * 60 * 1000;
const MS_PER_MINUTE = 60_000;

export function createTirionInvoker(deps: TirionDeps = {}): TirionInvoker {
  return (options) => runTirion(options, deps);
}

export function createMutationInvoker(
  run: CommandRunner,
  config: Pick<GulaamConfig, 'targetRepoPath' | 'minMutationScore' | 'strykerTimeoutMinutes'>,
): MutationInvoker {
  return (relativeFile) =>
    runMutationCheck({
      run,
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
 */
export function createScanInvoker(
  run: CommandRunner,
  client: Pick<SonarClient, 'waitForTask'>,
  config: ScanConfig,
  poll: PollOptions = {},
): ScanInvoker {
  return async ({ pullRequest }) => {
    const coverage = await run('npx', ['vitest', 'run', '--coverage', '--coverage.reporter=lcov'], {
      cwd: config.targetRepoPath,
      timeoutMs: COVERAGE_TIMEOUT_MS,
    });
    if (coverage.code !== 0) {
      throw new SonarScanError(`coverage run in the target exited with code ${coverage.code}`);
    }
    return scanAndWait(
      run,
      client,
      {
        targetRepoPath: config.targetRepoPath,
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
  };
}
