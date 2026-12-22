import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs';
import { dirname } from 'path';
import type { LogStage, ShiftLogger } from '../logging/shiftLogger.js';

export interface EffectEntry {
  key: string;
  meta: Record<string, unknown>;
  at: string;
}

export type RunOnceResult<T> = { applied: true; value: T } | { applied: false };

export interface EffectsJournal {
  has(key: string): boolean;
  /** Appends an entry. Returns false (and writes nothing) when the key already exists. */
  record(key: string, meta?: Record<string, unknown>): boolean;
  runOnce<T>(
    key: string,
    fn: () => Promise<T> | T,
    meta?: Record<string, unknown>,
  ): Promise<RunOnceResult<T>>;
  entries(): EffectEntry[];
}

export interface EffectsJournalOptions {
  path: string;
  logger: ShiftLogger;
  now?: () => Date;
}

export const effectKeys = {
  push: (itemId: string, branch: string): string => `${itemId}:push:${branch}`,
  prCreate: (itemId: string, branch: string): string => `${itemId}:pr-create:${branch}`,
  prComment: (itemId: string, prNumber: number): string => `${itemId}:pr-comment:${prNumber}`,
  commit: (itemId: string, shaOrStage: string): string => `${itemId}:commit:${shaOrStage}`,
  merge: (itemId: string, prNumber: number): string => `${itemId}:merge:${prNumber}`,
};

/**
 * Written once, right after an unterminated corrupt tail, so that the fragment is no longer the last
 * line but is still recognisably crash residue (never rewritten or truncated).
 */
const RECOVERY_MARKER = '{"recovered":"truncated-line-above"}';

const ACTION_STAGE: Record<string, LogStage> = {
  commit: 'TESTS_WRITTEN',
  push: 'PR_SYNCED',
  'pr-create': 'PR_SYNCED',
  'pr-comment': 'PR_SYNCED',
  merge: 'MERGED',
};

type TailState = 'clean' | 'unterminated' | 'corrupt';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseEntry(line: string): EffectEntry | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(raw) || typeof raw.key !== 'string' || raw.key === '') {
    return undefined;
  }
  if (!isRecord(raw.meta) || typeof raw.at !== 'string') {
    return undefined;
  }
  return { key: raw.key, meta: raw.meta, at: raw.at };
}

function isRecoveryMarker(line: string | undefined): boolean {
  return line === RECOVERY_MARKER;
}

function splitLines(text: string): string[] {
  return text.split('\n').filter((line) => line.length > 0);
}

function keyParts(key: string): { itemId: string; stage: LogStage } {
  const [itemId = '-', action = ''] = key.split(':');
  return { itemId: itemId === '' ? '-' : itemId, stage: ACTION_STAGE[action] ?? 'STATE' };
}

interface LoadedJournal {
  entries: Map<string, EffectEntry>;
  tail: TailState;
  skippedTail: string | undefined;
}

function loadJournal(path: string): LoadedJournal {
  const entries = new Map<string, EffectEntry>();
  if (!existsSync(path)) {
    return { entries, tail: 'clean', skippedTail: undefined };
  }
  const text = readFileSync(path, { encoding: 'utf8' });
  const lines = splitLines(text);
  let skippedTail: string | undefined;
  let tail: TailState = text === '' || text.endsWith('\n') ? 'clean' : 'unterminated';

  lines.forEach((line, index) => {
    if (isRecoveryMarker(line)) {
      return;
    }
    const entry = parseEntry(line);
    if (entry !== undefined) {
      if (!entries.has(entry.key)) {
        entries.set(entry.key, entry);
      }
      return;
    }
    if (index === lines.length - 1) {
      skippedTail = line;
      tail = 'corrupt';
      return;
    }
    if (!isRecoveryMarker(lines[index + 1])) {
      throw new Error(`effects journal ${path} is corrupt at line ${index + 1} (not the last line); refusing to continue`);
    }
  });
  return { entries, tail, skippedTail };
}

export function createEffectsJournal({ path, logger, now = () => new Date() }: EffectsJournalOptions): EffectsJournal {
  mkdirSync(dirname(path), { recursive: true });
  const loaded = loadJournal(path);
  const entries = loaded.entries;
  let tail = loaded.tail;

  if (loaded.skippedTail !== undefined) {
    logger.log(
      'STATE',
      '-',
      `effects journal: skipped corrupt or truncated last line (${loaded.skippedTail.length} bytes) in ${path}`,
    );
  }

  function append(line: string): void {
    let prefix = '';
    if (tail === 'corrupt') {
      prefix = `\n${RECOVERY_MARKER}\n`;
    } else if (tail === 'unterminated') {
      prefix = '\n';
    }
    appendFileSync(path, `${prefix}${line}\n`, { encoding: 'utf8' });
    tail = 'clean';
  }

  function has(key: string): boolean {
    return entries.has(key);
  }

  function record(key: string, meta: Record<string, unknown> = {}): boolean {
    if (entries.has(key)) {
      return false;
    }
    const entry: EffectEntry = { key, meta, at: now().toISOString() };
    append(JSON.stringify(entry));
    entries.set(key, entry);
    return true;
  }

  async function runOnce<T>(
    key: string,
    fn: () => Promise<T> | T,
    meta: Record<string, unknown> = {},
  ): Promise<RunOnceResult<T>> {
    if (entries.has(key)) {
      const { itemId, stage } = keyParts(key);
      logger.log(stage, itemId, `effect_already_applied key=${key}`);
      return { applied: false };
    }
    const value = await fn();
    record(key, meta);
    return { applied: true, value };
  }

  return { has, record, runOnce, entries: () => [...entries.values()] };
}
