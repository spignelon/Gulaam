import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname } from 'path';

/** One live child process: enough to recognise it again after Gulaam itself was killed. */
export interface ChildEntry {
  pid: number;
  /** Program name (basename of the command), what `ps -o comm=` is compared with. */
  command: string;
  startedAt: string;
  itemId?: string | undefined;
}

export interface ChildRegistry {
  add(entry: ChildEntry): void;
  /** Removes the entry for `pid`; nothing is written when there is none. */
  remove(pid: number): void;
  /** What the file holds now: the live children of this run and anything an earlier, killed run left. */
  list(): ChildEntry[];
}

export interface ChildRegistryOptions {
  /** runs/children.json (runs/demo/children.json for the demo). */
  path: string;
  /** Receives every read or write problem. The registry never throws, so a full disk cannot stop a shift. */
  onError?: (message: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseEntry(raw: unknown): ChildEntry | undefined {
  if (!isRecord(raw) || typeof raw.pid !== 'number' || !Number.isInteger(raw.pid) || raw.pid <= 1) {
    return undefined;
  }
  if (typeof raw.command !== 'string' || raw.command === '' || typeof raw.startedAt !== 'string') {
    return undefined;
  }
  const entry: ChildEntry = { pid: raw.pid, command: raw.command, startedAt: raw.startedAt };
  if (typeof raw.itemId === 'string' && raw.itemId !== '') {
    entry.itemId = raw.itemId;
  }
  return entry;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A JSON array of live children, rewritten atomically (`<path>.tmp.<pid>` then rename) on every change. Reads tolerate
 * a missing, truncated or corrupt file by reporting it and treating it as empty. Gulaam runs in one process and every
 * method is synchronous, so read-modify-write needs no lock.
 */
export function createChildRegistry({ path, onError = () => undefined }: ChildRegistryOptions): ChildRegistry {
  function list(): ChildEntry[] {
    if (!existsSync(path)) {
      return [];
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path, { encoding: 'utf8' }));
    } catch (error) {
      onError(`children registry ${path} is unreadable (${describe(error)}); treating it as empty`);
      return [];
    }
    if (!Array.isArray(raw)) {
      onError(`children registry ${path} is not a JSON array; treating it as empty`);
      return [];
    }
    const entries = raw.map(parseEntry).filter((entry): entry is ChildEntry => entry !== undefined);
    if (entries.length !== raw.length) {
      onError(`children registry ${path}: ignored ${raw.length - entries.length} invalid entries`);
    }
    return entries;
  }

  function persist(entries: ChildEntry[]): void {
    const tmp = `${path}.tmp.${process.pid}`;
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(tmp, `${JSON.stringify(entries, null, 2)}\n`, { encoding: 'utf8' });
      renameSync(tmp, path);
    } catch (error) {
      onError(`children registry ${path} could not be written: ${describe(error)}`);
    }
  }

  return {
    list,
    add(entry) {
      persist([...list().filter((existing) => existing.pid !== entry.pid), entry]);
    },
    remove(pid) {
      const entries = list();
      if (entries.some((entry) => entry.pid === pid)) {
        persist(entries.filter((entry) => entry.pid !== pid));
      }
    },
  };
}

/** Records a spawned child (when it has a pid) and returns the function that removes it when it exits. */
export function trackChild(
  registry: ChildRegistry | undefined,
  child: { pid?: number | undefined },
  entry: Omit<ChildEntry, 'pid'>,
): () => void {
  const pid = child.pid;
  if (registry === undefined || pid === undefined) {
    return () => undefined;
  }
  registry.add({ pid, ...entry });
  return () => registry.remove(pid);
}
