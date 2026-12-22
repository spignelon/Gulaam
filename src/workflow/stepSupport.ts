import type { JsonObject, ToolAnnotations, ToolDefinition } from '@future-agi/omega-core';
import { tool } from '@future-agi/omega-sdk';
import { isStopped, parseItemContext, toJson } from './context.js';
import type { ItemContext, RoleName, WorkflowDeps } from './types.js';

export const CTX_SCHEMA: JsonObject = {
  type: 'object',
  properties: { ctx: { type: 'object' } },
  required: ['ctx'],
  additionalProperties: false,
};

export const CTX_AND_BODY_SCHEMA: JsonObject = {
  type: 'object',
  properties: { ctx: { type: 'object' }, body: { type: 'string' } },
  required: ['ctx', 'body'],
  additionalProperties: false,
};

export const ITEM_SCHEMA: JsonObject = {
  type: 'object',
  properties: { item: { type: 'object' } },
  required: ['item'],
  additionalProperties: false,
};

/** One role handing work to another. The line reads `[FROM] item=<id> → [TO] <what is handed over>`. */
export function handoff(
  deps: Pick<WorkflowDeps, 'logger'>,
  from: RoleName,
  to: RoleName,
  itemId: string,
  message: string,
): void {
  deps.logger.log(from, itemId, `→ [${to}] ${message}`);
}

/**
 * Omega's tool journal replays a succeeded tool node on resume, but refuses a started or failed one unless the tool is
 * read-only or idempotent. A step is read-only only when it changes nothing at all.
 */
export const READ_ONLY_TOOL: ToolAnnotations = { readOnly: true, idempotent: true };

/**
 * Every other Gulaam step is safe to repeat after a kill: git and gh effects go through the effects journal
 * (src/state/effectsJournal.ts), a finished Tirion call is found again through the journal or its result file, and
 * Vitest, Stryker, the Sonar scan and the ledger writes can run again without changing the outcome.
 */
export const IDEMPOTENT_TOOL: ToolAnnotations = { readOnly: false, idempotent: true };

export function jsonTool(
  name: string,
  description: string,
  inputSchema: JsonObject,
  run: (input: JsonObject) => Promise<JsonObject>,
  annotations: ToolAnnotations = IDEMPOTENT_TOOL,
): ToolDefinition {
  return tool({ name, description, inputSchema, annotations, execute: (input: JsonObject) => run(input) }) as ToolDefinition;
}

type BranchDeps = Pick<WorkflowDeps, 'logger' | 'github'>;

/**
 * Makes sure the item's own branch (`ctx.branch`) is the one checked out. Only the `branch` step checks it out, so a step
 * that resumes after a restart may find the previous item's branch instead, and git diffs, commits and scans would then
 * see the wrong files. A no-op when already on it, when the item has no branch yet, and for a stopped item (later steps
 * pass its context through; the quarantine step switches to the base branch itself). Leftovers on the other branch are
 * cleaned first, exactly as the branch step does. A branch that no longer exists is logged and left alone: each stage
 * keeps doing whatever it does today without it.
 */
export async function ensureItemBranch(deps: BranchDeps, ctx: ItemContext): Promise<void> {
  if (ctx.branch === undefined || isStopped(ctx)) {
    return;
  }
  const { git } = deps.github;
  const current = await git.currentBranch();
  if (current === ctx.branch) {
    return;
  }
  if (!(await git.branchExists(ctx.branch))) {
    deps.logger.log('STATE', ctx.itemId, `branch ${ctx.branch} no longer exists (on ${current}); continuing without switching`);
    return;
  }
  await deps.github.recoverCleanTree(ctx.itemId);
  await git.checkoutBranch(ctx.branch);
  deps.logger.log('STATE', ctx.itemId, `resumed on ${current}; checked out ${ctx.branch} before continuing`);
}

/** Wraps a step so the item's branch is checked out before it runs. */
export function onItemBranch(
  deps: BranchDeps,
  run: (ctx: ItemContext) => Promise<ItemContext>,
): (ctx: ItemContext) => Promise<ItemContext> {
  return async (ctx) => {
    await ensureItemBranch(deps, ctx);
    return run(ctx);
  };
}

/** A deterministic workflow step over the item context. No model is ever called from here. */
export function contextTool(
  name: string,
  description: string,
  run: (ctx: ItemContext) => Promise<ItemContext>,
): ToolDefinition {
  return jsonTool(name, description, CTX_SCHEMA, async (input) => toJson(await run(parseItemContext(input.ctx))));
}
