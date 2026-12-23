import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import { mkdirSync, readFileSync, rmSync } from 'fs';
import { dirname } from 'path';
import { trackChild, type ChildRegistry } from '../state/childRegistry.js';
import { ShiftInterruptedError, TirionInvocationError, TirionResultError } from './errors.js';
import { terminateChild, type ProcessKill, type TimerFn } from './processGroup.js';
import type { RequestAccountant } from './quotaReader.js';

export const EXIT_CONNECTION_LOST = 75;
export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [30_000, 60_000, 120_000];
export const DEFAULT_KILL_GRACE_MS = 30_000;
const OUTPUT_TAIL_CHARS = 4000;

export type TirionClassification =
  | 'success'
  | 'incomplete'
  | 'failure'
  | 'permission_fail'
  | 'structured_output_invalid'
  | 'budget_cap'
  | 'connection_lost'
  | 'cancelled';

const CLASSIFICATIONS: readonly string[] = [
  'success',
  'incomplete',
  'failure',
  'permission_fail',
  'structured_output_invalid',
  'budget_cap',
  'connection_lost',
  'cancelled',
];

export interface TirionOptions {
  targetRepoPath: string;
  prompt: string;
  /** Absolute or cwd-relative path of runs/tirion/<itemId>-<attempt>.json. */
  resultFile: string;
  timeoutSeconds: number;
  maxModelRequests: number;
  providerProfile?: string | undefined;
  baseModel?: string | undefined;
  /** Label for request accounting, normally the item id. */
  accountLabel?: string;
}

export interface TirionResult {
  sessionId: string;
  exitCode: number;
  classification: TirionClassification;
  outcomeStatus: string;
  outcomeReason?: string;
  finalText: string;
  /** Model requests used by THIS invocation (usage.turn), falling back to usage.session only if turn is absent. */
  requests: number;
  inputTokens: number;
  outputTokens: number;
  estimatedUsdMicros?: number;
  durationMs: number;
}

export type TirionRunOutcome =
  | { status: 'success'; result: TirionResult; attempts: number }
  | {
      status: 'failed';
      reason: string;
      exitCode: number | null;
      attempts: number;
      result?: TirionResult;
      resultError?: TirionResultError;
    }
  | { status: 'deferred'; reason: string; attempts: number };

export type TirionSpawner = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface CallPacer {
  run<T>(fn: () => Promise<T>): Promise<T>;
}

export interface TirionDeps {
  spawn?: TirionSpawner;
  /** Resolves after `ms`, or early when `signal` aborts (the default does; an injected one may ignore it). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  /**
   * Aborted by the first SIGINT or SIGTERM. A child that then ends unsuccessfully is an interruption (it throws
   * ShiftInterruptedError instead of returning a failed outcome), and no further call starts, backoff included.
   */
  signal?: AbortSignal;
  /** Delays before each retry after exit 75. Its length is the retry maximum. */
  retryDelaysMs?: readonly number[];
  /** The hard kill fires at timeoutSeconds + this grace. */
  killGraceMs?: number;
  pacer?: CallPacer;
  accountant?: RequestAccountant;
  log?: (message: string) => void;
  /** Live Tirion children are recorded here so a restart after `kill -9` can reap them. */
  registry?: ChildRegistry;
  /** Signals the process group on the hard kill (process.kill by default). */
  kill?: ProcessKill;
  /** SIGKILL follows the hard kill's SIGTERM after this long. */
  groupKillGraceMs?: number;
  setTimer?: TimerFn;
}

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
const defaultSpawn: TirionSpawner = (command, args, options) => spawn(command, [...args], options);

/** The exact argument array from AGENTS.md section 4.2. Never joined into a shell string. */
export function buildTirionArgs(opts: TirionOptions): string[] {
  const args = [
    '--cd',
    opts.targetRepoPath,
    '--mode',
    'build',
    '--prompt',
    opts.prompt,
    '--prompt-permission-mode',
    'fail-on-ask',
    '--format',
    'result-json',
    '--result-file',
    opts.resultFile,
    '--timeout',
    String(opts.timeoutSeconds),
    '--max-model-requests',
    String(opts.maxModelRequests),
  ];
  if (opts.providerProfile !== undefined && opts.providerProfile !== '') {
    args.push('--build-provider-profile', opts.providerProfile);
  }
  if (opts.baseModel !== undefined && opts.baseModel !== '') {
    args.push('--build-base-model', opts.baseModel);
  }
  return args;
}

/** Spaces successive calls by minIntervalMs, measured from the end of the previous call. 0 never waits. */
export function createCallPacer(options: {
  minIntervalMs: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): CallPacer {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  let lastEndedAt: number | undefined;
  return {
    async run(fn) {
      if (options.minIntervalMs > 0 && lastEndedAt !== undefined) {
        const waitMs = lastEndedAt + options.minIntervalMs - now();
        if (waitMs > 0) {
          await sleep(waitMs);
        }
      }
      try {
        return await fn();
      } finally {
        lastEndedAt = now();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Result file parsing
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(file: string, value: unknown, name: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new TirionResultError(file, `${name} must be an object`);
  }
  return value;
}

function requireString(file: string, source: Record<string, unknown>, field: string): string {
  const value = source[field];
  if (typeof value !== 'string' || value === '') {
    throw new TirionResultError(file, `${field} must be a non-empty string`);
  }
  return value;
}

function optionalString(file: string, source: Record<string, unknown>, field: string): string | undefined {
  const value = source[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new TirionResultError(file, `${field} must be a string when present`);
  }
  return value;
}

/** null or absent counts as "not reported"; anything else must be a non-negative number. */
function optionalCount(file: string, source: Record<string, unknown>, field: string): number | undefined {
  const value = source[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new TirionResultError(file, `${field} must be a non-negative number when present`);
  }
  return value;
}

function optionalRecord(file: string, source: Record<string, unknown>, field: string): Record<string, unknown> | undefined {
  const value = source[field];
  return value === undefined || value === null ? undefined : requireRecord(file, value, field);
}

interface UsageFigures {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  estimatedUsdMicros?: number;
}

function readUsage(file: string, root: Record<string, unknown>): UsageFigures {
  const usage = optionalRecord(file, root, 'usage');
  const turn = usage === undefined ? undefined : optionalRecord(file, usage, 'turn');
  const session = usage === undefined ? undefined : optionalRecord(file, usage, 'session');
  const source = turn ?? session;
  if (source === undefined) {
    return { requests: 0, inputTokens: 0, outputTokens: 0 };
  }
  const figures: UsageFigures = {
    requests: optionalCount(file, source, 'provider_request_attempts') ?? 0,
    inputTokens: optionalCount(file, source, 'input_tokens') ?? 0,
    outputTokens: optionalCount(file, source, 'output_tokens') ?? 0,
  };
  const usd = optionalCount(file, source, 'estimated_usd_micros');
  if (usd !== undefined) {
    figures.estimatedUsdMicros = usd;
  }
  return figures;
}

function readClassification(file: string, root: Record<string, unknown>): TirionClassification {
  const value = requireString(file, root, 'exit_classification');
  if (!CLASSIFICATIONS.includes(value)) {
    throw new TirionResultError(file, `unknown exit_classification "${value}"`);
  }
  return value as TirionClassification;
}

function readExitCode(file: string, root: Record<string, unknown>): number {
  const value = root.exit_code;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new TirionResultError(file, 'exit_code must be an integer');
  }
  return value;
}

export function parseTirionResult(file: string, raw: unknown, durationMs: number): TirionResult {
  const root = requireRecord(file, raw, 'result');
  const outcome = requireRecord(file, root.outcome, 'outcome');
  const usage = readUsage(file, root);
  const result: TirionResult = {
    sessionId: requireString(file, root, 'session_id'),
    exitCode: readExitCode(file, root),
    classification: readClassification(file, root),
    outcomeStatus: requireString(file, outcome, 'status'),
    finalText: optionalString(file, root, 'final_text') ?? '',
    requests: usage.requests,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    durationMs,
  };
  const reason = optionalString(file, outcome, 'reason');
  if (reason !== undefined) {
    result.outcomeReason = reason;
  }
  if (usage.estimatedUsdMicros !== undefined) {
    result.estimatedUsdMicros = usage.estimatedUsdMicros;
  }
  return result;
}

/** Reads and validates the --result-file. Missing or malformed files raise TirionResultError. */
export function readTirionResult(file: string, durationMs: number): TirionResult {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new TirionResultError(file, 'result file could not be read', { cause: error });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new TirionResultError(file, 'result file is not valid JSON', { cause: error });
  }
  return parseTirionResult(file, parsed, durationMs);
}

// ---------------------------------------------------------------------------
// One attempt
// ---------------------------------------------------------------------------

interface ChildExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  killedByWallClock: boolean;
  stderrTail: string;
  spawnError?: Error;
}

interface Attempt {
  exit: ChildExit;
  durationMs: number;
  result?: TirionResult;
  resultError?: TirionResultError;
}

interface ResolvedDeps {
  spawn: TirionSpawner;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  now: () => number;
  signal: AbortSignal | undefined;
  retryDelaysMs: readonly number[];
  killGraceMs: number;
  pacer: CallPacer;
  accountant: RequestAccountant | undefined;
  log: (message: string) => void;
  registry: ChildRegistry | undefined;
  kill: ProcessKill | undefined;
  groupKillGraceMs: number | undefined;
  setTimer: TimerFn | undefined;
}

function resolveDeps(deps: TirionDeps): ResolvedDeps {
  return {
    spawn: deps.spawn ?? defaultSpawn,
    sleep: deps.sleep ?? defaultSleep,
    now: deps.now ?? Date.now,
    signal: deps.signal,
    retryDelaysMs: deps.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS,
    killGraceMs: deps.killGraceMs ?? DEFAULT_KILL_GRACE_MS,
    pacer: deps.pacer ?? { run: (fn) => fn() },
    accountant: deps.accountant,
    log: deps.log ?? (() => undefined),
    registry: deps.registry,
    kill: deps.kill,
    groupKillGraceMs: deps.groupKillGraceMs,
    setTimer: deps.setTimer,
  };
}

/** Hard kill: the whole process group (SIGTERM, then SIGKILL after a grace), because Tirion runs tools of its own. */
function killGroup(child: ChildProcess, deps: ResolvedDeps): void {
  terminateChild(child, {
    ...(deps.kill === undefined ? {} : { kill: deps.kill }),
    ...(deps.groupKillGraceMs === undefined ? {} : { graceMs: deps.groupKillGraceMs }),
    ...(deps.setTimer === undefined ? {} : { setTimer: deps.setTimer }),
    onResult: (signal, result) => deps.log(`tirion hard kill: ${signal} to the process group: ${result}`),
  });
}

function tail(text: string): string {
  return text.length > OUTPUT_TAIL_CHARS ? text.slice(text.length - OUTPUT_TAIL_CHARS) : text;
}

function runChild(opts: TirionOptions, args: readonly string[], deps: ResolvedDeps, wallClockMs: number): Promise<ChildExit> {
  return new Promise<ChildExit>((resolve) => {
    let stderr = '';
    let killedByWallClock = false;
    let settled = false;
    // detached: Tirion leads its own process group, so a hard kill reaches its tools and a restart can reap it.
    const child = deps.spawn('tirion', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      detached: true,
    });
    const untrack = trackChild(deps.registry, child, {
      command: 'tirion',
      startedAt: new Date(deps.now()).toISOString(),
      itemId: opts.accountLabel === undefined || opts.accountLabel === '' ? undefined : opts.accountLabel,
    });
    const finish = (exit: Omit<ChildExit, 'killedByWallClock' | 'stderrTail'>): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      untrack();
      resolve({ ...exit, killedByWallClock, stderrTail: tail(stderr) });
    };
    const timer = setTimeout(() => {
      killedByWallClock = true;
      killGroup(child, deps);
    }, wallClockMs);
    child.stdout?.resume();
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr = tail(stderr + chunk);
    });
    child.on('error', (error) => finish({ code: null, signal: null, spawnError: error }));
    child.on('close', (code, signal) => finish({ code, signal }));
  });
}

function readAttemptResult(file: string, durationMs: number): Pick<Attempt, 'result' | 'resultError'> {
  try {
    return { result: readTirionResult(file, durationMs) };
  } catch (error) {
    if (error instanceof TirionResultError) {
      return { resultError: error };
    }
    throw error;
  }
}

/** No Tirion call starts once a stop was requested (first call, pacer wait or provider backoff alike). */
function refuseToStartAfterStop(deps: ResolvedDeps): void {
  if (deps.signal?.aborted === true) {
    throw new ShiftInterruptedError('a stop was requested, so no further tirion call is started');
  }
}

function finishedSuccessfully(attempt: Attempt): boolean {
  return attempt.exit.code === 0 && !attempt.exit.killedByWallClock && attempt.result?.classification === 'success';
}

/** A child that ended unsuccessfully after a stop was requested was interrupted; what it left behind is no result. */
function interruptIfStopped(deps: ResolvedDeps, attempt: Attempt): void {
  if (deps.signal?.aborted !== true || attempt.exit.spawnError !== undefined || finishedSuccessfully(attempt)) {
    return;
  }
  const how = attempt.exit.code === null ? `signal ${attempt.exit.signal ?? 'unknown'}` : `code ${attempt.exit.code}`;
  throw new ShiftInterruptedError(`tirion ended with ${how}`);
}

async function runAttempt(opts: TirionOptions, args: readonly string[], deps: ResolvedDeps): Promise<Attempt> {
  refuseToStartAfterStop(deps);
  mkdirSync(dirname(opts.resultFile), { recursive: true });
  // A stale file from an earlier attempt must never be mistaken for this attempt's result.
  rmSync(opts.resultFile, { force: true });
  const startedAt = deps.now();
  const exit = await runChild(opts, args, deps, opts.timeoutSeconds * 1000 + deps.killGraceMs);
  const durationMs = deps.now() - startedAt;
  if (exit.spawnError !== undefined) {
    return { exit, durationMs };
  }
  const read = readAttemptResult(opts.resultFile, durationMs);
  if (read.result !== undefined) {
    deps.accountant?.record(read.result, opts.accountLabel ?? '');
  }
  return { exit, durationMs, ...read };
}

// ---------------------------------------------------------------------------
// Exit policy
// ---------------------------------------------------------------------------

function failed(attempt: Attempt, reason: string, attempts: number): TirionRunOutcome {
  const outcome: TirionRunOutcome = { status: 'failed', reason, exitCode: attempt.exit.code, attempts };
  if (attempt.result !== undefined) {
    outcome.result = attempt.result;
  }
  if (attempt.resultError !== undefined) {
    outcome.resultError = attempt.resultError;
  }
  return outcome;
}

function failureReason(attempt: Attempt): string {
  const base = attempt.exit.code === null ? `signal_${attempt.exit.signal ?? 'unknown'}` : `exit_${attempt.exit.code}`;
  return attempt.result === undefined ? base : `${base}:${attempt.result.classification}`;
}

function decideSuccess(attempt: Attempt, attempts: number): TirionRunOutcome {
  if (attempt.result === undefined) {
    return failed(attempt, 'invalid_result', attempts);
  }
  if (attempt.result.classification !== 'success') {
    return failed(attempt, `exit_0:${attempt.result.classification}`, attempts);
  }
  return { status: 'success', result: attempt.result, attempts };
}

function decide(attempt: Attempt, attempts: number): TirionRunOutcome {
  const { exit } = attempt;
  if (exit.spawnError !== undefined) {
    throw new TirionInvocationError(`could not start tirion: ${exit.spawnError.message}`, undefined, exit.stderrTail, {
      cause: exit.spawnError,
    });
  }
  if (exit.killedByWallClock) {
    return failed(attempt, 'killed_wallclock', attempts);
  }
  if (exit.code === 0) {
    return decideSuccess(attempt, attempts);
  }
  if (exit.code === 2 || exit.code === 3) {
    throw new TirionInvocationError(`tirion rejected the invocation (exit ${exit.code})`, exit.code, exit.stderrTail);
  }
  return failed(attempt, failureReason(attempt), attempts);
}

/**
 * Runs headless Tirion once per AGENTS.md section 4.2: exit 75 is retried after the configured delays then deferred,
 * 1/143/other exits are failed attempts, 2/3 throw, and a hung child's process group is killed at timeout + grace.
 */
export async function runTirion(opts: TirionOptions, deps: TirionDeps = {}): Promise<TirionRunOutcome> {
  const resolved = resolveDeps(deps);
  const args = buildTirionArgs(opts);
  let attempts = 0;
  for (;;) {
    attempts += 1;
    const attempt = await resolved.pacer.run(() => runAttempt(opts, args, resolved));
    interruptIfStopped(resolved, attempt);
    if (attempt.exit.code !== EXIT_CONNECTION_LOST || attempt.exit.killedByWallClock) {
      return decide(attempt, attempts);
    }
    const delay = resolved.retryDelaysMs[attempts - 1];
    if (delay === undefined) {
      resolved.log(`tirion connection lost (exit 75) after ${attempts} attempts; deferring`);
      return { status: 'deferred', reason: 'connection_lost', attempts };
    }
    resolved.log(`tirion connection lost (exit 75); retrying in ${delay} ms (retry ${attempts})`);
    await (resolved.signal === undefined ? resolved.sleep(delay) : resolved.sleep(delay, resolved.signal));
  }
}
