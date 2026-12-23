import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'pull-the-plug.sh');
const HELPER = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'plug-repeats.sh');
const root = mkdtempSync(join(tmpdir(), 'gulaam-plug-'));

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A throwaway checkout holding a copy of the script (it finds its root from its own location) and a stub `npm`. */
function sandbox(npmBody: string): { script: string; env: NodeJS.ProcessEnv } {
  const dir = mkdtempSync(join(root, 'case-'));
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'bin'));
  const script = join(dir, 'scripts', 'pull-the-plug.sh');
  copyFileSync(SCRIPT, script);
  copyFileSync(HELPER, join(dir, 'scripts', 'plug-repeats.sh'));
  const npm = join(dir, 'bin', 'npm');
  writeFileSync(npm, `#!/usr/bin/env bash\n${npmBody}\n`);
  chmodSync(npm, 0o755);
  return { script, env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`, TMPDIR: dir } };
}

describe('scripts/pull-the-plug.sh', () => {
  it('is valid bash', () => {
    expect(() => execFileSync('bash', ['-n', SCRIPT])).not.toThrow();
    expect(() => execFileSync('bash', ['-n', HELPER])).not.toThrow();
  });

  it('prints the last 20 lines of the first run when it exits before the marker, then fails', () => {
    const { script, env } = sandbox('for i in $(seq 1 30); do echo "demo output line $i"; done\necho "Budget preflight FAILED" >&2\nexit 1');
    const result = spawnSync('bash', [script], { env, encoding: 'utf8', timeout: 60_000 });

    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain('exited with status 1 before the marker');
    expect(result.stdout).toContain('demo output line 30');
    expect(result.stdout).toContain('Budget preflight FAILED');
    // 30 stdout lines and one stderr line were written: the last 20 are lines 12 to 30 and the stderr line.
    expect(result.stdout).toContain('demo output line 12\n');
    expect(result.stdout).not.toContain('demo output line 11\n');
    expect(result.stderr).toContain('the first run exited before the marker appeared');
  });
});

describe('scripts/plug-repeats.sh (assertion b)', () => {
  const ID = 'src-sdk-events';
  let stamp = 0;

  function line(stage: string, message: string, item = ID): string {
    stamp += 1;
    return `2026-12-23T02:${String(stamp % 60).padStart(2, '0')}:05+05:30 [${stage}] item=${item} ${message}`;
  }

  const branch = (word = 'created') => line('BRANCH_READY', `${word} branch gulaam/harden-src-sdk-events`);
  const round = (n: number, session: string, requests: number, item = ID) =>
    line('TESTFORGE', `tirion round ${n} success session=${session} requests=${requests}`, item);
  const commit = (n: number, sha: string) => [
    line('TESTS_WRITTEN', `committed ${sha}`),
    line('TESTFORGE', `\u2192 [MUTATIONJUDGE] tests round ${n} committed ${sha}; run the mutation check`),
  ];
  const applied = (n: number, item = ID) => line('TESTFORGE', `effect_already_applied key=${item}:tirion:r${n}; tirion not called again`, item);
  const reused = (n: number) => line('TESTFORGE', `effect_already_applied tirion round ${n} finished before the crash; result file reused`);

  /** What the first run logged before the kill: the branch, a Tirion round 1 and its commit. */
  const before = (): string[] => [branch(), round(1, 'sess-a', 4), ...commit(1, 'aaaaaaaaaaaa')];

  /** Runs the comparison on two small log files, the way pull-the-plug.sh does, with the script run as a command. */
  function compare(pre: string[], post: string[]): { status: number | null; stdout: string } {
    const dir = mkdtempSync(join(root, 'repeats-'));
    writeFileSync(join(dir, 'pre.log'), `${pre.join('\n')}\n`);
    writeFileSync(join(dir, 'post.log'), `${post.join('\n')}\n`);
    const result = spawnSync('bash', [HELPER, join(dir, 'pre.log'), join(dir, 'post.log')], { encoding: 'utf8', timeout: 30_000 });
    return { status: result.status, stdout: result.stdout };
  }

  it('passes a clean resume that continues with the next stage', () => {
    const post = [
      line('QUEUED', 'shift resumed after a restart'),
      line('MUTATIONJUDGE', 'kill-rate 90%'),
      line('GATEKEEPER', 'draft PR'),
    ];
    expect(compare(before(), post)).toEqual({ status: 0, stdout: '' });
  });

  it.each([
    ['a second Tirion round with another session id and request count', () => [round(1, 'sess-b', 9)], `${ID} tirion round 1`],
    ['a second commit of the same round with another sha', () => commit(1, 'bbbbbbbbbbbb'), `${ID} commit round 1`],
    ['a second "created branch"', () => [branch()], `${ID} branch created`],
  ])('fails on %s', (_name, repeat, expected) => {
    const result = compare(before(), [line('QUEUED', 'shift resumed after a restart'), ...repeat()]);
    expect(result.status).toBe(1);
    expect(result.stdout.trim().split('\n')).toContain(expected);
  });

  it('does not count a branch that was checked out again, or effect_already_applied lines', () => {
    const post = [
      branch('checked out existing'),
      line('TESTFORGE', `effect_already_applied key=${ID}:commit:tests-r1`),
      line('TESTFORGE', `\u2192 [MUTATIONJUDGE] tests round 1 already committed or unchanged; run the mutation check`),
    ];
    expect(compare(before(), post)).toEqual({ status: 0, stdout: '' });
  });

  it('does not count the stored Tirion result reported again right after effect_already_applied', () => {
    expect(compare(before(), [applied(1), round(1, 'sess-a', 4)])).toEqual({ status: 0, stdout: '' });
    expect(compare(before(), [reused(1), round(1, 'sess-a', 4)])).toEqual({ status: 0, stdout: '' });
  });

  it('still counts a Tirion round that is not directly after its effect_already_applied, or is another item or round', () => {
    expect(compare(before(), [applied(1), line('TESTFORGE', 'something else'), round(1, 'sess-b', 9)]).status).toBe(1);
    expect(compare(before(), [applied(2), round(1, 'sess-b', 9)]).status).toBe(1);
    expect(compare(before(), [applied(1, 'other'), round(1, 'sess-b', 9)]).status).toBe(1);
  });

  it('follows each item on its own: a line of another item in between does not break "directly follows"', () => {
    const post = [applied(1), line('QUEUED', 'next item', 'other'), round(1, 'sess-a', 4)];
    expect(compare(before(), post)).toEqual({ status: 0, stdout: '' });
  });

  it('tells items apart, and a different round or item is not a repeat', () => {
    const post = [round(2, 'sess-c', 5), round(1, 'sess-d', 3, 'other-item'), ...commit(2, 'cccccccccccc')];
    expect(compare(before(), post)).toEqual({ status: 0, stdout: '' });
  });

  it('fails with a usage message without two files', () => {
    const result = spawnSync('bash', [HELPER], { encoding: 'utf8' });
    expect(result.status).toBe(2);
  });
});
