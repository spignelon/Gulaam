import { execFile } from 'child_process';
import { basename } from 'path';
import type { ShiftLogger } from '../logging/shiftLogger.js';
import type { ChildEntry, ChildRegistry } from '../state/childRegistry.js';
import { killProcessGroup, type ProcessKill } from './processGroup.js';

/** Runs `ps`-like programs with an argument array. Resolves with stdout; a non-zero exit (no such pid) is not an error. */
export type PsExec = (file: string, args: readonly string[]) => Promise<{ stdout: string }>;

export const DEFAULT_REAP_GRACE_MS = 2_000;
const PS_TIMEOUT_MS = 10_000;
/** Linux cuts `comm` to 15 characters. */
const COMM_MAX = 15;
/** Scripts started through these show up as the interpreter or the script, depending on the platform. */
const LAUNCHERS: ReadonlySet<string> = new Set(['npx', 'npm', 'node']);

/** Keeps an Error as is; wraps any other thrown value so promises always reject with an Error. */
export function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

export const execPs: PsExec = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { encoding: 'utf8', timeout: PS_TIMEOUT_MS }, (error, stdout) => {
      // `ps -p <pid>` exits 1 when the process does not exist: an answer, not a failure.
      if (error !== null && typeof (error as { code?: unknown }).code !== 'number') {
        reject(toError(error));
        return;
      }
      resolve({ stdout });
    });
  });

/** True when the live process (`ps -o comm=`) is the program that was recorded, which guards against pid reuse. */
export function commandMatches(recorded: string, psComm: string): boolean {
  const actual = basename(psComm.trim());
  const wanted = basename(recorded);
  if (actual === '' || wanted === '') {
    return false;
  }
  return actual === wanted || wanted.slice(0, COMM_MAX) === actual || (LAUNCHERS.has(wanted) && LAUNCHERS.has(actual));
}

export interface ReaperDeps {
  registry: ChildRegistry;
  logger: Pick<ShiftLogger, 'log'>;
  exec?: PsExec;
  kill?: ProcessKill;
  sleep?: (ms: number) => Promise<void>;
  graceMs?: number;
}

type ReapOutcome = 'killed' | 'dead' | 'mismatch' | 'unknown';

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function liveCommand(exec: PsExec, pid: number): Promise<string> {
  const { stdout } = await exec('ps', ['-o', 'comm=', '-p', String(pid)]);
  return stdout.trim();
}

async function killOrphan(deps: ReaperDeps, entry: ChildEntry): Promise<ReapOutcome> {
  const { kill, sleep = defaultSleep, graceMs = DEFAULT_REAP_GRACE_MS } = deps;
  const term = killProcessGroup(entry.pid, 'SIGTERM', kill);
  if (term === 'gone') {
    return 'dead';
  }
  if (term === 'denied') {
    deps.logger.log('RECOVERY', entry.itemId ?? '-', `not allowed to kill orphaned ${entry.command} pid=${entry.pid}; left in the registry`);
    return 'unknown';
  }
  await sleep(graceMs);
  killProcessGroup(entry.pid, 'SIGKILL', kill);
  deps.logger.log('RECOVERY', entry.itemId ?? '-', `killed orphaned ${entry.command} pid=${entry.pid} from a previous run`);
  return 'killed';
}

async function reapOne(deps: ReaperDeps, entry: ChildEntry): Promise<ReapOutcome> {
  let comm: string;
  try {
    comm = await liveCommand(deps.exec ?? execPs, entry.pid);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    deps.logger.log('RECOVERY', entry.itemId ?? '-', `could not inspect ${entry.command} pid=${entry.pid} (${reason}); left in the registry`);
    return 'unknown';
  }
  if (comm === '') {
    return 'dead';
  }
  if (!commandMatches(entry.command, comm)) {
    deps.logger.log(
      'RECOVERY',
      entry.itemId ?? '-',
      `pid=${entry.pid} now runs ${basename(comm)}, not the recorded ${entry.command} (pid reused); not killed`,
    );
    return 'mismatch';
  }
  return killOrphan(deps, entry);
}

/**
 * Run once at shift start, before any item work. Every child a previous Gulaam recorded and never removed was left
 * running by a crash or `kill -9`. If its pid is alive and still runs the recorded program, its whole process group is
 * killed (SIGTERM, then SIGKILL after a grace). Entries are removed once dealt with; one that could not be inspected or
 * signalled stays. Returns how many orphans were killed.
 */
export async function reapOrphans(deps: ReaperDeps): Promise<number> {
  let killed = 0;
  for (const entry of deps.registry.list()) {
    const outcome = await reapOne(deps, entry);
    if (outcome === 'killed') {
      killed += 1;
    }
    if (outcome !== 'unknown') {
      deps.registry.remove(entry.pid);
    }
  }
  return killed;
}
