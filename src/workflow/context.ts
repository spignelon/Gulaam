import type { JsonObject } from '@future-agi/omega-core';
import { canTransition, type ItemLedger, type ItemPatch } from '../state/itemLedger.js';
import type { Stage } from '../types.js';
import type { ItemContext, ShiftItemInput } from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Copies a plain value into the JSON-only shape Omega stores in a checkpoint (drops undefined fields). */
export function toJson(value: unknown): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

export function emptyContext(item: ShiftItemInput): ItemContext {
  return {
    itemId: item.id,
    file: item.file,
    uncoveredLines: item.uncoveredLines,
    uncoveredConditions: item.uncoveredConditions,
    complexity: item.complexity,
    issues: [],
    rounds: [],
    mutationRounds: 0,
    needsRetry: false,
    merged: false,
  };
}

/** Validates the item a run starts with. */
export function parseShiftItem(raw: unknown): ShiftItemInput {
  if (!isRecord(raw)) {
    throw new TypeError('workflow input item must be an object');
  }
  const { id, file, uncoveredLines, uncoveredConditions, complexity } = raw;
  if (typeof id !== 'string' || typeof file !== 'string' || id === '' || file === '') {
    throw new TypeError('workflow input item needs a non-empty id and file');
  }
  const numbers = [uncoveredLines, uncoveredConditions, complexity];
  if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new TypeError('workflow input item needs numeric uncoveredLines, uncoveredConditions and complexity');
  }
  return { id, file, uncoveredLines: uncoveredLines as number, uncoveredConditions: uncoveredConditions as number, complexity: complexity as number };
}

/** Validates a context read back from a checkpoint (our own JSON, but a resumed run must never trust blindly). */
export function parseItemContext(raw: unknown): ItemContext {
  if (!isRecord(raw)) {
    throw new TypeError('item context must be an object');
  }
  if (typeof raw.itemId !== 'string' || typeof raw.file !== 'string') {
    throw new TypeError('item context needs itemId and file');
  }
  if (!Array.isArray(raw.issues) || !Array.isArray(raw.rounds)) {
    throw new TypeError('item context needs issues and rounds arrays');
  }
  if (typeof raw.mutationRounds !== 'number' || typeof raw.needsRetry !== 'boolean' || typeof raw.merged !== 'boolean') {
    throw new TypeError('item context has an invalid mutationRounds, needsRetry or merged field');
  }
  return raw as unknown as ItemContext;
}

/** True once the item has left the happy path: later steps pass its context through untouched. */
export function isStopped(ctx: ItemContext): boolean {
  return ctx.outcome !== undefined || ctx.quarantineReason !== undefined;
}

/**
 * Moves the derived ledger record forward. Idempotent: a resumed step repeating a transition is a no-op, and a
 * missing record is ignored because the ledger is never the resume source.
 */
export function advance(ledger: ItemLedger, itemId: string, to: Stage, patch: ItemPatch = {}): void {
  const current = ledger.get(itemId);
  if (current === undefined) {
    return;
  }
  if (current.stage === to) {
    ledger.update(itemId, patch);
    return;
  }
  if (canTransition(current.stage, to)) {
    ledger.transition(itemId, to, patch);
  }
}
