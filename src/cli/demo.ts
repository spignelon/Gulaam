import { cpSync, existsSync, lstatSync, rmSync, unlinkSync } from 'fs';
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

function isUnset(value: string | undefined): boolean {
  return value === undefined || value.trim() === '';
}

/**
 * True when the demo has no quota setting to go by: neither the environment nor .env (already loaded into `env`) sets
 * QUOTA_SOURCE, and there is no OPENROUTER_API_KEY to read a live quota with. A first-time user then runs unlimited
 * instead of failing the budget preflight. An explicit QUOTA_SOURCE always wins.
 */
export function demoUsesUnlimitedQuota(env: Record<string, string | undefined>): boolean {
  return isUnset(env.QUOTA_SOURCE) && isUnset(env.OPENROUTER_API_KEY);
}

export const DEMO_UNLIMITED_QUOTA_NOTE =
  'demo: neither QUOTA_SOURCE nor OPENROUTER_API_KEY is set, so QUOTA_SOURCE=unlimited (no quota pre-check; only real provider errors stop work)';

/** The environment the demo runs with: local mode, the throwaway target, one item per cycle. */
export function demoEnv(env: Record<string, string | undefined>, paths: DemoPaths): Record<string, string | undefined> {
  return {
    ...env,
    ...(demoUsesUnlimitedQuota(env) ? { QUOTA_SOURCE: 'unlimited' } : {}),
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

const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

function assertFixtureExists(deps: PrepareDemoDeps): void {
  const { fixtureDir } = deps.paths;
  if (!existsSync(join(fixtureDir, 'package.json'))) {
    throw new Error(`demo fixture not found at ${fixtureDir}`);
  }
}

/**
 * Installs the copy's own dependencies (Vitest, Stryker) from its lockfile, inside the copy. They are never linked to
 * fixtures/demo-target/node_modules: Vite writes .vite-temp through a link, outside Tirion's workspace, and Tirion's
 * sandbox would stop every run on that write.
 */
async function installDependencies(deps: PrepareDemoDeps): Promise<void> {
  const { targetDir } = deps.paths;
  deps.note(`installing the demo target dependencies with \`npm ci\` in ${targetDir}`);
  const result = await deps.run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: targetDir, timeoutMs: INSTALL_TIMEOUT_MS });
  if (result.code !== 0) {
    const output = (result.stderr === '' ? result.stdout : result.stderr).trim().slice(-500);
    throw new Error(`npm ci in ${targetDir} exited with code ${result.code}${output === '' ? '' : `: ${output}`}; the demo cannot run without its dependencies`);
  }
  deps.note('installed the demo target dependencies with `npm ci`');
}

/** Installs when node_modules is missing, and replaces a link left by an earlier version of the demo with a real install. */
async function ensureDependencies(deps: PrepareDemoDeps): Promise<void> {
  const modules = join(deps.paths.targetDir, 'node_modules');
  if (lstatSync(modules, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
    unlinkSync(modules);
    deps.note('removed a node_modules link from an earlier demo run; installing a real copy instead');
  }
  if (!existsSync(modules)) {
    await installDependencies(deps);
  }
}

function copyFixture(deps: PrepareDemoDeps): void {
  const { fixtureDir, targetDir } = deps.paths;
  rmSync(targetDir, { recursive: true, force: true });
  cpSync(fixtureDir, targetDir, { recursive: true, filter: (source) => !NOT_COPIED.has(basename(source)) });
}

/**
 * Makes runs/demo/target: a fresh git repository (branch main, one baseline commit, a placeholder origin) holding a
 * copy of fixtures/demo-target. Safe to call on every start: a finished copy is reused, which is what lets a killed
 * demo resume; a half-made one is rebuilt.
 */
export async function prepareDemoTarget(deps: PrepareDemoDeps): Promise<void> {
  if (await isPrepared(deps)) {
    deps.note(`reusing the demo target at ${deps.paths.targetDir}`);
    await ensureDependencies(deps);
    return;
  }
  assertFixtureExists(deps);
  copyFixture(deps);
  await ensureDependencies(deps);
  await git(deps, ['init', '-b', 'main']);
  await git(deps, ['config', 'user.name', 'Gulaam Demo']);
  await git(deps, ['config', 'user.email', 'demo@gulaam.invalid']);
  await git(deps, ['config', 'commit.gpgsign', 'false']);
  await git(deps, ['remote', 'add', 'origin', DEMO_REMOTE_URL]);
  await git(deps, ['add', '-A']);
  await git(deps, ['commit', '-m', 'chore: demo target baseline']);
  deps.note(`prepared the demo target at ${deps.paths.targetDir} from fixtures/demo-target`);
}
