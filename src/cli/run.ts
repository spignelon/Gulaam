import { ConfigError } from '../config.js';
import type { CommandRunner } from '../integrations/commandRunner.js';
import type { QuotaFetchFn } from '../integrations/quotaReader.js';
import type { ShiftClock } from '../workflow/loop.js';
import { parseArgs, UsageError, USAGE, type Command } from './args.js';
import { defaultCommands, type CommandContext, type CommandHandler, type Env } from './commands.js';
import type { ChildShutdown } from './childShutdown.js';
import type { FatalSink } from './process.js';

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
  /** Terminates the recorded children on SIGINT and SIGTERM (bound to a registry by the shift commands). */
  children?: ChildShutdown;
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
    ...(deps.children === undefined ? {} : { children: deps.children }),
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
