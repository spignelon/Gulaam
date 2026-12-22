import { describe, expect, it, vi } from 'vitest';
import type { CommandRunner } from '../src/integrations/commandRunner.js';
import { SonarScanError } from '../src/integrations/errors.js';
import {
  buildScanArgs,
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
      '-Dsonar.sources=src',
      '-Dsonar.javascript.lcov.reportPaths=coverage/lcov.info',
      '-Dsonar.pullrequest.key=7',
      '-Dsonar.pullrequest.branch=gulaam/harden-x',
      '-Dsonar.pullrequest.base=main',
    ]);
    expect(args.join(' ')).not.toContain(TOKEN);
  });

  it('omits the pull request properties for a branch scan and honours overrides', () => {
    const args = buildScanArgs({ ...base, sources: 'lib', lcovPath: 'out/lcov.info' });
    expect(args.some((a) => a.startsWith('-Dsonar.pullrequest'))).toBe(false);
    expect(args).toContain('-Dsonar.sources=lib');
    expect(args).toContain('-Dsonar.javascript.lcov.reportPaths=out/lcov.info');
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
    expect(read).toHaveBeenCalledWith('/tmp/target/.scannerwork/report-task.txt');
  });

  it('fails with a scrubbed message when the scanner exits non-zero', async () => {
    const run: CommandRunner = async () => ({ code: 3, stdout: '', stderr: `bad token ${TOKEN}` });
    const error = await runSonarScan(run, base, () => '').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SonarScanError);
    expect((error as Error).message).toContain('code 3');
    expect((error as Error).message).not.toContain(TOKEN);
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
    await expect(runSonarScan(run, { ...base, targetRepoPath: '/nonexistent-gulaam-target' })).rejects.toBeInstanceOf(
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
