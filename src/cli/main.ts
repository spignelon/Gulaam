import { existsSync, realpathSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { createCommandRunner } from '../integrations/commandRunner.js';
import { systemClock } from '../workflow/loop.js';
import { createChildShutdown, type ChildShutdown } from './childShutdown.js';
import { writeErr, writeOut } from './output.js';
import { createFatalSink, installProcessHandlers, type FatalSink, type ProcessLike } from './process.js';
import { findGulaamRoot } from './runtime.js';
import { runCli, type CliDeps } from './run.js';

/** The real dependencies of a CLI run: the process environment, real commands, the system clock and the .env file. */
export function defaultDeps(
  signal: AbortSignal,
  sink: FatalSink,
  gulaamRoot: string = findGulaamRoot(),
  children?: ChildShutdown,
): CliDeps {
  return {
    ...(children === undefined ? {} : { children }),
    env: process.env,
    gulaamRoot,
    run: createCommandRunner(),
    clock: systemClock,
    signal,
    sink,
    pid: process.pid,
    nodeVersion: process.version,
    out: writeOut,
    err: writeErr,
    loadEnvFile: () => {
      const envFile = join(gulaamRoot, '.env');
      if (existsSync(envFile)) {
        process.loadEnvFile(envFile);
      }
    },
  };
}

export interface MainEnv {
  argv: readonly string[];
  proc: ProcessLike;
  setExitCode: (code: number) => void;
  err: (text: string) => void;
  buildDeps: (signal: AbortSignal, sink: FatalSink, children: ChildShutdown) => CliDeps;
}

export function realMainEnv(): MainEnv {
  return {
    argv: process.argv.slice(2),
    proc: process,
    setExitCode: (code) => {
      process.exitCode = code;
    },
    err: writeErr,
    buildDeps: (signal, sink, children) => defaultDeps(signal, sink, undefined, children),
  };
}

/**
 * Installs the process handlers once (unhandled rejections and uncaught exceptions are logged and exit non-zero; the
 * first SIGTERM or SIGINT terminates the recorded children and stops the shift gracefully), runs the command and sets
 * the exit code. The signal listeners come off again when the command ends. An unexpected error is logged as FATAL
 * and exits 1.
 */
export async function runMain(env: MainEnv = realMainEnv()): Promise<void> {
  const controller = new AbortController();
  const sink = createFatalSink(env.err);
  const children = createChildShutdown({ note: (message) => sink.note(message), since: new Date() });
  const removeSignalHandlers = installProcessHandlers(env.proc, sink, () => controller.abort(), () => children.terminate());
  try {
    env.setExitCode(await runCli(env.argv, env.buildDeps(controller.signal, sink, children)));
  } catch (error) {
    sink.fatal(error instanceof Error ? (error.stack ?? error.message) : String(error));
    env.setExitCode(1);
  } finally {
    removeSignalHandlers();
  }
}

/** True when `entry` (process.argv[1], possibly a symlink such as node_modules/.bin/gulaam) is the module at `moduleUrl`. */
export function isEntryPoint(entry: string | undefined, moduleUrl: string, resolveReal: (path: string) => string = realpathSync): boolean {
  return entry !== undefined && moduleUrl === pathToFileURL(resolveReal(entry)).href;
}
