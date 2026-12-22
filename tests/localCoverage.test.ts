import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createLocalCoverageSource, measureLocalCoverage, overallCoverage, parseLcov, toUncoveredFiles } from '../src/integrations/localCoverage.js';
import { fakeRunner, type Reply } from './helpers/cliFakes.js';

const root = mkdtempSync(join(tmpdir(), 'gulaam-localcov-'));
let counter = 0;

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const LCOV = [
  'TN:',
  'SF:src/math.ts',
  'FN:1,clamp',
  'FNF:3',
  'FNH:1',
  'DA:1,1',
  'LF:20',
  'LH:8',
  'BRF:10',
  'BRH:2',
  'end_of_record',
  'SF:src/strings.ts',
  'LF:10',
  'LH:10',
  'BRF:4',
  'BRH:4',
  'end_of_record',
  'SF:src/cart.ts',
  'LF:30',
  'LH:20',
  'BRF:0',
  'BRH:0',
  'end_of_record',
  'SF:tests/math.test.ts',
  'LF:5',
  'LH:0',
  'end_of_record',
  '',
].join('\n');

function targetWithLcov(text: string = LCOV): string {
  counter += 1;
  const dir = join(root, `target-${counter}`);
  mkdirSync(join(dir, 'coverage'), { recursive: true });
  writeFileSync(join(dir, 'coverage', 'lcov.info'), text);
  return dir;
}

describe('parseLcov', () => {
  it('reads the per-file totals and ignores other fields', () => {
    expect(parseLcov(LCOV).map((f) => [f.path, f.linesFound, f.linesHit, f.branchesFound, f.branchesHit])).toEqual([
      ['src/math.ts', 20, 8, 10, 2],
      ['src/strings.ts', 10, 10, 4, 4],
      ['src/cart.ts', 30, 20, 0, 0],
      ['tests/math.test.ts', 5, 0, 0, 0],
    ]);
  });

  it('ignores a record that never ends and text before the first record', () => {
    expect(parseLcov('LF:3\nSF:src/a.ts\nLF:4\n')).toEqual([]);
  });

  it.each([['LF:x'], ['LH:-1'], ['BRF:1.5'], ['BRH:']])('rejects %s', (field) => {
    expect(() => parseLcov(`SF:src/a.ts\n${field}\nend_of_record\n`)).toThrow('must be a non-negative integer');
  });
});

describe('toUncoveredFiles', () => {
  it('ranks by (uncovered lines + conditions) x max(1, branches), drops fully covered files and relativises paths', () => {
    const files = toUncoveredFiles('/work/t', [
      ...parseLcov(LCOV),
      { path: '/work/t/src/abs.ts', linesFound: 4, linesHit: 3, branchesFound: 0, branchesHit: 0 },
    ]);

    expect(files.map((f) => [f.path, f.score])).toEqual([
      ['src/math.ts', (12 + 8) * 10],
      ['src/cart.ts', 10],
      ['tests/math.test.ts', 5],
      ['src/abs.ts', 1],
    ]);
    expect(files[0]).toMatchObject({ uncoveredLines: 12, uncoveredConditions: 8, complexity: 10 });
  });
});

describe('overallCoverage', () => {
  it('uses Sonar\'s formulas over the source files and leaves test files out', () => {
    // lines 20+10+30 = 60 found, 8+10+20 = 38 hit; branches 10+4+0 = 14 found, 2+4+0 = 6 hit
    expect(overallCoverage(parseLcov(LCOV))).toEqual({
      coverage: Math.round(((38 + 6) / (60 + 14)) * 10_000) / 100,
      line_coverage: Math.round((38 / 60) * 10_000) / 100,
      branch_coverage: Math.round((6 / 14) * 10_000) / 100,
    });
  });

  it('leaves out a metric with nothing to cover instead of calling it 0 or 100', () => {
    const noBranches = [{ path: 'src/a.ts', linesFound: 4, linesHit: 1, branchesFound: 0, branchesHit: 0 }];

    expect(overallCoverage(noBranches)).toEqual({ coverage: 25, line_coverage: 25 });
    expect(overallCoverage([])).toEqual({});
  });
});

describe('measureLocalCoverage', () => {
  it('runs a fresh coverage run each time and reports the checked-out branch with the figures', async () => {
    const dir = targetWithLcov();
    const { run, calls } = fakeRunner({ 'git rev-parse --abbrev-ref HEAD': { stdout: 'gulaam/harden-a\n' } });
    const first = await measureLocalCoverage({ run, targetRepoPath: dir });
    writeFileSync(join(dir, 'coverage', 'lcov.info'), 'SF:src/a.ts\nLF:2\nLH:2\nBRF:0\nBRH:0\nend_of_record\n');
    const second = await measureLocalCoverage({ run, targetRepoPath: dir });

    expect(first.ref).toBe('gulaam/harden-a');
    expect(first.metrics.line_coverage).toBe(63.33);
    expect(second.metrics).toEqual({ coverage: 100, line_coverage: 100 });
    expect(calls.filter((c) => c.startsWith('npx'))).toHaveLength(2);
    expect(calls).toContain('git rev-parse --abbrev-ref HEAD');
  });

  it('leaves the branch out when git cannot name it', async () => {
    const dir = targetWithLcov();
    const { run } = fakeRunner({ 'git rev-parse --abbrev-ref HEAD': { code: 128 } });

    expect(await measureLocalCoverage({ run, targetRepoPath: dir })).not.toHaveProperty('ref');

    const blank = fakeRunner({ 'git rev-parse --abbrev-ref HEAD': { stdout: '\n' } });
    expect(await measureLocalCoverage({ run: blank.run, targetRepoPath: dir })).not.toHaveProperty('ref');
  });

  it('fails when the run fails, leaves no lcov report, or reports nothing to cover', async () => {
    const failing = fakeRunner({}, (cmd) => (cmd === 'npx' ? { code: 1, stderr: 'vitest exploded' } : undefined));
    await expect(measureLocalCoverage({ run: failing.run, targetRepoPath: targetWithLcov() })).rejects.toThrow('exited with code 1');

    counter += 1;
    const empty = join(root, `nolcov-${counter}`);
    mkdirSync(empty, { recursive: true });
    await expect(measureLocalCoverage({ run: fakeRunner().run, targetRepoPath: empty })).rejects.toThrow('produced no coverage/lcov.info');

    const nothing = targetWithLcov('SF:src/a.ts\nend_of_record\n');
    await expect(measureLocalCoverage({ run: fakeRunner().run, targetRepoPath: nothing })).rejects.toThrow('no lines or branches to cover');
  });
});

describe('createLocalCoverageSource', () => {
  function coverageRunner(reply: Reply = {}) {
    return fakeRunner({}, (cmd) => (cmd === 'npx' ? reply : undefined));
  }

  it('runs the target\'s own Vitest coverage and ranks its source files, never its tests', async () => {
    const dir = targetWithLcov();
    const { run, calls } = coverageRunner();
    const source = createLocalCoverageSource({ run, targetRepoPath: dir });
    const files = await source.getUncoveredFiles([]);

    expect(calls).toContain('npx vitest run --coverage --coverage.reporter=lcov');
    expect(files.map((f) => f.path)).toEqual(['src/math.ts', 'src/cart.ts']);
  });

  it('applies the exclude globs', async () => {
    const dir = targetWithLcov();
    const source = createLocalCoverageSource({ run: coverageRunner().run, targetRepoPath: dir });

    expect((await source.getUncoveredFiles(['src/math.ts'])).map((f) => f.path)).toEqual(['src/cart.ts']);
  });

  it('has no Sonar issues and no gate', async () => {
    const dir = targetWithLcov();
    const source = createLocalCoverageSource({ run: coverageRunner().run, targetRepoPath: dir });

    expect(await source.getOpenIssues('src/math.ts')).toEqual([]);
    await expect(source.evaluateGate({ pullRequest: '1' })).rejects.toThrow('not available in RUN_MODE=local');
  });

  it('measures once and reuses the ranking, so a half-finished item cannot change it', async () => {
    const dir = targetWithLcov();
    const cachePath = join(root, `cache-${counter}`, 'baseline.json');
    const { run, calls } = coverageRunner();
    const first = createLocalCoverageSource({ run, targetRepoPath: dir, cachePath });
    const second = createLocalCoverageSource({ run, targetRepoPath: dir, cachePath });

    const before = await first.getUncoveredFiles([]);
    writeFileSync(join(dir, 'coverage', 'lcov.info'), 'SF:src/math.ts\nLF:1\nLH:1\nend_of_record\n');

    expect(await second.getUncoveredFiles([])).toEqual(before);
    expect(calls.filter((c) => c.startsWith('npx'))).toHaveLength(1);
    expect(JSON.parse(readFileSync(cachePath, 'utf8'))).toHaveLength(3);
  });

  it('refuses a cache that is not a list of uncovered files', async () => {
    const dir = targetWithLcov();
    const cachePath = join(dir, 'baseline.json');
    writeFileSync(cachePath, '{"oops":true}');
    const source = createLocalCoverageSource({ run: coverageRunner().run, targetRepoPath: dir, cachePath });

    await expect(source.getUncoveredFiles([])).rejects.toThrow('delete it to measure again');
  });

  it('fails clearly when the coverage run fails', async () => {
    const dir = targetWithLcov();
    const source = createLocalCoverageSource({
      run: coverageRunner({ code: 1, stderr: 'Cannot find dependency @vitest/coverage-v8' }).run,
      targetRepoPath: dir,
    });

    await expect(source.getUncoveredFiles([])).rejects.toThrow('exited with code 1: Cannot find dependency');
  });

  it('fails clearly when the run leaves no lcov report', async () => {
    counter += 1;
    const dir = join(root, `empty-${counter}`);
    mkdirSync(dir, { recursive: true });
    const source = createLocalCoverageSource({ run: coverageRunner().run, targetRepoPath: dir });

    await expect(source.getUncoveredFiles([])).rejects.toThrow('produced no coverage/lcov.info');
  });
});
