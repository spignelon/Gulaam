import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'child_process';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { writeErr, writeOut } from '../src/cli/output.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The real entry point, as `npm run` starts it, with stdin closed like `< /dev/null`. */
function cli(...args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', 'src/index.ts', ...args], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: 60_000,
  });
}

/** Each spawn starts a real node + tsx process, which is slow when the whole suite runs in parallel. */
const SPAWN_TEST_TIMEOUT_MS = 30_000;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the CLI entry point', () => {
  it('prints usage and exits 0 for --help, with stdin closed', () => {
    const result = cli('--help');

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Usage: gulaam <command>');
  }, SPAWN_TEST_TIMEOUT_MS);

  it('exits 2 with the usage text for an unknown command', () => {
    const result = cli('bogus');

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('unknown command "bogus"');
  }, SPAWN_TEST_TIMEOUT_MS);

  it('exits 2 for a bad flag value without starting anything', () => {
    const result = cli('start', '--hours', 'abc');

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('--hours must be a positive number');
  }, SPAWN_TEST_TIMEOUT_MS);
});

describe('src/index.ts', () => {
  it('does nothing when it is imported rather than run', async () => {
    await expect(import('../src/index.js')).resolves.toBeDefined();
  });
});

describe('terminal output helper', () => {
  it('writes one line to stdout and one to stderr', () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    writeOut('hello');
    writeErr('oops');

    expect(out).toHaveBeenCalledWith('hello\n');
    expect(err).toHaveBeenCalledWith('oops\n');
  });
});
