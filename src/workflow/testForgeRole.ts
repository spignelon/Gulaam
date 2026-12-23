import { join } from 'path';
import type { ToolDefinition } from '@future-agi/omega-core';
import { TirionResultError } from '../integrations/errors.js';
import { isExcluded } from '../integrations/glob.js';
import { buildInitialPrompt, buildRetryPrompt } from '../integrations/prompts.js';
import { readTirionResult, type TirionRunOutcome } from '../integrations/tirionWorker.js';
import { advance, isStopped } from './context.js';
import { contextTool, handoff, onItemBranch } from './stepSupport.js';
import type { ItemContext, TirionRound, WorkflowDeps } from './types.js';

const DEFAULT_HOUSE_STYLE =
  'Follow the existing Vitest conventions of this repository: describe and it blocks, explicit assertions, no snapshots, no network.';

type ForgeDeps = Pick<
  WorkflowDeps,
  'logger' | 'ledger' | 'journal' | 'github' | 'tirion' | 'tirionCap' | 'config' | 'runsDir' | 'houseStyle'
>;

type TirionStep = { kind: 'round'; round: TirionRound } | { kind: 'deferred'; reason: string };

/** Journal key of one finished Tirion call. Resuming never calls Tirion again for a key that exists. */
export function tirionKey(itemId: string, attempt: number): string {
  return `${itemId}:tirion:r${attempt}`;
}

function isRound(meta: Record<string, unknown>): meta is Record<string, unknown> & TirionRound {
  return (
    typeof meta.attempt === 'number' &&
    (meta.status === 'success' || meta.status === 'failed') &&
    typeof meta.sessionId === 'string' &&
    typeof meta.requests === 'number' &&
    typeof meta.reason === 'string'
  );
}

function storedRound(deps: ForgeDeps, key: string): TirionRound | undefined {
  const entry = deps.journal.entries().find((candidate) => candidate.key === key);
  if (entry === undefined || !isRound(entry.meta)) {
    return undefined;
  }
  const { attempt, status, sessionId, requests, reason } = entry.meta;
  return { attempt, status, sessionId, requests, reason };
}

/** A finished, successful result file left by an interrupted call is that call's result: reuse it. */
function reusableResult(resultFile: string, attempt: number): TirionRound | undefined {
  try {
    const result = readTirionResult(resultFile, 0);
    if (result.exitCode !== 0 || result.classification !== 'success') {
      return undefined;
    }
    return { attempt, status: 'success', sessionId: result.sessionId, requests: result.requests, reason: 'success' };
  } catch (error) {
    if (error instanceof TirionResultError) {
      return undefined;
    }
    throw error;
  }
}

function summarise(outcome: TirionRunOutcome, attempt: number): TirionStep {
  if (outcome.status === 'deferred') {
    return { kind: 'deferred', reason: outcome.reason };
  }
  if (outcome.status === 'success') {
    const { sessionId, requests } = outcome.result;
    return { kind: 'round', round: { attempt, status: 'success', sessionId, requests, reason: 'success' } };
  }
  const sessionId = outcome.result?.sessionId ?? '';
  const requests = outcome.result?.requests ?? 0;
  return { kind: 'round', round: { attempt, status: 'failed', sessionId, requests, reason: outcome.reason } };
}

function promptFor(deps: ForgeDeps, ctx: ItemContext, attempt: number): string {
  if (attempt === 1) {
    return buildInitialPrompt({
      file: ctx.file,
      uncoveredLines: ctx.uncoveredLines,
      uncoveredConditions: ctx.uncoveredConditions,
      openIssues: ctx.issues.map((issue) => ({ rule: issue.rule, line: issue.line, message: issue.message })),
      houseStyle: deps.houseStyle ?? DEFAULT_HOUSE_STYLE,
    });
  }
  const survivors = ctx.mutation?.survivors ?? [];
  const retry = buildRetryPrompt({ file: ctx.file, survivingMutants: survivors });
  const extra = survivors.length === 0 ? ctx.mutation?.survivorsText || ctx.mutation?.detail : ctx.mutation?.detail;
  return extra === undefined || extra === '' ? retry : `${retry}\n\nMutation check result: ${extra}`;
}

async function callTirion(deps: ForgeDeps, ctx: ItemContext, attempt: number): Promise<TirionStep> {
  const resultFile = join(deps.runsDir, 'tirion', `${encodeURIComponent(ctx.itemId)}-${attempt}.json`);
  const reused = reusableResult(resultFile, attempt);
  if (reused !== undefined) {
    deps.logger.log('TESTFORGE', ctx.itemId, `effect_already_applied tirion round ${attempt} finished before the crash; result file reused`);
    return { kind: 'round', round: reused };
  }
  const outcome = await deps.tirion({
    targetRepoPath: deps.config.targetRepoPath,
    prompt: promptFor(deps, ctx, attempt),
    resultFile,
    timeoutSeconds: deps.config.tirionTimeoutSeconds,
    maxModelRequests: await deps.tirionCap(),
    providerProfile: deps.config.tirionProviderProfile,
    baseModel: deps.config.tirionBaseModel,
    accountLabel: ctx.itemId,
  });
  return summarise(outcome, attempt);
}

/** One Tirion round for an item: from the journal when already finished, else one real call that is then journalled. */
async function tirionRound(deps: ForgeDeps, ctx: ItemContext, attempt: number): Promise<TirionStep> {
  const key = tirionKey(ctx.itemId, attempt);
  const finished = storedRound(deps, key);
  if (finished !== undefined) {
    deps.logger.log('TESTFORGE', ctx.itemId, `effect_already_applied key=${key}; tirion not called again`);
    return { kind: 'round', round: finished };
  }
  const step = await callTirion(deps, ctx, attempt);
  if (step.kind === 'round') {
    deps.journal.record(key, { ...step.round });
  }
  return step;
}

function withRound(ctx: ItemContext, round: TirionRound): ItemContext {
  return { ...ctx, rounds: [...ctx.rounds.filter((existing) => existing.attempt !== round.attempt), round] };
}

function applyStep(ctx: ItemContext, step: TirionStep): ItemContext {
  if (step.kind === 'deferred') {
    return { ...ctx, outcome: 'DEFERRED', deferral: 'provider', reason: `tirion deferred: ${step.reason}` };
  }
  const next = withRound(ctx, step.round);
  return step.round.status === 'success' ? next : { ...next, quarantineReason: `tirion-failed: ${step.round.reason}` };
}

function skipsRound(ctx: ItemContext, attempt: number): boolean {
  return isStopped(ctx) || (attempt === 2 && !ctx.needsRetry);
}

async function writeTests(deps: ForgeDeps, ctx: ItemContext, attempt: number): Promise<ItemContext> {
  if (skipsRound(ctx, attempt)) {
    return ctx;
  }
  const step = await tirionRound(deps, ctx, attempt);
  const summary =
    step.kind === 'deferred'
      ? `deferred (${step.reason})`
      : `${step.round.status} session=${step.round.sessionId || '-'} requests=${step.round.requests}`;
  deps.logger.log('TESTFORGE', ctx.itemId, `tirion round ${attempt} ${summary}`);
  return applyStep(ctx, step);
}

const MAX_NAMED_FILES = 5;

/** Paths in the work tree that differ from HEAD and are not test files (the configured Sonar test patterns). */
async function nonTestPaths(deps: ForgeDeps): Promise<string[]> {
  const patterns = deps.config.sonarTargetTestInclusions;
  const pending = await deps.github.git.pendingPaths();
  return pending.filter((path) => !isExcluded(path, patterns));
}

function describeFiles(files: readonly string[]): string {
  const named = files.slice(0, MAX_NAMED_FILES).join(', ');
  return files.length > MAX_NAMED_FILES ? `${named} (+${files.length - MAX_NAMED_FILES} more)` : named;
}

/**
 * The round changed something besides tests: nothing is committed. The round counts as failed and the item is
 * quarantined, which reverts the tree and the item's branch like any failed round.
 */
function rejectRound(deps: ForgeDeps, ctx: ItemContext, attempt: number, files: readonly string[]): ItemContext {
  const reason = `changed non-test files: ${describeFiles(files)}`;
  deps.logger.log('TESTFORGE', ctx.itemId, `tirion round ${attempt} rejected, nothing committed: ${reason}`);
  const round = ctx.rounds.find((existing) => existing.attempt === attempt);
  const next = round === undefined ? ctx : withRound(ctx, { ...round, status: 'failed', reason });
  return { ...next, quarantineReason: `tirion-failed: ${reason}` };
}

async function commitRound(deps: ForgeDeps, ctx: ItemContext, attempt: number): Promise<ItemContext> {
  if (skipsRound(ctx, attempt)) {
    return ctx;
  }
  // After a crash the round's commit may already exist: the tree is then clean, nothing is pending, and the journalled commit below stays idempotent.
  const offending = await nonTestPaths(deps);
  if (offending.length > 0) {
    return rejectRound(deps, ctx, attempt, offending);
  }
  const note = attempt === 1 ? '' : ' (mutation retry)';
  const sha = await deps.github.commit(ctx.itemId, `test: harden ${ctx.file}${note}`, `tests-r${attempt}`);
  const session = ctx.rounds.find((round) => round.attempt === attempt)?.sessionId;
  advance(deps.ledger, ctx.itemId, 'TESTS_WRITTEN', {
    attempts: attempt,
    ...(session === undefined || session === '' ? {} : { tirionSessionId: session }),
  });
  handoff(
    deps,
    'TESTFORGE',
    'MUTATIONJUDGE',
    ctx.itemId,
    `tests round ${attempt} ${sha === undefined ? 'already committed or unchanged' : `committed ${sha.slice(0, 12)}`}; run the mutation check`,
  );
  return ctx;
}

async function prepareBranch(deps: ForgeDeps, ctx: ItemContext): Promise<ItemContext> {
  if (isStopped(ctx)) {
    return ctx;
  }
  const branch = await deps.github.prepareBranch(ctx.itemId, ctx.file);
  advance(deps.ledger, ctx.itemId, 'BRANCH_READY', { branch });
  return { ...ctx, branch };
}

/** TestForge: owns the branch, the Tirion CLI worker and the commits of the tests it writes. */
export function createTestForgeTools(
  deps: ForgeDeps,
): Record<'branch' | 'write' | 'commit' | 'retry' | 'commitRetry', ToolDefinition> {
  return {
    branch: contextTool('testforge_branch', 'TestForge: clean the tree and check out gulaam/harden-<slug>.', (ctx) =>
      prepareBranch(deps, ctx),
    ),
    write: contextTool(
      'testforge_write_tests',
      'TestForge: supervise one headless Tirion run that writes the tests.',
      onItemBranch(deps, (ctx) => writeTests(deps, ctx, 1)),
    ),
    commit: contextTool(
      'testforge_commit_tests',
      'TestForge: journalled commit of the first round of tests.',
      onItemBranch(deps, (ctx) => commitRound(deps, ctx, 1)),
    ),
    retry: contextTool(
      'testforge_retry_tests',
      'TestForge: the one allowed Tirion retry, briefed with the surviving mutants.',
      onItemBranch(deps, (ctx) => writeTests(deps, ctx, 2)),
    ),
    commitRetry: contextTool(
      'testforge_commit_retry',
      'TestForge: journalled commit of the retry round.',
      onItemBranch(deps, (ctx) => commitRound(deps, ctx, 2)),
    ),
  };
}
