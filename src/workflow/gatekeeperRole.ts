import type { JsonObject, ToolDefinition } from '@future-agi/omega-core';
import { SonarApiError, SonarScanError, SonarTaskError, SonarTimeoutError } from '../integrations/errors.js';
import {
  buildPrBodyPrompt,
  ensurePrFooter,
  renderPrTitle,
  type PrFacts,
} from '../integrations/prBody.js';
import { isMergeableGate, type GateResult } from '../integrations/sonarClient.js';
import { advance, isStopped, parseItemContext, toJson } from './context.js';
import {
  contextTool,
  CTX_AND_BODY_SCHEMA,
  CTX_SCHEMA,
  ensureItemBranch,
  jsonTool,
  onItemBranch,
  READ_ONLY_TOOL,
} from './stepSupport.js';
import type { ItemContext, WorkflowDeps } from './types.js';

type GateDeps = Pick<
  WorkflowDeps,
  'logger' | 'ledger' | 'github' | 'sonar' | 'scan' | 'run' | 'config' | 'gatePoll' | 'coverage'
>;

const NO_PR_NEEDED = 'No pull request is needed for this item, so there are no facts to describe.';

/** Errors that mean "Sonar could not give a verdict". Never a reason to merge, always a reason to refuse. */
function isSonarFailure(error: unknown): error is Error {
  return (
    error instanceof SonarScanError ||
    error instanceof SonarTaskError ||
    error instanceof SonarTimeoutError ||
    error instanceof SonarApiError
  );
}

export function factsOf(ctx: ItemContext): PrFacts {
  const mutation = ctx.mutation;
  const session = [...ctx.rounds].reverse().find((round) => round.sessionId !== '')?.sessionId ?? 'unknown';
  return {
    itemId: ctx.itemId,
    file: ctx.file,
    branch: ctx.branch ?? '',
    killRate: mutation?.killRate ?? null,
    killed: mutation?.killed ?? 0,
    survived: mutation?.survived ?? 0,
    timeouts: mutation?.timeouts ?? 0,
    mutationRounds: ctx.mutationRounds,
    issuesTargeted: ctx.issues.length,
    tirionSessionId: session,
    tirionRequests: ctx.rounds.reduce((sum, round) => sum + round.requests, 0),
  };
}

/** Step 1 of the PR: the facts and the prompt for the one short LLM step. A stopped item gets a prompt with no facts. */
function briefBody(ctx: ItemContext): JsonObject {
  return { ctx: toJson(ctx), prompt: isStopped(ctx) ? NO_PR_NEEDED : buildPrBodyPrompt(factsOf(ctx)) };
}

function describeGate(gate: GateResult): string {
  const failing = gate.conditions.filter((c) => c.status !== 'OK').map((c) => `${c.metric}=${c.actualValue ?? '?'} (${c.status})`);
  const conditions = failing.length === 0 ? '' : `; failing conditions: ${failing.join(', ')}`;
  return `Sonar gate ${gate.status} with ${gate.newIssues} new issues${conditions}`;
}

/** REFUSED: the PR stays a draft, gets the needs-human label and a comment, and the item ends here. Never merges. */
async function refuse(deps: GateDeps, ctx: ItemContext, reason: string): Promise<ItemContext> {
  if (ctx.prNumber !== undefined) {
    await deps.github.labelNeedsHuman(ctx.itemId, ctx.prNumber);
    await deps.github.comment(ctx.itemId, ctx.prNumber, `Gulaam did not merge this pull request: ${reason}`);
  }
  advance(deps.ledger, ctx.itemId, 'REFUSED');
  deps.logger.log('REFUSED', ctx.itemId, `not merged: ${reason}`);
  return { ...ctx, outcome: 'REFUSED', reason };
}

async function openPr(deps: GateDeps, ctx: ItemContext, body: string): Promise<ItemContext> {
  if (isStopped(ctx) || ctx.branch === undefined) {
    return ctx;
  }
  const facts = factsOf(ctx);
  await deps.github.push(ctx.itemId, ctx.branch);
  const pr = await deps.github.createDraftPr(ctx.itemId, ctx.branch, renderPrTitle(facts), ensurePrFooter(body, facts));
  if (pr === undefined) {
    const reason = 'RUN_MODE=local: no push, draft PR, Sonar gate or merge';
    deps.logger.log('GATEKEEPER', ctx.itemId, `${reason}; tests stay on local branch ${ctx.branch}`);
    return { ...ctx, outcome: 'LOCAL_ONLY', reason };
  }
  advance(deps.ledger, ctx.itemId, 'PR_SYNCED', { prNumber: pr.number, prUrl: pr.url });
  deps.logger.log('GATEKEEPER', ctx.itemId, `draft PR #${pr.number} open; starting the SonarQube Cloud analysis`);
  return { ...ctx, prNumber: pr.number, prUrl: pr.url };
}

function needsGate(ctx: ItemContext): ctx is ItemContext & { prNumber: number; branch: string } {
  return !isStopped(ctx) && ctx.prNumber !== undefined && ctx.branch !== undefined;
}

async function scanPullRequest(deps: GateDeps, ctx: ItemContext): Promise<ItemContext> {
  if (!needsGate(ctx)) {
    return ctx;
  }
  try {
    const scanTaskId = await deps.scan({
      pullRequest: { key: String(ctx.prNumber), branch: ctx.branch, base: deps.config.targetBaseBranch },
    });
    deps.logger.log('GATEKEEPER', ctx.itemId, `Sonar analysis task ${scanTaskId} finished for PR #${ctx.prNumber}`);
    return { ...ctx, scanTaskId };
  } catch (error) {
    if (isSonarFailure(error)) {
      return refuse(deps, ctx, `Sonar analysis did not complete: ${error.message}`);
    }
    throw error;
  }
}

async function evaluateGate(deps: GateDeps, ctx: ItemContext): Promise<ItemContext> {
  if (!needsGate(ctx)) {
    return ctx;
  }
  let gate: GateResult;
  try {
    const changed = await deps.github.git.changedFiles(deps.config.targetBaseBranch);
    gate = await deps.sonar.evaluateGate({ pullRequest: String(ctx.prNumber) }, changed, deps.gatePoll);
  } catch (error) {
    if (isSonarFailure(error)) {
      return refuse(deps, ctx, `Sonar gate could not be read: ${error.message}`);
    }
    throw error;
  }
  if (!isMergeableGate(gate)) {
    return refuse(deps, ctx, describeGate(gate));
  }
  advance(deps.ledger, ctx.itemId, 'SONAR_VERIFIED');
  deps.logger.log('SONAR_VERIFIED', ctx.itemId, `${describeGate(gate)}; merging PR #${ctx.prNumber}`);
  return { ...ctx, gate: { status: gate.status, newIssues: gate.newIssues } };
}

/** The only place anything is merged, and only with a gate verdict of OK and zero new issues in hand. */
async function mergePullRequest(deps: GateDeps, ctx: ItemContext): Promise<ItemContext> {
  if (isStopped(ctx) || ctx.gate === undefined || ctx.prNumber === undefined) {
    return ctx;
  }
  await deps.github.markReadyAndMerge(ctx.itemId, ctx.prNumber, ctx.gate, ctx.branch);
  advance(deps.ledger, ctx.itemId, 'MERGED');
  return { ...ctx, merged: true };
}

async function refreshBase(deps: GateDeps, ctx: ItemContext): Promise<boolean> {
  await deps.github.git.checkoutBranch(deps.config.targetBaseBranch);
  const pull = await deps.run('git', ['pull', '--ff-only', 'origin', deps.config.targetBaseBranch], {
    cwd: deps.config.targetRepoPath,
  });
  if (pull.code !== 0) {
    deps.logger.log('MERGED', ctx.itemId, `could not fast-forward ${deps.config.targetBaseBranch} (git exited ${pull.code}); skipping the re-scan`);
  }
  return pull.code === 0;
}

/** After the merge: re-scan the base branch so coverage deltas are real. A failed re-scan never undoes the merge. */
async function rescanBase(deps: GateDeps, ctx: ItemContext): Promise<ItemContext> {
  if (!ctx.merged || ctx.outcome !== undefined) {
    return ctx;
  }
  try {
    if (await refreshBase(deps, ctx)) {
      const taskId = await deps.scan({});
      deps.logger.log('MERGED', ctx.itemId, `re-scanned ${deps.config.targetBaseBranch} (task ${taskId})`);
      // The scan invoker has already waited for the analysis task, so the measures read now are the post-merge ones.
      await deps.coverage?.record('after-merge', ctx.itemId);
    }
  } catch (error) {
    if (!isSonarFailure(error)) {
      throw error;
    }
    deps.logger.log('MERGED', ctx.itemId, `merged, but the re-scan of ${deps.config.targetBaseBranch} failed: ${error.message}`);
  }
  return { ...ctx, outcome: 'MERGED' };
}

export function createGatekeeperTools(
  deps: GateDeps,
): Record<'brief' | 'pr' | 'scan' | 'gate' | 'merge' | 'rescan', ToolDefinition> {
  return {
    brief: jsonTool(
      'gatekeeper_brief',
      'Gatekeeper: collect the measured facts and the prompt for the short PR-body step.',
      CTX_SCHEMA,
      async (input) => briefBody(parseItemContext(input.ctx)),
      READ_ONLY_TOOL,
    ),
    pr: jsonTool(
      'gatekeeper_open_pr',
      'Gatekeeper: journalled push and draft PR, with the body written by the PR-body step.',
      CTX_AND_BODY_SCHEMA,
      async (input) => {
        const ctx = parseItemContext(input.ctx);
        await ensureItemBranch(deps, ctx);
        return toJson(await openPr(deps, ctx, String(input.body)));
      },
    ),
    scan: contextTool(
      'gatekeeper_sonar_scan',
      'Gatekeeper: run the Sonar scanner on the PR branch and wait for the analysis.',
      onItemBranch(deps, (ctx) => scanPullRequest(deps, ctx)),
    ),
    gate: contextTool(
      'gatekeeper_sonar_gate',
      'Gatekeeper: require gate OK and zero new issues, else REFUSED.',
      onItemBranch(deps, (ctx) => evaluateGate(deps, ctx)),
    ),
    merge: contextTool(
      'gatekeeper_merge',
      'Gatekeeper: merge into the fork base branch, only after the gate passed.',
      onItemBranch(deps, (ctx) => mergePullRequest(deps, ctx)),
    ),
    rescan: contextTool('gatekeeper_rescan_base', 'Gatekeeper: re-scan the base branch after the merge.', (ctx) =>
      rescanBase(deps, ctx),
    ),
  };
}
