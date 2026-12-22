import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { loadConfig } from '../src/config.js';
import type { QuotaFetchFn } from '../src/integrations/quotaReader.js';
import type { ShiftLogger } from '../src/logging/shiftLogger.js';
import {
  budgetFigures,
  defaultPreflightFs,
  OMEGA_PACKAGES,
  parseNodeVersion,
  runPreflight,
  type PreflightFs,
  type PreflightResult,
} from '../src/preflight.js';
import { baseEnv, fakeRunner, type Reply } from './helpers/cliFakes.js';

const root = mkdtempSync(join(tmpdir(), 'gulaam-preflight-'));

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const sonarOk: QuotaFetchFn = async () => new Response(JSON.stringify({ valid: true }), { status: 200 });

function healthyFs(overrides: Partial<PreflightFs> = {}): PreflightFs {
  return {
    exists: (path) => !path.endsWith('@omega'),
    readText: () => '{"version":"1.9.0"}',
    ensureWritableDir: () => undefined,
    ...overrides,
  };
}

interface Setup {
  env?: Record<string, string | undefined>;
  replies?: Record<string, Reply>;
  fetchFn?: QuotaFetchFn;
  fs?: Partial<PreflightFs>;
  nodeVersion?: string;
  osEnv?: Record<string, string | undefined>;
}

async function preflight(setup: Setup = {}): Promise<{ result: PreflightResult; lines: string[]; calls: string[] }> {
  const lines: string[] = [];
  const logger: ShiftLogger = { log: (stage, id, message) => void lines.push(`${stage} item=${id} ${message}`), heartbeat: () => undefined };
  const { run, calls } = fakeRunner(setup.replies);
  const config = loadConfig(baseEnv(setup.env));
  const result = await runPreflight({
    config,
    run,
    logger,
    gulaamRoot: '/gulaam',
    fetchFn: setup.fetchFn ?? sonarOk,
    env: setup.osEnv ?? {},
    nodeVersion: setup.nodeVersion ?? 'v22.18.0',
    homeDir: '/home/test',
    fs: healthyFs(setup.fs),
  });
  return { result, lines, calls };
}

function statusOf(result: PreflightResult, name: string): string | undefined {
  return result.checks.find((check) => check.name === name)?.status;
}

function detailOf(result: PreflightResult, name: string): string {
  return result.checks.find((check) => check.name === name)?.detail ?? '';
}

describe('a healthy machine', () => {
  it('passes every check, prints a PASS list through the logger and says it is ok to start', async () => {
    const { result, lines } = await preflight();

    expect(result.ok).toBe(true);
    expect(result.failures).toBe(0);
    expect(result.warnings).toBe(0);
    expect(result.checks.every((check) => check.status === 'pass')).toBe(true);
    expect(lines.every((line) => line.startsWith('PREFLIGHT item=- '))).toBe(true);
    expect(lines.some((l) => l.includes('PASS node: v22.18.0'))).toBe(true);
    expect(lines.some((l) => l.includes('PASS tirion: tirion 0.6.0.998+810b44006d6a'))).toBe(true);
    expect(lines.at(-1)).toBe('PREFLIGHT item=- RESULT ok to start (0 warnings)');
  });

  it('checks every Omega package and never touches the @omega scope', async () => {
    const { result } = await preflight();

    for (const name of OMEGA_PACKAGES) {
      expect(statusOf(result, name)).toBe('pass');
    }
    expect(statusOf(result, '@omega scope')).toBeUndefined();
  });
});

describe('node', () => {
  it.each([
    ['v22.17.9', false],
    ['v20.11.0', false],
    ['v22.18.0', true],
    ['v22.20.1', true],
    ['v24.0.0', true],
  ])('%s -> %s', async (nodeVersion, ok) => {
    const { result } = await preflight({ nodeVersion });

    expect(statusOf(result, 'node')).toBe(ok ? 'pass' : 'fail');
  });

  it('fails on a version it cannot read', async () => {
    const { result } = await preflight({ nodeVersion: 'banana' });

    expect(statusOf(result, 'node')).toBe('fail');
    expect(parseNodeVersion('v22.18.0')).toEqual({ major: 22, minor: 18 });
    expect(parseNodeVersion('banana')).toBeUndefined();
  });
});

describe('tools', () => {
  it('fails clearly when tirion is missing, and still runs every other check', async () => {
    const { result, lines } = await preflight({ replies: { 'tirion --version': { code: -1, stderr: 'spawn tirion ENOENT' } } });

    expect(result.ok).toBe(false);
    expect(statusOf(result, 'tirion')).toBe('fail');
    expect(detailOf(result, 'tirion')).toContain('exited with code -1: spawn tirion ENOENT');
    expect(statusOf(result, 'budget')).toBe('pass');
    expect(lines.at(-1)).toBe('PREFLIGHT item=- RESULT do not start: 1 check failed');
  });

  it('fails when git is missing', async () => {
    const { result } = await preflight({ replies: { 'git --version': { code: 127, stderr: 'not found' } } });

    expect(statusOf(result, 'git')).toBe('fail');
  });

  it('fails when gh is not logged in', async () => {
    const { result } = await preflight({ replies: { 'gh auth status': { code: 1, stderr: 'You are not logged in' } } });

    expect(statusOf(result, 'gh auth')).toBe('fail');
    expect(detailOf(result, 'gh auth')).toContain('You are not logged in');
  });

  it('pluralises the failure count', async () => {
    const { lines } = await preflight({
      replies: { 'git --version': { code: 127 }, 'tirion --version': { code: 127 } },
    });

    expect(lines.at(-1)).toContain('2 checks failed');
  });
});

describe('tirion auth', () => {
  it('fails when the command fails', async () => {
    const { result } = await preflight({ replies: { 'tirion auth status': { code: 1, stderr: 'no config' } } });

    expect(statusOf(result, 'tirion auth')).toBe('fail');
  });

  it('fails when the configured profile is not listed', async () => {
    const { result } = await preflight({ env: { TIRION_PROVIDER_PROFILE: 'nightly' } });

    expect(statusOf(result, 'tirion auth')).toBe('fail');
    expect(detailOf(result, 'tirion auth')).toContain('profile "nightly" is not listed');
  });

  it('fails when the configured profile shows a problem', async () => {
    const { result } = await preflight({ env: { TIRION_PROVIDER_PROFILE: 'dev' } });

    expect(statusOf(result, 'tirion auth')).toBe('fail');
    expect(detailOf(result, 'tirion auth')).toContain('"missing"');
  });

  it('passes with no profile set, using Tirion default', async () => {
    const { result } = await preflight({ env: { TIRION_PROVIDER_PROFILE: '' } });

    expect(statusOf(result, 'tirion auth')).toBe('pass');
  });

  it('never echoes the table rows', async () => {
    const { lines } = await preflight();

    expect(lines.join('\n')).not.toContain('openrouter');
  });
});

describe('omega', () => {
  it('fails when a package is not installed', async () => {
    const { result } = await preflight({ fs: { exists: (path) => !path.includes('omega-memory') && !path.endsWith('@omega') } });

    expect(statusOf(result, '@future-agi/omega-memory')).toBe('fail');
    expect(detailOf(result, '@future-agi/omega-memory')).toContain('npm ci');
  });

  it('fails when the @omega scope is installed', async () => {
    const { result } = await preflight({ fs: { exists: () => true } });

    expect(statusOf(result, '@omega scope')).toBe('fail');
  });

  it('fails when a package.json cannot be read', async () => {
    const { result } = await preflight({ fs: { readText: () => '{ nope' } });

    expect(statusOf(result, 'omega packages')).toBe('fail');
  });

  it('checks ~/.omega is writable by default and OMEGA_HOME when it is set', async () => {
    const ensureWritableDir = vi.fn(() => undefined);
    await preflight({ fs: { ensureWritableDir } });
    await preflight({ fs: { ensureWritableDir }, osEnv: { OMEGA_HOME: '/custom/omega' } });

    expect(ensureWritableDir.mock.calls.map((call) => call.at(0))).toEqual([join('/home/test', '.omega'), '/custom/omega']);
  });

  it('fails when the Omega home is not writable', async () => {
    const { result } = await preflight({ fs: { ensureWritableDir: () => 'EACCES: permission denied' } });

    expect(statusOf(result, 'omega home')).toBe('fail');
    expect(detailOf(result, 'omega home')).toContain('EACCES');
  });
});

describe('sonar', () => {
  it.each([['SONAR_TOKEN'], ['SONAR_TARGET_PROJECT_KEY'], ['SONAR_TARGET_ORG']])('fails when %s is not set', async (name) => {
    const { result } = await preflight({ env: { [name]: '' } });

    expect(statusOf(result, 'sonar')).toBe('fail');
    expect(detailOf(result, 'sonar')).toContain(name);
  });

  it('fails when SonarQube Cloud rejects the token', async () => {
    const { result } = await preflight({ fetchFn: async () => new Response('', { status: 401 }) });

    expect(detailOf(result, 'sonar')).toContain('HTTP 401');
  });

  it('fails when the token is reported invalid', async () => {
    const { result } = await preflight({ fetchFn: async () => new Response(JSON.stringify({ valid: false }), { status: 200 }) });

    expect(statusOf(result, 'sonar')).toBe('fail');
  });

  it('fails, rather than crashing, when SonarQube Cloud is unreachable', async () => {
    const { result } = await preflight({
      fetchFn: async () => {
        throw new Error('getaddrinfo ENOTFOUND');
      },
    });

    expect(statusOf(result, 'sonar')).toBe('fail');
    expect(detailOf(result, 'sonar')).toContain('ENOTFOUND');
  });

  it('sends the token only as a header to the validate endpoint', async () => {
    const fetchFn = vi.fn(sonarOk);
    await preflight({ fetchFn });

    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('https://sonarcloud.io/api/authentication/validate');
    expect(init?.headers?.Authorization).toBe('Bearer test-token-placeholder');
  });
});

describe('target repository', () => {
  it('fails when the path does not exist', async () => {
    const { result } = await preflight({ fs: { exists: (path) => path !== '/work/target' && !path.endsWith('@omega') } });

    expect(statusOf(result, 'target tree')).toBe('fail');
  });

  it('fails when git status fails', async () => {
    const { result } = await preflight({ replies: { 'git status --porcelain': { code: 128, stderr: 'not a git repository' } } });

    expect(detailOf(result, 'target tree')).toContain('not a git repository');
  });

  it('fails on uncommitted changes outside a gulaam branch', async () => {
    const { result } = await preflight({ replies: { 'git status --porcelain': { stdout: ' M src/a.ts\n' } } });

    expect(statusOf(result, 'target tree')).toBe('fail');
    expect(detailOf(result, 'target tree')).toContain('on main');
  });

  it('treats an untracked top-level .scannerwork/ from an older run as clean, logs it and does not delete it', async () => {
    const { result, lines, calls } = await preflight({ replies: { 'git status --porcelain': { stdout: '?? .scannerwork/\n' } } });

    expect(statusOf(result, 'target tree')).toBe('pass');
    expect(detailOf(result, 'target tree')).toContain('ignored untracked .scannerwork/');
    expect(lines.some((line) => line.includes('ignored untracked .scannerwork/'))).toBe(true);
    expect(calls.every((call) => !/\b(rm|clean)\b/.test(call))).toBe(true);
  });

  it.each([
    ['another untracked file', '?? .scannerwork/\n?? notes.txt\n'],
    ['a modified file', '?? .scannerwork/\n M src/a.ts\n'],
    ['a nested .scannerwork', '?? src/.scannerwork/\n'],
    ['a file named like it', '?? .scannerwork\n'],
  ])('still fails outside a gulaam branch with .scannerwork/ plus %s', async (_label, stdout) => {
    const { result } = await preflight({ replies: { 'git status --porcelain': { stdout } } });

    expect(statusOf(result, 'target tree')).toBe('fail');
    expect(detailOf(result, 'target tree')).toContain('on main');
  });

  it('only warns about leftovers on a gulaam/harden branch, which recovery discards', async () => {
    const { result } = await preflight({
      replies: {
        'git status --porcelain': { stdout: ' M src/a.ts\n' },
        'git rev-parse --abbrev-ref HEAD': { stdout: 'gulaam/harden-src-a\n' },
      },
    });

    expect(statusOf(result, 'target tree')).toBe('warn');
    expect(result.ok).toBe(true);
    expect(result.warnings).toBe(1);
  });

  it('fails when the base branch is missing', async () => {
    const { result } = await preflight({ replies: { 'git rev-parse --verify --quiet refs/heads/main': { code: 1 } } });

    expect(statusOf(result, 'base branch')).toBe('fail');
  });

  it('fails when origin is not the configured fork', async () => {
    const { result } = await preflight({ replies: { 'git remote get-url origin': { stdout: 'https://github.com/up/target.git\n' } } });

    expect(statusOf(result, 'fork guard')).toBe('fail');
  });

  it('fails when the target is the upstream', async () => {
    const { result } = await preflight({ env: { TARGET_UPSTREAM: 'me/target' } });

    expect(statusOf(result, 'fork guard')).toBe('fail');
  });

  it('fails when the fork is not owned by the authenticated user', async () => {
    const { result } = await preflight({ replies: { 'gh api user --jq .login': { stdout: 'someone-else\n' } } });

    expect(statusOf(result, 'fork guard')).toBe('fail');
  });

  it('fails when origin is not reachable', async () => {
    const { result } = await preflight({ replies: { 'git ls-remote --heads origin main': { code: 128, stderr: 'could not resolve host' } } });

    expect(statusOf(result, 'target remote')).toBe('fail');
  });
});

describe('budget', () => {
  it('fails when fewer than MIN_ITEMS_TO_START items are affordable', async () => {
    const { result } = await preflight({ env: { DAILY_REQUEST_CAP: '3' } });

    expect(statusOf(result, 'budget')).toBe('fail');
    expect(detailOf(result, 'budget')).toContain('0 items affordable');
    expect(detailOf(result, 'budget')).toContain('at least 1 are needed to start');
  });

  it('fails when MIN_ITEMS_TO_START is raised above what is affordable', async () => {
    const { result } = await preflight({ env: { DAILY_REQUEST_CAP: '100', MIN_ITEMS_TO_START: '5' } });

    expect(statusOf(result, 'budget')).toBe('fail');
  });

  it('only warns below WARN_MIN_ITEMS, and says the 6-hour rule is still met', async () => {
    const { result, lines } = await preflight({ env: { DAILY_REQUEST_CAP: '100' } });

    expect(statusOf(result, 'budget')).toBe('warn');
    expect(result.ok).toBe(true);
    expect(detailOf(result, 'budget')).toContain('21 requests per item (cap 10 per Tirion call)');
    expect(detailOf(result, 'budget')).toContain('3 items affordable');
    expect(detailOf(result, 'budget')).toContain('still meets the 6-hour rule but will do fewer items');
    expect(lines.some((l) => l.includes('WARN budget'))).toBe(true);
    expect(lines.at(-1)).toBe('PREFLIGHT item=- RESULT ok to start (1 warning)');
  });

  it('honours a configurable WARN_MIN_ITEMS', async () => {
    const { result } = await preflight({ env: { DAILY_REQUEST_CAP: '100', WARN_MIN_ITEMS: '2' } });

    expect(statusOf(result, 'budget')).toBe('pass');
  });

  it('reads the live OpenRouter counter, taking its limit as data', async () => {
    const live: QuotaFetchFn = async (url) =>
      url.endsWith('/key')
        ? new Response(JSON.stringify({ data: { free_model_daily_requests: { used: 0, limit: 10_000, remaining: 10_000 } } }), { status: 200 })
        : sonarOk(url);
    const { result } = await preflight({ env: { QUOTA_SOURCE: 'openrouter-key', DAILY_REQUEST_CAP: '' }, fetchFn: live });

    expect(statusOf(result, 'budget')).toBe('pass');
    expect(detailOf(result, 'budget')).toContain('remaining=10000');
  });

  it('fails when the live counter cannot be read', async () => {
    const down: QuotaFetchFn = async (url) => (url.endsWith('/key') ? new Response('', { status: 503 }) : sonarOk(url));
    const { result } = await preflight({ env: { QUOTA_SOURCE: 'openrouter-key', DAILY_REQUEST_CAP: '' }, fetchFn: down });

    expect(statusOf(result, 'budget')).toBe('fail');
    expect(detailOf(result, 'budget')).toContain('HTTP 503');
  });

  it('fails QUOTA_SOURCE=static without DAILY_REQUEST_CAP', async () => {
    const { result } = await preflight({ env: { DAILY_REQUEST_CAP: '' } });

    expect(statusOf(result, 'budget')).toBe('fail');
    expect(detailOf(result, 'budget')).toContain('DAILY_REQUEST_CAP');
  });

  it('does not pre-check an unlimited source', async () => {
    const { result } = await preflight({ env: { QUOTA_SOURCE: 'unlimited' } });

    expect(statusOf(result, 'budget')).toBe('pass');
    expect(detailOf(result, 'budget')).toContain('no pre-check');
  });

  it('prices an item from the live remaining', () => {
    const config = loadConfig(baseEnv({ DAILY_REQUEST_CAP: '1000' }));

    // PR_BODY_LLM defaults to auto, so the PR body call adds 1 to the 2 x 30 Tirion requests
    expect(budgetFigures(config, 1000)).toEqual({ remaining: 1000, cap: 30, cost: 61, affordable: 13 });
    expect(budgetFigures({ ...config, prBodyLlm: 'off' }, 1000).cost).toBe(60);
  });
});

describe('RUN_MODE=local', () => {
  it('skips GitHub, Sonar and the remote, and still checks everything else', async () => {
    const { result, calls } = await preflight({
      env: { RUN_MODE: 'local', SONAR_TOKEN: '' },
      replies: { 'gh auth status': { code: 1 } },
    });

    expect(statusOf(result, 'gh auth')).toBe('skip');
    expect(statusOf(result, 'sonar')).toBe('skip');
    expect(statusOf(result, 'target remote')).toBe('skip');
    expect(result.ok).toBe(true);
    expect(calls).not.toContain('gh auth status');
    expect(calls).not.toContain('gh api user --jq .login');
    expect(statusOf(result, 'fork guard')).toBe('pass');
  });
});

describe('defaultPreflightFs', () => {
  it('reads files, tests existence and creates writable directories', () => {
    const file = join(root, 'a.txt');
    writeFileSync(file, 'hello');
    const dir = join(root, 'nested', 'omega');

    expect(defaultPreflightFs.exists(file)).toBe(true);
    expect(defaultPreflightFs.readText(file)).toBe('hello');
    expect(defaultPreflightFs.ensureWritableDir(dir)).toBeUndefined();
    expect(defaultPreflightFs.exists(dir)).toBe(true);
  });

  it('explains why a directory cannot be made', () => {
    const file = join(root, 'blocker.txt');
    writeFileSync(file, 'x');

    expect(defaultPreflightFs.ensureWritableDir(join(file, 'omega'))).toEqual(expect.any(String));
  });
});
