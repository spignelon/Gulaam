import { spawn } from 'child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ShiftInterruptedError, TirionInvocationError, TirionResultError } from '../src/integrations/errors.js';
import { createRequestAccountant } from '../src/integrations/quotaReader.js';
import {
  buildTirionArgs,
  createCallPacer,
  parseTirionResult,
  readTirionResult,
  runTirion,
  type TirionDeps,
  type TirionOptions,
  type TirionSpawner,
} from '../src/integrations/tirionWorker.js';

const FAKE_SCRIPT = `#!${process.execPath}
const fs = require('fs');
const argv = process.argv.slice(2);
const flag = (name) => argv[argv.indexOf(name) + 1];
const resultFile = flag('--result-file');
const mode = process.env.FAKE_MODE;
if (process.env.FAKE_ARGS_FILE) {
  fs.writeFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify({ argv, git: process.env.GIT_TERMINAL_PROMPT }));
}
let count = 1;
if (process.env.FAKE_COUNTER) {
  count = (fs.existsSync(process.env.FAKE_COUNTER) ? Number(fs.readFileSync(process.env.FAKE_COUNTER, 'utf8')) : 0) + 1;
  fs.writeFileSync(process.env.FAKE_COUNTER, String(count));
}
const result = (classification, exitCode, extra) => JSON.stringify({
  schema_version: 1, session_id: 'sess_fake', outcome: { status: 'completed' }, exit_code: exitCode,
  exit_classification: classification, final_text: 'done',
  usage: { turn: { input_tokens: 10, output_tokens: 5, provider_request_attempts: 9 },
           session: { input_tokens: 100, output_tokens: 50, provider_request_attempts: 35 } },
  ...extra,
});
const finish = (classification, exitCode, extra) => {
  fs.writeFileSync(resultFile, result(classification, exitCode, extra));
  process.exit(exitCode);
};
if (mode === 'success') finish('success', 0);
else if (mode === 'permission_fail') finish('permission_fail', 1, { outcome: { status: 'failed' } });
else if (mode === 'lost_then_success') { if (count === 1) process.exit(75); finish('success', 0); }
else if (mode === 'lost') process.exit(75);
else if (mode === 'malformed') { fs.writeFileSync(resultFile, '{not json'); process.exit(0); }
else if (mode === 'no_result') process.exit(0);
else if (mode === 'exit2') { process.stderr.write('bad flag'); process.exit(2); }
else if (mode === 'timeout') finish('cancelled', 143, { outcome: { status: 'cancelled' } });
else if (mode === 'hang') setInterval(() => {}, 1000);
else process.exit(9);
`;

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'gulaam-tirion-'));
  const bin = join(dir, 'tirion');
  writeFileSync(bin, FAKE_SCRIPT);
  chmodSync(bin, 0o755);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function fakeSpawner(extraEnv: Record<string, string>): TirionSpawner {
  return (command, args, options) =>
    spawn(command, [...args], {
      ...options,
      env: { ...options.env, ...extraEnv, PATH: `${dir}:${process.env.PATH ?? ''}` },
    });
}

let seq = 0;

function options(overrides: Partial<TirionOptions> = {}): TirionOptions {
  seq += 1;
  return {
    targetRepoPath: '/tmp/target',
    prompt: 'write tests',
    resultFile: join(dir, 'runs', `item-${seq}.json`),
    timeoutSeconds: 30,
    maxModelRequests: 12,
    ...overrides,
  };
}

function deps(mode: string, extra: TirionDeps = {}, env: Record<string, string> = {}): TirionDeps {
  return {
    spawn: fakeSpawner({ FAKE_MODE: mode, ...env }),
    sleep: async () => undefined,
    ...extra,
  };
}

describe('buildTirionArgs', () => {
  it('builds the exact argument array', () => {
    expect(buildTirionArgs(options({ resultFile: 'r.json', providerProfile: 'p', baseModel: 'm:free' }))).toEqual([
      '--cd',
      '/tmp/target',
      '--mode',
      'build',
      '--prompt',
      'write tests',
      '--prompt-permission-mode',
      'fail-on-ask',
      '--format',
      'result-json',
      '--result-file',
      'r.json',
      '--timeout',
      '30',
      '--max-model-requests',
      '12',
      '--build-provider-profile',
      'p',
      '--build-base-model',
      'm:free',
    ]);
  });

  it('omits the profile and model flags when unset or empty', () => {
    const args = buildTirionArgs(options({ providerProfile: '', baseModel: undefined }));
    expect(args).not.toContain('--build-provider-profile');
    expect(args).not.toContain('--build-base-model');
    expect(args.at(-1)).toBe('12');
  });
});

describe('runTirion', () => {
  it('returns success, passes the exact args and disables git prompts', async () => {
    const argsFile = join(dir, 'args-success.json');
    const accountant = createRequestAccountant();
    const opts = options({ accountLabel: 'item-1' });
    const outcome = await runTirion(opts, deps('success', { accountant }, { FAKE_ARGS_FILE: argsFile }));
    expect(outcome.status).toBe('success');
    if (outcome.status !== 'success') {
      return;
    }
    expect(outcome.attempts).toBe(1);
    expect(outcome.result).toMatchObject({
      sessionId: 'sess_fake',
      exitCode: 0,
      classification: 'success',
      outcomeStatus: 'completed',
      finalText: 'done',
      requests: 9,
      inputTokens: 10,
      outputTokens: 5,
    });
    const seen = JSON.parse(readFileSync(argsFile, 'utf8')) as { argv: string[]; git: string };
    expect(seen.argv).toEqual(buildTirionArgs(opts));
    expect(seen.git).toBe('0');
    expect(accountant.totalsFor('item-1')).toMatchObject({ calls: 1, requests: 9, inputTokens: 10, outputTokens: 5 });
  });

  it('retries exit 75 with the injected delays and then succeeds', async () => {
    const sleep = vi.fn(async () => undefined);
    const log = vi.fn();
    const counter = join(dir, 'counter-lost-success');
    const outcome = await runTirion(
      options(),
      deps('lost_then_success', { sleep, log, retryDelaysMs: [30_000, 60_000, 120_000] }, { FAKE_COUNTER: counter }),
    );
    expect(outcome).toMatchObject({ status: 'success', attempts: 2 });
    expect(sleep.mock.calls).toEqual([[30_000]]);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('defers after the third retry of exit 75 using 30/60/120 s backoff', async () => {
    const sleep = vi.fn(async () => undefined);
    const counter = join(dir, 'counter-lost');
    const outcome = await runTirion(options(), deps('lost', { sleep }, { FAKE_COUNTER: counter }));
    expect(outcome).toEqual({ status: 'deferred', reason: 'connection_lost', attempts: 4 });
    expect(sleep.mock.calls).toEqual([[30_000], [60_000], [120_000]]);
    expect(readFileSync(counter, 'utf8')).toBe('4');
  });

  it('reports permission_fail as a failed attempt with its result', async () => {
    const outcome = await runTirion(options(), deps('permission_fail'));
    expect(outcome).toMatchObject({ status: 'failed', reason: 'exit_1:permission_fail', exitCode: 1 });
    if (outcome.status === 'failed') {
      expect(outcome.result?.classification).toBe('permission_fail');
      expect(outcome.result?.sessionId).toBe('sess_fake');
    }
  });

  it('reports exit 143 as a failed attempt', async () => {
    const outcome = await runTirion(options(), deps('timeout'));
    expect(outcome).toMatchObject({ status: 'failed', reason: 'exit_143:cancelled', exitCode: 143 });
  });

  describe('a stop request', () => {
    function abortingSpawner(controller: AbortController, mode: string, counter?: string): { spawn: TirionSpawner; spawns: () => number } {
      const inner = fakeSpawner({ FAKE_MODE: mode, ...(counter === undefined ? {} : { FAKE_COUNTER: counter }) });
      let spawns = 0;
      return {
        spawn: (command, args, spawnOptions) => {
          spawns += 1;
          const child = inner(command, args, spawnOptions);
          // The shutdown signals the child right after the stop is requested.
          controller.abort();
          return child;
        },
        spawns: () => spawns,
      };
    }

    it('makes a child that ends unsuccessfully an interruption, not a failed outcome', async () => {
      const controller = new AbortController();
      const { spawn: spawner } = abortingSpawner(controller, 'timeout');
      const run = runTirion(options(), { spawn: spawner, sleep: async () => undefined, signal: controller.signal });
      await expect(run).rejects.toBeInstanceOf(ShiftInterruptedError);
    });

    it('also treats a signal-killed child as an interruption', async () => {
      const controller = new AbortController();
      const inner = fakeSpawner({ FAKE_MODE: 'hang' });
      const spawner: TirionSpawner = (command, args, spawnOptions) => {
        const child = inner(command, args, spawnOptions);
        controller.abort();
        child.kill('SIGTERM');
        return child;
      };
      await expect(runTirion(options(), { spawn: spawner, signal: controller.signal })).rejects.toThrow('signal SIGTERM');
    });

    it('keeps the result of a child that finished successfully', async () => {
      const controller = new AbortController();
      const { spawn: spawner } = abortingSpawner(controller, 'success');
      const outcome = await runTirion(options(), { spawn: spawner, signal: controller.signal });
      expect(outcome).toMatchObject({ status: 'success', attempts: 1 });
    });

    it('starts no further call: no retry after exit 75, and the backoff sleep receives the signal', async () => {
      const controller = new AbortController();
      const counter = join(dir, 'counter-stop-backoff');
      const sleeps: Array<AbortSignal | undefined> = [];
      const spawner = fakeSpawner({ FAKE_MODE: 'lost', FAKE_COUNTER: counter });
      const outcome = runTirion(options(), {
        spawn: spawner,
        signal: controller.signal,
        sleep: async (_ms, signal) => {
          sleeps.push(signal);
          controller.abort();
        },
      });
      await expect(outcome).rejects.toBeInstanceOf(ShiftInterruptedError);
      expect(sleeps).toEqual([controller.signal]);
      // Only the first call ever ran: the stop during the backoff prevented the second.
      expect(readFileSync(counter, 'utf8')).toBe('1');
    });

    it('starts no call at all when the stop was requested before it', async () => {
      const controller = new AbortController();
      controller.abort();
      const { spawn: spawner, spawns } = abortingSpawner(controller, 'success');
      await expect(runTirion(options(), { spawn: spawner, signal: controller.signal })).rejects.toBeInstanceOf(ShiftInterruptedError);
      expect(spawns()).toBe(0);
    });

    it('wakes the default backoff sleep as soon as the stop is requested', async () => {
      const controller = new AbortController();
      const spawner = fakeSpawner({ FAKE_MODE: 'lost' });
      const started = Date.now();
      setTimeout(() => controller.abort(), 150);
      const outcome = runTirion(options(), { spawn: spawner, signal: controller.signal, retryDelaysMs: [60_000] });
      await expect(outcome).rejects.toBeInstanceOf(ShiftInterruptedError);
      expect(Date.now() - started).toBeLessThan(10_000);
    });
  });

  it('kills a hung child at timeout plus grace and reports killed_wallclock', async () => {
    const started = Date.now();
    const outcome = await runTirion(options({ timeoutSeconds: 0.2 }), deps('hang', { killGraceMs: 100 }));
    expect(outcome).toMatchObject({ status: 'failed', reason: 'killed_wallclock', attempts: 1 });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('starts Tirion detached, records it while it runs, and removes it when it exits', async () => {
    const entries: Array<{ pid: number; command: string; itemId?: string | undefined }> = [];
    const removed: number[] = [];
    const registry = {
      add: (entry: { pid: number; command: string; itemId?: string | undefined }) => void entries.push(entry),
      remove: (pid: number) => void removed.push(pid),
      list: () => [],
    };
    let detached: boolean | undefined;
    const inner = fakeSpawner({ FAKE_MODE: 'success' });
    const spawner: TirionSpawner = (command, args, spawnOptions) => {
      detached = spawnOptions.detached;
      return inner(command, args, spawnOptions);
    };
    const outcome = await runTirion(options({ accountLabel: 'item-9' }), { spawn: spawner, registry });
    expect(outcome.status).toBe('success');
    expect(detached).toBe(true);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ command: 'tirion', itemId: 'item-9' });
    expect(removed).toEqual([entries[0]?.pid]);
  });

  it('on the hard kill signals the whole process group: SIGTERM, then SIGKILL after the grace', async () => {
    const signals: Array<[number, string]> = [];
    const logs: string[] = [];
    let escalate: () => void = () => undefined;
    const outcome = await runTirion(options({ timeoutSeconds: 0.05 }), {
      ...deps('hang', { killGraceMs: 20 }),
      kill: (pid, signal) => {
        signals.push([pid, signal]);
        process.kill(pid, signal);
      },
      setTimer: (callback) => {
        escalate = callback;
        return {};
      },
      log: (message) => void logs.push(message),
    });
    expect(outcome).toMatchObject({ status: 'failed', reason: 'killed_wallclock' });
    expect(signals).toHaveLength(1);
    expect(signals[0]?.[0]).toBeLessThan(0);
    expect(signals[0]?.[1]).toBe('SIGTERM');
    expect(logs.some((line) => line.includes('SIGTERM to the process group: sent'))).toBe(true);
    escalate();
    expect(signals.at(-1)?.[1]).toBe('SIGKILL');
    expect(logs.some((line) => line.includes('SIGKILL'))).toBe(true);
  });

  it('returns a typed TirionResultError for malformed result JSON', async () => {
    const outcome = await runTirion(options(), deps('malformed'));
    expect(outcome).toMatchObject({ status: 'failed', reason: 'invalid_result' });
    if (outcome.status === 'failed') {
      expect(outcome.resultError).toBeInstanceOf(TirionResultError);
    }
  });

  it('treats a missing result file after exit 0 as a failed attempt', async () => {
    const outcome = await runTirion(options(), deps('no_result'));
    expect(outcome).toMatchObject({ status: 'failed', reason: 'invalid_result' });
  });

  it('does not trust a stale result file from an earlier attempt', async () => {
    const opts = options();
    await runTirion(opts, deps('success'));
    expect(existsSync(opts.resultFile)).toBe(true);
    const outcome = await runTirion(opts, deps('no_result'));
    expect(outcome).toMatchObject({ status: 'failed', reason: 'invalid_result' });
  });

  it('throws TirionInvocationError for exit 2 and 3', async () => {
    await expect(runTirion(options(), deps('exit2'))).rejects.toBeInstanceOf(TirionInvocationError);
    await expect(runTirion(options(), deps('exit2'))).rejects.toMatchObject({ exitCode: 2, stderr: 'bad flag' });
  });

  it('reports other exit codes as failed attempts', async () => {
    const outcome = await runTirion(options(), deps('other'));
    expect(outcome).toMatchObject({ status: 'failed', reason: 'exit_9', exitCode: 9 });
  });

  it('throws TirionInvocationError when tirion cannot be started', async () => {
    const missing: TirionSpawner = (_command, args, spawnOptions) =>
      spawn('gulaam-no-such-tirion', [...args], spawnOptions);
    await expect(runTirion(options(), { spawn: missing })).rejects.toBeInstanceOf(TirionInvocationError);
  });

  it('fails an exit 0 whose result says it was not a success', async () => {
    const opts = options();
    const spawner: TirionSpawner = (_command, _args, spawnOptions) =>
      spawn(
        process.execPath,
        [
          '-e',
          `require('fs').writeFileSync(${JSON.stringify(opts.resultFile)}, JSON.stringify({session_id:'s',exit_code:0,exit_classification:'incomplete',outcome:{status:'incomplete',reason:'step_limit'}}))`,
        ],
        spawnOptions,
      );
    const outcome = await runTirion(opts, { spawn: spawner });
    expect(outcome).toMatchObject({ status: 'failed', reason: 'exit_0:incomplete' });
    if (outcome.status === 'failed') {
      expect(outcome.result).toMatchObject({ outcomeReason: 'step_limit', requests: 0 });
    }
  });
});

describe('call pacing', () => {
  it('never waits when the interval is 0', async () => {
    const sleep = vi.fn(async () => undefined);
    const pacer = createCallPacer({ minIntervalMs: 0, sleep });
    await pacer.run(async () => 1);
    await pacer.run(async () => 2);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('waits only the remaining part of the interval between calls', async () => {
    let clock = 1000;
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });
    const pacer = createCallPacer({ minIntervalMs: 500, now: () => clock, sleep });
    await pacer.run(async () => 'first');
    expect(sleep).not.toHaveBeenCalled();
    clock += 200;
    await pacer.run(async () => 'second');
    expect(sleep.mock.calls).toEqual([[300]]);
    clock += 900;
    await pacer.run(async () => 'third');
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('is applied between Tirion attempts through the pacer dependency', async () => {
    const sleep = vi.fn(async () => undefined);
    const pacer = createCallPacer({ minIntervalMs: 1_000_000, sleep });
    const counter = join(dir, 'counter-paced');
    await runTirion(options(), deps('lost_then_success', { pacer, retryDelaysMs: [0] }, { FAKE_COUNTER: counter }));
    expect(sleep).toHaveBeenCalled();
  });
});

describe('result parsing', () => {
  const base = {
    session_id: 'sess_x',
    exit_code: 0,
    exit_classification: 'success',
    outcome: { status: 'completed' },
  };

  it('accounts with usage.turn and falls back to usage.session only when turn is absent', () => {
    const withTurn = parseTirionResult('f', { ...base, usage: { turn: { provider_request_attempts: 9 }, session: { provider_request_attempts: 35 } } }, 5);
    expect(withTurn.requests).toBe(9);
    const sessionOnly = parseTirionResult(
      'f',
      { ...base, usage: { session: { input_tokens: 7, output_tokens: 3, estimated_usd_micros: 12, provider_request_attempts: 35 } } },
      5,
    );
    expect(sessionOnly).toMatchObject({ requests: 35, inputTokens: 7, outputTokens: 3, estimatedUsdMicros: 12, durationMs: 5 });
  });

  it('treats null or absent usage as zero requests', () => {
    expect(parseTirionResult('f', { ...base, usage: { turn: { provider_request_attempts: null } } }, 1).requests).toBe(0);
    expect(parseTirionResult('f', { ...base, usage: null }, 1)).toMatchObject({ requests: 0, finalText: '' });
    expect(parseTirionResult('f', base, 1).estimatedUsdMicros).toBeUndefined();
  });

  it.each([
    ['a non-object', 'text'],
    ['an array', []],
    ['a missing session_id', { ...base, session_id: undefined }],
    ['an unknown classification', { ...base, exit_classification: 'weird' }],
    ['a missing outcome', { ...base, outcome: undefined }],
    ['a missing outcome status', { ...base, outcome: {} }],
    ['a non-integer exit_code', { ...base, exit_code: '0' }],
    ['a numeric final_text', { ...base, final_text: 5 }],
    ['a numeric outcome reason', { ...base, outcome: { status: 'x', reason: 5 } }],
    ['negative request attempts', { ...base, usage: { turn: { provider_request_attempts: -1 } } }],
    ['a string token count', { ...base, usage: { session: { input_tokens: '5' } } }],
    ['a non-object usage', { ...base, usage: 5 }],
  ])('rejects %s', (_name, payload) => {
    expect(() => parseTirionResult('f', payload, 1)).toThrow(TirionResultError);
  });

  it('readTirionResult reports a missing file and invalid JSON as TirionResultError', () => {
    expect(() => readTirionResult(join(dir, 'does-not-exist.json'), 1)).toThrow(TirionResultError);
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, 'nope');
    expect(() => readTirionResult(bad, 1)).toThrow(/not valid JSON/);
  });
});
