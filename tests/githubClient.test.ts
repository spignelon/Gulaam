import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { createCommandRunner, type CommandResult, type CommandRunner } from '../src/integrations/commandRunner.js';
import { ForkGuardError, GitCommandError, GitHubCommandError, MergeRefusedError, RecoveryRefusedError } from '../src/integrations/errors.js';
import { createGitHubClient, type GitHubClient, type GitHubClientConfig } from '../src/integrations/githubClient.js';
import type { ShiftLogger } from '../src/logging/shiftLogger.js';
import { createEffectsJournal, effectKeys, type EffectsJournal } from '../src/state/effectsJournal.js';

const root = mkdtempSync(join(tmpdir(), 'gulaam-gh-test-'));
const REPO = 'me/gulaam-target';
const GULAAM_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GOOD_GATE = { status: 'OK', newIssues: 0 };
let counter = 0;
let dir = '';
let repoPath = '';
let journalPath = '';

interface GhState {
  prs: Array<{ number: number; url: string; state: string; headRefOid?: string }>;
  view: { state: string; isDraft: boolean; headRefOid?: string };
  fail?: string;
  listOutput?: string;
}

function sh(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
}

function gitOut(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
}

function ok(stdout = ''): CommandResult {
  return { code: 0, stdout, stderr: '' };
}

function fakeGh(state: GhState, calls: string[][]): (args: string[]) => CommandResult {
  return (args) => {
    calls.push(args);
    const key = `${args[0]} ${args[1]}`;
    if (state.fail !== undefined && key === state.fail) {
      return { code: 1, stdout: '', stderr: 'boom' };
    }
    if (key === 'pr list') {
      return ok(state.listOutput ?? JSON.stringify(state.prs));
    }
    if (key === 'pr create') {
      state.prs.push({ number: 12, url: `https://github.com/${REPO}/pull/12`, state: 'OPEN' });
      return ok(`https://github.com/${REPO}/pull/12\n`);
    }
    if (key === 'pr view') {
      return ok(JSON.stringify({ ...state.view, headRefOid: state.view.headRefOid ?? gitOut(repoPath, 'rev-parse', 'HEAD') }));
    }
    return ok();
  };
}

interface Harness {
  client: GitHubClient;
  journal: EffectsJournal;
  calls: string[][];
  /** Every git invocation of the client, in order. */
  gitCalls: string[][];
  state: GhState;
  logs: string[];
}

function logger(logs: string[]): ShiftLogger {
  return { log: (_stage, _item, message) => void logs.push(message), heartbeat: vi.fn() };
}

function harness(
  overrides: Partial<GitHubClientConfig> = {},
  state?: Partial<GhState>,
  gulaamRoot: string = GULAAM_ROOT,
): Harness {
  const calls: string[][] = [];
  const gitCalls: string[][] = [];
  const logs: string[] = [];
  const ghState: GhState = { prs: [], view: { state: 'OPEN', isDraft: true }, ...state };
  const real = createCommandRunner();
  const gh = fakeGh(ghState, calls);
  const run: CommandRunner = async (cmd, args, opts) => {
    if (cmd === 'git') {
      gitCalls.push([...args]);
    }
    return cmd === 'gh' ? gh([...args]) : real(cmd, args, opts);
  };
  const journal = createEffectsJournal({ path: journalPath, logger: logger(logs) });
  const config: GitHubClientConfig = {
    targetGithubRepo: REPO,
    targetUpstream: 'Comfy-Org/comfy-typescript-sdk',
    targetBaseBranch: 'main',
    targetRepoPath: repoPath,
    runMode: 'real',
    ...overrides,
  };
  const client = createGitHubClient({ run, journal, logger: logger(logs), config, gulaamRoot });
  return { client, journal, calls, gitCalls, state: ghState, logs };
}

beforeEach(() => {
  counter += 1;
  dir = join(root, `case-${counter}`);
  repoPath = join(dir, 'repo');
  // The path contains github.com/<owner>/<repo>.git so the fork guard's normalisation recognises origin.
  const remote = join(dir, 'github.com', 'me', 'gulaam-target.git');
  journalPath = join(dir, 'runs', 'effects.jsonl');
  mkdirSync(repoPath, { recursive: true });
  mkdirSync(remote, { recursive: true });
  sh(remote, 'init', '--bare', '-b', 'main');
  sh(repoPath, 'init', '-b', 'main');
  sh(repoPath, 'config', 'user.name', 'Gulaam Test');
  sh(repoPath, 'config', 'user.email', 'gulaam@example.invalid');
  sh(repoPath, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(repoPath, 'a.txt'), 'one\n');
  sh(repoPath, 'add', '-A');
  sh(repoPath, 'commit', '-m', 'init');
  sh(repoPath, 'remote', 'add', 'origin', remote);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const WRITE_COMMANDS = new Set(['pr create', 'pr comment', 'pr ready', 'pr merge', 'pr edit', 'label create']);

describe('construction', () => {
  it('refuses to be built for the upstream repo', () => {
    expect(() => harness({ targetGithubRepo: 'Comfy-Org/comfy-typescript-sdk' })).toThrow(ForkGuardError);
  });
});

describe('branch, commit and dirty-tree recovery in a real repo', () => {
  it('recovers a dirty tree, creates the harden branch from base and commits', async () => {
    const { client, logs } = harness();
    writeFileSync(join(repoPath, 'a.txt'), 'dirty\n');
    writeFileSync(join(repoPath, 'leftover.txt'), 'x');
    const branch = await client.prepareBranch('i1', 'src/Foo.ts');
    expect(branch).toBe('gulaam/harden-src-foo');
    expect(await client.git.isDirty()).toBe(false);
    expect(logs.some((l) => l.includes('discarded uncommitted leftovers'))).toBe(true);

    writeFileSync(join(repoPath, 'foo.test.ts'), 'test\n');
    const sha = await client.commit('i1', 'test: cover foo', 'tests-r1');
    expect(sha).toBeDefined();
    expect(await client.commit('i1', 'test: again', 'tests-r2')).toBeUndefined();
    expect(await client.prepareBranch('i1', 'src/Foo.ts')).toBe(branch);
  });

  it('refuses to recover a tree whose origin is not the target fork, touching nothing', async () => {
    const { client } = harness();
    execFileSync('git', ['remote', 'set-url', 'origin', 'https://github.com/someone/else.git'], { cwd: repoPath });
    writeFileSync(join(repoPath, 'a.txt'), 'precious\n');
    await expect(client.prepareBranch('i1', 'x')).rejects.toBeInstanceOf(RecoveryRefusedError);
    expect(readFileSync(join(repoPath, 'a.txt'), 'utf8')).toBe('precious\n');
  });

  it('refuses to recover when the target is Gulaam itself', async () => {
    const { client } = harness({}, undefined, repoPath);
    writeFileSync(join(repoPath, 'a.txt'), 'precious\n');
    await expect(client.recoverCleanTree('i1')).rejects.toBeInstanceOf(RecoveryRefusedError);
    expect(readFileSync(join(repoPath, 'a.txt'), 'utf8')).toBe('precious\n');
  });
});

describe('commit idempotency', () => {
  it('skips a second commit with the same stage label and logs effect_already_applied', async () => {
    const { client, journal, logs } = harness();
    await client.prepareBranch('i1', 'x');
    writeFileSync(join(repoPath, 'one.test.ts'), '1');
    const sha = await client.commit('i1', 'test: one', 'tests-r1');
    expect(sha).toBeDefined();
    expect(journal.has(effectKeys.commit('i1', 'tests-r1'))).toBe(true);

    writeFileSync(join(repoPath, 'two.test.ts'), '2');
    expect(await client.commit('i1', 'test: two', 'tests-r1')).toBeUndefined();
    expect(await client.git.isDirty()).toBe(true);
    expect(await client.git.headSha()).toBe(sha);
    expect(logs.some((l) => l.includes('effect_already_applied key=i1:commit:tests-r1'))).toBe(true);

    expect(await client.commit('i1', 'test: two', 'tests-r2')).toBeDefined();
  });
});

describe('push idempotency', () => {
  it('pushes once; the journal makes a repeat a no-op', async () => {
    const { client, journal, logs } = harness();
    const branch = await client.prepareBranch('i1', 'x');
    expect(await client.push('i1', branch)).toBe(true);
    expect(journal.has(effectKeys.push('i1', branch))).toBe(true);
    expect(await client.push('i1', branch)).toBe(false);
    expect(logs.some((l) => l.includes('effect_already_applied key=i1:push'))).toBe(true);
  });

  it('does not push again when the remote already has the branch, even without a journal entry', async () => {
    const first = harness();
    const branch = await first.client.prepareBranch('i1', 'x');
    await first.client.push('i1', branch);
    rmSync(journalPath);
    const second = harness();
    expect(await second.client.push('i1', branch)).toBe(false);
    expect(second.logs.some((l) => l.includes('remote branch'))).toBe(true);
  });
});

describe('push against an existing remote branch', () => {
  async function pushedBranch(): Promise<{ first: Harness; branch: string }> {
    const first = harness();
    const branch = await first.client.prepareBranch('i1', 'x');
    writeFileSync(join(repoPath, 'old.txt'), 'old run\n');
    await first.client.commit('i1', 'test: old run', 'tests-r1');
    await first.client.push('i1', branch);
    return { first, branch };
  }

  it('pushes normally when the remote branch is behind the local head, then skips once they are equal', async () => {
    const { first, branch } = await pushedBranch();
    writeFileSync(join(repoPath, 'b.txt'), 'two\n');
    await first.client.commit('i1', 'test: more', 'tests-r2');
    rmSync(journalPath);
    const second = harness();
    expect(await second.client.push('i1', branch)).toBe(true);
    expect(gitOut(repoPath, 'ls-remote', 'origin', `refs/heads/${branch}`).split('\t')[0]).toBe(gitOut(repoPath, 'rev-parse', 'HEAD'));
    expect(second.logs.some((l) => l.includes('pushing normally'))).toBe(true);
    const pushes = second.gitCalls.filter((c) => c[0] === 'push');
    expect(pushes).toEqual([['push', 'origin', branch]]);

    rmSync(journalPath);
    const third = harness();
    expect(await third.client.push('i1', branch)).toBe(false);
    expect(third.gitCalls.some((c) => c[0] === 'push')).toBe(false);
  });

  it('stops with a git error, never forcing, when the remote branch has a different history', async () => {
    const { branch } = await pushedBranch();
    const remoteSha = gitOut(repoPath, 'ls-remote', 'origin', `refs/heads/${branch}`).split('\t')[0];
    sh(repoPath, 'checkout', 'main');
    sh(repoPath, 'branch', '-D', branch);
    rmSync(journalPath);
    const second = harness();
    await second.client.prepareBranch('i1', 'x');
    writeFileSync(join(repoPath, 'c.txt'), 'diverged\n');
    await second.client.commit('i1', 'test: other history', 'tests-r1');

    await expect(second.client.push('i1', branch)).rejects.toBeInstanceOf(GitCommandError);
    expect(second.journal.has(effectKeys.push('i1', branch))).toBe(false);
    expect(gitOut(repoPath, 'ls-remote', 'origin', `refs/heads/${branch}`).split('\t')[0]).toBe(remoteSha);
    const pushes = second.gitCalls.filter((c) => c[0] === 'push');
    expect(pushes).toHaveLength(1);
    expect(pushes[0]?.some((arg) => arg.startsWith('--force') || arg === '-f')).toBe(false);
  });
});

describe('draft PR creation', () => {
  it('creates one draft PR on the fork with --repo and --base, and a repeat does not create another', async () => {
    const { client, calls, state } = harness();
    const pr = await client.createDraftPr('i1', 'gulaam/harden-x', 'Title', 'Body');
    expect(pr).toEqual({ number: 12, url: `https://github.com/${REPO}/pull/12`, state: 'OPEN' });
    const create = calls.find((c) => c[0] === 'pr' && c[1] === 'create');
    expect(create).toEqual(
      expect.arrayContaining(['--repo', REPO, '--base', 'main', '--head', 'gulaam/harden-x', '--draft', '--title', 'Title']),
    );
    expect(create).toContain('--body-file');

    const again = await client.createDraftPr('i1', 'gulaam/harden-x', 'Title', 'Body');
    expect(again?.number).toBe(12);
    expect(calls.filter((c) => c[0] === 'pr' && c[1] === 'create')).toHaveLength(1);
    expect(state.prs).toHaveLength(1);
  });

  it('reuses a PR that exists on the remote when the journal has no entry', async () => {
    const existing = { number: 5, url: 'https://github.com/me/gulaam-target/pull/5', state: 'open' };
    const { client, calls } = harness({}, { prs: [{ number: 4, url: 'u', state: 'CLOSED' }, existing] });
    const pr = await client.createDraftPr('i1', 'gulaam/harden-x', 'T', 'B');
    expect(pr?.number).toBe(5);
    expect(calls.some((c) => c[1] === 'create')).toBe(false);
  });

  describe('which existing PR belongs to this item', () => {
    const OLD = { number: 4, url: 'https://github.com/me/gulaam-target/pull/4' };

    async function withBranch(prs: GhState['prs']): Promise<{ h: Harness; branch: string; head: string }> {
      const h = harness({}, { prs });
      const branch = await h.client.prepareBranch('i1', 'x');
      return { h, branch, head: gitOut(repoPath, 'rev-parse', 'HEAD') };
    }

    it('opens a new PR when the only earlier ones are closed or merged at another commit', async () => {
      const { h, branch } = await withBranch([
        { ...OLD, state: 'MERGED', headRefOid: 'a'.repeat(40) },
        { number: 3, url: 'https://github.com/me/gulaam-target/pull/3', state: 'CLOSED', headRefOid: 'b'.repeat(40) },
      ]);
      const pr = await h.client.createDraftPr('i1', branch, 'T', 'B');
      expect(pr?.number).toBe(12);
      expect(h.calls.filter((c) => c[1] === 'create')).toHaveLength(1);
    });

    it('does not take a merged PR whose head is unknown for this item', async () => {
      const { h, branch } = await withBranch([{ ...OLD, state: 'MERGED' }]);
      expect((await h.client.createDraftPr('i1', branch, 'T', 'B'))?.number).toBe(12);
    });

    it('reuses a merged PR whose head is the local head (the crash window after a merge)', async () => {
      const { h, branch, head } = await withBranch([{ ...OLD, state: 'MERGED', headRefOid: 'placeholder' }]);
      h.state.prs[0] = { ...OLD, state: 'MERGED', headRefOid: head };
      const pr = await h.client.createDraftPr('i1', branch, 'T', 'B');
      expect(pr).toMatchObject({ number: 4, state: 'MERGED' });
      expect(h.calls.some((c) => c[1] === 'create')).toBe(false);
    });

    it('prefers an open PR over a merged one and finds the merged one again once the journal knows the PR', async () => {
      const { h, branch, head } = await withBranch([{ ...OLD, state: 'MERGED', headRefOid: 'placeholder' }]);
      h.state.prs[0] = { ...OLD, state: 'MERGED', headRefOid: head };
      await h.client.createDraftPr('i1', branch, 'T', 'B');
      expect((await h.client.createDraftPr('i1', branch, 'T', 'B'))?.number).toBe(4);
      expect(h.calls.some((c) => c[1] === 'create')).toBe(false);
    });
  });

  it('fails when the new PR cannot be found afterwards', async () => {
    const { client, state } = harness();
    state.listOutput = '[]';
    await expect(client.createDraftPr('i1', 'b', 'T', 'B')).rejects.toBeInstanceOf(GitHubCommandError);
  });

  it.each([
    ['not json', 'nope'],
    ['not an array', '{}'],
    ['a bad entry', '[{"number":"x"}]'],
  ])('rejects malformed pr list output: %s', async (_name, listOutput) => {
    const { client } = harness({}, { listOutput });
    await expect(client.findPr('b')).rejects.toBeInstanceOf(GitHubCommandError);
  });

  it('surfaces a gh failure as GitHubCommandError', async () => {
    const { client } = harness({}, { fail: 'pr create' });
    await expect(client.createDraftPr('i1', 'b', 'T', 'B')).rejects.toBeInstanceOf(GitHubCommandError);
  });
});

describe('comments and labels', () => {
  it('comments once per PR and labels once, both with --repo', async () => {
    const { client, calls } = harness();
    expect(await client.comment('i1', 12, 'hello')).toBe(true);
    expect(await client.comment('i1', 12, 'hello')).toBe(false);
    expect(await client.labelNeedsHuman('i1', 12)).toBe(true);
    expect(await client.labelNeedsHuman('i1', 12)).toBe(false);
    const comment = calls.filter((c) => c[1] === 'comment');
    expect(comment).toHaveLength(1);
    expect(calls.find((c) => c[1] === 'edit')).toEqual(
      expect.arrayContaining(['12', '--repo', REPO, '--add-label', 'needs-human']),
    );
  });
});

describe('merge', () => {
  it.each([
    [{ status: 'ERROR', newIssues: 0 }],
    [{ status: 'OK', newIssues: 2 }],
    [{ status: 'NONE', newIssues: 0 }],
    [{ status: 'WARN', newIssues: 0 }],
  ])('refuses without a passing gate: %j', async (gate) => {
    const { client, calls } = harness();
    await expect(client.markReadyAndMerge('i1', 12, gate)).rejects.toBeInstanceOf(MergeRefusedError);
    expect(calls).toHaveLength(0);
  });

  it('marks ready and merges once into the fork, journalled under the merge key', async () => {
    const { client, calls, journal } = harness();
    expect(await client.markReadyAndMerge('i1', 12, GOOD_GATE)).toBe(true);
    expect(calls.map((c) => `${c[0]} ${c[1]}`)).toEqual(['pr view', 'pr ready', 'pr merge']);
    expect(calls[2]).toEqual(['pr', 'merge', '12', '--repo', REPO, '--merge', '--match-head-commit', gitOut(repoPath, 'rev-parse', 'HEAD')]);
    expect(journal.has(effectKeys.merge('i1', 12))).toBe(true);
    expect(await client.markReadyAndMerge('i1', 12, GOOD_GATE)).toBe(false);
    expect(calls).toHaveLength(3);
  });

  describe('only the verified commit is merged', () => {
    const head = (): string => gitOut(repoPath, 'rev-parse', 'HEAD');

    it('passes the local head of the item branch as --match-head-commit', async () => {
      const { client, calls, state } = harness({}, { view: { state: 'OPEN', isDraft: false } });
      const branch = await client.prepareBranch('i1', 'x');
      writeFileSync(join(repoPath, 'v.txt'), 'verified\n');
      await client.commit('i1', 'test: verified', 'tests-r1');
      sh(repoPath, 'checkout', 'main');
      const sha = gitOut(repoPath, 'rev-parse', `refs/heads/${branch}`);
      state.view.headRefOid = sha;
      calls.length = 0;
      await client.markReadyAndMerge('i1', 12, GOOD_GATE, branch);
      expect(calls.at(-1)).toEqual(['pr', 'merge', '12', '--repo', REPO, '--merge', '--match-head-commit', sha]);
    });

    it.each([['OPEN'], ['MERGED']])('refuses a %s PR whose head is not the local head, touching nothing', async (state) => {
      const { client, calls, journal } = harness({}, { view: { state, isDraft: true, headRefOid: 'f'.repeat(40) } });
      await expect(client.markReadyAndMerge('i1', 12, GOOD_GATE)).rejects.toBeInstanceOf(MergeRefusedError);
      expect(calls.map((c) => c[1])).toEqual(['view']);
      expect(journal.has(effectKeys.merge('i1', 12))).toBe(false);
    });

    it('refuses a closed PR', async () => {
      const { client, calls } = harness({}, { view: { state: 'CLOSED', isDraft: false, headRefOid: head() } });
      await expect(client.markReadyAndMerge('i1', 12, GOOD_GATE)).rejects.toBeInstanceOf(MergeRefusedError);
      expect(calls.some((c) => c[1] === 'merge')).toBe(false);
    });

    it('treats a merged PR at the local head as already merged', async () => {
      const { client, calls, logs } = harness({}, { view: { state: 'MERGED', isDraft: false, headRefOid: head() } });
      expect(await client.markReadyAndMerge('i1', 12, GOOD_GATE)).toBe(true);
      expect(calls.some((c) => c[1] === 'merge')).toBe(false);
      expect(logs.some((l) => l.includes('already merged'))).toBe(true);
    });
  });

  it('skips ready for a non-draft PR and does nothing for an already merged PR', async () => {
    const open = harness({}, { view: { state: 'OPEN', isDraft: false } });
    await open.client.markReadyAndMerge('i1', 12, GOOD_GATE);
    expect(open.calls.some((c) => c[1] === 'ready')).toBe(false);

    rmSync(journalPath);
    const merged = harness({}, { view: { state: 'MERGED', isDraft: false } });
    await merged.client.markReadyAndMerge('i1', 12, GOOD_GATE);
    expect(merged.calls.some((c) => c[1] === 'merge')).toBe(false);
    expect(merged.logs.some((l) => l.includes('already merged'))).toBe(true);
  });

  it.each([
    ['not json', 'nope'],
    ['a wrong shape', '{"state":1}'],
    ['an unknown state', '{"state":"WAT","isDraft":false}'],
  ])('rejects malformed pr view output: %s', async (_name, raw) => {
    const calls: string[][] = [];
    const logs: string[] = [];
    const real = createCommandRunner();
    const run: CommandRunner = async (cmd, args, opts) => {
      if (cmd === 'gh') {
        calls.push([...args]);
        return ok(raw);
      }
      return real(cmd, args, opts);
    };
    const client = createGitHubClient({
      run,
      journal: createEffectsJournal({ path: journalPath, logger: logger(logs) }),
      logger: logger(logs),
      gulaamRoot: GULAAM_ROOT,
      config: {
        targetGithubRepo: REPO,
        targetUpstream: 'Comfy-Org/comfy-typescript-sdk',
        targetBaseBranch: 'main',
        targetRepoPath: repoPath,
        runMode: 'real',
      },
    });
    await expect(client.markReadyAndMerge('i1', 12, GOOD_GATE)).rejects.toBeInstanceOf(GitHubCommandError);
  });
});

describe('every gh write passes --repo', () => {
  it('records every gh invocation of a full run and checks each write', async () => {
    const { client, calls } = harness();
    const branch = await client.prepareBranch('i1', 'x');
    await client.push('i1', branch);
    const pr = await client.createDraftPr('i1', branch, 'T', 'B');
    await client.comment('i1', pr?.number ?? 0, 'c');
    await client.labelNeedsHuman('i1', pr?.number ?? 0);
    await client.markReadyAndMerge('i1', pr?.number ?? 0, GOOD_GATE);

    const writes = calls.filter((c) => WRITE_COMMANDS.has(`${c[0]} ${c[1]}`));
    expect(writes.map((c) => `${c[0]} ${c[1]}`).sort()).toEqual(
      ['label create', 'pr comment', 'pr create', 'pr edit', 'pr merge', 'pr ready'].sort(),
    );
    for (const call of writes) {
      const index = call.indexOf('--repo');
      expect(index, call.join(' ')).toBeGreaterThanOrEqual(0);
      expect(call[index + 1]).toBe(REPO);
    }
    expect(writes.find((c) => c[1] === 'create')).toEqual(expect.arrayContaining(['--base', 'main']));
    for (const call of calls) {
      expect(call).toContain('--repo');
    }
  });
});

describe('RUN_MODE=local', () => {
  it('only branches and commits; push, PR, comment, label and merge are logged no-ops', async () => {
    const { client, calls, logs, journal } = harness({ runMode: 'local' });
    const branch = await client.prepareBranch('i1', 'x');
    writeFileSync(join(repoPath, 'new.test.ts'), 't');
    expect(await client.commit('i1', 'test: local', 'tests-r1')).toBeDefined();

    expect(await client.push('i1', branch)).toBe(false);
    expect(await client.createDraftPr('i1', branch, 'T', 'B')).toBeUndefined();
    expect(await client.comment('i1', 1, 'c')).toBe(false);
    expect(await client.labelNeedsHuman('i1', 1)).toBe(false);
    expect(await client.markReadyAndMerge('i1', 1, GOOD_GATE)).toBe(false);
    await expect(client.markReadyAndMerge('i1', 1, { status: 'ERROR', newIssues: 0 })).rejects.toBeInstanceOf(
      MergeRefusedError,
    );

    expect(calls).toHaveLength(0);
    expect(journal.entries().map((e) => e.key)).toEqual([effectKeys.commit('i1', 'tests-r1')]);
    expect(logs.filter((l) => l.startsWith('RUN_MODE=local: skipped'))).toHaveLength(5);
  });
});
