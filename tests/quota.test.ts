import { describe, expect, it, vi } from 'vitest';
import { QuotaReadError } from '../src/integrations/errors.js';
import { createRequestAccountant, type QuotaFetchFn } from '../src/integrations/quotaReader.js';
import type { ShiftLogger } from '../src/logging/shiftLogger.js';
import {
  createQuotaGuard,
  createQuotaSource,
  formatCount,
  guardTirion,
  nextResetAt,
  type QuotaConfig,
  type QuotaReading,
} from '../src/workflow/quota.js';
import type { TirionOptions, TirionRunOutcome } from '../src/integrations/tirionWorker.js';

const KEY = 'test-token-placeholder';

const CONFIG: QuotaConfig = {
  quotaSource: 'openrouter-key',
  dailyRequestCap: undefined,
  quotaResetAtUtc: '00:00',
  quotaSafety: 0.8,
  prBodyLlm: 'off',
  openrouterApiKey: KEY,
  openrouterBaseUrl: 'https://openrouter.test/api/v1',
  tirionMaxModelRequests: 'auto',
  tirionCapMin: 10,
  tirionCapMax: 60,
  shiftDurationHours: 6.5,
  cycleIntervalMinutes: 30,
  maxItemsPerCycle: 'auto',
  maxParallelItems: 1,
};

function recordingLogger(): { logger: ShiftLogger; lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    logger: { log: (stage, id, message) => void lines.push(`${stage} item=${id} ${message}`), heartbeat: () => undefined },
  };
}

function liveFetch(remaining: number, limit = 1000): QuotaFetchFn {
  return vi.fn(
    async () =>
      new Response(JSON.stringify({ data: { free_model_daily_requests: { used: limit - remaining, limit, remaining } } }), {
        status: 200,
      }),
  );
}

describe('nextResetAt', () => {
  it('is later the same UTC day when the reset has not happened yet', () => {
    expect(nextResetAt(new Date('2026-12-22T20:00:00Z'), '23:30').toISOString()).toBe('2026-12-22T23:30:00.000Z');
  });

  it('is the next day once the reset time has passed', () => {
    expect(nextResetAt(new Date('2026-12-22T20:00:00Z'), '00:00').toISOString()).toBe('2026-12-23T00:00:00.000Z');
  });

  it('is strictly after now, so a call exactly at the reset waits for the next one', () => {
    expect(nextResetAt(new Date('2026-12-23T00:00:00Z'), '00:00').toISOString()).toBe('2026-12-24T00:00:00.000Z');
  });

  it('rolls over a month end', () => {
    expect(nextResetAt(new Date('2026-12-31T23:59:00Z'), '00:00').toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });
});

describe('formatCount', () => {
  it('prints finite numbers and "unlimited" for Infinity', () => {
    expect(formatCount(12)).toBe('12');
    expect(formatCount(Infinity)).toBe('unlimited');
  });
});

describe('createQuotaSource', () => {
  it('reads the live counter and reports its limit as data', async () => {
    const fetchFn = liveFetch(7, 10_000);
    const source = createQuotaSource(CONFIG, { fetchFn, accountant: createRequestAccountant() });

    expect(await source()).toEqual({ used: 9993, limit: 10_000, remaining: 7 });
    expect(vi.mocked(fetchFn).mock.calls[0]?.[0]).toBe('https://openrouter.test/api/v1/key');
  });

  it('lets a user ceiling win when it is the smaller number', async () => {
    const source = createQuotaSource(
      { ...CONFIG, dailyRequestCap: 30 },
      { fetchFn: liveFetch(500), accountant: createRequestAccountant() },
    );

    expect(await source()).toMatchObject({ remaining: 30, limit: 30 });
  });

  it('is unlimited without a pre-check, counting what Tirion used', async () => {
    const accountant = createRequestAccountant();
    accountant.record({ requests: 4, inputTokens: 0, outputTokens: 0 });
    const source = createQuotaSource({ ...CONFIG, quotaSource: 'unlimited' }, { accountant });

    expect(await source()).toEqual({ used: 4, limit: Infinity, remaining: Infinity });
  });

  it('static: starts from the full cap, subtracts Tirion requests, and starts over after the reset', async () => {
    const accountant = createRequestAccountant();
    let now = new Date('2026-12-22T20:00:00Z');
    const source = createQuotaSource(
      { ...CONFIG, quotaSource: 'static', dailyRequestCap: 100, quotaResetAtUtc: '00:00' },
      { accountant, now: () => now },
    );

    expect(await source()).toEqual({ used: 0, limit: 100, remaining: 100 });
    accountant.record({ requests: 30, inputTokens: 0, outputTokens: 0 });
    expect(await source()).toEqual({ used: 30, limit: 100, remaining: 70 });
    accountant.record({ requests: 90, inputTokens: 0, outputTokens: 0 });
    expect((await source()).remaining).toBe(0);

    now = new Date('2026-12-23T00:00:01Z');
    expect(await source()).toEqual({ used: 0, limit: 100, remaining: 100 });
  });

  it('static without DAILY_REQUEST_CAP fails when read, with a clear message', async () => {
    const source = createQuotaSource({ ...CONFIG, quotaSource: 'static' }, { accountant: createRequestAccountant() });

    await expect(source()).rejects.toThrow(QuotaReadError);
    await expect(source()).rejects.toThrow('DAILY_REQUEST_CAP');
  });
});

describe('createQuotaGuard', () => {
  function guardFor(config: QuotaConfig, readings: Array<QuotaReading | Error>) {
    const { logger, lines } = recordingLogger();
    let index = 0;
    const source = vi.fn(async (): Promise<QuotaReading> => {
      const next = readings[Math.min(index, readings.length - 1)];
      index += 1;
      if (next === undefined || next instanceof Error) {
        throw next ?? new Error('no reading');
      }
      return next;
    });
    return { guard: createQuotaGuard({ config, source, logger }), lines, source };
  }

  const reading = (remaining: number, used = 0, limit = 1000): QuotaReading => ({ used, limit, remaining });

  it('says yes when remaining covers the cost of one item and prices it from the live remaining', async () => {
    const { guard } = guardFor(CONFIG, [reading(1000)]);
    const decision = await guard.check();

    // plannedItems = 13 -> cap = clamp(floor(1000 x 0.8 / 26)) = 30; cost = 2 x 30
    expect(decision).toMatchObject({ ok: true, unreadable: false, remaining: 1000, cap: 30, cost: 60, affordable: 13 });
  });

  it('says no below the cost and never compares with a fixed provider number', async () => {
    const { guard } = guardFor(CONFIG, [reading(19)]);

    expect(await guard.check()).toMatchObject({ ok: false, unreadable: false, remaining: 19, cap: 10, cost: 20 });
  });

  it('counts the PR body call in the cost unless PR_BODY_LLM is off', async () => {
    const { guard } = guardFor({ ...CONFIG, prBodyLlm: 'auto' }, [reading(100)]);

    expect((await guard.check()).cost).toBe(2 * 10 + 1);
  });

  it('treats unlimited as always affordable', async () => {
    const { guard } = guardFor(CONFIG, [{ used: 0, limit: Infinity, remaining: Infinity }]);

    expect(await guard.check()).toMatchObject({ ok: true, cap: 60 });
  });

  it('does not start an item when the quota cannot be read, and logs why', async () => {
    const { guard, lines } = guardFor(CONFIG, [reading(500), new QuotaReadError('HTTP 503', 503)]);
    await guard.check();
    const decision = await guard.check();

    expect(decision).toMatchObject({ ok: false, unreadable: true, remaining: 500 });
    expect(lines.some((l) => l.startsWith('QUOTA') && l.includes('could not read the live quota (Quota read: HTTP 503)'))).toBe(true);
  });

  it('keeps the last reading for heartbeats', async () => {
    const { guard } = guardFor(CONFIG, [reading(400, 600)]);
    expect(guard.last()).toBeUndefined();
    await guard.check();

    expect(guard.last()).toEqual({ used: 600, limit: 1000, remaining: 400 });
  });

  it('gives Tirion an explicit cap without reading the quota', async () => {
    const { guard, source } = guardFor({ ...CONFIG, tirionMaxModelRequests: 25 }, [reading(1)]);

    expect(await guard.tirionCap()).toBe(25);
    expect(source).not.toHaveBeenCalled();
  });

  it('derives the Tirion cap from the live remaining', async () => {
    const { guard } = guardFor(CONFIG, [reading(1000), reading(100)]);

    expect(await guard.tirionCap()).toBe(30);
    expect(await guard.tirionCap()).toBe(10);
  });

  it('falls back to the last known remaining, or the minimum, when the cap cannot be read', async () => {
    const first = guardFor(CONFIG, [new Error('offline')]);
    const second = guardFor(CONFIG, [reading(1000), new Error('offline')]);
    await second.guard.check();

    expect(await first.guard.tirionCap()).toBe(10);
    expect(await second.guard.tirionCap()).toBe(30);
    expect(first.lines.some((l) => l.includes('could not read the live quota for the Tirion cap (offline); using 10'))).toBe(true);
  });

  it('re-reads and logs the counter after a Tirion call, and never throws', async () => {
    const { guard, lines } = guardFor(CONFIG, [reading(940, 60), new Error('offline')]);
    await guard.afterTirionCall();
    await guard.afterTirionCall();

    expect(lines[0]).toBe('QUOTA item=- after the Tirion call: remaining=940 used=60 limit=1000');
    expect(lines[1]).toContain('could not re-read the live quota after the Tirion call (offline)');
  });

  it('allows the LLM PR body only while the quota covers every planned item plus one call', async () => {
    const rich = guardFor(CONFIG, [reading(5000)]);
    const poor = guardFor(CONFIG, [reading(100)]);
    const broken = guardFor(CONFIG, [new Error('offline')]);

    expect(await rich.guard.prBodyAllowed()).toBe(true);
    expect(await poor.guard.prBodyAllowed()).toBe(false);
    expect(await broken.guard.prBodyAllowed()).toBe(false);
    expect(broken.lines.some((l) => l.includes('using the template'))).toBe(true);
  });

  it('knows the next reset', () => {
    const { guard } = guardFor({ ...CONFIG, quotaResetAtUtc: '05:30' }, [reading(1)]);

    expect(guard.nextReset(new Date('2026-12-22T06:00:00Z')).toISOString()).toBe('2026-12-23T05:30:00.000Z');
  });
});

describe('guardTirion', () => {
  const options: TirionOptions = {
    targetRepoPath: '/t',
    prompt: 'p',
    resultFile: '/r.json',
    timeoutSeconds: 10,
    maxModelRequests: 10,
  };
  const outcome: TirionRunOutcome = { status: 'deferred', reason: 'connection_lost', attempts: 4 };

  it('re-reads the quota after every call and returns the outcome untouched', async () => {
    const afterTirionCall = vi.fn(async () => undefined);
    const guarded = guardTirion(async () => outcome, { afterTirionCall });

    expect(await guarded(options)).toBe(outcome);
    expect(afterTirionCall).toHaveBeenCalledTimes(1);
  });

  it('re-reads the quota even when the call throws', async () => {
    const afterTirionCall = vi.fn(async () => undefined);
    const guarded = guardTirion(async () => Promise.reject(new Error('spawn failed')), { afterTirionCall });

    await expect(guarded(options)).rejects.toThrow('spawn failed');
    expect(afterTirionCall).toHaveBeenCalledTimes(1);
  });
});
