import type { ToolDefinition } from '@future-agi/omega-core';
import type { MutationCheckResult } from '../integrations/mutationRunner.js';
import { advance, isStopped } from './context.js';
import { contextTool, handoff, onItemBranch } from './stepSupport.js';
import type { ItemContext, MutationBrief, WorkflowDeps } from './types.js';

type JudgeDeps = Pick<
  WorkflowDeps,
  'logger' | 'ledger' | 'quarantine' | 'github' | 'mutation' | 'run' | 'config' | 'now'
>;

function briefOf(result: MutationCheckResult): MutationBrief {
  return {
    pass: result.pass,
    reason: result.reason,
    killRate: result.killRate,
    killed: result.summary?.killed ?? 0,
    survived: result.summary?.survived ?? 0,
    timeouts: result.summary?.timeouts ?? 0,
    detail: result.detail,
    survivorsText: result.survivorsText,
    survivors: (result.summary?.survivingMutants ?? []).map((m) => ({
      line: m.line,
      mutator: m.mutator,
      original: m.original,
      mutated: m.mutated,
    })),
  };
}

function skipsJudging(ctx: ItemContext, round: number): boolean {
  return isStopped(ctx) || (round === 2 && !ctx.needsRetry);
}

/**
 * Failures that say nothing about the tests: Stryker timed out, crashed, or left no usable report. There are no
 * surviving mutants to send back, so the Tirion retry is never spent on them.
 */
const INFRASTRUCTURE_REASONS: ReadonlySet<string> = new Set(['stryker-timeout', 'stryker-failed', 'report-missing', 'report-invalid']);

function isInfrastructureFailure(brief: MutationBrief): boolean {
  return !brief.pass && INFRASTRUCTURE_REASONS.has(brief.reason);
}

/** One check; a Stryker timeout is run once more in place before it is believed. */
async function checkMutation(deps: JudgeDeps, ctx: ItemContext): Promise<MutationBrief> {
  const first = briefOf(await deps.mutation(ctx.file));
  if (first.reason !== 'stryker-timeout') {
    return first;
  }
  deps.logger.log(
    'MUTATIONJUDGE',
    ctx.itemId,
    `stryker timed out (${first.detail}); a timeout says nothing about the tests, so running Stryker once more in place and not spending the Tirion retry`,
  );
  return briefOf(await deps.mutation(ctx.file));
}

/** Ends the item as DEFERRED: tests stay committed on the local branch, nothing is pushed, a later cycle starts again. */
function deferItem(deps: JudgeDeps, next: ItemContext, brief: MutationBrief): ItemContext {
  const reason = `mutation check could not run (${brief.reason}): ${brief.detail}`;
  deps.logger.log(
    'MUTATIONJUDGE',
    next.itemId,
    `${brief.reason}: ${brief.detail}; no surviving mutants to send back, so no Tirion retry; DEFERRED (tests stay committed on the local branch, nothing pushed, not quarantined)`,
  );
  return { ...next, outcome: 'DEFERRED', deferral: 'mutation', reason };
}

/**
 * One mutation check: Vitest first, then file-scoped Stryker. Pass moves on. An infrastructure failure defers the
 * item. A real failure asks for the one Tirion retry in round 1 and quarantines in round 2.
 */
async function verify(deps: JudgeDeps, ctx: ItemContext, round: number): Promise<ItemContext> {
  if (skipsJudging(ctx, round)) {
    return ctx;
  }
  const brief = await checkMutation(deps, ctx);
  const next: ItemContext = { ...ctx, mutation: brief, mutationRounds: round, needsRetry: false };
  if (brief.pass) {
    advance(deps.ledger, ctx.itemId, 'MUTATION_VERIFIED', brief.killRate === null ? {} : { mutationScore: brief.killRate });
    handoff(deps, 'MUTATIONJUDGE', 'GATEKEEPER', ctx.itemId, `kill-rate ${brief.killRate}% (${brief.detail}); open the draft PR`);
    return next;
  }
  if (isInfrastructureFailure(brief)) {
    return deferItem(deps, next, brief);
  }
  if (round === 1) {
    handoff(
      deps,
      'MUTATIONJUDGE',
      'TESTFORGE',
      ctx.itemId,
      `${brief.reason}: ${brief.detail}; ${brief.survivors.length} surviving mutants sent back for the one Tirion retry`,
    );
    return { ...next, needsRetry: true };
  }
  deps.logger.log('MUTATIONJUDGE', ctx.itemId, `retry still failed (${brief.reason}: ${brief.detail}); reverting and quarantining`);
  return { ...next, quarantineReason: `mutation-failed: ${brief.reason}: ${brief.detail}` };
}

/** Discards everything the item changed in the target: uncommitted files, then the item's local branch. */
export async function revertTargetChanges(
  deps: Pick<JudgeDeps, 'github' | 'run' | 'config' | 'logger'>,
  ctx: ItemContext,
): Promise<void> {
  await deps.github.recoverCleanTree(ctx.itemId);
  await deps.github.git.checkoutBranch(deps.config.targetBaseBranch);
  if (ctx.branch === undefined) {
    return;
  }
  const result = await deps.run('git', ['branch', '-D', ctx.branch], { cwd: deps.config.targetRepoPath });
  const note = result.code === 0 ? 'deleted' : `not deleted (git exited ${result.code}), probably already gone`;
  deps.logger.log('QUARANTINED', ctx.itemId, `reverted target changes: local branch ${ctx.branch} ${note}`);
}

async function quarantineItem(deps: JudgeDeps, ctx: ItemContext): Promise<ItemContext> {
  if (ctx.quarantineReason === undefined || ctx.outcome !== undefined) {
    return ctx;
  }
  await revertTargetChanges(deps, ctx);
  const at = (deps.now ?? (() => new Date()))().toISOString();
  await deps.quarantine.quarantine(ctx.file, {
    stage: 'TESTS_WRITTEN',
    survivingMutants: ctx.mutation?.survivors ?? [],
    gateStatus: 'n/a',
    attempts: ctx.rounds.length,
    at,
  });
  advance(deps.ledger, ctx.itemId, 'QUARANTINED', { attempts: ctx.rounds.length });
  deps.logger.log('QUARANTINED', ctx.itemId, `${ctx.file} quarantined and will not be retried: ${ctx.quarantineReason}`);
  return { ...ctx, outcome: 'QUARANTINED', reason: ctx.quarantineReason };
}

/** MutationJudge: Vitest, file-scoped Stryker, the kill-rate verdict, and revert-plus-quarantine when tests stay untrustworthy. */
export function createMutationJudgeTools(deps: JudgeDeps): Record<'verify' | 'verifyRetry' | 'quarantine', ToolDefinition> {
  return {
    verify: contextTool(
      'judge_verify_mutation',
      'MutationJudge: Vitest, then Stryker on the file; kill-rate verdict.',
      onItemBranch(deps, (ctx) => verify(deps, ctx, 1)),
    ),
    verifyRetry: contextTool(
      'judge_verify_retry',
      'MutationJudge: the second and last mutation check, after the retry round.',
      onItemBranch(deps, (ctx) => verify(deps, ctx, 2)),
    ),
    quarantine: contextTool(
      'judge_quarantine',
      'MutationJudge: revert the target changes and quarantine a file whose tests stayed untrustworthy.',
      (ctx) => quarantineItem(deps, ctx),
    ),
  };
}
