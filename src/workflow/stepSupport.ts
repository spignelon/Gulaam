import { tool, type JsonObject, type ToolDefinition } from '@future-agi/omega-core';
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

export function jsonTool(
  name: string,
  description: string,
  inputSchema: JsonObject,
  run: (input: JsonObject) => Promise<JsonObject>,
): ToolDefinition {
  return tool({ name, description, inputSchema, execute: (input: JsonObject) => run(input) }) as ToolDefinition;
}

/** A deterministic workflow step over the item context. No model is ever called from here. */
export function contextTool(
  name: string,
  description: string,
  run: (ctx: ItemContext) => Promise<ItemContext>,
): ToolDefinition {
  return jsonTool(name, description, CTX_SCHEMA, async (input) => toJson(await run(parseItemContext(input.ctx))));
}
