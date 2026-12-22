import { mkdirSync } from 'fs';
import { join } from 'path';
import { FileMemoryStore } from '@future-agi/omega-memory';
import type { JsonObject, MemoryRecord } from '@future-agi/omega-memory';
import type { MutantSummary, Stage } from '../types.js';

export interface QuarantineReason {
  stage: Stage;
  survivingMutants: MutantSummary['survivingMutants'];
  gateStatus: string;
  attempts: number;
  at: string;
}

export interface QuarantineEntry {
  file: string;
  reason: QuarantineReason;
}

export interface QuarantineMemory {
  /** Returns true when newly stored, false when the file was already quarantined (first record is kept). */
  quarantine(file: string, reason: QuarantineReason): Promise<boolean>;
  isQuarantined(file: string): Promise<boolean>;
  list(): Promise<QuarantineEntry[]>;
}

export interface QuarantineMemoryOptions {
  dir: string;
}

const QUARANTINE_TAG = 'gulaam-quarantine';
const STORE_FILE = 'quarantine.memory.json';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMutant(value: unknown): value is MutantSummary['survivingMutants'][number] {
  return (
    isRecord(value) &&
    typeof value.line === 'number' &&
    typeof value.mutator === 'string' &&
    typeof value.original === 'string' &&
    typeof value.mutated === 'string'
  );
}

function reasonToJson(reason: QuarantineReason): JsonObject {
  return {
    stage: reason.stage,
    survivingMutants: reason.survivingMutants.map((m) => ({
      line: m.line,
      mutator: m.mutator,
      original: m.original,
      mutated: m.mutated,
    })),
    gateStatus: reason.gateStatus,
    attempts: reason.attempts,
    at: reason.at,
  };
}

function parseReason(raw: unknown): QuarantineReason | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.survivingMutants) || !raw.survivingMutants.every(isMutant)) {
    return undefined;
  }
  if (typeof raw.stage !== 'string' || typeof raw.gateStatus !== 'string') {
    return undefined;
  }
  if (typeof raw.attempts !== 'number' || typeof raw.at !== 'string') {
    return undefined;
  }
  return {
    stage: raw.stage as Stage,
    survivingMutants: raw.survivingMutants,
    gateStatus: raw.gateStatus,
    attempts: raw.attempts,
    at: raw.at,
  };
}

function toEntry(record: MemoryRecord): QuarantineEntry | undefined {
  const meta = record.metadata;
  if (!record.tags.includes(QUARANTINE_TAG) || meta === undefined || typeof meta.file !== 'string') {
    return undefined;
  }
  const reason = parseReason(meta.reason);
  return reason === undefined ? undefined : { file: meta.file, reason };
}

/**
 * Durable quarantine list on `@future-agi/omega-memory`'s `FileMemoryStore` (one JSON document under `dir`).
 * Encryption at rest is off: records hold only file paths and mutant summaries, and a keyfile would be one more
 * thing to lose between shifts.
 */
export function createQuarantineMemory({ dir }: QuarantineMemoryOptions): QuarantineMemory {
  mkdirSync(dir, { recursive: true });
  const store = new FileMemoryStore(join(dir, STORE_FILE), { encryption: false, readLog: false });

  async function list(): Promise<QuarantineEntry[]> {
    const records = await store.list('global');
    const entries: QuarantineEntry[] = [];
    for (const record of records) {
      const entry = toEntry(record);
      if (entry !== undefined) {
        entries.push(entry);
      }
    }
    return entries.sort((a, b) => a.reason.at.localeCompare(b.reason.at) || a.file.localeCompare(b.file));
  }

  async function isQuarantined(file: string): Promise<boolean> {
    return (await list()).some((entry) => entry.file === file);
  }

  async function quarantine(file: string, reason: QuarantineReason): Promise<boolean> {
    if (await isQuarantined(file)) {
      return false;
    }
    await store.put({
      scope: 'global',
      kind: 'episodic',
      content: `quarantined ${file} at stage ${reason.stage}: ${reason.survivingMutants.length} surviving mutants, gate ${reason.gateStatus}`,
      tags: [QUARANTINE_TAG],
      importance: 1,
      metadata: { file, reason: reasonToJson(reason) },
    });
    return true;
  }

  return { quarantine, isQuarantined, list };
}
