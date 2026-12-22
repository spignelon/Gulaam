import { describe, expect, it } from 'vitest';
import type { GulaamConfig } from '../src/config.js';
import {
  affordableItems,
  effectiveRemaining,
  itemCost,
  loadConfig,
  plannedItems,
  redactConfig,
  resolveTirionCap,
} from '../src/config.js';

const baseEnv: Record<string, string> = {
  TARGET_REPO_PATH: '/abs/repo',
  TARGET_GITHUB_REPO: 'user/repo',
};

function load(env: Record<string, string | undefined>, overrides?: Partial<GulaamConfig>) {
  return loadConfig({ ...baseEnv, ...env }, overrides);
}

describe('Sonar test classification', () => {
  it('defaults to src,test, the test patterns, and a source exclusion equal to the test inclusions', () => {
    const cfg = load({});
    expect(cfg.sonarTargetTests).toEqual(['src', 'test']);
    expect(cfg.sonarTargetTestInclusions).toEqual(['**/*.test.ts', '**/*.spec.ts', 'test/**']);
    expect(cfg.sonarTargetSourceExclusions).toEqual(cfg.sonarTargetTestInclusions);
    expect(Object.isFrozen(cfg.sonarTargetTests)).toBe(true);
    expect(Object.isFrozen(cfg.sonarTargetTestInclusions)).toBe(true);
    expect(Object.isFrozen(cfg.sonarTargetSourceExclusions)).toBe(true);
  });

  it('reads the three variables, trimming blanks; the exclusion follows custom inclusions unless set', () => {
    const cfg = load({ SONAR_TARGET_TESTS: ' spec , ', SONAR_TARGET_TEST_INCLUSIONS: '**/*.t.ts, e2e/**' });
    expect(cfg.sonarTargetTests).toEqual(['spec']);
    expect(cfg.sonarTargetTestInclusions).toEqual(['**/*.t.ts', 'e2e/**']);
    expect(cfg.sonarTargetSourceExclusions).toEqual(['**/*.t.ts', 'e2e/**']);
    expect(load({ SONAR_TARGET_SOURCE_EXCLUSIONS: 'x/**' }).sonarTargetSourceExclusions).toEqual(['x/**']);
  });

  it('treats an empty variable as unset', () => {
    expect(load({ SONAR_TARGET_TESTS: '', SONAR_TARGET_TEST_INCLUSIONS: '  ' }).sonarTargetTests).toEqual(['src', 'test']);
  });
});

describe('loadConfig', () => {
  it('loads valid env with defaults and returns a frozen config', () => {
    const cfg = load({});
    expect(cfg.tirionCapMin).toBe(10);
    expect(cfg.tirionCapMax).toBe(60);
    expect(cfg.tirionTimeoutSeconds).toBe(300);
    expect(cfg.quotaSource).toBe('openrouter-key');
    expect(cfg.quotaSafety).toBe(0.8);
    expect(cfg.quotaResetAtUtc).toBe('00:00');
    expect(cfg.runMode).toBe('real');
    expect(cfg.prBodyLlm).toBe('auto');
    expect(cfg.tirionMaxModelRequests).toBe('auto');
    expect(cfg.maxItemsPerCycle).toBe('auto');
    expect(cfg.dailyRequestCap).toBeUndefined();
    expect(cfg.openrouterApiKey).toBe('');
    expect(cfg.sonarToken).toBe('');
    expect(Object.isFrozen(cfg)).toBe(true);
    expect(Object.isFrozen(cfg.targetExcludeGlobs)).toBe(true);
  });

  it('reads STRYKER_TIMEOUT_MINUTES, defaulting to 30 and rejecting anything below 1 or non-integer', () => {
    expect(load({}).strykerTimeoutMinutes).toBe(30);
    expect(load({ STRYKER_TIMEOUT_MINUTES: '45' }).strykerTimeoutMinutes).toBe(45);
    for (const bad of ['0', '-5', '1.5', 'soon']) {
      expect(() => load({ STRYKER_TIMEOUT_MINUTES: bad }), bad).toThrow(/STRYKER_TIMEOUT_MINUTES/);
    }
  });

  it('applies overrides', () => {
    const cfg = load({}, { tirionMaxModelRequests: 25, quotaSafety: 0.5, maxItemsPerCycle: 3 });
    expect(cfg.tirionMaxModelRequests).toBe(25);
    expect(cfg.quotaSafety).toBe(0.5);
    expect(cfg.maxItemsPerCycle).toBe(3);
  });

  it('parses static quota source with a daily cap', () => {
    const cfg = load({ QUOTA_SOURCE: 'static', DAILY_REQUEST_CAP: '500' });
    expect(cfg.quotaSource).toBe('static');
    expect(cfg.dailyRequestCap).toBe(500);
  });

  it('collects every problem into one ConfigError and never leaks secrets', () => {
    const secretKey = 'test-token-placeholder';
    let err: Error | undefined;
    try {
      load({
        TARGET_REPO_PATH: 'relative/repo',
        TARGET_GITHUB_REPO: '',
        QUOTA_SOURCE: 'bogus',
        RUN_MODE: 'weird',
        PR_BODY_LLM: 'maybe',
        QUOTA_SAFETY: '1.5',
        QUOTA_RESET_AT_UTC: '25:00',
        TIRION_CAP_MIN: '0',
        TIRION_CAP_MAX: 'x',
        TIRION_MAX_MODEL_REQUESTS: '-3',
        MAX_ITEMS_PER_CYCLE: '0',
        CYCLE_INTERVAL_MINUTES: '0',
        SHIFT_DURATION_HOURS: '-1',
        OPENROUTER_API_KEY: secretKey,
        SONAR_TOKEN: 'sonar-secret',
      });
    } catch (e) {
      err = e as Error;
    }
    expect(err).not.toBeUndefined();
    const message = (err as Error).message;
    const lines = message.split('\n');
    expect(lines.every((line) => line.trim().length > 0)).toBe(true);
    expect(message).toContain('TARGET_REPO_PATH');
    expect(message).toContain('TARGET_GITHUB_REPO');
    expect(message).toContain('QUOTA_SOURCE');
    expect(message).toContain('RUN_MODE');
    expect(message).toContain('PR_BODY_LLM');
    expect(message).toContain('QUOTA_SAFETY');
    expect(message).toContain('QUOTA_RESET_AT_UTC');
    expect(message).toContain('TIRION_CAP_MIN');
    expect(message).toContain('TIRION_CAP_MAX');
    expect(message).toContain('TIRION_MAX_MODEL_REQUESTS');
    expect(message).toContain('MAX_ITEMS_PER_CYCLE');
    expect(message).toContain('CYCLE_INTERVAL_MINUTES');
    expect(message).toContain('SHIFT_DURATION_HOURS');
    expect(message).not.toContain(secretKey);
    expect(message).not.toContain('sonar-secret');
  });

  it('reports TARGET_REPO_PATH exactly once', () => {
    let err: Error | undefined;
    try {
      load({ TARGET_REPO_PATH: 'relative/repo' });
    } catch (e) {
      err = e as Error;
    }
    expect(err).not.toBeUndefined();
    const count = ((err as Error).message.match(/TARGET_REPO_PATH/g) ?? []).length;
    expect(count).toBe(1);
  });
});

describe('redactConfig', () => {
  it('replaces secrets with *** in a copy and leaves the original intact', () => {
    const cfg = load({ OPENROUTER_API_KEY: 'real-openrouter-key', SONAR_TOKEN: 'real-sonar-token' });
    const redacted = redactConfig(cfg);
    expect(redacted.openrouterApiKey).toBe('***');
    expect(redacted.sonarToken).toBe('***');
    expect(JSON.stringify(redacted)).not.toContain('real-openrouter-key');
    expect(JSON.stringify(redacted)).not.toContain('real-sonar-token');
    expect(cfg.openrouterApiKey).toBe('real-openrouter-key');
    expect(cfg.sonarToken).toBe('real-sonar-token');
  });
});

describe('budget math', () => {
  const cfg = load({});

  it('plannedItems: 6.5h shift / 30min cycles = 13 cycles, 1 item per cycle', () => {
    expect(plannedItems(cfg)).toBe(13);
  });

  it('resolveTirionCap clamps auto caps to [TIRION_CAP_MIN, TIRION_CAP_MAX]', () => {
    // plannedItems = 13, safety = 0.8 -> floor(remaining * 0.8 / 26)
    expect(resolveTirionCap(cfg, 40)).toBe(10); // floor(32/26) = 1 -> clamp to 10
    expect(resolveTirionCap(cfg, 50)).toBe(10); // floor(40/26) = 1 -> clamp to 10
    expect(resolveTirionCap(cfg, 1000)).toBe(30); // floor(800/26) = 30
    expect(resolveTirionCap(cfg, 10000)).toBe(60); // floor(8000/26) = 307 -> clamp to 60
    expect(resolveTirionCap(cfg, 1000000)).toBe(60); // clamped to 60
  });

  it('explicit cap wins over auto', () => {
    const explicit = load({}, { tirionMaxModelRequests: 25 });
    expect(resolveTirionCap(explicit, 1000000)).toBe(25);
  });

  it('itemCost = 2 * cap + (prBodyLlm ? 1 : 0)', () => {
    expect(itemCost(10, false)).toBe(20);
    expect(itemCost(10, true)).toBe(21);
    expect(itemCost(60, false)).toBe(120);
  });

  it('affordableItems = floor(remaining * safety / cost)', () => {
    expect(affordableItems(40, 20, 0.8)).toBe(1); // floor(32 / 20) = 1
    expect(affordableItems(1000, 120, 0.8)).toBe(6); // floor(800 / 120) = 6
    expect(affordableItems(100, 0, 0.8)).toBe(0); // zero cost -> unaffordable
  });

  it('affordableItems: NaN/negative/invalid cost -> 0, only Infinity -> unbounded', () => {
    // NaN remaining -> 0
    expect(affordableItems(NaN, 21, 0.8)).toBe(0);
    // negative remaining -> 0
    expect(affordableItems(-1, 21, 0.8)).toBe(0);
    // non-finite cost -> 0
    expect(affordableItems(50, NaN, 0.8)).toBe(0);
    expect(affordableItems(50, Infinity, 0.8)).toBe(0);
    // only the explicit 'unlimited' remaining returns unbounded
    expect(affordableItems(Infinity, 21, 0.8)).toBe(Number.MAX_SAFE_INTEGER);
    // hand-computed with cost 21, safety 0.8:
    //   floor(50 * 0.8 / 21) = floor(40 / 21) = 1
    //   floor(10000 * 0.8 / 21) = floor(8000 / 21) = 380
    //   floor(1000000 * 0.8 / 21) = floor(800000 / 21) = 38095
    expect(affordableItems(50, 21, 0.8)).toBe(1);
    expect(affordableItems(10000, 21, 0.8)).toBe(380);
    expect(affordableItems(1000000, 21, 0.8)).toBe(38095);
  });

  it('effectiveRemaining takes the smaller of live and daily cap', () => {
    expect(effectiveRemaining(1000, 500)).toBe(500); // daily cap smaller than live
    expect(effectiveRemaining(1000, 2000)).toBe(1000); // daily cap larger than live
    expect(effectiveRemaining(1000)).toBe(1000); // no daily cap
  });
});
