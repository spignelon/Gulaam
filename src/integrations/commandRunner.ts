import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import { basename } from 'path';
import { trackChild, type ChildRegistry } from '../state/childRegistry.js';
import { ShiftInterruptedError } from './errors.js';
import { terminateChild, type ProcessKill, type TimerFn } from './processGroup.js';

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface CommandOptions {
  cwd?: string;
  /** Merged over process.env. */
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  /** Live children are recorded here, so a restart after `kill -9` can reap what this process left behind. */
  registry?: ChildRegistry;
  /** Shown in the registry and in the recovery log line when the child is reaped. */
  itemId?: string;
}

/** Runs one program with an argument array. Resolves (never rejects) with the exit code. */
export type CommandRunner = (
  cmd: string,
  args: readonly string[],
  opts?: CommandOptions,
) => Promise<CommandResult>;

export const EXIT_SPAWN_FAILED = -1;
export const EXIT_TIMED_OUT = 124;

export type SpawnFn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

/** Everything the real runner touches outside itself, injectable so tests need no real process. */
export interface CommandRunnerDeps {
  spawn?: SpawnFn;
  kill?: ProcessKill;
  /** SIGKILL follows the timeout's SIGTERM after this long. */
  killGraceMs?: number;
  setTimer?: TimerFn;
}

/**
 * Real runner: spawn with an argument array, no shell, stdin ignored, GIT_TERMINAL_PROMPT=0. Every child is detached,
 * so it leads its own process group: a timeout kills the whole group, and a restart can reap it if Gulaam was killed.
 */
export function createCommandRunner(deps: CommandRunnerDeps = {}): CommandRunner {
  const spawnChild = deps.spawn ?? spawn;
  return (cmd, args, opts = {}) =>
    new Promise<CommandResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      let timedOut = false;

      const child = spawnChild(cmd, [...args], {
        cwd: opts.cwd,
        env: { ...process.env, ...opts.env, GIT_TERMINAL_PROMPT: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      });
      const untrack = trackChild(opts.registry, child, {
        command: basename(cmd),
        startedAt: new Date().toISOString(),
        itemId: opts.itemId,
      });

      const timer =
        opts.timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              timedOut = true;
              terminateChild(child, {
                ...(deps.kill === undefined ? {} : { kill: deps.kill }),
                ...(deps.killGraceMs === undefined ? {} : { graceMs: deps.killGraceMs }),
                ...(deps.setTimer === undefined ? {} : { setTimer: deps.setTimer }),
              });
            }, opts.timeoutMs);

      const finish = (result: CommandResult): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        untrack();
        resolve(result);
      };

      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        stdout += chunk;
      });
      child.stderr?.on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.on('error', (error) => {
        finish({ code: EXIT_SPAWN_FAILED, stdout, stderr: `${stderr}${error.message}` });
      });
      child.on('close', (code) => {
        if (timedOut) {
          finish({ code: EXIT_TIMED_OUT, stdout, stderr: `${stderr}timed out after ${opts.timeoutMs} ms` });
          return;
        }
        finish({ code: code ?? EXIT_SPAWN_FAILED, stdout, stderr });
      });
    });
}

/**
 * Once a stop was requested, a child that ends unsuccessfully (the shutdown terminated it, or it failed in the same
 * moment) is an interruption: this throws ShiftInterruptedError so no step can read it as a result. A child that
 * finished successfully keeps its result. Without a signal the runner is returned unchanged.
 */
export function interruptOnStop(run: CommandRunner, signal: AbortSignal | undefined): CommandRunner {
  if (signal === undefined) {
    return run;
  }
  return async (cmd, args, opts) => {
    const result = await run(cmd, args, opts);
    if (signal.aborted && result.code !== 0) {
      throw new ShiftInterruptedError(`${basename(cmd)} ended with code ${result.code}`);
    }
    return result;
  };
}

/** Wraps a runner so every child it starts is recorded in `registry` (the runtime does this for its own runs dir). */
export function withChildRegistry(run: CommandRunner, registry: ChildRegistry): CommandRunner {
  return (cmd, args, opts = {}) => run(cmd, args, { registry, ...opts });
}
