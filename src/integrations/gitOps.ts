import { existsSync, realpathSync } from 'fs';
import { isAbsolute, relative, resolve, sep } from 'path';
import type { CommandRunner } from './commandRunner.js';
import { GitCommandError, RecoveryRefusedError } from './errors.js';
import { normaliseRepoRef } from './forkGuard.js';

/** What clean-tree recovery must prove before it may run `reset --hard` and `clean -fd`. */
export interface RecoveryGuard {
  /** TARGET_GITHUB_REPO as `owner/repo`; the origin remote must match it. */
  githubRepo: string;
  /** Directory containing Gulaam's own package.json; recovery never touches it or anything containing it. */
  gulaamRoot: string;
}

function realPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : resolve(path);
}

function isSameOrInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export interface GitOps {
  isDirty(): Promise<boolean>;
  /**
   * Discards uncommitted and untracked (non-ignored) leftovers. Returns true when something was cleaned.
   * Throws RecoveryRefusedError, touching nothing, unless the repository is provably the target fork.
   */
  recoverCleanTree(): Promise<boolean>;
  currentBranch(): Promise<string>;
  branchExists(branch: string): Promise<boolean>;
  /** Checks out the branch, creating it from `base` (or HEAD) when missing. Returns true when created. */
  checkoutBranch(branch: string, base?: string): Promise<boolean>;
  /** Stages everything and commits. Returns the new sha, or undefined when there was nothing to commit. */
  commitAll(message: string): Promise<string | undefined>;
  /**
   * Every path the work tree differs in from HEAD: modified, added, deleted and untracked (non-ignored). A rename is
   * reported as both its old and its new path, so renaming a file out of a protected place cannot hide.
   */
  pendingPaths(): Promise<string[]>;
  headSha(): Promise<string>;
  /** The sha of the local branch (`refs/heads/<branch>`). Throws when it does not exist. */
  branchSha(branch: string): Promise<string>;
  remoteBranchExists(branch: string): Promise<boolean>;
  /** The sha `origin` has for the branch, or undefined when the remote has no such branch. */
  remoteBranchSha(branch: string): Promise<string | undefined>;
  push(branch: string): Promise<void>;
  changedFiles(base: string): Promise<string[]>;
  originUrl(): Promise<string>;
}

/** Removes leading and trailing '-' with index scans (linear, no regex backtracking). */
function trimDashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charAt(start) === '-') {
    start += 1;
  }
  while (end > start && value.charAt(end - 1) === '-') {
    end -= 1;
  }
  return value.slice(start, end);
}

export function slugify(value: string): string {
  const withoutExtension = value.replace(/\.[A-Za-z0-9]+$/, '');
  const collapsed = withoutExtension.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const slug = trimDashes(trimDashes(collapsed).slice(0, 60));
  return slug === '' ? 'item' : slug;
}

export function hardenBranchName(slug: string): string {
  return `gulaam/harden-${slugify(slug)}`;
}

export function createGitOps(run: CommandRunner, cwd: string, guard: RecoveryGuard): GitOps {
  async function git(args: string[]): Promise<string> {
    const result = await run('git', args, { cwd });
    if (result.code !== 0) {
      throw new GitCommandError(args, result.code, result.stderr);
    }
    return result.stdout;
  }

  async function isDirty(): Promise<boolean> {
    return (await git(['status', '--porcelain'])).trim() !== '';
  }

  /** (a) toplevel is the configured target path. Returns the real toplevel. */
  async function assertToplevelIsTarget(): Promise<string> {
    const result = await run('git', ['rev-parse', '--show-toplevel'], { cwd });
    const top = result.stdout.trim();
    if (result.code !== 0 || top === '') {
      throw new RecoveryRefusedError(`${cwd} is not inside a git work tree: ${result.stderr.trim()}`);
    }
    const toplevel = realPath(top);
    if (toplevel !== realPath(cwd)) {
      throw new RecoveryRefusedError(`git toplevel ${toplevel} is not the configured target path ${realPath(cwd)}`);
    }
    return toplevel;
  }

  /** (b) origin matches TARGET_GITHUB_REPO. The raw URL is never echoed (it may embed credentials). */
  async function assertOriginIsTarget(): Promise<void> {
    const result = await run('git', ['remote', 'get-url', 'origin'], { cwd });
    const origin = result.code === 0 ? normaliseRepoRef(result.stdout) : undefined;
    if (origin === undefined || origin.toLowerCase() !== guard.githubRepo.trim().toLowerCase()) {
      throw new RecoveryRefusedError(
        `origin remote of ${cwd} is ${origin ?? 'missing or not a GitHub URL'}, expected ${guard.githubRepo}`,
      );
    }
  }

  /** (c) the target is not Gulaam's own checkout, nor a directory containing it. */
  function assertNotGulaamItself(toplevel: string): void {
    if (isSameOrInside(toplevel, realPath(guard.gulaamRoot))) {
      throw new RecoveryRefusedError(`${toplevel} is, or contains, Gulaam's own checkout (${realPath(guard.gulaamRoot)})`);
    }
  }

  async function assertSafeToReset(): Promise<void> {
    const toplevel = await assertToplevelIsTarget();
    await assertOriginIsTarget();
    assertNotGulaamItself(toplevel);
  }

  async function recoverCleanTree(): Promise<boolean> {
    await assertSafeToReset();
    if (!(await isDirty())) {
      return false;
    }
    await git(['reset', '--hard', 'HEAD']);
    await git(['clean', '-fd']);
    return true;
  }

  async function currentBranch(): Promise<string> {
    return (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  }

  async function branchExists(branch: string): Promise<boolean> {
    const result = await run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd });
    return result.code === 0;
  }

  async function checkoutBranch(branch: string, base?: string): Promise<boolean> {
    if (await branchExists(branch)) {
      await git(['checkout', branch]);
      return false;
    }
    await git(base === undefined ? ['checkout', '-b', branch] : ['checkout', '-b', branch, base]);
    return true;
  }

  async function headSha(): Promise<string> {
    return (await git(['rev-parse', 'HEAD'])).trim();
  }

  async function commitAll(message: string): Promise<string | undefined> {
    await git(['add', '-A']);
    if (!(await isDirty())) {
      return undefined;
    }
    await git(['commit', '-m', message]);
    return headSha();
  }

  function splitNul(output: string): string[] {
    return output.split('\0').filter((path) => path !== '');
  }

  async function pendingPaths(): Promise<string[]> {
    const tracked = await git(['diff', '--name-only', '--no-renames', '-z', 'HEAD']);
    const untracked = await git(['ls-files', '--others', '--exclude-standard', '-z']);
    return [...new Set([...splitNul(tracked), ...splitNul(untracked)])];
  }

  async function remoteBranchExists(branch: string): Promise<boolean> {
    return (await git(['ls-remote', '--heads', 'origin', branch])).trim() !== '';
  }

  async function branchSha(branch: string): Promise<string> {
    return (await git(['rev-parse', '--verify', `refs/heads/${branch}`])).trim();
  }

  async function remoteBranchSha(branch: string): Promise<string | undefined> {
    const wanted = `refs/heads/${branch}`;
    const lines = (await git(['ls-remote', '--heads', 'origin', wanted])).split('\n');
    for (const line of lines) {
      const [sha, ref] = line.trim().split('\t');
      if (ref === wanted && sha !== undefined && sha !== '') {
        return sha;
      }
    }
    return undefined;
  }

  /** A normal push: a remote branch that has moved on makes git refuse, and that refusal is thrown. Never forced. */
  async function push(branch: string): Promise<void> {
    await git(['push', 'origin', branch]);
  }

  async function changedFiles(base: string): Promise<string[]> {
    const out = await git(['diff', '--name-only', `${base}...HEAD`]);
    return out.split('\n').filter((line) => line.trim() !== '');
  }

  async function originUrl(): Promise<string> {
    return (await git(['remote', 'get-url', 'origin'])).trim();
  }

  return {
    isDirty,
    recoverCleanTree,
    currentBranch,
    branchExists,
    checkoutBranch,
    commitAll,
    pendingPaths,
    headSha,
    branchSha,
    remoteBranchExists,
    remoteBranchSha,
    push,
    changedFiles,
    originUrl,
  };
}
