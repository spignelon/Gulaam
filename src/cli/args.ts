export const COMMANDS = ['start', 'once', 'report', 'preflight', 'demo'] as const;
export type Command = (typeof COMMANDS)[number];

export interface CliArgs {
  command: Command | 'help';
  /** --hours: overrides SHIFT_DURATION_HOURS. */
  hours: number | undefined;
  /** --cycle-minutes: overrides CYCLE_INTERVAL_MINUTES. */
  cycleMinutes: number | undefined;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export const USAGE = [
  'Usage: gulaam <command> [--hours <n>] [--cycle-minutes <n>]',
  '',
  'Commands:',
  '  start      run the overnight shift (cycles, heartbeats, report, manifest)',
  '  once       process one item end to end, then stop',
  '  report     regenerate runs/morning-report.{md,html} from saved state',
  '  preflight  check tools, auth, budget and target; exit non-zero when a shift cannot start',
  '  demo       run the real pipeline on fixtures/demo-target in RUN_MODE=local (a reproducibility aid, not the 6-hour run)',
  '',
  'Flags:',
  '  --hours <n>          shift length in hours (overrides SHIFT_DURATION_HOURS)',
  '  --cycle-minutes <n>  minutes between cycles (overrides CYCLE_INTERVAL_MINUTES)',
  '  -h, --help           show this help',
  '',
  'Settings come from the environment and .env (see .env.example). Nothing is ever read from stdin.',
].join('\n');

interface Flag {
  name: string;
  inlineValue: string | undefined;
}

function splitFlag(token: string): Flag {
  const equals = token.indexOf('=');
  return equals === -1
    ? { name: token, inlineValue: undefined }
    : { name: token.slice(0, equals), inlineValue: token.slice(equals + 1) };
}

function positiveNumber(flag: string, raw: string | undefined, integer: boolean): number {
  if (raw === undefined || raw === '') {
    throw new UsageError(`${flag} needs a value`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || (integer && !Number.isInteger(value))) {
    throw new UsageError(`${flag} must be a positive ${integer ? 'integer' : 'number'}, got "${raw}"`);
  }
  return value;
}

function isCommand(value: string): value is Command {
  return (COMMANDS as readonly string[]).includes(value);
}

function chooseCommand(positionals: readonly string[], help: boolean): Command | 'help' {
  if (help) {
    return 'help';
  }
  const [command, ...extra] = positionals;
  if (command === undefined) {
    throw new UsageError('missing command');
  }
  if (extra.length > 0) {
    throw new UsageError(`unexpected argument "${extra[0]}"`);
  }
  if (!isCommand(command)) {
    throw new UsageError(`unknown command "${command}"`);
  }
  return command;
}

interface ParseState {
  positionals: string[];
  hours: number | undefined;
  cycleMinutes: number | undefined;
  help: boolean;
}

/** Applies one flag token. Returns how many of the following tokens it consumed as its value. */
function applyFlag(state: ParseState, token: string, next: string | undefined): number {
  if (token === '--help' || token === '-h') {
    state.help = true;
    return 0;
  }
  const { name, inlineValue } = splitFlag(token);
  const raw = inlineValue ?? next;
  const consumed = inlineValue === undefined ? 1 : 0;
  if (name === '--hours') {
    state.hours = positiveNumber(name, raw, false);
    return consumed;
  }
  if (name === '--cycle-minutes') {
    state.cycleMinutes = positiveNumber(name, raw, true);
    return consumed;
  }
  throw new UsageError(`unknown flag "${name}"`);
}

/** Parses `gulaam <command> [--hours n] [--cycle-minutes n]`. Throws UsageError on anything else. */
export function parseArgs(argv: readonly string[]): CliArgs {
  const state: ParseState = { positionals: [], hours: undefined, cycleMinutes: undefined, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? '';
    if (token.startsWith('-')) {
      index += applyFlag(state, token, argv[index + 1]);
    } else {
      state.positionals.push(token);
    }
  }
  return { command: chooseCommand(state.positionals, state.help), hours: state.hours, cycleMinutes: state.cycleMinutes };
}
