import { afterAll, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { createCommandRunner } from '../src/integrations/commandRunner.js';
import { runCli, type CliDeps } from '../src/cli/run.js';
import { exitCodeFor, type CommandContext } from '../src/cli/commands.js';
import { createFatalSink, EXIT_FORCED_SIGNAL, installProcessHandlers, type ProcessLike } from '../src/cli/process.js';
import { createRuntime, findGulaamRoot, LOG_FILE, MANIFEST_FILE } from '../src/cli/runtime.js';
import { loadConfig } from '../src/config.js';
import type { ShiftLogger } from '../src/logging/shiftLogger.js';
import type { LoopSummary } from '../src/workflow/loop.js';
import { AUTH_TABLE, baseEnv, FakeClock, fakeRunner, type Reply } from './helpers/cliFakes.js';

const sandbox = mkdtempSync(join(tmpdir(), 'gulaam-cli-'));
let counter = 0;

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

const FULLY_COVERED = 'SF:src/a.ts\nLF:4\nLH:4\nBRF:0\nBRH:0\nend_of_record\n';

interface World {
  root: string;
  target: string;
  out: string[];
  err: string[];
  deps: CliDeps;
  calls: string[];
  env: Record<string, string | undefined>;
}

/** A throwaway Gulaam checkout (package.json, omega packages, demo fixture), a target directory and fake tools. */
function world(options: { env?: Record<string, string | undefined>; replies?: Record<string, Reply>; lcov?: string; npx?: Reply } = {}): World {
  counter += 1;
  const root = join(sandbox, `gulaam-${counter}`);
  const target = join(sandbox, `target-${counter}`);
  for (const dir of [root, target]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(root, 'package.json'), '{"name":"gulaam"}');
  for (const name of ['omega-core', 'omega-sdk', 'omega-memory']) {
    mkdirSync(join(root, 'node_modules', '@future-agi', name), { recursive: true });
    writeFileSync(join(root, 'node_modules', '@future-agi', name, 'package.json'), '{"version":"1.9.0"}');
  }
  mkdirSync(join(root, 'fixtures', 'demo-target', 'src'), { recursive: true });
  writeFileSync(join(root, 'fixtures', 'demo-target', 'package.json'), '{"name":"fixture"}');
  writeFileSync(join(root, 'fixtures', 'demo-target', 'src', 'a.ts'), 'export const a = 1;\n');
  const { run, calls } = fakeRunner(
    { 'git remote get-url origin': { stdout: 'https://github.com/me/target.git\n' }, ...options.replies },
    (cmd, _args, cwd) => {
      if (cmd !== 'npx') {
        return undefined;
      }
      if (cwd !== undefined) {
        mkdirSync(join(cwd, 'coverage'), { recursive: true });
        writeFileSync(join(cwd, 'coverage', 'lcov.info'), options.lcov ?? FULLY_COVERED);
      }
      return options.npx;
    },
  );
  const out: string[] = [];
  const err: string[] = [];
  const env = baseEnv({
    TARGET_REPO_PATH: target,
    RUN_MODE: 'local',
    QUOTA_SOURCE: 'unlimited',
    OMEGA_HOME: join(root, 'omega-home'),
    ...options.env,
  });
  const deps: CliDeps = {
    env,
    gulaamRoot: root,
    run,
    clock: new FakeClock(),
    signal: new AbortController().signal,
    sink: createFatalSink((text) => void err.push(text)),
    pid: 4242,
    nodeVersion: 'v22.18.0',
    out: (text) => void out.push(text),
    err: (text) => void err.push(text),
    loadEnvFile: () => undefined,
  };
  return { root, target, out, err, deps, calls, env };
}

function readLog(root: string, ...parts: string[]): string {
  return readFileSync(join(root, 'runs', ...parts, LOG_FILE), 'utf8');
}

function readManifest(root: string, ...parts: string[]): Record<string, unknown> {
  return JSON.parse(readFileSync(join(root, 'runs', ...parts, MANIFEST_FILE), 'utf8')) as Record<string, unknown>;
}

describe('runCli', () => {
  it('prints usage and exits 2 on a usage error, without loading the environment', async () => {
    const w = world();
    const loadEnvFile = vi.fn();
    const code = await runCli(['launch'], { ...w.deps, loadEnvFile });

    expect(code).toBe(2);
    expect(w.err.join('\n')).toContain('unknown command "launch"');
    expect(w.err.join('\n')).toContain('Usage: gulaam');
    expect(loadEnvFile).not.toHaveBeenCalled();
  });

  it('prints the usage text and exits 0 for --help', async () => {
    const w = world();

    expect(await runCli(['--help'], w.deps)).toBe(0);
    expect(w.out.join('\n')).toContain('Commands:');
  });

  it('loads .env once, then hands the parsed command to its handler and returns its exit code', async () => {
    const w = world();
    const loadEnvFile = vi.fn();
    const handler = vi.fn(async (_ctx: CommandContext) => 7);
    const code = await runCli(['start', '--hours', '2'], { ...w.deps, loadEnvFile, commands: { start: handler } });

    expect(code).toBe(7);
    expect(loadEnvFile).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0]?.[0]).toMatchObject({ args: { command: 'start', hours: 2 }, gulaamRoot: w.root, pid: 4242 });
  });

  it('lists configuration problems and exits 1', async () => {
    const w = world({ env: { TARGET_GITHUB_REPO: '' } });
    const code = await runCli(['preflight'], w.deps);

    expect(code).toBe(1);
    expect(w.err.join('\n')).toContain('Configuration problems:\n  - TARGET_GITHUB_REPO');
  });

  it('lets an unexpected error propagate so the entry point can log it and exit non-zero', async () => {
    const w = world();

    await expect(runCli(['report'], { ...w.deps, commands: { report: async () => Promise.reject(new Error('disk gone')) } })).rejects.toThrow(
      'disk gone',
    );
  });
});

describe('preflight command', () => {
  it('exits 0 and writes a PASS list to the shift log', async () => {
    const w = world();
    const code = await runCli(['preflight'], w.deps);

    expect(code).toBe(0);
    const log = readLog(w.root);
    expect(log).toContain('[PREFLIGHT] item=- PASS node: v22.18.0');
    expect(log).toContain('RESULT ok to start');
  });

  it('exits 1 and names the missing tool', async () => {
    const w = world({ replies: { 'tirion --version': { code: -1, stderr: 'spawn tirion ENOENT' } } });
    const code = await runCli(['preflight'], w.deps);

    expect(code).toBe(1);
    expect(readLog(w.root)).toContain('FAIL tirion');
  });

  it('exits 1 when the budget cannot afford the minimum', async () => {
    const w = world({ env: { QUOTA_SOURCE: 'static', DAILY_REQUEST_CAP: '3' } });

    expect(await runCli(['preflight'], w.deps)).toBe(1);
    expect(readLog(w.root)).toContain('FAIL budget');
  });

  it('never writes the secrets it was given to the log', async () => {
    const w = world({ env: { QUOTA_SOURCE: 'static', DAILY_REQUEST_CAP: '3', OPENROUTER_API_KEY: 'sk-unit-test-secret' } });
    await runCli(['preflight'], w.deps);

    expect(readLog(w.root)).not.toContain('sk-unit-test-secret');
  });
});

describe('report command', () => {
  it('writes runs/morning-report.md and .html with the real generator and logs where they went', async () => {
    const w = world();

    expect(await runCli(['report'], w.deps)).toBe(0);
    expect(existsSync(join(w.root, 'runs', 'morning-report.md'))).toBe(true);
    expect(existsSync(join(w.root, 'runs', 'morning-report.html'))).toBe(true);
    expect(readLog(w.root)).toContain('morning report written:');
  });

  it('calls the injected report generator', async () => {
    const w = world();
    const regenerate = vi.fn(async () => undefined);
    const reportFactory = vi.fn((_logger: ShiftLogger, _runsDir: string) => regenerate);

    expect(await runCli(['report'], { ...w.deps, reportFactory })).toBe(0);
    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(reportFactory.mock.calls[0]?.[1]).toBe(join(w.root, 'runs'));
  });
});

describe('once, start and demo commands', () => {
  it('once: runs preflight, one cycle, finds nothing to do, and finalises the manifest', async () => {
    const w = world();
    const code = await runCli(['once'], w.deps);

    expect(code).toBe(0);
    const log = readLog(w.root);
    expect(log).toContain('shift started at');
    expect(log).toContain('cycle 1: no item to work on');
    const manifest = readManifest(w.root);
    expect(manifest).toMatchObject({ pid: 4242, nodeVersion: 'v22.18.0', gitSha: 'abc1234', restartCount: 0 });
    expect(manifest.end).toEqual(expect.any(String));
    expect(manifest.logSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(manifest)).not.toContain('test-token-placeholder');
  });

  it('once: exits 1 without starting anything when preflight fails', async () => {
    const w = world({ replies: { 'git --version': { code: 127 } } });

    expect(await runCli(['once'], w.deps)).toBe(1);
    expect(existsSync(join(w.root, 'runs', MANIFEST_FILE))).toBe(false);
    expect(readLog(w.root)).toContain('RESULT do not start');
  });

  it('once: exits 1 when scout cannot measure coverage', async () => {
    const w = world({ npx: { code: 1, stderr: 'vitest exploded' } });

    expect(await runCli(['once'], w.deps)).toBe(1);
    expect(readLog(w.root)).toContain('scout failed');
  });

  it('start: honours --hours and --cycle-minutes over the environment and idles to the end of the shift', async () => {
    const w = world({ env: { SHIFT_DURATION_HOURS: '6.5', CYCLE_INTERVAL_MINUTES: '30' } });
    const code = await runCli(['start', '--hours', '1', '--cycle-minutes', '20'], w.deps);

    expect(code).toBe(0);
    const manifest = readManifest(w.root);
    expect(manifest.config).toMatchObject({ shiftDurationHours: 1, cycleIntervalMinutes: 20 });
    expect(readLog(w.root).match(/cycle \d+ started/g)).toHaveLength(3);
  });

  it('start: exits 0 even when an item failed, because the report says so', () => {
    const summary: LoopSummary = {
      reason: 'shift-ended',
      cycles: 3,
      started: 3,
      completed: 1,
      skipped: 0,
      failed: 2,
      deferred: 0,
      scoutErrors: 1,
      restarts: 0,
    };

    expect(exitCodeFor('start', summary)).toBe(0);
    expect(exitCodeFor('once', summary)).toBe(1);
    expect(exitCodeFor('demo', { ...summary, failed: 0, scoutErrors: 0 })).toBe(0);
    expect(exitCodeFor('demo', { ...summary, failed: 0, scoutErrors: 0, reason: 'quota-starved' })).toBe(1);
  });

  it('demo: copies the fixture, runs in local mode in its own runs/demo directory, and stops when there is nothing left', async () => {
    const w = world({
      env: { TARGET_REPO_PATH: undefined, TARGET_GITHUB_REPO: 'ignored/fork', RUN_MODE: 'real' },
      replies: { 'git remote get-url origin': { stdout: 'https://github.com/gulaam-demo/demo-target.git\n' } },
    });
    const code = await runCli(['demo'], w.deps);

    expect(code).toBe(0);
    expect(existsSync(join(w.root, 'runs', 'demo', 'target', 'src', 'a.ts'))).toBe(true);
    expect(existsSync(join(w.root, 'runs', MANIFEST_FILE))).toBe(false);
    const log = readLog(w.root, 'demo');
    expect(log).toContain('prepared the demo target');
    expect(log).toContain('SKIP gh auth: RUN_MODE=local');
    expect(readManifest(w.root, 'demo').config).toMatchObject({ runMode: 'local', shiftDurationHours: 1, cycleIntervalMinutes: 1 });
    expect(w.calls).not.toContain('gh auth status');
  });

  it('demo without QUOTA_SOURCE and without an OpenRouter key runs unlimited and says so', async () => {
    const w = world({
      env: { QUOTA_SOURCE: undefined, OPENROUTER_API_KEY: undefined, DAILY_REQUEST_CAP: undefined },
      replies: { 'git remote get-url origin': { stdout: 'https://github.com/gulaam-demo/demo-target.git\n' } },
    });
    const code = await runCli(['demo'], w.deps);

    expect(code).toBe(0);
    expect(readManifest(w.root, 'demo').config).toMatchObject({ quotaSource: 'unlimited' });
    const log = readLog(w.root, 'demo');
    expect(log).toContain('QUOTA_SOURCE=unlimited (no quota pre-check');
    expect(log).toContain('PASS budget: QUOTA_SOURCE=unlimited');
  });

  it('demo: an explicit QUOTA_SOURCE beats the unlimited default, with no note', async () => {
    const w = world({
      env: { QUOTA_SOURCE: 'static', DAILY_REQUEST_CAP: '1000', OPENROUTER_API_KEY: undefined },
      replies: { 'git remote get-url origin': { stdout: 'https://github.com/gulaam-demo/demo-target.git\n' } },
    });
    await runCli(['demo'], w.deps);

    expect(readManifest(w.root, 'demo').config).toMatchObject({ quotaSource: 'static' });
    expect(readLog(w.root, 'demo')).not.toContain('so QUOTA_SOURCE=unlimited');
  });

  it('the preflight command never applies the unlimited default of the demo', async () => {
    const w = world({ env: { QUOTA_SOURCE: undefined, OPENROUTER_API_KEY: undefined } });
    await runCli(['preflight'], w.deps);
    expect(readLog(w.root)).not.toContain('so QUOTA_SOURCE=unlimited');
  });

  it('demo: a flag beats the demo default', async () => {
    const w = world({ replies: { 'git remote get-url origin': { stdout: 'https://github.com/gulaam-demo/demo-target.git\n' } } });
    await runCli(['demo', '--hours', '2'], w.deps);

    expect(readManifest(w.root, 'demo').config).toMatchObject({ shiftDurationHours: 2 });
  });

  it('once (local mode): records the target\'s coverage at the start and again at the end of the shift', async () => {
    const w = world({ lcov: 'SF:src/a.ts\nLF:8\nLH:8\nBRF:4\nBRH:4\nend_of_record\nSF:tests/a.test.ts\nLF:9\nLH:0\nend_of_record\n' });
    expect(await runCli(['once'], w.deps)).toBe(0);

    const lines = readFileSync(join(w.root, 'runs', 'coverage.jsonl'), 'utf8').trim().split('\n');
    const readings = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(readings.map((r) => [r.source, r.phase])).toEqual([
      ['local', 'start'],
      ['local', 'end'],
    ]);
    expect(readings[0]?.metrics).toEqual({ coverage: 100, line_coverage: 100, branch_coverage: 100 });
    expect(readings[0]?.ts).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
    expect(readLog(w.root)).toContain('coverage reading (local, start): coverage=100% line_coverage=100% branch_coverage=100%');
  });

  it('once: a coverage reading that fails is logged and never breaks the shift', async () => {
    const w = world({ npx: { code: 1, stderr: 'vitest exploded' } });
    await runCli(['once'], w.deps);

    const log = readLog(w.root);
    expect(log).toContain('coverage reading (local, start) failed');
    expect(log).toContain('the shift continues without it');
    expect(log).toContain('shift stopped: reason=idle');
    expect(existsSync(join(w.root, 'runs', 'coverage.jsonl'))).toBe(false);
  });

  it('once: binds the child registry to the signal handler while the shift runs and unbinds it afterwards', async () => {
    const w = world();
    const unbind = vi.fn();
    const bind = vi.fn((_registry: { list: () => unknown[] }) => unbind);
    await runCli(['once'], { ...w.deps, children: { bind, terminate: () => 0 } });

    expect(bind).toHaveBeenCalledTimes(1);
    expect(bind.mock.calls[0]?.[0].list()).toEqual([]);
    expect(unbind).toHaveBeenCalledTimes(1);
  });

  it('once: unbinds the child registry even when preflight fails', async () => {
    const w = world({ replies: { 'git --version': { code: 127 } } });
    const unbind = vi.fn();
    await runCli(['once'], { ...w.deps, children: { bind: () => unbind, terminate: () => 0 } });

    expect(unbind).toHaveBeenCalledTimes(1);
  });

  it('once: stops before the first cycle, leaving the manifest open, when a signal arrived first', async () => {
    const w = world();
    const controller = new AbortController();
    controller.abort();
    await runCli(['once'], { ...w.deps, signal: controller.signal });

    expect(readLog(w.root)).toContain('shift stopped: reason=signal');
    expect(readManifest(w.root).end).toBeNull();
  });
});

describe('process handlers', () => {
  class FakeProcess extends EventEmitter implements ProcessLike {
    exits: number[] = [];

    exit(code: number): void {
      this.exits.push(code);
    }
  }

  function installed(terminateChildren?: () => number) {
    const proc = new FakeProcess();
    const written: string[] = [];
    const logged: string[] = [];
    const sink = createFatalSink((text) => void written.push(text));
    sink.attach({ log: (stage, id, message) => void logged.push(`${stage} ${id} ${message}`), heartbeat: () => undefined });
    const requestStop = vi.fn();
    const remove = installProcessHandlers(proc, sink, requestStop, terminateChildren);
    return { proc, written, logged, requestStop, remove };
  }

  it('logs an unhandled rejection and exits 1', () => {
    const { proc, written, logged } = installed();
    proc.emit('unhandledRejection', new Error('lost promise'));

    expect(proc.exits).toEqual([1]);
    expect(written[0]).toContain('FATAL unhandled promise rejection: Error: lost promise');
    expect(logged[0]).toContain('STATE - FATAL unhandled promise rejection');
  });

  it('logs a non-error rejection reason too', () => {
    const { proc, written } = installed();
    proc.emit('unhandledRejection', 'a string');

    expect(written[0]).toContain('a string');
  });

  it('logs an uncaught exception and exits 1', () => {
    const { proc, written } = installed();
    proc.emit('uncaughtException', new Error('kaboom'));

    expect(proc.exits).toEqual([1]);
    expect(written[0]).toContain('uncaught exception');
  });

  it.each(['SIGTERM', 'SIGINT'])('%s asks the shift to stop once, then exits at once on the second one', (signal) => {
    const { proc, requestStop, written } = installed();
    proc.emit(signal);

    expect(requestStop).toHaveBeenCalledTimes(1);
    expect(proc.exits).toEqual([]);
    expect(written[0]).toContain(`${signal} received: finishing the step in flight`);

    proc.emit(signal);

    expect(requestStop).toHaveBeenCalledTimes(1);
    expect(proc.exits).toEqual([EXIT_FORCED_SIGNAL]);
  });

  it.each(['SIGTERM', 'SIGINT'])('%s terminates the children once, on the first signal only', (signal) => {
    const terminateChildren = vi.fn(() => 2);
    const { proc, requestStop } = installed(terminateChildren);
    proc.emit(signal);

    expect(terminateChildren).toHaveBeenCalledTimes(1);
    expect(requestStop).toHaveBeenCalledTimes(1);

    proc.emit(signal);

    expect(terminateChildren).toHaveBeenCalledTimes(1);
    expect(proc.exits).toEqual([EXIT_FORCED_SIGNAL]);
  });

  it('still stops the shift and reports when terminating the children throws', () => {
    const { proc, requestStop, written, logged } = installed(() => {
      throw new Error('kill refused');
    });
    proc.emit('SIGTERM');

    expect(requestStop).toHaveBeenCalledTimes(1);
    expect(written.join('\n')).toContain('could not terminate every child: kill refused');
    expect(logged.join('\n')).toContain('STATE - shutdown: could not terminate every child');
  });

  it('reports a thrown non-error the same way', () => {
    const { proc, written } = installed(() => {
      throw 'plain';
    });
    proc.emit('SIGINT');

    expect(written.join('\n')).toContain('could not terminate every child: plain');
  });

  it('removes the signal listeners when asked, and leaves the fatal-error ones', () => {
    const terminateChildren = vi.fn(() => 0);
    const { proc, requestStop, remove } = installed(terminateChildren);
    expect(proc.listenerCount('SIGTERM')).toBe(1);
    remove();
    proc.emit('SIGTERM');
    proc.emit('SIGINT');

    expect(proc.listenerCount('SIGTERM')).toBe(0);
    expect(proc.listenerCount('SIGINT')).toBe(0);
    expect(proc.listenerCount('unhandledRejection')).toBe(1);
    expect(requestStop).not.toHaveBeenCalled();
    expect(terminateChildren).not.toHaveBeenCalled();
  });

  it('writes to the terminal only until a logger is attached', () => {
    const written: string[] = [];
    const sink = createFatalSink((text) => void written.push(text));
    sink.note('before');
    const logged: string[] = [];
    sink.attach({ log: (_s, _i, message) => void logged.push(message), heartbeat: () => undefined });
    sink.note('after');

    expect(written).toEqual(['before', 'after']);
    expect(logged).toEqual(['after']);
  });
});

describe('runtime', () => {
  it('finds the checkout root from a nested directory, and fails when there is none', () => {
    const nested = join(sandbox, 'nest', 'a', 'b');
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(sandbox, 'nest', 'package.json'), '{}');

    expect(findGulaamRoot(nested)).toBe(join(sandbox, 'nest'));
    expect(findGulaamRoot()).toBe(join(dirname(fileURLToPath(import.meta.url)), '..'));
    expect(() => findGulaamRoot('/')).toThrow("cannot find Gulaam's package.json");
  });

  it('wires a real-mode shift without starting any work', () => {
    const w = world({ env: { RUN_MODE: 'real', QUOTA_SOURCE: 'static' } });
    const config = loadConfig(w.env);
    const runtime = createRuntime({ config, gulaamRoot: w.root, runsDir: join(w.root, 'runs'), run: createCommandRunner() });

    expect(runtime.logPath).toBe(join(w.root, 'runs', LOG_FILE));
    expect(runtime.manifestPath).toBe(join(w.root, 'runs', MANIFEST_FILE));
    expect(typeof runtime.workflow.runItem).toBe('function');
    expect(typeof runtime.quota.check).toBe('function');
  });

  it('refuses a target that is the upstream', () => {
    const w = world({ env: { RUN_MODE: 'real', TARGET_UPSTREAM: 'me/target' } });

    expect(() => createRuntime({ config: loadConfig(w.env), gulaamRoot: w.root, runsDir: join(w.root, 'runs') })).toThrow('Fork guard');
  });

  it('keeps AUTH_TABLE honest: the fake table names the profile the tests use', () => {
    expect(AUTH_TABLE).toContain('shift');
  });
});
