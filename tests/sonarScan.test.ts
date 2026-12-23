import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it, vi } from 'vitest';
import type { CommandRunner } from '../src/integrations/commandRunner.js';
import { SonarScanError } from '../src/integrations/errors.js';
import {
  buildScanArgs,
  existingTestDirs,
  parseReportTask,
  runSonarScan,
  scanAndWait,
  type ScanOptions,
} from '../src/integrations/sonarScan.js';

const TOKEN = 'test-token-placeholder';

const base: ScanOptions = {
  targetRepoPath: '/tmp/target',
  hostUrl: 'https://sonarcloud.io',
  token: TOKEN,
  organization: 'org',
  projectKey: 'org_proj',
  workingDir: '/tmp/runs/scannerwork',
};

describe('buildScanArgs', () => {
  it('builds the pull request scan arguments', () => {
    const args = buildScanArgs({ ...base, pullRequest: { key: '7', branch: 'gulaam/harden-x', base: 'main' } });
    expect(args).toEqual([
      '--yes',
      '@sonar/scan@5.1.0',
      '-Dsonar.organization=org',
      '-Dsonar.projectKey=org_proj',
      '-Dsonar.host.url=https://sonarcloud.io',
      '-Dsonar.working.directory=/tmp/runs/scannerwork',
      '-Dsonar.sources=src',
      '-Dsonar.javascript.lcov.reportPaths=coverage/lcov.info',
      '-Dsonar.pullrequest.key=7',
      '-Dsonar.pullrequest.branch=gulaam/harden-x',
      '-Dsonar.pullrequest.base=main',
    ]);
    expect(args.join(' ')).not.toContain(TOKEN);
  });

  it('points the scanner working directory outside the target, for branch scans too', () => {
    const args = buildScanArgs(base);
    expect(args).toContain('-Dsonar.working.directory=/tmp/runs/scannerwork');
    expect(args.join(' ')).not.toContain(base.targetRepoPath);
  });

  it('classifies tests: sonar.tests, test inclusions, and a source exclusion for test files only', () => {
    const args = buildScanArgs({
      ...base,
      tests: ['src', 'test'],
      testInclusions: ['**/*.test.ts', '**/*.spec.ts', 'test/**'],
      sourceExclusions: ['**/*.test.ts', '**/*.spec.ts', 'test/**'],
    });
    expect(args).toContain('-Dsonar.sources=src');
    expect(args).toContain('-Dsonar.tests=src,test');
    expect(args).toContain('-Dsonar.test.inclusions=**/*.test.ts,**/*.spec.ts,test/**');
    expect(args).toContain('-Dsonar.exclusions=**/*.test.ts,**/*.spec.ts,test/**');
    expect(args.some((a) => a.includes('coverage.exclusions'))).toBe(false);
  });

  it('adds no classification without test directories, and skips an empty pattern list', () => {
    expect(buildScanArgs({ ...base, tests: [], testInclusions: ['x'], sourceExclusions: ['x'] }).join(' ')).not.toContain('sonar.tests');
    const args = buildScanArgs({ ...base, tests: ['src'], testInclusions: [], sourceExclusions: [] });
    expect(args).toContain('-Dsonar.tests=src');
    expect(args.some((a) => a.startsWith('-Dsonar.test.inclusions') || a.startsWith('-Dsonar.exclusions'))).toBe(false);
  });

  it('omits the pull request properties for a branch scan and honours overrides', () => {
    const args = buildScanArgs({ ...base, sources: 'lib', lcovPath: 'out/lcov.info' });
    expect(args.some((a) => a.startsWith('-Dsonar.pullrequest'))).toBe(false);
    expect(args).toContain('-Dsonar.sources=lib');
    expect(args).toContain('-Dsonar.javascript.lcov.reportPaths=out/lcov.info');
  });
});

describe('existingTestDirs', () => {
  it('keeps only the directories that exist in the target, so a missing test/ is omitted', () => {
    const root = mkdtempSync(join(tmpdir(), 'gulaam-scan-dirs-'));
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'test'), 'a file, not a directory');
    expect(existingTestDirs(root, ['src', 'test', 'spec'])).toEqual(['src']);
    mkdirSync(join(root, 'spec'));
    expect(existingTestDirs(root, ['src', 'spec'])).toEqual(['src', 'spec']);
  });

  it('asks the injected check with the path inside the target', () => {
    const seen: string[] = [];
    expect(existingTestDirs('/t', ['a', 'b'], (path) => (seen.push(path), path.endsWith('b')))).toEqual(['b']);
    expect(seen).toEqual(['/t/a', '/t/b']);
  });
});

describe('parseReportTask', () => {
  it('reads ceTaskId', () => {
    expect(parseReportTask('projectKey=a\r\nceTaskId=AX123\nserverUrl=x\n')).toBe('AX123');
  });

  it.each(['', 'projectKey=a', 'ceTaskId=', 'noequals'])('rejects %j', (text) => {
    expect(() => parseReportTask(text)).toThrow(SonarScanError);
  });
});

describe('runSonarScan', () => {
  it('runs npx with the token only in the environment and returns the task id', async () => {
    const run = vi.fn<CommandRunner>(async () => ({ code: 0, stdout: '', stderr: '' }));
    const read = vi.fn(() => 'ceTaskId=T1\n');
    const id = await runSonarScan(run, base, read);
    expect(id).toBe('T1');
    const [cmd, args, opts] = run.mock.calls[0] ?? [];
    expect(cmd).toBe('npx');
    expect(args?.join(' ')).not.toContain(TOKEN);
    expect(opts).toMatchObject({ cwd: '/tmp/target', env: { SONAR_TOKEN: TOKEN } });
    expect(read).toHaveBeenCalledWith('/tmp/runs/scannerwork/report-task.txt');
  });

  it('fails with a scrubbed message when the scanner exits non-zero', async () => {
    const run: CommandRunner = async () => ({ code: 3, stdout: '', stderr: `bad token ${TOKEN}` });
    const error = await runSonarScan(run, base, () => '').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SonarScanError);
    expect((error as Error).message).toContain('code 3');
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it('falls back to the scrubbed tail of stdout when stderr is empty', async () => {
    const noise = 'x'.repeat(800);
    const run: CommandRunner = async () => ({
      code: 2,
      stdout: `${noise}\nERROR Invalid value for ${TOKEN}\nERROR Project not found`,
      stderr: '   ',
    });
    const message = ((await runSonarScan(run, base, () => '').catch((e: unknown) => e)) as Error).message;
    expect(message).toContain('code 2');
    expect(message).toContain('ERROR Project not found');
    expect(message).toContain('ERROR Invalid value for ***');
    expect(message).not.toContain(TOKEN);
    expect(message.length).toBeLessThan(600);
  });

  it('prefers stderr over stdout when stderr has text', async () => {
    const run: CommandRunner = async () => ({ code: 2, stdout: 'from stdout', stderr: 'from stderr' });
    const message = ((await runSonarScan(run, base, () => '').catch((e: unknown) => e)) as Error).message;
    expect(message).toContain('from stderr');
    expect(message).not.toContain('from stdout');
  });

  it('fails when the report file cannot be read', async () => {
    const run: CommandRunner = async () => ({ code: 0, stdout: '', stderr: '' });
    await expect(
      runSonarScan(run, base, () => {
        throw new Error('ENOENT');
      }),
    ).rejects.toThrow(/cannot read/);
  });

  it('reads the real report file by default', async () => {
    const run: CommandRunner = async () => ({ code: 0, stdout: '', stderr: '' });
    await expect(runSonarScan(run, { ...base, workingDir: '/nonexistent-gulaam-workdir' })).rejects.toBeInstanceOf(
      SonarScanError,
    );
  });
});

describe('scanAndWait', () => {
  it('waits for the analysis task after scanning', async () => {
    const run: CommandRunner = async () => ({ code: 0, stdout: '', stderr: '' });
    const waitForTask = vi.fn(async () => undefined);
    const id = await scanAndWait(run, { waitForTask }, base, { timeoutMs: 5 }, () => 'ceTaskId=T9');
    expect(id).toBe('T9');
    expect(waitForTask).toHaveBeenCalledWith('T9', { timeoutMs: 5 });
  });
});
