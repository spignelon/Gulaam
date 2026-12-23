import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  DEMO_GITHUB_REPO,
  DEMO_REMOTE_URL,
  DEMO_UPSTREAM,
  demoEnv,
  demoPaths,
  demoUsesUnlimitedQuota,
  prepareDemoTarget,
  type DemoPaths,
} from '../src/cli/demo.js';
import { createCommandRunner, type CommandRunner } from '../src/integrations/commandRunner.js';
import { assertNotUpstream, normaliseRepoRef } from '../src/integrations/forkGuard.js';
import { GitCommandError } from '../src/integrations/errors.js';
import { fakeRunner } from './helpers/cliFakes.js';

const root = mkdtempSync(join(tmpdir(), 'gulaam-demo-'));
let counter = 0;

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function workspace(): DemoPaths {
  counter += 1;
  const paths = demoPaths(join(root, `gulaam-${counter}`));
  mkdirSync(join(paths.fixtureDir, 'src'), { recursive: true });
  mkdirSync(join(paths.fixtureDir, 'reports'), { recursive: true });
  writeFileSync(join(paths.fixtureDir, 'package.json'), '{"name":"fixture"}');
  writeFileSync(join(paths.fixtureDir, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(paths.fixtureDir, '.gitignore'), 'node_modules\nreports\n');
  writeFileSync(join(paths.fixtureDir, 'package-lock.json'), '{"lockfileVersion":3}');
  writeFileSync(join(paths.fixtureDir, 'reports', 'stale.json'), '{}');
  mkdirSync(join(paths.fixtureDir, 'node_modules', 'dep'), { recursive: true });
  writeFileSync(join(paths.fixtureDir, 'node_modules', 'dep', 'index.js'), 'fixture');
  return paths;
}

const realGit = createCommandRunner();

interface RunnerCall {
  cmd: string;
  args: readonly string[];
  cwd: string | undefined;
}

/** Real git, and a stand-in for `npm ci` that leaves a node_modules (with one file) in the directory it ran in. */
function runnerWithNpm(npm: { code?: number; stdout?: string; stderr?: string } = {}): { run: CommandRunner; calls: RunnerCall[] } {
  const calls: RunnerCall[] = [];
  const run: CommandRunner = async (cmd, args, opts) => {
    calls.push({ cmd, args, cwd: opts?.cwd });
    if (cmd !== 'npm') {
      return realGit(cmd, args, opts);
    }
    const code = npm.code ?? 0;
    if (code === 0 && opts?.cwd !== undefined) {
      mkdirSync(join(opts.cwd, 'node_modules', 'dep'), { recursive: true });
      writeFileSync(join(opts.cwd, 'node_modules', 'dep', 'index.js'), '');
    }
    return { code, stdout: npm.stdout ?? 'added 127 packages', stderr: npm.stderr ?? '' };
  };
  return { run, calls };
}

const real = runnerWithNpm().run;

async function git(paths: DemoPaths, args: string[]): Promise<string> {
  const result = await realGit('git', args, { cwd: paths.targetDir });
  expect(result.code, result.stderr).toBe(0);
  return result.stdout.trim();
}

describe('demoPaths and demoEnv', () => {
  it('keeps the demo apart from the real shift: its own runs directory and a copy of the fixture', () => {
    expect(demoPaths('/g')).toEqual({
      runsDir: '/g/runs/demo',
      targetDir: '/g/runs/demo/target',
      fixtureDir: '/g/fixtures/demo-target',
    });
  });

  it('runs in local mode against the throwaway target, with a fork guard that passes without touching GitHub', () => {
    const env = demoEnv({ TIRION_PROVIDER_PROFILE: 'shift', RUN_MODE: 'real', TARGET_GITHUB_REPO: 'real/fork' }, demoPaths('/g'));

    expect(env).toMatchObject({
      TIRION_PROVIDER_PROFILE: 'shift',
      RUN_MODE: 'local',
      TARGET_REPO_PATH: '/g/runs/demo/target',
      TARGET_GITHUB_REPO: DEMO_GITHUB_REPO,
      TARGET_UPSTREAM: DEMO_UPSTREAM,
      TARGET_BASE_BRANCH: 'main',
      MAX_ITEMS_PER_CYCLE: '1',
    });
    expect(() => assertNotUpstream({ targetGithubRepo: DEMO_GITHUB_REPO, targetUpstream: DEMO_UPSTREAM })).not.toThrow();
    expect(normaliseRepoRef(DEMO_REMOTE_URL)).toBe(DEMO_GITHUB_REPO);
  });
});

describe('the demo quota default', () => {
  const paths = demoPaths('/g');

  it('uses QUOTA_SOURCE=unlimited when neither QUOTA_SOURCE nor OPENROUTER_API_KEY is set (an empty value counts as unset)', () => {
    for (const env of [{}, { QUOTA_SOURCE: '', OPENROUTER_API_KEY: '  ' }]) {
      expect(demoUsesUnlimitedQuota(env)).toBe(true);
      expect(demoEnv(env, paths).QUOTA_SOURCE).toBe('unlimited');
    }
  });

  it('lets an explicit QUOTA_SOURCE win, whatever it is', () => {
    for (const source of ['static', 'openrouter-key', 'unlimited']) {
      expect(demoUsesUnlimitedQuota({ QUOTA_SOURCE: source })).toBe(false);
      expect(demoEnv({ QUOTA_SOURCE: source }, paths).QUOTA_SOURCE).toBe(source);
    }
  });

  it('keeps the live quota when there is an OpenRouter key', () => {
    const env = demoEnv({ OPENROUTER_API_KEY: 'test-token-placeholder' }, paths);
    expect(env.QUOTA_SOURCE).toBeUndefined();
    expect(demoUsesUnlimitedQuota({ OPENROUTER_API_KEY: 'test-token-placeholder' })).toBe(false);
  });
});

describe('prepareDemoTarget', () => {
  it('copies the fixture into a fresh git repository on main with one baseline commit and a placeholder origin', async () => {
    const paths = workspace();
    const notes: string[] = [];
    await prepareDemoTarget({ run: real, paths, note: (m) => void notes.push(m) });

    expect(readFileSync(join(paths.targetDir, 'src', 'a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(existsSync(join(paths.targetDir, 'reports'))).toBe(false);
    expect(await git(paths, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('main');
    expect(await git(paths, ['rev-list', '--count', 'HEAD'])).toBe('1');
    expect(await git(paths, ['remote', 'get-url', 'origin'])).toBe(DEMO_REMOTE_URL);
    expect(await git(paths, ['status', '--porcelain'])).toBe('');
    expect(notes.at(-1)).toContain('prepared the demo target');
  });

  it('installs the dependencies inside the copy with npm ci, never linking to the fixture node_modules, and keeps them out of the commit', async () => {
    const paths = workspace();
    const notes: string[] = [];
    const { run, calls } = runnerWithNpm();
    await prepareDemoTarget({ run, paths, note: (m) => void notes.push(m) });

    expect(calls.filter((c) => c.cmd === 'npm')).toEqual([
      { cmd: 'npm', args: ['ci', '--no-audit', '--no-fund'], cwd: paths.targetDir },
    ]);
    const modules = join(paths.targetDir, 'node_modules');
    expect(lstatSync(modules).isSymbolicLink()).toBe(false);
    expect(lstatSync(modules).isDirectory()).toBe(true);
    expect(existsSync(join(paths.targetDir, 'package-lock.json'))).toBe(true);
    expect(notes.some((m) => m.includes('installing the demo target dependencies with `npm ci`'))).toBe(true);
    expect(notes.some((m) => m.includes('installed the demo target dependencies'))).toBe(true);
    expect(await git(paths, ['ls-files'])).not.toContain('node_modules');
  });

  it('leaves the fixture node_modules untouched', async () => {
    const paths = workspace();
    await prepareDemoTarget({ run: real, paths, note: () => undefined });

    expect(readFileSync(join(paths.fixtureDir, 'node_modules', 'dep', 'index.js'), 'utf8')).toBe('fixture');
    expect(readFileSync(join(paths.targetDir, 'node_modules', 'dep', 'index.js'), 'utf8')).toBe('');
  });

  it('fails clearly with the tail of the npm output, and no git repository, when npm ci fails', async () => {
    const paths = workspace();
    const { run, calls } = runnerWithNpm({ code: 1, stderr: 'npm error code EUSAGE' });

    await expect(prepareDemoTarget({ run, paths, note: () => undefined })).rejects.toThrow(
      'exited with code 1: npm error code EUSAGE; the demo cannot run without its dependencies',
    );
    expect(existsSync(join(paths.targetDir, '.git'))).toBe(false);
    expect(calls.some((c) => c.cmd === 'git')).toBe(false);
  });

  it('falls back to stdout for the npm failure text, and says nothing more when there is none', async () => {
    const noisy = runnerWithNpm({ code: 1, stdout: 'from stdout', stderr: '' });
    const silent = runnerWithNpm({ code: 2, stdout: '', stderr: '' });

    await expect(prepareDemoTarget({ run: noisy.run, paths: workspace(), note: () => undefined })).rejects.toThrow('code 1: from stdout');
    await expect(prepareDemoTarget({ run: silent.run, paths: workspace(), note: () => undefined })).rejects.toThrow(/code 2; the demo cannot run/);
  });

  it('replaces a node_modules link left by an earlier demo run with a real install, when reusing the copy', async () => {
    const paths = workspace();
    await prepareDemoTarget({ run: real, paths, note: () => undefined });
    rmSync(join(paths.targetDir, 'node_modules'), { recursive: true, force: true });
    symlinkSync(join(paths.fixtureDir, 'node_modules'), join(paths.targetDir, 'node_modules'), 'dir');
    const notes: string[] = [];
    const { run, calls } = runnerWithNpm();
    await prepareDemoTarget({ run, paths, note: (m) => void notes.push(m) });

    expect(lstatSync(join(paths.targetDir, 'node_modules')).isSymbolicLink()).toBe(false);
    expect(calls.filter((c) => c.cmd === 'npm')).toHaveLength(1);
    expect(notes.some((m) => m.includes('removed a node_modules link'))).toBe(true);
    expect(existsSync(join(paths.fixtureDir, 'node_modules', 'dep', 'index.js'))).toBe(true);
  });

  it('does not run npm again when reusing a copy that already has its own node_modules', async () => {
    const paths = workspace();
    await prepareDemoTarget({ run: real, paths, note: () => undefined });
    const { run, calls } = runnerWithNpm();
    await prepareDemoTarget({ run, paths, note: () => undefined });

    expect(calls.some((c) => c.cmd === 'npm')).toBe(false);
  });

  it('does not install anything for a fixture that does not exist', async () => {
    const paths = demoPaths(join(root, 'nowhere-else'));
    const { run, calls } = fakeRunner();

    await expect(prepareDemoTarget({ run, paths, note: () => undefined })).rejects.toThrow('demo fixture not found');
    expect(calls).toEqual([]);
  });

  it('reuses a finished copy, which is what lets a killed demo resume', async () => {
    const paths = workspace();
    await prepareDemoTarget({ run: real, paths, note: () => undefined });
    writeFileSync(join(paths.targetDir, 'src', 'work-in-progress.ts'), 'x');
    const notes: string[] = [];
    await prepareDemoTarget({ run: real, paths, note: (m) => void notes.push(m) });

    expect(notes[0]).toContain('reusing the demo target');
    expect(existsSync(join(paths.targetDir, 'src', 'work-in-progress.ts'))).toBe(true);
  });

  it('rebuilds a copy that was interrupted before its baseline commit', async () => {
    const paths = workspace();
    mkdirSync(paths.targetDir, { recursive: true });
    await realGit('git', ['init', '-b', 'main'], { cwd: paths.targetDir });
    await prepareDemoTarget({ run: real, paths, note: () => undefined });

    expect(await git(paths, ['rev-list', '--count', 'HEAD'])).toBe('1');
  });

  it('fails clearly when the fixture is missing', async () => {
    const paths = demoPaths(join(root, 'nowhere'));

    await expect(prepareDemoTarget({ run: real, paths, note: () => undefined })).rejects.toThrow('demo fixture not found');
  });

  it('fails with the git error when a git command fails', async () => {
    const paths = workspace();
    const { run } = fakeRunner({ 'git init -b main': { code: 1, stderr: 'no git here' } });

    await expect(prepareDemoTarget({ run, paths, note: () => undefined })).rejects.toThrow(GitCommandError);
  });
});
