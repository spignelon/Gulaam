import { spawn } from 'child_process';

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
}

/** Runs one program with an argument array. Resolves (never rejects) with the exit code. */
export type CommandRunner = (
  cmd: string,
  args: readonly string[],
  opts?: CommandOptions,
) => Promise<CommandResult>;

export const EXIT_SPAWN_FAILED = -1;
export const EXIT_TIMED_OUT = 124;

/** Real runner: spawn with an argument array, no shell, stdin ignored, GIT_TERMINAL_PROMPT=0. */
export function createCommandRunner(): CommandRunner {
  return (cmd, args, opts = {}) =>
    new Promise<CommandResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      let timedOut = false;

      const child = spawn(cmd, [...args], {
        cwd: opts.cwd,
        env: { ...process.env, ...opts.env, GIT_TERMINAL_PROMPT: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const timer =
        opts.timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              timedOut = true;
              child.kill('SIGKILL');
            }, opts.timeoutMs);

      const finish = (result: CommandResult): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk: string) => {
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
