import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { ShiftLogger } from '../logging/shiftLogger.js';
import { STAGE_ORDER, TERMINAL_STAGES } from '../types.js';
import type { QueueItem, Stage } from '../types.js';

export type NewItem = Pick<
  QueueItem,
  'id' | 'file' | 'targetRepoPath' | 'uncoveredLines' | 'complexity' | 'sonarIssueKeys'
>;

export type ItemPatch = Partial<Omit<QueueItem, 'id' | 'stage' | 'createdAt' | 'updatedAt'>>;

export interface ItemLedgerOptions {
  dir: string;
  logger: ShiftLogger;
  now?: () => Date;
}

export interface ItemLedger {
  create(init: NewItem): QueueItem;
  get(id: string): QueueItem | undefined;
  update(id: string, patch: ItemPatch): QueueItem;
  transition(id: string, to: Stage, patch?: ItemPatch): QueueItem;
  listItems(): QueueItem[];
  pathFor(id: string): string;
}

const isString = (v: unknown): boolean => typeof v === 'string';
const isCount = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
const isStage = (v: unknown): boolean => typeof v === 'string' && ([...STAGE_ORDER, 'QUARANTINED', 'REFUSED'] as string[]).includes(v);
const isStringArray = (v: unknown): boolean => Array.isArray(v) && v.every(isString);

const REQUIRED_FIELDS: Record<string, (v: unknown) => boolean> = {
  id: isString,
  stage: isStage,
  file: isString,
  targetRepoPath: isString,
  uncoveredLines: isCount,
  complexity: isCount,
  sonarIssueKeys: isStringArray,
  attempts: isCount,
  createdAt: isString,
  updatedAt: isString,
};

const OPTIONAL_FIELDS: Record<string, (v: unknown) => boolean> = {
  branch: isString,
  prNumber: isCount,
  prUrl: isString,
  mutationScore: isCount,
  tirionSessionId: isString,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failedFields(raw: Record<string, unknown>): string[] {
  const bad: string[] = [];
  for (const [name, check] of Object.entries(REQUIRED_FIELDS)) {
    if (!check(raw[name])) {
      bad.push(name);
    }
  }
  for (const [name, check] of Object.entries(OPTIONAL_FIELDS)) {
    if (raw[name] !== undefined && !check(raw[name])) {
      bad.push(name);
    }
  }
  return bad;
}

export function parseQueueItem(raw: unknown): { item?: QueueItem; problem?: string } {
  if (!isRecord(raw)) {
    return { problem: 'not a JSON object' };
  }
  const bad = failedFields(raw);
  if (bad.length > 0) {
    return { problem: `invalid fields: ${bad.join(', ')}` };
  }
  return { item: raw as unknown as QueueItem };
}

export function isTerminal(item: Pick<QueueItem, 'stage'>): boolean {
  return TERMINAL_STAGES.includes(item.stage);
}

export function canTransition(from: Stage, to: Stage): boolean {
  if (TERMINAL_STAGES.includes(from)) {
    return false;
  }
  if (to === 'QUARANTINED' || to === 'REFUSED') {
    return true;
  }
  const fromIndex = STAGE_ORDER.indexOf(from);
  return fromIndex >= 0 && STAGE_ORDER[fromIndex + 1] === to;
}

function fileNameFor(id: string): string {
  return `${encodeURIComponent(id)}.json`;
}

export function createItemLedger({ dir, logger, now = () => new Date() }: ItemLedgerOptions): ItemLedger {
  mkdirSync(dir, { recursive: true });

  function pathFor(id: string): string {
    return join(dir, fileNameFor(id));
  }

  function writeAtomic(path: string, item: QueueItem): void {
    const tmp = `${path}.tmp.${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(item, null, 2)}\n`, { encoding: 'utf8' });
    renameSync(tmp, path);
  }

  function readFile(path: string, label: string): QueueItem | undefined {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path, { encoding: 'utf8' }));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      logger.log('STATE', label, `ledger: ignoring unreadable item file ${path}: ${reason}`);
      return undefined;
    }
    const { item, problem } = parseQueueItem(raw);
    if (item === undefined) {
      logger.log('STATE', label, `ledger: ignoring invalid item file ${path}: ${problem}`);
    }
    return item;
  }

  function get(id: string): QueueItem | undefined {
    const path = pathFor(id);
    return existsSync(path) ? readFile(path, id) : undefined;
  }

  function mustGet(id: string): QueueItem {
    const item = get(id);
    if (item === undefined) {
      throw new Error(`item ${id} not found in ledger ${dir}`);
    }
    return item;
  }

  function save(item: QueueItem): QueueItem {
    writeAtomic(pathFor(item.id), item);
    return item;
  }

  function create(init: NewItem): QueueItem {
    const existing = get(init.id);
    if (existing !== undefined) {
      return existing;
    }
    const stamp = now().toISOString();
    return save({ ...init, stage: 'QUEUED', attempts: 0, createdAt: stamp, updatedAt: stamp });
  }

  function update(id: string, patch: ItemPatch): QueueItem {
    const current = mustGet(id);
    return save({ ...current, ...patch, updatedAt: now().toISOString() });
  }

  function transition(id: string, to: Stage, patch: ItemPatch = {}): QueueItem {
    const current = mustGet(id);
    if (!canTransition(current.stage, to)) {
      throw new Error(`illegal stage transition for item ${id}: ${current.stage} -> ${to}`);
    }
    return save({ ...current, ...patch, stage: to, updatedAt: now().toISOString() });
  }

  function listItems(): QueueItem[] {
    const items: QueueItem[] = [];
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) {
        continue;
      }
      const item = readFile(join(dir, name), name.slice(0, -'.json'.length));
      if (item !== undefined) {
        items.push(item);
      }
    }
    return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  return { create, get, update, transition, listItems, pathFor };
}
