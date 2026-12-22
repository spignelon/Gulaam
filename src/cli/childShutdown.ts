import { terminateProcessGroup, type GroupKillResult, type ProcessKill, type TimerFn } from '../integrations/processGroup.js';
import type { ChildEntry, ChildRegistry } from '../state/childRegistry.js';

/** What a shutdown needs from the registry: which children are recorded as running. */
export type LiveChildren = Pick<ChildRegistry, 'list'>;

export interface ChildShutdownOptions {
  /** One line per child goes here (the fatal sink: terminal, and a `[STATE]` line in the shift log once attached). */
  note: (message: string) => void;
  /**
   * Only entries recorded at or after this instant are signalled. An entry an earlier run left behind (the reaper keeps
   * one it could not inspect) may name a pid that now belongs to someone else's process group.
   */
  since: Date;
  kill?: ProcessKill;
  graceMs?: number;
  setTimer?: TimerFn;
}

export interface ChildShutdown {
  /** Makes `registry` the one SIGINT and SIGTERM terminate. Returns the function that detaches it again. */
  bind(registry: LiveChildren): () => void;
  /** SIGTERM (then SIGKILL after the grace) to the process group of every recorded child. Returns how many were signalled. */
  terminate(): number;
}

const OUTCOMES: Record<GroupKillResult, string> = {
  sent: 'SIGTERM sent to its process group; SIGKILL follows if it is still running after the grace period',
  gone: 'already gone',
  denied: 'not allowed to signal it; left in the registry for the next start to deal with',
};

function describe(entry: ChildEntry, outcome: GroupKillResult): string {
  const item = entry.itemId === undefined ? '' : ` (item ${entry.itemId})`;
  return `shutdown: ${entry.command} pid=${entry.pid}${item}: ${OUTCOMES[outcome]}`;
}

function recordedSince(entry: ChildEntry, since: Date): boolean {
  const startedAt = Date.parse(entry.startedAt);
  return Number.isFinite(startedAt) && startedAt >= since.getTime();
}

/**
 * Children are spawned `detached`, each leading its own process group, so a Ctrl-C or SIGTERM aimed at Gulaam never
 * reaches a running Tirion, Stryker, Vitest or scanner. This is the one place that forwards the stop to them, called by
 * the single signal handler. It is bound to the registry once a command has one and unbound when that command ends.
 */
export function createChildShutdown(options: ChildShutdownOptions): ChildShutdown {
  const { note, since } = options;
  let bound: LiveChildren | undefined;

  function terminateOne(entry: ChildEntry): void {
    terminateProcessGroup(entry.pid, {
      ...(options.kill === undefined ? {} : { kill: options.kill }),
      ...(options.graceMs === undefined ? {} : { graceMs: options.graceMs }),
      ...(options.setTimer === undefined ? {} : { setTimer: options.setTimer }),
      // The SIGKILL follow-up reports too, but one line per child is enough.
      onResult: (signal, result) => {
        if (signal === 'SIGTERM') {
          note(describe(entry, result));
        }
      },
    });
  }

  return {
    bind(registry) {
      bound = registry;
      return () => {
        if (bound === registry) {
          bound = undefined;
        }
      };
    },
    terminate() {
      const entries = (bound?.list() ?? []).filter((entry) => recordedSince(entry, since));
      entries.forEach(terminateOne);
      return entries.length;
    },
  };
}
