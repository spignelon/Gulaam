import { afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createManifest, finalizeManifest, readManifestLenient } from '../src/logging/manifest.js';
import { formatLocalIso, type ShiftLogger } from '../src/logging/shiftLogger.js';
import { emptyContext } from '../src/workflow/context.js';
import {
  MAX_ITEM_FAILURES,
  noopReportRegenerator,
  runShift,
  systemClock,
  type LoopDeps,
  type LoopOptions,
  type ShiftClock,
} from '../src/workflow/loop.js';
import type { CoverageRecorder } from '../src/workflow/coverageRecorder.js';
import { createQuotaGuard, type QuotaConfig, type QuotaReading } from '../src/workflow/quota.js';
import { ShiftInterruptedError } from '../src/integrations/errors.js';
import type { ItemOutcome, ItemRunResult, ShiftItemInput } from '../src/workflow/types.js';

const MINUTE = 60_000;
const T0 = Date.parse('2026-12-22T20:00:00Z');

const ITEM_A: ShiftItemInput = { id: 'src-a', file: 'src/a.ts', uncoveredLines: 4, uncoveredConditions: 1, complexity: 2 };
const ITEM_B: ShiftItemInput = { id: 'src-b', file: 'src/b.ts', uncoveredLines: 3, uncoveredConditions: 0, complexity: 1 };

class FakeClock implements ShiftClock {
  private current = T0;

  now(): Date {
    return new Date(this.current);
  }

  async sleep(ms: number): Promise<void> {
    this.current += ms;
  }

  advance(ms: number): void {
    this.current += ms;
  }

  minutes(): number {
    return (this.current - T0) / MINUTE;
  }
}

function minutesOf(date: Date): number {
  return (date.getTime() - T0) / MINUTE;
}

interface Beat {
  at: Date;
  cycle: number;
  used: number;
  max: number;
}

interface HarnessOptions {
  hours?: number;
  cycleMinutes?: number;
  heartbeatMinutes?: number;
  maxItemsPerCycle?: 'auto' | number;
  maxParallelItems?: number;
  resetAtUtc?: string;
  remaining?: (now: Date) => number;
  itemMinutes?: number;
  signal?: AbortSignal;
  results?: (item: ShiftItemInput, call: number) => ItemRunResult | Error;
  selectItems?: (limit: number) => ShiftItemInput[] | Error;
  regenerateReport?: () => Promise<void> | void;
}

const root = mkdtempSync(join(tmpdir(), 'gulaam-loop-'));
let counter = 0;

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function completed(item: ShiftItemInput, outcome: ItemOutcome = 'LOCAL_ONLY'): ItemRunResult {
  return { status: 'completed', context: { ...emptyContext(item), outcome } };
}

function harness(options: HarnessOptions = {}) {
  counter += 1;
  const dir = join(root, `case-${counter}`);
  mkdirSync(dir, { recursive: true });
  const manifestPath = join(dir, 'shift-manifest.json');
  const logPath = join(dir, 'night-shift.log');
  writeFileSync(logPath, 'first line\n');
  const clock = new FakeClock();
  const lines: string[] = [];
  const beats: Beat[] = [];
  const logger: ShiftLogger = {
    log: (stage, itemId, message) => void lines.push(`${stage} item=${itemId} ${message}`),
    heartbeat: (cycle, _nextAt, used, max) => void beats.push({ at: clock.now(), cycle, used, max }),
  };
  const config = {
    shiftDurationHours: options.hours ?? 1,
    cycleIntervalMinutes: options.cycleMinutes ?? 30,
    heartbeatMinutes: options.heartbeatMinutes ?? 5,
    maxItemsPerCycle: options.maxItemsPerCycle ?? 'auto',
    maxParallelItems: options.maxParallelItems ?? 1,
  } as const;
  const quotaConfig: QuotaConfig = {
    quotaSource: 'static',
    dailyRequestCap: undefined,
    quotaResetAtUtc: options.resetAtUtc ?? '20:30',
    quotaSafety: 0.8,
    prBodyLlm: 'off',
    openrouterApiKey: '',
    openrouterBaseUrl: '',
    tirionMaxModelRequests: 10,
    tirionCapMin: 10,
    tirionCapMax: 60,
    ...config,
  };
  const remaining = options.remaining ?? (() => 1000);
  const quota = createQuotaGuard({
    config: quotaConfig,
    logger,
    source: async (): Promise<QuotaReading> => ({ used: 3, limit: 100, remaining: remaining(clock.now()) }),
  });
  const runTimes: Array<{ id: string; at: number }> = [];
  const calls = new Map<string, number>();
  const runItem = vi.fn(async (item: ShiftItemInput): Promise<ItemRunResult> => {
    const call = (calls.get(item.id) ?? 0) + 1;
    calls.set(item.id, call);
    runTimes.push({ id: item.id, at: clock.minutes() });
    clock.advance((options.itemMinutes ?? 2) * MINUTE);
    const result = options.results?.(item, call) ?? completed(item);
    if (result instanceof Error) {
      throw result;
    }
    return result;
  });
  const selectItems = vi.fn(async (limit: number): Promise<ShiftItemInput[]> => {
    const picked = options.selectItems?.(limit) ?? [ITEM_A];
    if (picked instanceof Error) {
      throw picked;
    }
    return picked;
  });
  const regenerateReport = vi.fn((_options?: { quiet?: boolean }) => options.regenerateReport?.());
  const deps: LoopDeps = {
    config,
    logger,
    clock,
    workflow: { runItem, selectItems },
    quota,
    regenerateReport,
    manifest: {
      path: manifestPath,
      logPath,
      gitSha: 'abc1234',
      nodeVersion: 'v22.18.0',
      pid: 4242,
      config: { shiftDurationHours: config.shiftDurationHours },
    },
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  };
  return { dir, clock, lines, beats, deps, runItem, selectItems, regenerateReport, runTimes, manifestPath, logPath };
}

function run(options: HarnessOptions = {}, loop: LoopOptions = {}) {
  const h = harness(options);
  return { h, summary: runShift(h.deps, loop) };
}

describe('cycles, heartbeat and shift end', () => {
  it('runs a cycle every interval, a heartbeat every 5 minutes, and stops exactly when the shift ends', async () => {
    const { h: x, summary } = run();
    const result = await summary;

    expect(result.reason).toBe('shift-ended');
    expect(result.cycles).toBe(2);
    expect(result.started).toBe(2);
    expect(result.completed).toBe(2);
    expect(x.selectItems).toHaveBeenCalledTimes(2);
    expect(x.runTimes.map((r) => r.at)).toEqual([0, 30]);
    expect(x.clock.minutes()).toBe(60);
    expect(x.beats.map((b) => minutesOf(b.at))).toEqual([5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
  });

  it('reports the live budget in each heartbeat', async () => {
    const { h: x, summary } = run();
    await summary;

    expect(x.beats[0]).toMatchObject({ used: 3, max: 100 });
  });

  it('reports an unlimited budget as an infinite limit, which the logger prints as "unlimited"', async () => {
    const x = harness();
    const logger = x.deps.logger;
    const quota = createQuotaGuard({
      config: {
        quotaSource: 'unlimited',
        dailyRequestCap: undefined,
        quotaResetAtUtc: '00:00',
        quotaSafety: 0.8,
        prBodyLlm: 'off',
        openrouterApiKey: '',
        openrouterBaseUrl: '',
        tirionMaxModelRequests: 10,
        tirionCapMin: 10,
        tirionCapMax: 60,
        ...x.deps.config,
      },
      logger,
      source: async () => ({ used: 9, limit: Infinity, remaining: Infinity }),
    });
    await runShift({ ...x.deps, quota });

    expect(x.beats[0]).toMatchObject({ used: 9, max: Infinity });
  });

  it('keeps heartbeating through a long item and writes the late one as soon as it can', async () => {
    const { h: x, summary } = run({ itemMinutes: 12, hours: 1 });
    await summary;

    const first = x.beats[0];
    expect(first === undefined ? undefined : minutesOf(first.at)).toBe(12);
  });

  it('regenerates the report after each cycle and at the end, then once more, quietly, after the manifest is sealed', async () => {
    const { h: x, summary } = run();
    await summary;

    expect(x.regenerateReport).toHaveBeenCalledTimes(4);
    expect(x.regenerateReport.mock.calls.map((call) => call[0])).toEqual([
      { quiet: false },
      { quiet: false },
      { quiet: false },
      { quiet: true },
    ]);
  });

  it('does not regenerate after the manifest when a signal stopped the shift, because it stays open', async () => {
    const controller = new AbortController();
    controller.abort();
    const { h: x, summary } = run({ signal: controller.signal });
    await summary;

    expect(x.regenerateReport.mock.calls.map((call) => call[0])).toEqual([{ quiet: false }]);
  });

  it('swallows, without a log line, a failure of the final quiet regeneration so the log hash stays true', async () => {
    let calls = 0;
    const { h: x, summary } = run({
      regenerateReport: () => {
        calls += 1;
        if (calls === 4) {
          throw new Error('late failure');
        }
      },
    });
    const result = await summary;

    expect(result.reason).toBe('shift-ended');
    expect(x.lines.some((line) => line.includes('late failure'))).toBe(false);
  });

  it('logs a failed report regeneration and carries on', async () => {
    const { h: x, summary } = run({
      regenerateReport: () => {
        throw new Error('disk full');
      },
    });
    const result = await summary;

    expect(result.reason).toBe('shift-ended');
    expect(x.lines.some((line) => line.includes('report regeneration failed: disk full'))).toBe(true);
  });

  it('writes the end time and the log hash to the manifest when the shift ends', async () => {
    const { h: x, summary } = run();
    await summary;

    const manifest = readManifestLenient(x.manifestPath);
    expect(manifest.end).toEqual(expect.any(String));
    expect(manifest.logSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest).toMatchObject({ pid: 4242, gitSha: 'abc1234', nodeVersion: 'v22.18.0', restartCount: 0 });
  });

  it('runs the default no-op report regenerator and says so', () => {
    const lines: string[] = [];
    const logger: ShiftLogger = { log: (stage, id, message) => void lines.push(`${stage} ${id} ${message}`), heartbeat: () => undefined };
    noopReportRegenerator(logger)();

    expect(lines[0]).toContain('report regeneration skipped');
  });
});

describe('quota', () => {
  it('does not start an item below the budget, logs [QUOTA], waits for the reset with heartbeats, then resumes', async () => {
    const reset = T0 + 30 * MINUTE;
    const { h: x, summary } = run({ remaining: (now) => (now.getTime() < reset ? 5 : 1000) });
    const result = await summary;

    const first = x.runTimes[0];
    expect(first?.at).toBe(30);
    expect(result.started).toBe(2);
    expect(x.lines.some((l) => l.startsWith('QUOTA') && l.includes('remaining=5 is below the 20 requests one item needs'))).toBe(true);
    expect(x.lines.some((l) => l.includes('waiting for the quota reset at'))).toBe(true);
    expect(x.lines.some((l) => l.startsWith('QUOTA') && l.includes('budget available again'))).toBe(true);
    expect(x.beats.filter((b) => minutesOf(b.at) < 30).map((b) => minutesOf(b.at))).toEqual([5, 10, 15, 20, 25]);
  });

  it('stays alive with heartbeats until the shift ends when the reset is later than the shift clock allows', async () => {
    const { h: x, summary } = run({ remaining: () => 5, resetAtUtc: '23:00' });
    const result = await summary;

    expect(result.reason).toBe('shift-ended');
    expect(result.started).toBe(0);
    expect(x.runItem).not.toHaveBeenCalled();
    expect(x.lines.some((l) => l.includes('is after the shift ends') && l.includes('staying alive with heartbeats'))).toBe(true);
    expect(x.beats.length).toBe(11);
    expect(x.clock.minutes()).toBe(60);
  });

  it('resumes work when the quota jumps back up before the reset', async () => {
    const topUp = T0 + 42 * MINUTE;
    const { h: x, summary } = run({ remaining: (now) => (now.getTime() < topUp ? 5 : 1000), resetAtUtc: '23:00' });
    const result = await summary;

    expect(x.runTimes[0]?.at).toBe(45);
    expect(result.started).toBeGreaterThanOrEqual(1);
    expect(x.lines.some((l) => l.includes('budget available again'))).toBe(true);
  });

  it('gives up with quota-starved when asked to stop instead of idling and the reset is out of reach', async () => {
    const { h: x, summary } = run({ remaining: () => 5, resetAtUtc: '23:00' }, { stopWhenIdle: true });
    const result = await summary;

    expect(result.reason).toBe('quota-starved');
    expect(x.lines.some((l) => l.startsWith('QUOTA') && l.includes('after the shift ends; stopping'))).toBe(true);
    expect(readManifestLenient(x.manifestPath).end).toEqual(expect.any(String));
  });

  it('checks the quota before every item of a cycle and waits when it runs out mid-cycle', async () => {
    let calls = 0;
    const { h: x, summary } = run({
      maxItemsPerCycle: 2,
      selectItems: () => [ITEM_A, ITEM_B],
      remaining: () => {
        calls += 1;
        return calls <= 1 ? 1000 : 5;
      },
      resetAtUtc: '23:00',
    });
    await summary;

    expect(x.runTimes.map((r) => r.id)).toEqual(['src-a']);
    expect(x.lines.some((l) => l.startsWith('QUOTA') && l.includes('not starting an item'))).toBe(true);
  });

  it('does not start items while the live quota cannot be read', async () => {
    const { h: x, summary } = run({
      remaining: () => {
        throw new Error('network down');
      },
      resetAtUtc: '23:00',
    });
    const result = await summary;

    expect(result.started).toBe(0);
    expect(x.lines.some((l) => l.startsWith('QUOTA') && l.includes('the live quota cannot be read'))).toBe(true);
  });

  it('raises MAX_ITEMS_PER_CYCLE=auto above 1 only when the budget affords more items than cycles remain, up to MAX_PARALLEL_ITEMS', async () => {
    const rich = run({ maxParallelItems: 3, remaining: () => 1000, selectItems: () => [] }, { stopWhenIdle: true });
    await rich.summary;
    const poor = run({ maxParallelItems: 3, remaining: () => 50, selectItems: () => [] }, { stopWhenIdle: true });
    await poor.summary;

    expect(rich.h.selectItems).toHaveBeenCalledWith(3);
    expect(poor.h.selectItems).toHaveBeenCalledWith(1);
  });
});

describe('items', () => {
  it('stops after the item limit', async () => {
    const { h: x, summary } = run(
      { maxItemsPerCycle: 3, selectItems: () => [ITEM_A, ITEM_B] },
      { maxItems: 1, stopWhenIdle: true },
    );
    const result = await summary;

    expect(result.reason).toBe('item-limit');
    expect(x.runItem).toHaveBeenCalledTimes(1);
    expect(x.selectItems).toHaveBeenCalledWith(1);
    expect(readManifestLenient(x.manifestPath).end).toEqual(expect.any(String));
  });

  it('stops when a cycle finds nothing and stopWhenIdle is set', async () => {
    const { h: x, summary } = run({ selectItems: () => [] }, { stopWhenIdle: true });
    const result = await summary;

    expect(result.reason).toBe('idle');
    expect(x.lines.some((l) => l.includes('no item to work on'))).toBe(true);
  });

  it('keeps cycling when nothing is found and stopWhenIdle is not set', async () => {
    const { h: x, summary } = run({ selectItems: () => [] });
    const result = await summary;

    expect(result.reason).toBe('shift-ended');
    expect(x.selectItems).toHaveBeenCalledTimes(2);
  });

  it('logs a scout failure, counts it and tries again next cycle', async () => {
    const { h: x, summary } = run({ selectItems: () => new Error('sonar is down') });
    const result = await summary;

    expect(result.scoutErrors).toBe(2);
    expect(x.lines.some((l) => l.includes('scout failed: sonar is down'))).toBe(true);
  });

  it('counts a skipped item as skipped, not started', async () => {
    const { summary } = run({ results: (item) => ({ status: 'skipped', context: emptyContext(item) }) });
    const result = await summary;

    expect(result.skipped).toBe(2);
    expect(result.started).toBe(0);
  });

  it('ends the cycle, not the shift, when an item is deferred', async () => {
    const { h: x, summary } = run({
      maxItemsPerCycle: 3,
      selectItems: () => [ITEM_A, ITEM_B],
      results: (item) => completed(item, 'DEFERRED'),
    });
    const result = await summary;

    expect(result.deferred).toBe(2);
    expect(x.runTimes.map((r) => r.id)).toEqual(['src-a', 'src-a']);
    expect(result.reason).toBe('shift-ended');
  });

  it('logs the real deferral reason when a provider deferral ends the cycle', async () => {
    const { h: x, summary } = run({
      maxItemsPerCycle: 3,
      selectItems: () => [ITEM_A, ITEM_B],
      results: (item) => ({
        status: 'completed',
        context: { ...emptyContext(item), outcome: 'DEFERRED', deferral: 'provider', reason: 'tirion deferred: connection_lost' },
      }),
    });
    await summary;

    const line = x.lines.find((l) => l.includes('deferred:'));
    expect(line).toContain('tirion deferred: connection_lost');
    expect(line).toContain('no more items this cycle');
    expect(x.runTimes.map((r) => r.id)).toEqual(['src-a', 'src-a']);
  });

  it('moves on to the next item after a mutation-infrastructure deferral, logging its reason', async () => {
    const { h: x, summary } = run({
      maxItemsPerCycle: 3,
      selectItems: () => [ITEM_A, ITEM_B],
      results: (item) => ({
        status: 'completed',
        context: {
          ...emptyContext(item),
          outcome: 'DEFERRED',
          deferral: 'mutation',
          reason: 'mutation check could not run (stryker-timeout): stryker exited with code 124',
        },
      }),
    });
    const result = await summary;

    expect(result.deferred).toBe(4);
    expect(x.runTimes.map((r) => r.id).slice(0, 2)).toEqual(['src-a', 'src-b']);
    const line = x.lines.find((l) => l.includes('deferred:'));
    expect(line).toContain('stryker-timeout');
    expect(line).toContain('moving on to the next item');
    expect(line).not.toContain('provider connection');
  });

  it(`stops retrying an item for the rest of the shift after ${MAX_ITEM_FAILURES} failures and moves on`, async () => {
    const { h: x, summary } = run(
      {
        hours: 3,
        selectItems: (limit) => [ITEM_A, ITEM_B].slice(0, limit),
        results: (item) => (item.id === 'src-a' ? { status: 'failed', itemId: item.id, error: 'verify: boom' } : completed(item)),
      },
      {},
    );
    const result = await summary;

    expect(x.runTimes.slice(0, 4).map((r) => r.id)).toEqual(['src-a', 'src-a', 'src-a', 'src-b']);
    expect(result.failed).toBe(MAX_ITEM_FAILURES);
    expect(x.lines.some((l) => l.includes('giving up on this item for the rest of the shift'))).toBe(true);
    expect(x.selectItems).toHaveBeenCalledWith(2);
  });

  it('turns an item that throws into a failed item and keeps the shift going', async () => {
    const { h: x, summary } = run({ results: () => new Error('worktree vanished') });
    const result = await summary;

    expect(result.failed).toBe(2);
    expect(result.reason).toBe('shift-ended');
    expect(x.lines.some((l) => l.includes('failed (1/3): worktree vanished'))).toBe(true);
  });

  it('does not count an interrupted item as a failure and runs it again later', async () => {
    const { h: x, summary } = run({
      hours: 3,
      results: (item, call) => (call === 1 ? new ShiftInterruptedError('tirion ended with code 143') : completed(item)),
    });
    const result = await summary;

    expect(result.failed).toBe(0);
    expect(x.lines.some((l) => l.includes('failed ('))).toBe(false);
    expect(x.lines.some((l) => l.includes('interrupted: ') && l.includes('the next start resumes at the same step'))).toBe(true);
    expect(result.completed).toBeGreaterThan(0);
  });

  it('does not count an interrupted result as a failure either', async () => {
    const { summary } = run({
      hours: 3,
      results: (item, call) => (call === 1 ? { status: 'interrupted', itemId: item.id, reason: 'stop' } : completed(item)),
    });
    expect((await summary).failed).toBe(0);
  });

  it('forgets earlier failures once an item succeeds', async () => {
    const { summary } = run({
      hours: 3,
      results: (item, call) => (call === 1 ? { status: 'failed', itemId: item.id, error: 'first try' } : completed(item)),
    });
    const result = await summary;

    expect(result.failed).toBe(1);
    expect(result.completed).toBe(5);
  });
});

describe('manifest and restarts', () => {
  const info = (start: Date) => ({
    start: formatLocalIso(start),
    pid: 1,
    nodeVersion: 'v22.18.0',
    gitSha: 'old',
    config: { kept: true },
    restartCount: 0,
  });

  it('counts a restart when the previous process died inside its shift, and keeps the original end time', async () => {
    const x = harness({ hours: 1 });
    createManifest(x.manifestPath, info(new Date(T0 - 10 * MINUTE)));
    const result = await runShift(x.deps);

    const manifest = readManifestLenient(x.manifestPath);
    expect(result.restarts).toBe(1);
    expect(manifest.restartCount).toBe(1);
    expect(manifest.start).toBe(formatLocalIso(new Date(T0 - 10 * MINUTE)));
    expect(manifest.config).toEqual({ kept: true });
    expect(x.clock.minutes()).toBe(50);
    expect(x.lines.some((l) => l.includes('shift resumed after a restart (restart #1)'))).toBe(true);
  });

  it('increments the count on every restart', async () => {
    const first = harness({ hours: 1 });
    createManifest(first.manifestPath, { ...info(new Date(T0 - 10 * MINUTE)), restartCount: 2 });
    const result = await runShift(first.deps);

    expect(result.restarts).toBe(3);
    expect(readManifestLenient(first.manifestPath).restartCount).toBe(3);
  });

  it('keeps a finished manifest as evidence and starts a new shift', async () => {
    const x = harness({ hours: 1 });
    createManifest(x.manifestPath, info(new Date(T0 - 5 * 60 * MINUTE)));
    finalizeManifest(x.manifestPath, x.logPath);
    const before = readFileSync(x.manifestPath, 'utf8');
    const result = await runShift(x.deps);

    const archived = readdirSync(x.dir).filter((name) => name.startsWith('shift-manifest.') && name !== 'shift-manifest.json');
    expect(archived).toHaveLength(1);
    expect(readFileSync(join(x.dir, archived[0] ?? ''), 'utf8')).toBe(before);
    expect(result.restarts).toBe(0);
    expect(readManifestLenient(x.manifestPath).restartCount).toBe(0);
  });

  it('starts a new shift, keeping the old manifest, when an unfinished one is past its own window', async () => {
    const x = harness({ hours: 1 });
    createManifest(x.manifestPath, info(new Date(T0 - 5 * 60 * MINUTE)));
    const before = readFileSync(x.manifestPath, 'utf8');
    const result = await runShift(x.deps);

    const archived = readdirSync(x.dir).filter((name) => name.startsWith('shift-manifest.') && name !== 'shift-manifest.json');
    expect(archived).toHaveLength(1);
    expect(readFileSync(join(x.dir, archived[0] ?? ''), 'utf8')).toBe(before);
    expect(result.restarts).toBe(0);
    expect(result.cycles).toBeGreaterThan(0);
    expect(readManifestLenient(x.manifestPath).restartCount).toBe(0);
  });

  it('never overwrites an earlier archive', async () => {
    const x = harness({ hours: 1 });
    for (let round = 0; round < 3; round += 1) {
      createManifest(x.manifestPath, info(new Date(T0 - 5 * 60 * MINUTE)));
      await runShift({ ...x.deps, clock: new FakeClock() });
    }

    const archived = readdirSync(x.dir).filter((name) => name.startsWith('shift-manifest.') && name !== 'shift-manifest.json');
    expect(archived).toHaveLength(3);
    expect(new Set(archived).size).toBe(3);
  });

  it('refuses to continue when the manifest is unreadable', async () => {
    const x = harness();
    writeFileSync(x.manifestPath, '{ not json');

    await expect(runShift(x.deps)).rejects.toThrow('is unreadable');
  });
});

describe('graceful stop and unexpected errors', () => {
  it('stops after the item in flight on a signal, regenerates the report and leaves the manifest open', async () => {
    const controller = new AbortController();
    const { h: x, summary } = run({
      signal: controller.signal,
      results: (item) => {
        controller.abort();
        return completed(item);
      },
    });
    const result = await summary;

    expect(result.reason).toBe('signal');
    expect(result.started).toBe(1);
    expect(x.regenerateReport).toHaveBeenCalled();
    expect(readManifestLenient(x.manifestPath).end).toBeNull();
    expect(x.lines.some((l) => l.includes('the manifest stays open so the next start resumes this shift'))).toBe(true);
  });

  it('does not start a cycle when the signal came first', async () => {
    const controller = new AbortController();
    controller.abort();
    const { h: x, summary } = run({ signal: controller.signal });
    const result = await summary;

    expect(result.reason).toBe('signal');
    expect(result.cycles).toBe(0);
    expect(x.runItem).not.toHaveBeenCalled();
  });

  it('stops idling on a signal', async () => {
    const controller = new AbortController();
    const x = harness({ signal: controller.signal });
    const original = x.clock.sleep.bind(x.clock);
    x.clock.sleep = async (ms: number) => {
      await original(ms);
      if (x.clock.minutes() >= 10) {
        controller.abort();
      }
    };
    const result = await runShift(x.deps);

    expect(result.reason).toBe('signal');
    expect(x.clock.minutes()).toBeLessThan(60);
  });

  it('logs an unexpected error, rethrows it and leaves the manifest unfinished', async () => {
    const x = harness();
    const broken = { ...x.deps.quota, check: async () => Promise.reject(new Error('boom')) };

    await expect(runShift({ ...x.deps, quota: broken })).rejects.toThrow('boom');
    expect(x.lines.some((l) => l.includes('shift aborted by an unexpected error: boom'))).toBe(true);
    expect(readManifestLenient(x.manifestPath).end).toBeNull();
    expect(existsSync(x.manifestPath)).toBe(true);
  });
});

describe('coverage readings', () => {
  function recorder(hasReadings = false) {
    const phases: string[] = [];
    const coverage: CoverageRecorder = {
      record: async (phase) => void phases.push(phase),
      hasReadings: () => hasReadings,
    };
    return { phases, coverage };
  }

  it('reads at the start, before the first cycle, and at the end, before the log hash is sealed', async () => {
    const x = harness({ hours: 1 });
    const { phases, coverage } = recorder();
    const order: string[] = [];
    const record = coverage.record;
    coverage.record = async (phase, itemId) => {
      order.push(`${phase}@${x.lines.length}`);
      await record(phase, itemId);
    };
    await runShift({ ...x.deps, coverage });

    expect(phases).toEqual(['start', 'end']);
    expect(order[0]).toMatch(/^start@1$/);
    expect(x.lines.slice(0, 1)[0]).toContain('shift started');
    expect(readManifestLenient(x.manifestPath).logSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('takes no end reading when a signal stops the shift, which is only paused', async () => {
    const controller = new AbortController();
    const x = harness({ signal: controller.signal });
    const { phases, coverage } = recorder();
    controller.abort();
    await runShift({ ...x.deps, coverage });

    expect(phases).toEqual(['start']);
  });

  it('takes no second start reading on a resumed shift that already has readings', async () => {
    const x = harness({ hours: 1 });
    createManifest(x.manifestPath, {
      start: formatLocalIso(new Date(T0 - 10 * MINUTE)),
      pid: 1,
      nodeVersion: 'v22.18.0',
      gitSha: 'abc1234',
      config: {},
      restartCount: 0,
    });
    const { phases, coverage } = recorder(true);
    await runShift({ ...x.deps, coverage });

    expect(phases).toEqual(['end']);
  });

  it('takes the start reading on a resumed shift whose start was never read', async () => {
    const x = harness({ hours: 1 });
    createManifest(x.manifestPath, {
      start: formatLocalIso(new Date(T0 - 10 * MINUTE)),
      pid: 1,
      nodeVersion: 'v22.18.0',
      gitSha: 'abc1234',
      config: {},
      restartCount: 0,
    });
    const { phases, coverage } = recorder(false);
    await runShift({ ...x.deps, coverage });

    expect(phases).toEqual(['start', 'end']);
  });

  it('runs without a recorder', async () => {
    const x = harness({ hours: 1 });

    await expect(runShift(x.deps)).resolves.toMatchObject({ reason: 'shift-ended' });
  });
});

describe('systemClock', () => {
  it('reads the real time and sleeps for the given time', async () => {
    const before = Date.now();
    await systemClock.sleep(15);

    expect(Date.now() - before).toBeGreaterThanOrEqual(10);
    expect(Math.abs(systemClock.now().getTime() - Date.now())).toBeLessThan(1000);
  });

  it('wakes early when the signal aborts, and at once when it already has', async () => {
    const controller = new AbortController();
    const started = Date.now();
    const sleeping = systemClock.sleep(60_000, controller.signal);
    controller.abort();
    await sleeping;
    await systemClock.sleep(60_000, controller.signal);

    expect(Date.now() - started).toBeLessThan(5000);
  });
});
