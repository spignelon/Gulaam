import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { defaultDeps, isEntryPoint, realMainEnv, runMain, type MainEnv } from '../src/cli/main.js';
import { createChildShutdown, type ChildShutdown } from '../src/cli/childShutdown.js';
import { createFatalSink, type ProcessLike } from '../src/cli/process.js';
import type { CliDeps } from '../src/cli/run.js';

const root = mkdtempSync(join(tmpdir(), 'gulaam-main-'));
const ENV_KEY = 'GULAAM_MAIN_TEST_VARIABLE';

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

afterEach(() => {
  Reflect.deleteProperty(process.env, ENV_KEY);
});

class FakeProcess extends EventEmitter implements ProcessLike {
  exits: number[] = [];

  exit(code: number): void {
    this.exits.push(code);
  }
}

function mainEnv(argv: string[], buildDeps: MainEnv['buildDeps']) {
  const proc = new FakeProcess();
  const err: string[] = [];
  const codes: number[] = [];
  const env: MainEnv = { argv, proc, setExitCode: (code) => void codes.push(code), err: (text) => void err.push(text), buildDeps };
  return { env, proc, err, codes };
}

function stubDeps(overrides: Partial<CliDeps> = {}): CliDeps {
  const out: string[] = [];
  return {
    env: {},
    gulaamRoot: root,
    run: async () => ({ code: 0, stdout: '', stderr: '' }),
    clock: { now: () => new Date(), sleep: async () => undefined },
    signal: new AbortController().signal,
    sink: createFatalSink(() => undefined),
    pid: 1,
    nodeVersion: 'v22.18.0',
    out: (text) => void out.push(text),
    err: () => undefined,
    loadEnvFile: () => undefined,
    ...overrides,
  };
}

describe('runMain', () => {
  it('runs the command and sets the exit code it returned', async () => {
    const out: string[] = [];
    const { env, codes } = mainEnv(['--help'], () => stubDeps({ out: (text) => void out.push(text) }));
    await runMain(env);

    expect(codes).toEqual([0]);
    expect(out.join('\n')).toContain('Usage: gulaam');
  });

  it('passes a usage error through as exit code 2', async () => {
    const { env, codes } = mainEnv(['nope'], () => stubDeps());
    await runMain(env);

    expect(codes).toEqual([2]);
  });

  it('logs an unexpected error as FATAL and exits 1', async () => {
    const { env, codes, err } = mainEnv(['report'], () =>
      stubDeps({ commands: { report: async () => Promise.reject(new Error('disk gone')) } }),
    );
    await runMain(env);

    expect(codes).toEqual([1]);
    expect(err[0]).toContain('FATAL');
    expect(err[0]).toContain('disk gone');
  });

  it('logs a thrown non-error as FATAL too', async () => {
    const { env, codes, err } = mainEnv(['report'], () => stubDeps({ commands: { report: async () => Promise.reject('plain') } }));
    await runMain(env);

    expect(codes).toEqual([1]);
    expect(err[0]).toContain('FATAL plain');
  });

  it('installs the process handlers: an unhandled rejection exits 1, and a signal aborts the shift once', async () => {
    let signal: AbortSignal | undefined;
    let aborted: boolean | undefined;
    const { env, proc } = mainEnv(['report'], (given) => {
      signal = given;
      return stubDeps({
        commands: {
          report: async () => {
            proc.emit('SIGTERM');
            aborted = given.aborted;
            return 0;
          },
        },
      });
    });
    await runMain(env);
    proc.emit('unhandledRejection', new Error('lost'));

    expect(aborted).toBe(true);
    expect(signal?.aborted).toBe(true);
    expect(proc.exits).toEqual([1]);
  });

  it('hands the children shutdown to the command, and removes the signal listeners when the command ends', async () => {
    let bound: ChildShutdown | undefined;
    const { env, proc } = mainEnv(['report'], (_signal, _sink, children) => {
      bound = children;
      return stubDeps({ children, commands: { report: async () => 0 } });
    });
    expect(proc.listenerCount('SIGTERM')).toBe(0);
    await runMain(env);

    expect(bound?.terminate()).toBe(0);
    expect(proc.listenerCount('SIGTERM')).toBe(0);
    expect(proc.listenerCount('SIGINT')).toBe(0);
    expect(proc.listenerCount('unhandledRejection')).toBe(1);
  });

  it('has exactly one SIGTERM and one SIGINT listener while the command runs', async () => {
    let during: number[] = [];
    const { env, proc } = mainEnv(['report'], () =>
      stubDeps({
        commands: {
          report: async () => {
            during = [proc.listenerCount('SIGTERM'), proc.listenerCount('SIGINT')];
            return 0;
          },
        },
      }),
    );
    await runMain(env);

    expect(during).toEqual([1, 1]);
  });
});

describe('defaultDeps', () => {
  it('describes the real process', () => {
    const sink = createFatalSink(() => undefined);
    const controller = new AbortController();
    const deps = defaultDeps(controller.signal, sink, root);

    expect(deps).toMatchObject({ gulaamRoot: root, pid: process.pid, nodeVersion: process.version, signal: controller.signal, sink });
    expect(deps.env).toBe(process.env);
    expect(deps.clock.now()).toBeInstanceOf(Date);
  });

  it('writes plain text with the terminal helpers', () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const deps = defaultDeps(new AbortController().signal, createFatalSink(() => undefined), root);
    deps.out('a');
    deps.err('b');

    expect(out).toHaveBeenCalledWith('a\n');
    expect(err).toHaveBeenCalledWith('b\n');
  });

  it('loads .env from the checkout without overriding what is already set, and does nothing without one', () => {
    const empty = join(root, 'no-env');
    mkdirSync(empty, { recursive: true });
    defaultDeps(new AbortController().signal, createFatalSink(() => undefined), empty).loadEnvFile();
    expect(process.env[ENV_KEY]).toBeUndefined();

    const withEnv = join(root, 'with-env');
    mkdirSync(withEnv, { recursive: true });
    writeFileSync(join(withEnv, '.env'), `${ENV_KEY}=from-file\n`);
    defaultDeps(new AbortController().signal, createFatalSink(() => undefined), withEnv).loadEnvFile();
    expect(process.env[ENV_KEY]).toBe('from-file');

    process.env[ENV_KEY] = 'from-shell';
    defaultDeps(new AbortController().signal, createFatalSink(() => undefined), withEnv).loadEnvFile();
    expect(process.env[ENV_KEY]).toBe('from-shell');
  });
});

describe('realMainEnv', () => {
  it('reads the real arguments, sets the real exit code and builds the real dependencies', () => {
    const before = process.exitCode;
    const env = realMainEnv();
    env.setExitCode(0);
    process.exitCode = before;

    expect(env.argv).toEqual(process.argv.slice(2));
    expect(env.proc).toBe(process);
    const children = createChildShutdown({ note: () => undefined, since: new Date() });
    expect(env.buildDeps(new AbortController().signal, createFatalSink(() => undefined), children)).toMatchObject({
      pid: process.pid,
      children,
    });
  });
});

describe('isEntryPoint', () => {
  const url = pathToFileURL('/g/src/index.ts').href;

  it('is true only when the entry resolves to this module, following symlinks', () => {
    expect(isEntryPoint('/g/src/index.ts', url, (path) => path)).toBe(true);
    expect(isEntryPoint('/bin/gulaam', url, () => '/g/src/index.ts')).toBe(true);
    expect(isEntryPoint('/g/other.ts', url, (path) => path)).toBe(false);
  });

  it('is false when there is no entry', () => {
    expect(isEntryPoint(undefined, url)).toBe(false);
  });

  it('resolves a real path by default', () => {
    expect(isEntryPoint(process.argv[1], url)).toBe(false);
  });
});
