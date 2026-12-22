import type { CommandResult, CommandRunner } from '../../src/integrations/commandRunner.js';
import type { ShiftClock } from '../../src/workflow/loop.js';

/** A clock whose sleep moves time forward instantly. */
export class FakeClock implements ShiftClock {
  private current: number;

  constructor(start: Date = new Date('2026-12-22T20:00:00Z')) {
    this.current = start.getTime();
  }

  now(): Date {
    return new Date(this.current);
  }

  async sleep(ms: number): Promise<void> {
    this.current += ms;
  }
}

export interface Reply {
  code?: number;
  stdout?: string;
  stderr?: string;
}

export const AUTH_TABLE = ['PROFILE   PROVIDER     STATUS', 'shift     openrouter   ok', 'dev       anthropic    missing'].join('\n');

/** What a healthy shift machine answers, keyed by `program arg arg ...`. */
export const HEALTHY: Record<string, Reply> = {
  'tirion --version': { stdout: 'tirion 0.6.0.998+810b44006d6a\n' },
  'tirion auth status': { stdout: `${AUTH_TABLE}\n` },
  'git --version': { stdout: 'git version 2.45.0\n' },
  'gh auth status': { stdout: 'Logged in\n' },
  'git status --porcelain': { stdout: '' },
  'git rev-parse --abbrev-ref HEAD': { stdout: 'main\n' },
  'git rev-parse --verify --quiet refs/heads/main': { stdout: 'abc\n' },
  'git remote get-url origin': { stdout: 'https://github.com/me/target.git\n' },
  'gh api user --jq .login': { stdout: 'me\n' },
  'gh repo view me/target --json owner,name,isFork,parent': { stdout: '{"owner":{"login":"me"}}' },
  'git ls-remote --heads origin main': { stdout: 'abc\trefs/heads/main\n' },
  'git rev-parse HEAD': { stdout: 'abc1234\n' },
};

export type Handler = (cmd: string, args: readonly string[], cwd: string | undefined) => Reply | undefined;

export interface FakeRunner {
  run: CommandRunner;
  calls: string[];
}

/** A command runner that answers from `replies` (over HEALTHY), then from `handler`, else exits 0 with no output. */
export function fakeRunner(replies: Record<string, Reply> = {}, handler?: Handler): FakeRunner {
  const calls: string[] = [];
  const table = { ...HEALTHY, ...replies };
  const run: CommandRunner = async (cmd, args, opts) => {
    const key = [cmd, ...args].join(' ');
    calls.push(key);
    const reply = table[key] ?? handler?.(cmd, args, opts?.cwd) ?? {};
    const result: CommandResult = { code: reply.code ?? 0, stdout: reply.stdout ?? '', stderr: reply.stderr ?? '' };
    return result;
  };
  return { run, calls };
}

export function baseEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    TARGET_REPO_PATH: '/work/target',
    TARGET_GITHUB_REPO: 'me/target',
    TARGET_UPSTREAM: 'up/target',
    TIRION_PROVIDER_PROFILE: 'shift',
    QUOTA_SOURCE: 'static',
    DAILY_REQUEST_CAP: '1000',
    SONAR_TOKEN: 'test-token-placeholder',
    SONAR_TARGET_PROJECT_KEY: 'org_proj',
    SONAR_TARGET_ORG: 'org',
    OPENROUTER_API_KEY: 'test-token-placeholder',
    ...overrides,
  };
}
