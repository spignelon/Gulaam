import { existsSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import type { GulaamConfig } from '../config.js';
import { createCommandRunner, interruptOnStop, withChildRegistry, type CommandRunner } from '../integrations/commandRunner.js';
import { createGitHubClient } from '../integrations/githubClient.js';
import { createLocalCoverageSource, measureLocalCoverage, type LocalSonar } from '../integrations/localCoverage.js';
import { createPrBodyModel } from '../integrations/models.js';
import { createRequestAccountant, type QuotaFetchFn, type RequestAccountant } from '../integrations/quotaReader.js';
import { createSonarClient } from '../integrations/sonarClient.js';
import { createCallPacer } from '../integrations/tirionWorker.js';
import { createShiftLogger, type ShiftLogger } from '../logging/shiftLogger.js';
import { createChildRegistry, type ChildRegistry } from '../state/childRegistry.js';
import { createCoverageJournal, type CoveragePhase, type CoverageSource } from '../state/coverageJournal.js';
import { createEffectsJournal } from '../state/effectsJournal.js';
import { createItemLedger } from '../state/itemLedger.js';
import { createQuarantineMemory } from '../state/quarantineMemory.js';
import { createCoverageRecorder, type CoverageRecorder, type CoverageSample } from '../workflow/coverageRecorder.js';
import { createQuotaGuard, createQuotaSource, guardTirion, type QuotaGuard } from '../workflow/quota.js';
import { createShiftWorkflow, type ShiftWorkflow } from '../workflow/shiftWorkflow.js';
import type { ScanInvoker } from '../workflow/types.js';
import { installTraceSink } from '../tracing/omegaTraces.js';
import { createMutationInvoker, createScanInvoker, createTirionInvoker, traceSonarGate } from '../workflow/wiring.js';

export const LOG_FILE = 'night-shift.log';
export const MANIFEST_FILE = 'shift-manifest.json';
/** Under the runs dir: where the Sonar scanner writes its working files, never into the target repo. */
export const SCANNER_WORK_DIR = 'scannerwork';
export const CHILDREN_FILE = 'children.json';
export const LOCAL_BASELINE_FILE = 'local-coverage-baseline.json';
export const COVERAGE_FILE = 'coverage.jsonl';

/** The directory holding Gulaam's package.json, found by walking up from this module (works from src/ and dist/). */
export function findGulaamRoot(startDir: string = dirname(fileURLToPath(import.meta.url))): string {
  let dir = startDir;
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(`cannot find Gulaam's package.json above ${startDir}`);
    }
    dir = parent;
  }
}

export interface RuntimeOptions {
  config: GulaamConfig;
  gulaamRoot: string;
  /** runs/ for the real shift, runs/demo/ for the demo. */
  runsDir: string;
  run?: CommandRunner;
  fetchFn?: QuotaFetchFn;
  accountant?: RequestAccountant;
  /**
   * Aborted by the first SIGINT or SIGTERM. With it, the shift's steps (git, gh, Vitest, Stryker, the scanner, Tirion)
   * see a child that ends unsuccessfully after the stop as an interruption (ShiftInterruptedError), never as a result.
   */
  signal?: AbortSignal;
}

export interface Runtime {
  logger: ShiftLogger;
  workflow: ShiftWorkflow;
  quota: QuotaGuard;
  run: CommandRunner;
  /** Live child processes of this shift (runs/children.json); `reapOrphans` clears what a killed shift left. */
  registry: ChildRegistry;
  /** Overall coverage readings (runs/coverage.jsonl) for the Morning Report's coverage delta. */
  coverage: CoverageRecorder;
  logPath: string;
  manifestPath: string;
}

function localScan(): ScanInvoker {
  return async () => {
    throw new Error('there is no Sonar scan in RUN_MODE=local');
  };
}

interface SonarWiring {
  sonar: LocalSonar;
  scan: ScanInvoker;
  coverage: { source: CoverageSource; phases: readonly CoveragePhase[]; read: () => Promise<CoverageSample> };
}

/**
 * Real mode talks to SonarQube Cloud (read at shift start and after each post-merge re-scan of the base branch); local
 * mode (the demo) measures coverage with the target's own Vitest (read at shift start and end, there being no merge).
 */
function sonarWiring(options: RuntimeOptions, run: CommandRunner, stepRun: CommandRunner): SonarWiring {
  const { config, runsDir } = options;
  if (config.runMode === 'local') {
    const cachePath = join(runsDir, LOCAL_BASELINE_FILE);
    const local = { run, targetRepoPath: config.targetRepoPath };
    return {
      sonar: createLocalCoverageSource({ ...local, cachePath }),
      scan: localScan(),
      coverage: { source: 'local', phases: ['start', 'end'], read: () => measureLocalCoverage(local) },
    };
  }
  const client = createSonarClient({
    hostUrl: config.sonarHostUrl,
    token: config.sonarToken,
    projectKey: config.sonarTargetProjectKey,
  });
  return {
    sonar: traceSonarGate(client),
    scan: createScanInvoker(stepRun, client, config, resolve(runsDir, SCANNER_WORK_DIR)),
    coverage: { source: 'sonar', phases: ['start', 'after-merge'], read: async () => ({ metrics: await client.getOverallCoverage() }) },
  };
}

/** Builds every real dependency of a shift. Nothing here starts work. */
export function createRuntime(options: RuntimeOptions): Runtime {
  const { config, gulaamRoot, runsDir } = options;
  const accountant = options.accountant ?? createRequestAccountant();
  const logPath = join(runsDir, LOG_FILE);
  const logger = createShiftLogger({ logPath, secrets: [config.sonarToken, config.openrouterApiKey] });
  installTraceSink(runsDir, logger);
  const registry = createChildRegistry({
    path: join(runsDir, CHILDREN_FILE),
    onError: (message) => logger.log('STATE', '-', message),
  });
  const run = withChildRegistry(options.run ?? createCommandRunner(), registry);
  // The steps of an item get the interruptible runner; start-up work (preflight, coverage readings) keeps the plain one.
  const stepRun = interruptOnStop(run, options.signal);
  const quota = createQuotaGuard({
    config,
    logger,
    source: createQuotaSource(config, { fetchFn: options.fetchFn, accountant }),
  });
  const journal = createEffectsJournal({ path: join(runsDir, 'effects.jsonl'), logger });
  const ledger = createItemLedger({ dir: join(runsDir, 'items'), logger });
  const quarantine = createQuarantineMemory({ dir: join(runsDir, 'memory') });
  const github = createGitHubClient({ run: stepRun, journal, logger, config, gulaamRoot });
  const { sonar, scan, coverage: coverageSource } = sonarWiring(options, run, stepRun);
  const coverage = createCoverageRecorder({
    ...coverageSource,
    journal: createCoverageJournal({ path: join(runsDir, COVERAGE_FILE) }),
    logger,
  });
  const tirion = guardTirion(
    createTirionInvoker({
      accountant,
      pacer: createCallPacer({ minIntervalMs: config.minCallIntervalMs }),
      registry,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      log: (message) => logger.log('TESTFORGE', '-', message),
    }),
    quota,
  );
  const prBodyModel = createPrBodyModel({
    config,
    quotaAllows: () => quota.prBodyAllowed(),
    onFallback: (reason, detail) =>
      logger.log('GATEKEEPER', '-', `PR body: using the template (${reason}${detail === reason ? '' : `: ${detail}`})`),
  });
  const workflow = createShiftWorkflow({
    config,
    runsDir,
    logger,
    journal,
    ledger,
    quarantine,
    github,
    sonar,
    run: stepRun,
    tirion,
    mutation: createMutationInvoker(stepRun, config),
    scan,
    coverage,
    prBodyModel,
    tirionCap: () => quota.tirionCap(),
  });
  return { logger, workflow, quota, run, registry, coverage, logPath, manifestPath: join(runsDir, MANIFEST_FILE) };
}
