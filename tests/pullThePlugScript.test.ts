import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'pull-the-plug.sh');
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
  const npm = join(dir, 'bin', 'npm');
  writeFileSync(npm, `#!/usr/bin/env bash\n${npmBody}\n`);
  chmodSync(npm, 0o755);
  return { script, env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`, TMPDIR: dir } };
}

describe('scripts/pull-the-plug.sh', () => {
  it('is valid bash', () => {
    expect(() => execFileSync('bash', ['-n', SCRIPT])).not.toThrow();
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
