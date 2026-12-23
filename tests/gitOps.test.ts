import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createCommandRunner } from '../src/integrations/commandRunner.js';
import { GitCommandError } from '../src/integrations/errors.js';
import { RecoveryRefusedError } from '../src/integrations/errors.js';
import { createGitOps, hardenBranchName, slugify, type GitOps, type RecoveryGuard } from '../src/integrations/gitOps.js';

const root = mkdtempSync(join(tmpdir(), 'gulaam-git-'));
let counter = 0;
let repo = '';
let remote = '';
let ops: GitOps;
let gulaamRoot = '';
const GITHUB_REPO = 'me/gulaam-target';

function guardFor(overrides: Partial<RecoveryGuard> = {}): RecoveryGuard {
  return { githubRepo: GITHUB_REPO, gulaamRoot, ...overrides };
}

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
}

beforeEach(() => {
  counter += 1;
  const dir = join(root, `case-${counter}`);
  repo = join(dir, 'repo');
  // The path contains github.com/<owner>/<repo>.git so the fork guard's normalisation recognises it.
  remote = join(dir, 'github.com', 'me', 'gulaam-target.git');
  gulaamRoot = join(dir, 'gulaam');
  mkdirSync(gulaamRoot, { recursive: true });
  writeFileSync(join(gulaamRoot, 'package.json'), '{}');
  mkdirSync(repo, { recursive: true });
  mkdirSync(remote, { recursive: true });
  sh(remote, 'init', '--bare', '-b', 'main');
  sh(repo, 'init', '-b', 'main');
  sh(repo, 'config', 'user.name', 'Gulaam Test');
  sh(repo, 'config', 'user.email', 'gulaam@example.invalid');
  sh(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-m', 'init');
  sh(repo, 'remote', 'add', 'origin', remote);
  ops = createGitOps(createCommandRunner(), repo, guardFor());
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('slugify / hardenBranchName', () => {
  it('builds a safe branch slug', () => {
    expect(slugify('src/Foo Bar/baz.ts')).toBe('src-foo-bar-baz');
    expect(slugify('***')).toBe('item');
    expect(slugify('a'.repeat(100))).toHaveLength(60);
    expect(hardenBranchName('src/x.ts')).toBe('gulaam/harden-src-x');
  });

  it('trims leading and trailing dashes and separators', () => {
    expect(slugify('---abc---')).toBe('abc');
    expect(slugify('///a//b///')).toBe('a-b');
    expect(slugify('-'.repeat(50) + 'x' + '-'.repeat(50))).toBe('x');
  });

  it('trims a dash left at the cut when truncating to 60 characters', () => {
    const slug = slugify(`${'a'.repeat(59)}-bcd`);
    expect(slug).toBe('a'.repeat(59));
    expect(slugify('a'.repeat(59) + '-'.repeat(30) + 'b')).toBe('a'.repeat(59));
  });

  it('falls back to "item" for all-dash input, including a 10k-character string, quickly', () => {
    for (const input of ['-'.repeat(10_000), '-'.repeat(10_000) + '!', '!'.repeat(10_000)]) {
      const started = performance.now();
      expect(slugify(input)).toBe('item');
      expect(performance.now() - started).toBeLessThan(250);
    }
    const started = performance.now();
    expect(slugify('-'.repeat(10_000) + 'x' + '-'.repeat(10_000))).toBe('x');
    expect(performance.now() - started).toBeLessThan(250);
  });
});

describe('branches and commits', () => {
  it('creates a branch from base, then checks the same branch out again', async () => {
    expect(await ops.checkoutBranch('gulaam/harden-x', 'main')).toBe(true);
    expect(await ops.currentBranch()).toBe('gulaam/harden-x');
    expect(await ops.branchExists('gulaam/harden-x')).toBe(true);
    await ops.checkoutBranch('main');
    expect(await ops.checkoutBranch('gulaam/harden-x', 'main')).toBe(false);
    expect(await ops.currentBranch()).toBe('gulaam/harden-x');
    expect(await ops.branchExists('gulaam/missing')).toBe(false);
  });

  it('creates a branch from HEAD when no base is given', async () => {
    expect(await ops.checkoutBranch('feature')).toBe(true);
  });

  it('commits changes once and reports nothing to commit afterwards', async () => {
    await ops.checkoutBranch('gulaam/harden-x', 'main');
    writeFileSync(join(repo, 'b.txt'), 'two\n');
    const sha = await ops.commitAll('test: add b');
    expect(sha).toBe(await ops.headSha());
    expect(sh(repo, 'log', '-1', '--format=%s').trim()).toBe('test: add b');
    expect(await ops.commitAll('test: nothing')).toBeUndefined();
    expect(await ops.changedFiles('main')).toEqual(['b.txt']);
  });

  it('lists modified, added, deleted, renamed (both paths) and untracked paths, but nothing when clean', async () => {
    expect(await ops.pendingPaths()).toEqual([]);
    writeFileSync(join(repo, 'src one.ts'), 'export const a = 1;\n');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-m', 'add source');
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    sh(repo, 'mv', 'src one.ts', 'moved.test.ts');
    writeFileSync(join(repo, 'new.txt'), 'new\n');
    expect([...(await ops.pendingPaths())].sort()).toEqual(['a.txt', 'moved.test.ts', 'new.txt', 'src one.ts']);
    await ops.commitAll('test: all');
    rmSync(join(repo, 'a.txt'));
    expect(await ops.pendingPaths()).toEqual(['a.txt']);
  });

  it('fails with GitCommandError on a git error', async () => {
    await expect(ops.checkoutBranch('x', 'no-such-base')).rejects.toBeInstanceOf(GitCommandError);
  });
});

describe('dirty-tree recovery', () => {
  it('reports a clean tree as untouched', async () => {
    expect(await ops.isDirty()).toBe(false);
    expect(await ops.recoverCleanTree()).toBe(false);
  });

  it('discards modified, staged and untracked leftovers but keeps committed work', async () => {
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    writeFileSync(join(repo, 'staged.txt'), 'staged\n');
    sh(repo, 'add', 'staged.txt');
    mkdirSync(join(repo, 'junk'));
    writeFileSync(join(repo, 'junk', 'x.txt'), 'x');
    expect(await ops.isDirty()).toBe(true);
    expect(await ops.recoverCleanTree()).toBe(true);
    expect(await ops.isDirty()).toBe(false);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\n');
    expect(existsSync(join(repo, 'staged.txt'))).toBe(false);
    expect(existsSync(join(repo, 'junk'))).toBe(false);
  });
});

describe('dirty-tree recovery refusals', () => {
  function dirty(): string {
    const file = join(repo, 'a.txt');
    writeFileSync(file, 'precious\n');
    writeFileSync(join(repo, 'untracked.txt'), 'keep me');
    return file;
  }

  function expectUntouched(): void {
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('precious\n');
    expect(readFileSync(join(repo, 'untracked.txt'), 'utf8')).toBe('keep me');
  }

  it('refuses when the git toplevel is not the configured target path (a subdirectory)', async () => {
    dirty();
    const sub = join(repo, 'sub');
    mkdirSync(sub);
    const subOps = createGitOps(createCommandRunner(), sub, guardFor());
    await expect(subOps.recoverCleanTree()).rejects.toThrow(/not the configured target path/);
    expectUntouched();
  });

  it('refuses when the target path is not a git work tree', async () => {
    const plain = join(root, `plain-${counter}`);
    mkdirSync(plain, { recursive: true });
    const plainOps = createGitOps(createCommandRunner(), plain, guardFor());
    await expect(plainOps.recoverCleanTree()).rejects.toBeInstanceOf(RecoveryRefusedError);
  });

  it('refuses when origin is a different repository, including the upstream', async () => {
    dirty();
    sh(repo, 'remote', 'set-url', 'origin', 'https://github.com/Comfy-Org/comfy-typescript-sdk.git');
    await expect(ops.recoverCleanTree()).rejects.toThrow(/expected me\/gulaam-target/);
    expectUntouched();
  });

  it('refuses without echoing credentials when origin is not a GitHub URL', async () => {
    dirty();
    sh(repo, 'remote', 'set-url', 'origin', '/some/local/path');
    const error = await ops.recoverCleanTree().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RecoveryRefusedError);
    expect((error as Error).message).toContain('missing or not a GitHub URL');
    expectUntouched();
  });

  it('refuses when there is no origin remote', async () => {
    dirty();
    sh(repo, 'remote', 'remove', 'origin');
    await expect(ops.recoverCleanTree()).rejects.toBeInstanceOf(RecoveryRefusedError);
    expectUntouched();
  });

  it('refuses when the target is the directory containing Gulaam itself', async () => {
    dirty();
    const self = createGitOps(createCommandRunner(), repo, guardFor({ gulaamRoot: repo }));
    await expect(self.recoverCleanTree()).rejects.toThrow(/Gulaam's own checkout/);
    expectUntouched();
  });

  it('refuses when Gulaam lives inside the target repository', async () => {
    dirty();
    const nested = join(repo, 'tools', 'gulaam');
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, 'package.json'), '{}');
    const outer = createGitOps(createCommandRunner(), repo, guardFor({ gulaamRoot: nested }));
    await expect(outer.recoverCleanTree()).rejects.toBeInstanceOf(RecoveryRefusedError);
    expectUntouched();
  });

  it('compares real paths, so a symlink to the target is accepted', async () => {
    const link = join(root, `link-${counter}`);
    symlinkSync(repo, link);
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    const linked = createGitOps(createCommandRunner(), link, guardFor());
    expect(await linked.recoverCleanTree()).toBe(true);
  });
});

describe('remote', () => {
  it('pushes a branch and then sees it on the remote', async () => {
    await ops.checkoutBranch('gulaam/harden-x', 'main');
    expect(await ops.remoteBranchExists('gulaam/harden-x')).toBe(false);
    await ops.push('gulaam/harden-x');
    expect(await ops.remoteBranchExists('gulaam/harden-x')).toBe(true);
    expect(await ops.originUrl()).toBe(remote);
  });

  it('reports the sha of a local branch and of the remote branch, and undefined for a missing remote branch', async () => {
    await ops.checkoutBranch('gulaam/harden-x', 'main');
    expect(await ops.remoteBranchSha('gulaam/harden-x')).toBeUndefined();
    await ops.push('gulaam/harden-x');
    const local = await ops.branchSha('gulaam/harden-x');
    expect(local).toBe(sh(repo, 'rev-parse', 'HEAD').trim());
    expect(await ops.remoteBranchSha('gulaam/harden-x')).toBe(local);
  });

  it('matches the remote ref exactly, not a longer ref ending in the same name', async () => {
    await ops.checkoutBranch('other/gulaam/harden-x', 'main');
    await ops.push('other/gulaam/harden-x');
    expect(await ops.remoteBranchSha('gulaam/harden-x')).toBeUndefined();
  });

  it('throws for a local branch that does not exist', async () => {
    await expect(ops.branchSha('nope')).rejects.toBeInstanceOf(GitCommandError);
  });
});
