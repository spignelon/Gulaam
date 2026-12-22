import { describe, expect, it } from 'vitest';
import type { CommandResult, CommandRunner } from '../src/integrations/commandRunner.js';
import { ForkGuardError, GitHubCommandError } from '../src/integrations/errors.js';
import {
  assertForkSafe,
  assertNotUpstream,
  normaliseRepoRef,
  type ForkGuardConfig,
} from '../src/integrations/forkGuard.js';

const config: ForkGuardConfig = {
  targetGithubRepo: 'me/gulaam-target',
  targetUpstream: 'Comfy-Org/comfy-typescript-sdk',
  targetRepoPath: '/tmp/target',
  runMode: 'real',
};

interface Script {
  origin?: CommandResult;
  login?: CommandResult;
  view?: CommandResult;
}

const ok = (stdout: string): CommandResult => ({ code: 0, stdout, stderr: '' });

function runner(script: Script): { run: CommandRunner; calls: string[] } {
  const calls: string[] = [];
  const run: CommandRunner = async (cmd, args) => {
    calls.push(`${cmd} ${args.join(' ')}`);
    if (cmd === 'git') {
      return script.origin ?? ok('https://github.com/me/gulaam-target.git\n');
    }
    if (args[0] === 'api') {
      return script.login ?? ok('me\n');
    }
    return script.view ?? ok(JSON.stringify({ owner: { login: 'me' }, name: 'gulaam-target', isFork: true, parent: {} }));
  };
  return { run, calls };
}

describe('normaliseRepoRef', () => {
  it.each([
    ['me/repo', 'me/repo'],
    ['https://github.com/me/repo.git', 'me/repo'],
    ['https://github.com/me/repo', 'me/repo'],
    ['git@github.com:me/repo.git', 'me/repo'],
    ['https://token@github.com/me/repo/', 'me/repo'],
    ['/some/local/path', undefined],
  ])('%s -> %s', (input, expected) => {
    expect(normaliseRepoRef(input)).toBe(expected);
  });
});

describe('assertForkSafe', () => {
  it('passes for our own fork with a matching origin', async () => {
    const { run, calls } = runner({});
    await expect(assertForkSafe(run, config)).resolves.toBeUndefined();
    expect(calls).toHaveLength(3);
  });

  it('refuses when the target is the upstream (case-insensitive) before any command runs', async () => {
    const { run, calls } = runner({});
    await expect(
      assertForkSafe(run, { ...config, targetGithubRepo: 'comfy-org/Comfy-TypeScript-SDK' }),
    ).rejects.toBeInstanceOf(ForkGuardError);
    expect(calls).toHaveLength(0);
  });

  it('refuses a repo owned by the upstream organisation and an empty repo', () => {
    expect(() => assertNotUpstream({ ...config, targetGithubRepo: 'Comfy-Org/other' })).toThrow(/upstream organisation/);
    expect(() => assertNotUpstream({ ...config, targetGithubRepo: ' ' })).toThrow(/empty/);
  });

  it('refuses a repo not owned by the authenticated gh user', async () => {
    const { run } = runner({ login: ok('someone-else\n') });
    await expect(assertForkSafe(run, config)).rejects.toThrow(/not owned by the authenticated gh user/);
  });

  it('refuses when gh reports a different owner for the repo', async () => {
    const { run } = runner({ view: ok(JSON.stringify({ owner: { login: 'other' } })) });
    await expect(assertForkSafe(run, config)).rejects.toBeInstanceOf(ForkGuardError);
  });

  it('refuses an origin that points elsewhere, including the upstream', async () => {
    const upstream = runner({ origin: ok('https://github.com/Comfy-Org/comfy-typescript-sdk.git\n') });
    await expect(assertForkSafe(upstream.run, config)).rejects.toThrow(/origin of/);
    const unparsable = runner({ origin: ok('/local/path\n') });
    await expect(assertForkSafe(unparsable.run, config)).rejects.toThrow(/origin of/);
  });

  it('refuses when origin cannot be read or gh reports no user', async () => {
    const noOrigin = runner({ origin: { code: 2, stdout: '', stderr: 'no such remote' } });
    await expect(assertForkSafe(noOrigin.run, config)).rejects.toThrow(/cannot read the origin/);
    const noUser = runner({ login: ok('\n') });
    await expect(assertForkSafe(noUser.run, config)).rejects.toThrow(/authenticated user/);
  });

  it('turns gh failures and malformed JSON into GitHubCommandError', async () => {
    const failing = runner({ login: { code: 1, stdout: '', stderr: 'not logged in' } });
    await expect(assertForkSafe(failing.run, config)).rejects.toBeInstanceOf(GitHubCommandError);
    const notJson = runner({ view: ok('nope') });
    await expect(assertForkSafe(notJson.run, config)).rejects.toThrow(/not valid JSON/);
    const noOwner = runner({ view: ok('{}') });
    await expect(assertForkSafe(noOwner.run, config)).rejects.toThrow(/no owner.login/);
  });

  it('skips the GitHub checks in local mode but still checks origin', async () => {
    const { run, calls } = runner({});
    await assertForkSafe(run, { ...config, runMode: 'local' });
    expect(calls).toHaveLength(1);
    const wrong = runner({ origin: ok('git@github.com:Comfy-Org/comfy-typescript-sdk.git') });
    await expect(assertForkSafe(wrong.run, { ...config, runMode: 'local' })).rejects.toBeInstanceOf(ForkGuardError);
  });
});
