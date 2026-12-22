import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  DEMO_GITHUB_REPO,
  DEMO_REMOTE_URL,
  DEMO_UPSTREAM,
  demoEnv,
  demoPaths,
  prepareDemoTarget,
  type DemoPaths,
} from '../src/cli/demo.js';
import { createCommandRunner } from '../src/integrations/commandRunner.js';
import { assertNotUpstream, normaliseRepoRef } from '../src/integrations/forkGuard.js';
import { GitCommandError } from '../src/integrations/errors.js';
import { fakeRunner } from './helpers/cliFakes.js';

const root = mkdtempSync(join(tmpdir(), 'gulaam-demo-'));
let counter = 0;

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function workspace(withModules = true): DemoPaths {
  counter += 1;
  const paths = demoPaths(join(root, `gulaam-${counter}`));
  mkdirSync(join(paths.fixtureDir, 'src'), { recursive: true });
  mkdirSync(join(paths.fixtureDir, 'reports'), { recursive: true });
  writeFileSync(join(paths.fixtureDir, 'package.json'), '{"name":"fixture"}');
  writeFileSync(join(paths.fixtureDir, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(paths.fixtureDir, '.gitignore'), 'node_modules\nreports\n');
  writeFileSync(join(paths.fixtureDir, 'reports', 'stale.json'), '{}');
  if (withModules) {
    mkdirSync(join(paths.fixtureDir, 'node_modules', 'dep'), { recursive: true });
    writeFileSync(join(paths.fixtureDir, 'node_modules', 'dep', 'index.js'), '');
  }
  return paths;
}

const real = createCommandRunner();

async function git(paths: DemoPaths, args: string[]): Promise<string> {
  const result = await real('git', args, { cwd: paths.targetDir });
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
    expect(notes[0]).toContain('prepared the demo target');
  });

  it('links node_modules instead of copying it, and keeps it out of the commit', async () => {
    const paths = workspace();
    await prepareDemoTarget({ run: real, paths, note: () => undefined });

    expect(lstatSync(join(paths.targetDir, 'node_modules')).isSymbolicLink()).toBe(true);
    expect(await git(paths, ['ls-files'])).not.toContain('node_modules');
  });

  it('tells the user to npm install when the fixture has no node_modules', async () => {
    const paths = workspace(false);
    const notes: string[] = [];
    await prepareDemoTarget({ run: real, paths, note: (m) => void notes.push(m) });

    expect(notes.some((m) => m.includes('run `npm install` in fixtures/demo-target'))).toBe(true);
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
    await real('git', ['init', '-b', 'main'], { cwd: paths.targetDir });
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
