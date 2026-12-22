import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it, vi } from 'vitest';
import {
  EXIT_SPAWN_FAILED,
  EXIT_TIMED_OUT,
  type CommandResult,
  type CommandRunner,
} from '../src/integrations/commandRunner.js';
import type { MutationSummary } from '../src/integrations/mutationParser.js';
import {
  DEFAULT_REPORT_PATH,
  DEFAULT_STRYKER_TIMEOUT_MS,
  DEFAULT_VITEST_TIMEOUT_MS,
  judgeMutation,
  resolveReportPath,
  runMutationCheck,
  type MutationCheckDeps,
} from '../src/integrations/mutationRunner.js';

const TARGET = '/tmp/gulaam-target';
const FILE = 'src/sdk/events.ts';
const REPORT = resolve(TARGET, DEFAULT_REPORT_PATH);

const ok: CommandResult = { code: 0, stdout: '', stderr: '' };

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/stryker/${name}`, import.meta.url), 'utf8');
}

function summaryWith(killRate: number | null): MutationSummary {
  return { file: FILE, total: 1, killed: 0, survived: 0, timeouts: 0, noCoverage: 0, killRate, survivingMutants: [] };
}

interface Harness {
  deps: MutationCheckDeps;
  run: ReturnType<typeof vi.fn<CommandRunner>>;
  removed: string[];
}

/** Fake command runner and file system: `files` maps absolute path to text; a missing key throws like ENOENT. */
function harness(
  results: CommandResult[],
  files: Record<string, string>,
  overrides: Partial<MutationCheckDeps> = {},
): Harness {
  const queue = [...results];
  const run = vi.fn<CommandRunner>(async () => queue.shift() ?? ok);
  const removed: string[] = [];
  const deps: MutationCheckDeps = {
    run,
    targetRepoPath: TARGET,
    relativeFile: FILE,
    minScore: 70,
    readFile: (path) => {
      const text = files[path];
      if (text === undefined) {
        throw new Error(`ENOENT: ${path}`);
      }
      return text;
    },
    removeFile: (path) => {
      removed.push(path);
    },
    ...overrides,
  };
  return { deps, run, removed };
}

describe('judgeMutation', () => {
  it.each([
    [true, 89.06, 70, true, 'ok'],
    [true, 70, 70, true, 'ok'],
    [true, 69.99, 70, false, 'below-threshold'],
    [true, 0, 0, true, 'ok'],
    [false, 100, 70, false, 'tests-failed'],
  ])('tests=%s killRate=%f min=%i -> pass=%s (%s)', (testsPassed, killRate, minScore, pass, reason) => {
    expect(judgeMutation({ testsPassed, summary: summaryWith(killRate), minScore })).toEqual({ pass, reason, killRate });
  });

  it('fails with no-mutants when the kill-rate is null, even at a minimum of 0', () => {
    expect(judgeMutation({ testsPassed: true, summary: summaryWith(null), minScore: 0 })).toEqual({
      pass: false,
      reason: 'no-mutants',
      killRate: null,
    });
  });

  it('reports tests-failed with a null kill-rate when there is no summary', () => {
    expect(judgeMutation({ testsPassed: false, summary: undefined, minScore: 70 })).toEqual({
      pass: false,
      reason: 'tests-failed',
      killRate: null,
    });
  });
});

describe('resolveReportPath', () => {
  it('reads jsonReporter.fileName from stryker.config.json', () => {
    const config = JSON.stringify({ jsonReporter: { fileName: 'out/m.json' } });
    const path = resolveReportPath(TARGET, () => config);
    expect(path).toBe(resolve(TARGET, 'out/m.json'));
  });

  it.each([
    ['no config file', () => { throw new Error('ENOENT'); }],
    ['invalid JSON', () => '{nope'],
    ['no jsonReporter', () => '{}'],
    ['config is an array', () => '[]'],
    ['reporter is not an object', () => '{"jsonReporter":"x"}'],
    ['empty fileName', () => '{"jsonReporter":{"fileName":""}}'],
    ['non-string fileName', () => '{"jsonReporter":{"fileName":5}}'],
  ])('falls back to the default path: %s', (_name, read) => {
    expect(resolveReportPath(TARGET, read)).toBe(REPORT);
  });
});

describe('runMutationCheck', () => {
  it('deletes the stale report, runs vitest then stryker with argument arrays, and passes on a good report', async () => {
    const { deps, run, removed } = harness([ok, ok], { [REPORT]: fixture('mixed.json') });
    const result = await runMutationCheck(deps);

    expect(removed).toEqual([REPORT]);
    expect(run.mock.calls.map(([cmd, args]) => [cmd, [...args]])).toEqual([
      ['npx', ['vitest', 'run']],
      ['npx', ['stryker', 'run', '-m', FILE, '--reporters', 'json']],
    ]);
    expect(run.mock.calls[0]?.[2]).toEqual({ cwd: TARGET, timeoutMs: DEFAULT_VITEST_TIMEOUT_MS });
    expect(run.mock.calls[1]?.[2]).toEqual({ cwd: TARGET, timeoutMs: DEFAULT_STRYKER_TIMEOUT_MS });
    expect(result).toMatchObject({ pass: true, reason: 'ok', killRate: 89.06 });
    expect(result.summary?.killed).toBe(57);
    expect(result.survivorsText).toContain('line 3 [ConditionalExpression] SURVIVED');
    expect(result.detail).toContain('kill-rate 89.06% against minimum 70%');
  });

  it('runs only the new test file when given and honours custom timeouts and survivor limit', async () => {
    const { deps, run } = harness([ok, ok], { [REPORT]: fixture('mixed.json') }, {
      relativeTestFile: 'tests/events.test.ts',
      vitestTimeoutMs: 1000,
      strykerTimeoutMs: 2000,
      maxSurvivors: 2,
    });
    const result = await runMutationCheck(deps);
    expect(run.mock.calls[0]?.[1]).toEqual(['vitest', 'run', 'tests/events.test.ts']);
    expect(run.mock.calls[0]?.[2]).toMatchObject({ timeoutMs: 1000 });
    expect(run.mock.calls[1]?.[2]).toMatchObject({ timeoutMs: 2000 });
    expect(result.summary?.survivingMutants).toHaveLength(2);
  });

  it('uses the report path from stryker.config.json', async () => {
    const custom = resolve(TARGET, 'out/m.json');
    const { deps, removed } = harness([ok, ok], {
      [resolve(TARGET, 'stryker.config.json')]: JSON.stringify({ jsonReporter: { fileName: 'out/m.json' } }),
      [custom]: fixture('all-killed.json'),
    });
    const result = await runMutationCheck(deps);
    expect(removed).toEqual([custom]);
    expect(result).toMatchObject({ pass: true, killRate: 100 });
  });

  it('fails below the threshold and returns the survivors for the retry prompt', async () => {
    const { deps } = harness([ok, ok], { [REPORT]: fixture('all-survived.json') });
    const result = await runMutationCheck(deps);
    expect(result).toMatchObject({ pass: false, reason: 'below-threshold', killRate: 0 });
    expect(result.survivorsText).toContain('5 mutants survived');
  });

  it('fails with no-mutants for an empty report', async () => {
    const { deps } = harness([ok, ok], { [REPORT]: fixture('zero-mutants.json') });
    const result = await runMutationCheck(deps);
    expect(result).toMatchObject({ pass: false, reason: 'no-mutants', killRate: null, survivorsText: '' });
    expect(result.detail).toContain('no killed, survived or timed-out mutants');
  });

  it('stops at vitest when the tests fail and never runs stryker', async () => {
    const { deps, run } = harness([{ code: 1, stdout: 'FAIL events.test.ts', stderr: 'assertion error' }], {});
    const result = await runMutationCheck(deps);
    expect(run).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ pass: false, reason: 'tests-failed', killRate: null });
    expect(result.detail).toContain('vitest exited with code 1');
    expect(result.detail).toContain('assertion error');
  });

  it('reports a vitest timeout and a vitest spawn failure', async () => {
    const timeout = await runMutationCheck(harness([{ code: EXIT_TIMED_OUT, stdout: '', stderr: 'timed out' }], {}).deps);
    expect(timeout.reason).toBe('tests-timeout');
    const spawnFailed = await runMutationCheck(harness([{ code: EXIT_SPAWN_FAILED, stdout: '', stderr: 'ENOENT npx' }], {}).deps);
    expect(spawnFailed.reason).toBe('tests-failed');
  });

  it('reports a stryker timeout and a stryker spawn failure without reading the report', async () => {
    const files = { [REPORT]: fixture('mixed.json') };
    const timeout = await runMutationCheck(harness([ok, { code: EXIT_TIMED_OUT, stdout: '', stderr: '' }], files).deps);
    expect(timeout).toMatchObject({ pass: false, reason: 'stryker-timeout' });
    const spawnFailed = await runMutationCheck(harness([ok, { code: EXIT_SPAWN_FAILED, stdout: '', stderr: 'boom' }], files).deps);
    expect(spawnFailed).toMatchObject({ pass: false, reason: 'stryker-failed' });
  });

  it('reports a missing report when stryker exits 0 without writing one', async () => {
    const result = await runMutationCheck(harness([ok, ok], {}).deps);
    expect(result).toMatchObject({ pass: false, reason: 'report-missing', killRate: null });
    expect(result.detail).toContain(REPORT);
  });

  it('reports stryker-failed when it exits non-zero and wrote no fresh report', async () => {
    const result = await runMutationCheck(harness([ok, { code: 1, stdout: '', stderr: 'config error' }], {}).deps);
    expect(result).toMatchObject({ pass: false, reason: 'stryker-failed' });
    expect(result.detail).toContain('config error');
  });

  it('still judges a fresh report when stryker exits non-zero (for example a break threshold)', async () => {
    const { deps } = harness([ok, { code: 1, stdout: '', stderr: '' }], { [REPORT]: fixture('mixed.json') });
    expect(await runMutationCheck(deps)).toMatchObject({ pass: true, killRate: 89.06 });
  });

  it('returns report-invalid for malformed JSON and for a file missing from the report', async () => {
    const malformed = await runMutationCheck(harness([ok, ok], { [REPORT]: fixture('malformed.json') }).deps);
    expect(malformed).toMatchObject({ pass: false, reason: 'report-invalid', killRate: null });
    expect(malformed.detail).toContain('malformed JSON');

    const absent = await runMutationCheck(harness([ok, ok], { [REPORT]: fixture('mixed.json') }, { relativeFile: 'src/none.ts' }).deps);
    expect(absent).toMatchObject({ pass: false, reason: 'report-invalid' });
    expect(absent.detail).toContain('src/none.ts');
  });

  it('truncates long command output in the failure detail', async () => {
    const result = await runMutationCheck(harness([{ code: 1, stdout: '', stderr: 'e'.repeat(2000) }], {}).deps);
    expect(result.detail.length).toBeLessThan(700);
    expect(result.detail).toContain('…');
  });

  it('uses the real file system defaults for removal and reading', async () => {
    const run = vi.fn<CommandRunner>(async () => ok);
    const result = await runMutationCheck({
      run,
      targetRepoPath: '/nonexistent-gulaam-target-for-test',
      relativeFile: FILE,
      minScore: 70,
    });
    expect(result.reason).toBe('report-missing');
  });
});
