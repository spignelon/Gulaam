import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, basename, join } from 'path';
import { scriptedModel } from '@future-agi/omega-core/testing';
import type { CommandRunner } from '../../src/integrations/commandRunner.js';
import { MergeRefusedError, ShiftInterruptedError, SonarScanError } from '../../src/integrations/errors.js';
import { hardenBranchName } from '../../src/integrations/gitOps.js';
import type { PrInfo } from '../../src/integrations/githubClient.js';
import { createPrBodyModel } from '../../src/integrations/models.js';
import type { MutationCheckResult } from '../../src/integrations/mutationRunner.js';
import { isMergeableGate, type GateResult, type SonarIssue, type UncoveredFile } from '../../src/integrations/sonarClient.js';
import type { TirionResult } from '../../src/integrations/tirionWorker.js';
import type { ShiftLogger } from '../../src/logging/shiftLogger.js';
import { createEffectsJournal, effectKeys } from '../../src/state/effectsJournal.js';
import { createItemLedger } from '../../src/state/itemLedger.js';
import { createQuarantineMemory } from '../../src/state/quarantineMemory.js';
import type { ShiftWorkflow } from '../../src/workflow/shiftWorkflow.js';
import { createShiftWorkflow } from '../../src/workflow/shiftWorkflow.js';
import type { ShiftItemInput, WorkflowDeps, WorkflowGitHub } from '../../src/workflow/types.js';

export const FILE = 'src/sdk/events.ts';
export const ITEM: ShiftItemInput = { id: 'src-sdk-events', file: FILE, uncoveredLines: 12, uncoveredConditions: 3, complexity: 9 };
export const PR_BODY_TEXT = 'Scripted PR body: hardened the events module.';

/** The outside world: it survives a crash, so it lives outside the per-process objects. */
export interface World {
  dir: string;
  runsDir: string;
  logs: string[];
  events: string[];
  tirionCalls: Array<{ attempt: number; prompt: string }>;
  commits: string[];
  pushes: string[];
  prs: PrInfo[];
  prBodies: string[];
  merges: number[];
  mergeCalls: number;
  labels: number[];
  comments: string[];
  scans: string[];
  branchDeletes: string[];
  mutationCalls: number;
  bodyCalls: number;
  /** Crash points still to fire, in order. Each fires once. */
  crashes: string[];
  /** Points where a stop request ends the child: each throws ShiftInterruptedError once, in order. */
  interrupts: string[];
  mutations: MutationCheckResult[];
  gate: GateResult;
  tirionStatus: 'success' | 'failed' | 'deferred';
  scanFails: boolean;
  local: boolean;
  sonarIssues: SonarIssue[];
  uncovered: UncoveredFile[];
  /** The target's checked-out branch. Survives a crash, like the real work tree. */
  currentBranch: string;
  /** Local branches that exist in the target. */
  branches: string[];
  /** Files `changedFiles` reports while a given branch is checked out. */
  branchFiles: Record<string, string[]>;
  /** Paths the target's work tree differs in at commit time (what `pendingPaths` reports). */
  pending: string[];
  /** What the gate evaluation was asked about, per call. */
  gateChanged: string[][];
  /** The checked-out branch at each gate evaluation. */
  gateBranches: string[];
  /** Coverage readings asked for by the workflow, as `<phase>:<itemId> after scans <scans done so far>`. */
  coverageReadings: string[];
}

export class InjectedCrash extends Error {
  constructor(point: string) {
    super(`injected crash at ${point}`);
    this.name = 'InjectedCrash';
  }
}

export function mutationResult(pass: boolean, killRate: number, survivors = 0): MutationCheckResult {
  const survivingMutants = Array.from({ length: survivors }, (_, index) => ({
    line: 10 + index,
    mutator: 'ConditionalExpression',
    original: 'a > b',
    mutated: 'true',
    file: FILE,
    noCoverage: false,
  }));
  return {
    pass,
    reason: pass ? 'ok' : 'below-threshold',
    killRate,
    detail: `kill-rate ${killRate}% against minimum 70%`,
    survivorsText: survivors === 0 ? '' : 'survivors',
    summary: {
      file: FILE,
      total: 10,
      killed: Math.round(killRate / 10),
      survived: survivors,
      timeouts: 0,
      noCoverage: 0,
      killRate,
      survivingMutants,
    },
  };
}

/** A Stryker run that failed without telling anything about the tests: no summary, no survivors. */
export function infrastructureFailure(reason: 'stryker-timeout' | 'stryker-failed' | 'report-missing'): MutationCheckResult {
  return { pass: false, reason, killRate: null, detail: `stryker exited with code 124 (${reason})`, survivorsText: '' };
}

export function sonarIssue(): SonarIssue {
  return {
    key: 'AX-1',
    rule: 'typescript:S1234',
    severity: 'MAJOR',
    component: `proj:${FILE}`,
    path: FILE,
    line: 7,
    message: 'Remove this unused variable',
  };
}

export function newWorld(overrides: Partial<World> = {}): World {
  const dir = mkdtempSync(join(tmpdir(), 'gulaam-shift-'));
  return {
    dir,
    runsDir: join(dir, 'runs'),
    logs: [],
    events: [],
    tirionCalls: [],
    commits: [],
    pushes: [],
    prs: [],
    prBodies: [],
    merges: [],
    mergeCalls: 0,
    labels: [],
    comments: [],
    scans: [],
    branchDeletes: [],
    mutationCalls: 0,
    bodyCalls: 0,
    crashes: [],
    interrupts: [],
    mutations: [mutationResult(true, 90)],
    gate: { status: 'OK', newIssues: 0, conditions: [] },
    tirionStatus: 'success',
    scanFails: false,
    local: false,
    sonarIssues: [sonarIssue()],
    uncovered: [{ path: FILE, uncoveredLines: 12, uncoveredConditions: 3, complexity: 9, score: 135 }],
    currentBranch: 'main',
    branches: ['main'],
    branchFiles: {},
    pending: ['tests/events.test.ts'],
    gateChanged: [],
    gateBranches: [],
    coverageReadings: [],
    ...overrides,
  };
}

function maybeCrash(world: World, point: string): void {
  if (world.interrupts[0] === point) {
    world.interrupts.shift();
    throw new ShiftInterruptedError(`${point} ended by a stop request`);
  }
  if (world.crashes[0] === point) {
    world.crashes.shift();
    throw new InjectedCrash(point);
  }
}

function logger(world: World): ShiftLogger {
  return {
    log: (stage, itemId, message) => void world.logs.push(`${stage} item=${itemId} ${message}`),
    heartbeat: () => undefined,
  };
}

function resultJson(sessionId: string): string {
  return JSON.stringify({
    session_id: sessionId,
    exit_code: 0,
    exit_classification: 'success',
    outcome: { status: 'completed' },
    final_text: 'done',
    usage: { turn: { provider_request_attempts: 3, input_tokens: 10, output_tokens: 5 } },
  });
}

function tirionResult(sessionId: string): TirionResult {
  return {
    sessionId,
    exitCode: 0,
    classification: 'success',
    outcomeStatus: 'completed',
    finalText: 'done',
    requests: 3,
    inputTokens: 10,
    outputTokens: 5,
    durationMs: 1,
  };
}

function fakeTirion(world: World): WorkflowDeps['tirion'] {
  return async (options) => {
    const attempt = Number(basename(options.resultFile, '.json').split('-').at(-1));
    world.tirionCalls.push({ attempt, prompt: options.prompt });
    maybeCrash(world, attempt === 1 ? 'tirion-start' : 'tirion-retry-start');
    if (world.tirionStatus === 'deferred') {
      return { status: 'deferred', reason: 'connection_lost', attempts: 4 };
    }
    if (world.tirionStatus === 'failed') {
      return { status: 'failed', reason: 'exit_1:failure', exitCode: 1, attempts: 1 };
    }
    const sessionId = `sess-${attempt}`;
    mkdirSync(dirname(options.resultFile), { recursive: true });
    writeFileSync(options.resultFile, resultJson(sessionId));
    maybeCrash(world, attempt === 1 ? 'tirion-after' : 'tirion-retry-after');
    return { status: 'success', result: tirionResult(sessionId), attempts: 1 };
  };
}

function fakeGitHub(world: World, journal: ReturnType<typeof createEffectsJournal>): WorkflowGitHub {
  const findPr = (branch: string): PrInfo | undefined => world.prs.find((pr) => pr.url.endsWith(branch));
  return {
    git: {
      checkoutBranch: async (branch) => {
        world.currentBranch = branch;
        return false;
      },
      currentBranch: async () => world.currentBranch,
      branchExists: async (branch) => world.branches.includes(branch),
      changedFiles: async () => world.branchFiles[world.currentBranch] ?? [FILE, 'tests/events.test.ts'],
      pendingPaths: async () => world.pending,
    },
    recoverCleanTree: async () => false,
    prepareBranch: async (_itemId, slug) => {
      maybeCrash(world, 'branch');
      const branch = hardenBranchName(slug);
      if (!world.branches.includes(branch)) {
        world.branches.push(branch);
      }
      world.currentBranch = branch;
      return branch;
    },
    commit: async (itemId, _message, label) => {
      maybeCrash(world, `commit-before:${label}`);
      const result = await journal.runOnce(effectKeys.commit(itemId, label), () => {
        world.commits.push(label);
        return `sha-${label}`;
      });
      maybeCrash(world, `commit-after:${label}`);
      return result.applied ? result.value : undefined;
    },
    push: async (itemId, branch) => {
      if (world.local) {
        return false;
      }
      const result = await journal.runOnce(effectKeys.push(itemId, branch), () => void world.pushes.push(branch));
      maybeCrash(world, 'push-after');
      return result.applied;
    },
    createDraftPr: async (itemId, branch, _title, body) => {
      if (world.local) {
        return undefined;
      }
      await journal.runOnce(effectKeys.prCreate(itemId, branch), () => {
        world.prBodies.push(body);
        world.prs.push({ number: 12, url: `https://example.test/pr/${branch}`, state: 'OPEN' });
      });
      maybeCrash(world, 'pr-after');
      return findPr(branch);
    },
    comment: async (itemId, prNumber, body) => {
      const result = await journal.runOnce(effectKeys.prComment(itemId, prNumber), () => void world.comments.push(body));
      return result.applied;
    },
    labelNeedsHuman: async (itemId, prNumber) => {
      const result = await journal.runOnce(`${itemId}:label:${prNumber}`, () => void world.labels.push(prNumber));
      return result.applied;
    },
    markReadyAndMerge: async (itemId, prNumber, gate) => {
      world.mergeCalls += 1;
      if (!isMergeableGate(gate)) {
        throw new MergeRefusedError(`gate ${gate.status}`);
      }
      world.events.push('merge');
      const result = await journal.runOnce(effectKeys.merge(itemId, prNumber), () => void world.merges.push(prNumber));
      maybeCrash(world, 'merge-after');
      return result.applied;
    },
  };
}

function fakeRunner(world: World): CommandRunner {
  return async (cmd, args) => {
    if (cmd === 'git' && args[0] === 'branch') {
      maybeCrash(world, 'revert');
      world.branchDeletes.push(String(args[2]));
      world.branches = world.branches.filter((branch) => branch !== String(args[2]));
    }
    return { code: 0, stdout: '', stderr: '' };
  };
}

/** A process: every object that would be lost in a crash. Build a new one to "restart". */
export function startProcess(world: World): ShiftWorkflow {
  const log = logger(world);
  mkdirSync(world.runsDir, { recursive: true });
  const journal = createEffectsJournal({ path: join(world.runsDir, 'effects.jsonl'), logger: log });
  const ledger = createItemLedger({ dir: join(world.runsDir, 'items'), logger: log });
  const quarantine = createQuarantineMemory({ dir: join(world.runsDir, 'memory') });
  const bodyTurn = (): string => {
    world.bodyCalls += 1;
    return PR_BODY_TEXT;
  };
  const physical = scriptedModel({ id: 'scripted-pr-body', turns: [bodyTurn, bodyTurn, bodyTurn] });
  const prBodyModel = createPrBodyModel({
    config: {
      omegaModel: 'openrouter:test/model',
      openrouterApiKey: 'test-token-placeholder',
      openrouterBaseUrl: 'https://example.invalid/api/v1',
      prBodyLlm: 'on',
      shiftDurationHours: 6.5,
      cycleIntervalMinutes: 30,
      maxItemsPerCycle: 'auto',
      maxParallelItems: 1,
    },
    physical,
  });
  const deps: WorkflowDeps = {
    config: {
      targetRepoPath: join(world.dir, 'target'),
      targetBaseBranch: 'main',
      targetExcludeGlobs: [],
      sonarTargetTestInclusions: ['**/*.test.ts', '**/*.spec.ts', 'test/**'],
      tirionProviderProfile: '',
      tirionBaseModel: '',
      tirionTimeoutSeconds: 60,
      runMode: world.local ? 'local' : 'real',
    },
    runsDir: world.runsDir,
    logger: log,
    journal,
    ledger,
    quarantine,
    github: fakeGitHub(world, journal),
    sonar: {
      getUncoveredFiles: async () => world.uncovered,
      getOpenIssues: async () => {
        maybeCrash(world, 'scout');
        return world.sonarIssues;
      },
      evaluateGate: async (_scope, changed) => {
        world.gateChanged.push([...(changed ?? [])]);
        world.gateBranches.push(world.currentBranch);
        maybeCrash(world, 'gate');
        world.events.push('gate');
        return world.gate;
      },
    },
    run: fakeRunner(world),
    tirion: fakeTirion(world),
    mutation: async () => {
      maybeCrash(world, world.mutationCalls === 0 ? 'mutation' : 'mutation-retry');
      world.mutationCalls += 1;
      return world.mutations.shift() ?? mutationResult(true, 90);
    },
    scan: async ({ pullRequest }) => {
      maybeCrash(world, pullRequest === undefined ? 'rescan' : 'scan');
      if (world.scanFails) {
        throw new SonarScanError('scanner exited with code 3');
      }
      world.scans.push(pullRequest === undefined ? 'base' : `pr-${pullRequest.key}`);
      world.events.push(pullRequest === undefined ? 'scan:base' : 'scan:pr');
      return `task-${world.scans.length}`;
    },
    coverage: {
      record: async (phase, itemId) => {
        world.coverageReadings.push(`${phase}:${itemId ?? '-'} after scans ${world.scans.join(',')}`);
      },
      hasReadings: () => false,
    },
    prBodyModel,
    tirionCap: () => 20,
  };
  return createShiftWorkflow(deps);
}

export function readEffectKeys(world: World): string[] {
  const text = readFileSync(join(world.runsDir, 'effects.jsonl'), 'utf8');
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => (JSON.parse(line) as { key: string }).key);
}

export function readLedgerStage(world: World, id = ITEM.id): string | undefined {
  const path = join(world.runsDir, 'items', `${encodeURIComponent(id)}.json`);
  return (JSON.parse(readFileSync(path, 'utf8')) as { stage: string }).stage;
}

/** Runs one item, restarting the whole "process" after every injected crash, until it stops failing. */
export async function runUntilDone(
  world: World,
  item: ShiftItemInput = ITEM,
): Promise<{ result: Awaited<ReturnType<ShiftWorkflow['runItem']>>; restarts: number }> {
  let restarts = 0;
  for (;;) {
    const result = await startProcess(world).runItem(item);
    if (result.status !== 'failed') {
      return { result, restarts };
    }
    restarts += 1;
    if (restarts > 10) {
      throw new Error(`item kept failing: ${result.error}`);
    }
  }
}
