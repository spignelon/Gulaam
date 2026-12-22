import type { GulaamConfig } from '../config.js';
import type { CommandRunner } from './commandRunner.js';
import { ForkGuardError, GitHubCommandError } from './errors.js';

export type ForkGuardConfig = Pick<
  GulaamConfig,
  'targetGithubRepo' | 'targetUpstream' | 'targetRepoPath' | 'runMode'
>;

const REMOTE_PATTERN = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i;

function same(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** `https://github.com/o/r.git`, `git@github.com:o/r.git` and `o/r` all become `o/r`. */
export function normaliseRepoRef(value: string): string | undefined {
  const trimmed = value.trim();
  if (/^[^/\s:@]+\/[^/\s:@]+$/.test(trimmed)) {
    return trimmed.replace(/\.git$/, '');
  }
  const match = trimmed.match(REMOTE_PATTERN);
  return match === null ? undefined : `${match[1]}/${match[2]}`;
}

export function repoOwner(repo: string): string {
  return repo.split('/')[0] ?? '';
}

export function assertNotUpstream(config: Pick<ForkGuardConfig, 'targetGithubRepo' | 'targetUpstream'>): void {
  if (config.targetGithubRepo.trim() === '') {
    throw new ForkGuardError('TARGET_GITHUB_REPO is empty');
  }
  if (same(config.targetGithubRepo, config.targetUpstream)) {
    throw new ForkGuardError(`TARGET_GITHUB_REPO (${config.targetGithubRepo}) is the upstream; refusing to run`);
  }
  if (same(repoOwner(config.targetGithubRepo), repoOwner(config.targetUpstream))) {
    throw new ForkGuardError(`TARGET_GITHUB_REPO (${config.targetGithubRepo}) is owned by the upstream organisation`);
  }
}

async function ghOutput(run: CommandRunner, args: string[]): Promise<string> {
  const result = await run('gh', args, {});
  if (result.code !== 0) {
    throw new GitHubCommandError(args, result.code, result.stderr);
  }
  return result.stdout;
}

async function assertOrigin(run: CommandRunner, config: ForkGuardConfig): Promise<void> {
  const result = await run('git', ['remote', 'get-url', 'origin'], { cwd: config.targetRepoPath });
  if (result.code !== 0) {
    throw new ForkGuardError(`cannot read the origin remote of ${config.targetRepoPath}: ${result.stderr.trim()}`);
  }
  const origin = normaliseRepoRef(result.stdout);
  if (origin === undefined || !same(origin, config.targetGithubRepo)) {
    throw new ForkGuardError(
      `origin of ${config.targetRepoPath} is "${result.stdout.trim()}", expected ${config.targetGithubRepo}`,
    );
  }
}

function parseOwnerLogin(stdout: string, args: string[]): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new GitHubCommandError(args, 0, '', 'output is not valid JSON');
  }
  const owner = (parsed as { owner?: { login?: unknown } } | null)?.owner;
  if (typeof owner?.login !== 'string' || owner.login === '') {
    throw new GitHubCommandError(args, 0, '', 'output has no owner.login');
  }
  return owner.login;
}

async function assertOwnership(run: CommandRunner, config: ForkGuardConfig): Promise<void> {
  const login = (await ghOutput(run, ['api', 'user', '--jq', '.login'])).trim();
  if (login === '') {
    throw new ForkGuardError('gh did not report an authenticated user');
  }
  const repoArgs = ['repo', 'view', config.targetGithubRepo, '--json', 'owner,name,isFork,parent'];
  const owner = parseOwnerLogin(await ghOutput(run, repoArgs), repoArgs);
  if (!same(owner, login) || !same(repoOwner(config.targetGithubRepo), login)) {
    throw new ForkGuardError(
      `TARGET_GITHUB_REPO (${config.targetGithubRepo}) is not owned by the authenticated gh user (${login})`,
    );
  }
}

/**
 * Refuses to start unless the target is our own fork. In local mode only the checks that need no
 * GitHub access run (upstream and origin).
 */
export async function assertForkSafe(run: CommandRunner, config: ForkGuardConfig): Promise<void> {
  assertNotUpstream(config);
  await assertOrigin(run, config);
  if (config.runMode === 'real') {
    await assertOwnership(run, config);
  }
}
