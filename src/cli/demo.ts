import { cpSync, existsSync, rmSync, symlinkSync } from 'fs';
import { basename, join } from 'path';
import type { CommandRunner } from '../integrations/commandRunner.js';
import { GitCommandError } from '../integrations/errors.js';

/** Never contacted: RUN_MODE=local pushes nothing. They only satisfy the fork guard and the origin check. */
export const DEMO_GITHUB_REPO = 'gulaam-demo/demo-target';
export const DEMO_UPSTREAM = 'gulaam-demo-upstream/demo-target';
export const DEMO_REMOTE_URL = `https://github.com/${DEMO_GITHUB_REPO}.git`;
export const DEMO_HOURS = 1;
export const DEMO_CYCLE_MINUTES = 1;

const NOT_COPIED = new Set(['node_modules', 'reports', 'coverage', '.stryker-tmp', '.git']);

export interface DemoPaths {
  /** runs/demo: the demo's own log, manifest, checkpoints and ledger, apart from the real shift's runs/. */
  runsDir: string;
  /** A throwaway git repository copied from the fixture, because Gulaam branches and commits in its target. */
  targetDir: string;
  fixtureDir: string;
}

export function demoPaths(gulaamRoot: string): DemoPaths {
  const runsDir = join(gulaamRoot, 'runs', 'demo');
  return { runsDir, targetDir: join(runsDir, 'target'), fixtureDir: join(gulaamRoot, 'fixtures', 'demo-target') };
}

/** The environment the demo runs with: local mode, the throwaway target, one item per cycle. */
export function demoEnv(env: Record<string, string | undefined>, paths: DemoPaths): Record<string, string | undefined> {
  return {
    ...env,
    RUN_MODE: 'local',
    TARGET_REPO_PATH: paths.targetDir,
    TARGET_GITHUB_REPO: DEMO_GITHUB_REPO,
    TARGET_UPSTREAM: DEMO_UPSTREAM,
    TARGET_BASE_BRANCH: 'main',
    TARGET_EXCLUDE_GLOBS: '',
    MAX_ITEMS_PER_CYCLE: '1',
  };
}

export interface PrepareDemoDeps {
  run: CommandRunner;
  paths: DemoPaths;
  note: (message: string) => void;
}

async function git(deps: PrepareDemoDeps, args: string[]): Promise<void> {
  const result = await deps.run('git', args, { cwd: deps.paths.targetDir });
  if (result.code !== 0) {
    throw new GitCommandError(args, result.code, result.stderr);
  }
}

async function isPrepared(deps: PrepareDemoDeps): Promise<boolean> {
  const { targetDir } = deps.paths;
  if (!existsSync(join(targetDir, '.git'))) {
    return false;
  }
  return (await deps.run('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: targetDir })).code === 0;
}

function copyFixture(deps: PrepareDemoDeps): void {
  const { fixtureDir, targetDir } = deps.paths;
  if (!existsSync(join(fixtureDir, 'package.json'))) {
    throw new Error(`demo fixture not found at ${fixtureDir}`);
  }
  rmSync(targetDir, { recursive: true, force: true });
  cpSync(fixtureDir, targetDir, { recursive: true, filter: (source) => !NOT_COPIED.has(basename(source)) });
  const modules = join(fixtureDir, 'node_modules');
  if (existsSync(modules)) {
    symlinkSync(modules, join(targetDir, 'node_modules'), 'dir');
  } else {
    deps.note('fixtures/demo-target/node_modules is missing: run `npm install` in fixtures/demo-target first');
  }
}

/**
 * Makes runs/demo/target: a fresh git repository (branch main, one baseline commit, a placeholder origin) holding a
 * copy of fixtures/demo-target. Safe to call on every start: a finished copy is reused, which is what lets a killed
 * demo resume; a half-made one is rebuilt.
 */
export async function prepareDemoTarget(deps: PrepareDemoDeps): Promise<void> {
  if (await isPrepared(deps)) {
    deps.note(`reusing the demo target at ${deps.paths.targetDir}`);
    return;
  }
  copyFixture(deps);
  await git(deps, ['init', '-b', 'main']);
  await git(deps, ['config', 'user.name', 'Gulaam Demo']);
  await git(deps, ['config', 'user.email', 'demo@gulaam.invalid']);
  await git(deps, ['config', 'commit.gpgsign', 'false']);
  await git(deps, ['remote', 'add', 'origin', DEMO_REMOTE_URL]);
  await git(deps, ['add', '-A']);
  await git(deps, ['commit', '-m', 'chore: demo target baseline']);
  deps.note(`prepared the demo target at ${deps.paths.targetDir} from fixtures/demo-target`);
}
