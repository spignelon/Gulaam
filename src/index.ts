import { existsSync, realpathSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { ConfigError } from './config.js';
import { createCommandRunner, type CommandRunner } from './integrations/commandRunner.js';
import type { QuotaFetchFn } from './integrations/quotaReader.js';
import { parseArgs, UsageError, USAGE, type Command } from './cli/args.js';
import { defaultCommands, type CommandContext, type CommandHandler, type Env } from './cli/commands.js';
import { writeErr, writeOut } from './cli/output.js';
import { createFatalSink, installProcessHandlers, type FatalSink } from './cli/process.js';
import { findGulaamRoot } from './cli/runtime.js';
import { systemClock, type ShiftClock } from './workflow/loop.js';

export interface CliDeps {
  env: Env;
  gulaamRoot: string;
  run: CommandRunner;
  fetchFn?: QuotaFetchFn;
  clock: ShiftClock;
  signal: AbortSignal;
  sink: FatalSink;
  pid: number;
  nodeVersion: string;
  out: (text: string) => void;
  err: (text: string) => void;
  /** Loads .env into `env` without overriding variables that are already set. */
  loadEnvFile: () => void;
  commands?: Partial<Record<Command, CommandHandler>>;
  reportFactory?: CommandContext['reportFactory'];
}

function describeConfigError(error: ConfigError): string {
  return `Configuration problems:\n${error.problems.map((problem) => `  - ${problem}`).join('\n')}`;
}

function contextFrom(deps: CliDeps, args: CommandContext['args']): CommandContext {
  return {
    args,
    env: deps.env,
    gulaamRoot: deps.gulaamRoot,
    run: deps.run,
    fetchFn: deps.fetchFn,
    clock: deps.clock,
    signal: deps.signal,
    sink: deps.sink,
    pid: deps.pid,
    nodeVersion: deps.nodeVersion,
    ...(deps.reportFactory === undefined ? {} : { reportFactory: deps.reportFactory }),
  };
}

/**
 * Runs one command and returns the process exit code: 0 done, 1 failed (preflight, configuration, an item), 2 bad
 * usage. Unexpected errors propagate so the entry point can log them and exit non-zero. Never reads stdin.
 */
export async function runCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  let args: CommandContext['args'];
  try {
    args = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      deps.err(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    throw error;
  }
  if (args.command === 'help') {
    deps.out(USAGE);
    return 0;
  }
  deps.loadEnvFile();
  const handler = deps.commands?.[args.command] ?? defaultCommands[args.command];
  try {
    return await handler(contextFrom(deps, args));
  } catch (error) {
    if (error instanceof ConfigError) {
      deps.err(describeConfigError(error));
      return 1;
    }
    throw error;
  }
}

function defaultDeps(signal: AbortSignal, sink: FatalSink): CliDeps {
  const gulaamRoot = findGulaamRoot();
  return {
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

async function main(): Promise<void> {
  const controller = new AbortController();
  const sink = createFatalSink(writeErr);
  installProcessHandlers(process, sink, () => controller.abort());
  try {
    process.exitCode = await runCli(process.argv.slice(2), defaultDeps(controller.signal, sink));
  } catch (error) {
    sink.fatal(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exitCode = 1;
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && import.meta.url === pathToFileURL(realpathSync(entry)).href;
}

if (isEntryPoint()) {
  void main();
}
