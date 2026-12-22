import { tool, type JsonObject, type ToolAnnotations, type ToolDefinition } from '@future-agi/omega-core';
import { parseItemContext, toJson } from './context.js';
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

/** A deterministic workflow step over the item context. No model is ever called from here. */
export function contextTool(
  name: string,
  description: string,
  run: (ctx: ItemContext) => Promise<ItemContext>,
): ToolDefinition {
  return jsonTool(name, description, CTX_SCHEMA, async (input) => toJson(await run(parseItemContext(input.ctx))));
}
