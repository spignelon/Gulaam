/** What `process.kill` is used for here. Injected in tests, so no real process is ever signalled. */
export type ProcessKill = (pid: number, signal: NodeJS.Signals) => unknown;

/** `sent`: the signal was delivered. `gone`: no such group (ESRCH). `denied`: not ours to signal (EPERM). */
export type GroupKillResult = 'sent' | 'gone' | 'denied';

export type TimerFn = (callback: () => void, ms: number) => { unref?: () => unknown };

export const DEFAULT_GROUP_KILL_GRACE_MS = 5_000;

const realKill: ProcessKill = (pid, signal) => process.kill(pid, signal);

function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code: unknown }).code);
  }
  return undefined;
}

/**
 * Signals the whole process group led by `pid` (`kill(-pid, signal)`). A child started with `detached: true` leads its
 * own group, so this reaches its grandchildren too (npx -> vitest, npx -> stryker -> workers). A pid of 1 or less is
 * refused outright: `kill(-1)` would signal every process the user owns.
 */
export function killProcessGroup(pid: number, signal: NodeJS.Signals, kill: ProcessKill = realKill): GroupKillResult {
  if (!Number.isInteger(pid) || pid <= 1) {
    return 'gone';
  }
  try {
    kill(-pid, signal);
    return 'sent';
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ESRCH') {
      return 'gone';
    }
    if (code === 'EPERM') {
      return 'denied';
    }
    throw error;
  }
}

export interface TerminateOptions {
  kill?: ProcessKill;
  /** SIGKILL follows SIGTERM after this long. */
  graceMs?: number;
  setTimer?: TimerFn;
  /** Told about every signal attempt, including `gone`, so nothing is swallowed silently. */
  onResult?: (signal: NodeJS.Signals, result: GroupKillResult) => void;
}

/** SIGTERM to the whole group, then SIGKILL after a short grace. The follow-up never keeps the event loop alive. */
export function terminateProcessGroup(pid: number, options: TerminateOptions = {}): void {
  const { kill = realKill, graceMs = DEFAULT_GROUP_KILL_GRACE_MS, setTimer = setTimeout, onResult } = options;
  const term = killProcessGroup(pid, 'SIGTERM', kill);
  onResult?.('SIGTERM', term);
  if (term === 'gone') {
    return;
  }
  const timer = setTimer(() => {
    // Not `onResult?.(…, killProcessGroup(…))`: optional-call short-circuiting would skip the kill when there is no callback.
    const result = killProcessGroup(pid, 'SIGKILL', kill);
    onResult?.('SIGKILL', result);
  }, graceMs);
  timer.unref?.();
}

/** Group kill for a spawned child; a child without a pid (it never started) falls back to a plain SIGKILL. */
export function terminateChild(
  child: { pid?: number | undefined; kill: (signal: NodeJS.Signals) => boolean },
  options: TerminateOptions = {},
): void {
  if (child.pid === undefined) {
    child.kill('SIGKILL');
    return;
  }
  terminateProcessGroup(child.pid, options);
}
