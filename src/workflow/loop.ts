import { existsSync, renameSync } from 'fs';
import { dirname, join } from 'path';
import type { GulaamConfig } from '../config.js';
import { ShiftInterruptedError } from '../integrations/errors.js';
import { createManifest, finalizeManifest, readManifestLenient, recordRestart } from '../logging/manifest.js';
import { formatLocalIso, type ShiftLogger } from '../logging/shiftLogger.js';
import type { CoverageRecorder } from './coverageRecorder.js';
import { formatCount, type BudgetDecision, type QuotaGuard } from './quota.js';
import type { ShiftWorkflow } from './shiftWorkflow.js';
import type { ItemContext, ItemRunResult, ShiftItemInput } from './types.js';

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;

/** An item that failed this many times in one shift is left alone for the rest of it. */
export const MAX_ITEM_FAILURES = 3;

/** Time as the loop sees it. Tests inject a fake whose sleep moves the clock. */
export interface ShiftClock {
  now(): Date;
  /** Resolves after `ms`, or early when `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const systemClock: ShiftClock = {
  now: () => new Date(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted === true) {
        resolve();
        return;
      }
      const onAbort = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    }),
};

export type LoopConfig = Pick<
  GulaamConfig,
  'shiftDurationHours' | 'cycleIntervalMinutes' | 'maxItemsPerCycle' | 'maxParallelItems' | 'heartbeatMinutes'
>;

/** Regenerates runs/morning-report.{md,html}. `quiet` asks it to write no log line (the log hash is already sealed). */
export type ReportRegenerator = (options?: { quiet?: boolean }) => Promise<void> | void;

export function noopReportRegenerator(logger: ShiftLogger): ReportRegenerator {
  return () => logger.log('STATE', '-', 'report regeneration skipped: the report generator is not installed yet');
}

export interface ManifestSettings {
  path: string;
  logPath: string;
  gitSha: string;
  nodeVersion: string;
  pid: number;
  /** Already redacted (redactConfig). */
  config: Record<string, unknown>;
}

export interface LoopDeps {
  config: LoopConfig;
  logger: ShiftLogger;
  clock: ShiftClock;
  workflow: Pick<ShiftWorkflow, 'runItem' | 'selectItems'>;
  quota: QuotaGuard;
  manifest: ManifestSettings;
  regenerateReport?: ReportRegenerator;
  /** Reads the target's overall coverage at the start and end of a shift (runs/coverage.jsonl). Optional. */
  coverage?: CoverageRecorder;
  /** Aborted by SIGTERM or SIGINT: finish the step in flight, then stop. */
  signal?: AbortSignal;
}

export interface LoopOptions {
  /** Stop once this many items have been started (`once` uses 1). */
  maxItems?: number;
  /** Stop when a cycle finds nothing to do or the budget is spent, instead of idling until the shift ends. */
  stopWhenIdle?: boolean;
}

export type LoopEndReason = 'shift-ended' | 'signal' | 'idle' | 'item-limit' | 'quota-starved';

export interface LoopSummary {
  reason: LoopEndReason;
  cycles: number;
  started: number;
  completed: number;
  skipped: number;
  failed: number;
  deferred: number;
  scoutErrors: number;
  restarts: number;
}

interface Stats {
  started: number;
  completed: number;
  skipped: number;
  failed: number;
  deferred: number;
  scoutErrors: number;
}

interface LoopContext {
  deps: LoopDeps;
  options: LoopOptions;
  endsAt: Date;
  heartbeatMs: number;
  cycleMs: number;
  lastBeatAt: Date;
  cycle: number;
  nextCycleAt: Date;
  stats: Stats;
  failures: Map<string, number>;
}

type BudgetWait = { decision: BudgetDecision } | { end: LoopEndReason };
type IdleResult = { kind: 'reached' | 'ended' | 'signal' } | { kind: 'probe'; decision: BudgetDecision };
type Probe = () => Promise<BudgetDecision | undefined>;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function iso(date: Date): string {
  return formatLocalIso(date);
}

function say(ctx: LoopContext, message: string, itemId = '-'): void {
  ctx.deps.logger.log('STATE', itemId, message);
}

function sayQuota(ctx: LoopContext, message: string): void {
  ctx.deps.logger.log('QUOTA', '-', message);
}

function stopRequested(ctx: LoopContext): boolean {
  return ctx.deps.signal?.aborted === true;
}

function nowOf(ctx: LoopContext): Date {
  return ctx.deps.clock.now();
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

interface OpenedManifest {
  startedAt: Date;
  restarts: number;
  resumed: boolean;
}

function archivePath(path: string, stamp: string): string {
  const safe = stamp.replace(/[^0-9A-Za-z+-]/g, '-');
  const base = join(dirname(path), `shift-manifest.${safe}`);
  let candidate = `${base}.json`;
  for (let n = 2; existsSync(candidate); n += 1) {
    candidate = `${base}-${n}.json`;
  }
  return candidate;
}

/**
 * An unfinished manifest inside its own shift window means the last process died: record a restart and keep the
 * original start, so the shift still ends when it was always going to. Anything else is kept as evidence (renamed,
 * never overwritten) and a new shift begins.
 */
function openManifest(deps: LoopDeps, now: Date): OpenedManifest {
  const settings = deps.manifest;
  const existing = readManifestLenient(settings.path);
  const previousStart = typeof existing.start === 'string' ? Date.parse(existing.start) : Number.NaN;
  const windowMs = deps.config.shiftDurationHours * MS_PER_HOUR;
  if (existing.end === null && Number.isFinite(previousStart) && now.getTime() < previousStart + windowMs) {
    recordRestart(settings.path);
    return { startedAt: new Date(previousStart), restarts: (existing.restartCount ?? 0) + 1, resumed: true };
  }
  if (existsSync(settings.path)) {
    renameSync(settings.path, archivePath(settings.path, existing.end ?? existing.start ?? iso(now)));
  }
  createManifest(settings.path, {
    start: iso(now),
    pid: settings.pid,
    nodeVersion: settings.nodeVersion,
    gitSha: settings.gitSha,
    config: settings.config,
    restartCount: 0,
  });
  return { startedAt: now, restarts: 0, resumed: false };
}

// ---------------------------------------------------------------------------
// Heartbeat and idling
// ---------------------------------------------------------------------------

function finiteOrZero(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) ? value : 0;
}

/** Writes a heartbeat when one is due. Items run in the foreground, so a late heartbeat is written as soon as it can be. */
function beat(ctx: LoopContext): void {
  const now = nowOf(ctx);
  if (now.getTime() - ctx.lastBeatAt.getTime() < ctx.heartbeatMs) {
    return;
  }
  const reading = ctx.deps.quota.last();
  ctx.deps.logger.heartbeat(ctx.cycle, ctx.nextCycleAt, finiteOrZero(reading?.used), reading?.limit ?? 0);
  ctx.lastBeatAt = now;
}

/** Sleeps in heartbeat-sized slices until `target`, the end of the shift or a signal. `probe` runs after each slice. */
async function idleUntil(ctx: LoopContext, target: Date, probe?: Probe): Promise<IdleResult> {
  for (;;) {
    if (stopRequested(ctx)) {
      return { kind: 'signal' };
    }
    const now = nowOf(ctx).getTime();
    if (now >= ctx.endsAt.getTime()) {
      return { kind: 'ended' };
    }
    beat(ctx);
    if (now >= target.getTime()) {
      return { kind: 'reached' };
    }
    const untilBeat = ctx.lastBeatAt.getTime() + ctx.heartbeatMs - now;
    await ctx.deps.clock.sleep(Math.min(target.getTime() - now, ctx.endsAt.getTime() - now, untilBeat), ctx.deps.signal);
    const decision = probe === undefined ? undefined : await probe();
    if (decision !== undefined) {
      return { kind: 'probe', decision };
    }
  }
}

// ---------------------------------------------------------------------------
// Budget
// ---------------------------------------------------------------------------

function describeShortfall(decision: BudgetDecision): string {
  if (decision.unreadable) {
    return 'the live quota cannot be read';
  }
  return `remaining=${formatCount(decision.remaining)} is below the ${decision.cost} requests one item needs (cap ${decision.cap} per Tirion call)`;
}

function announceWait(ctx: LoopContext, decision: BudgetDecision, resetAt: Date, clockAllows: boolean): void {
  const wait = clockAllows
    ? `waiting for the quota reset at ${iso(resetAt)}; heartbeats continue`
    : `the next reset at ${iso(resetAt)} is after the shift ends at ${iso(ctx.endsAt)}; staying alive with heartbeats until the shift ends or the quota recovers`;
  sayQuota(ctx, `${describeShortfall(decision)}; not starting an item; ${wait}`);
}

function readableProbe(ctx: LoopContext): Probe {
  return async () => {
    const decision = await ctx.deps.quota.check();
    return decision.ok ? decision : undefined;
  };
}

function resumeWith(ctx: LoopContext, decision: BudgetDecision): BudgetWait {
  sayQuota(ctx, `budget available again: remaining=${formatCount(decision.remaining)}, one item costs ${decision.cost}; resuming`);
  return { decision };
}

function idleEnd(kind: 'ended' | 'signal'): LoopEndReason {
  return kind === 'signal' ? 'signal' : 'shift-ended';
}

/** Where to wait until: the reset when the shift clock allows it, otherwise the end of the shift (or give up). */
function planWait(ctx: LoopContext, decision: BudgetDecision): { target: Date; giveUp: boolean } {
  const resetAt = ctx.deps.quota.nextReset(nowOf(ctx));
  const clockAllows = resetAt.getTime() <= ctx.endsAt.getTime();
  if (!clockAllows && ctx.options.stopWhenIdle === true) {
    sayQuota(ctx, `${describeShortfall(decision)}; the next reset at ${iso(resetAt)} is after the shift ends; stopping`);
    return { target: ctx.endsAt, giveUp: true };
  }
  announceWait(ctx, decision, resetAt, clockAllows);
  return { target: clockAllows ? resetAt : ctx.endsAt, giveUp: false };
}

/** Waits, with heartbeats, for the reset (when the shift clock allows it) or for the quota to recover on its own. */
async function waitForBudget(ctx: LoopContext, first: BudgetDecision): Promise<BudgetWait> {
  let decision = first;
  for (;;) {
    const plan = planWait(ctx, decision);
    if (plan.giveUp) {
      return { end: 'quota-starved' };
    }
    const idle = await idleUntil(ctx, plan.target, readableProbe(ctx));
    if (idle.kind === 'probe') {
      return resumeWith(ctx, idle.decision);
    }
    if (idle.kind !== 'reached') {
      return { end: idleEnd(idle.kind) };
    }
    decision = await ctx.deps.quota.check();
    if (decision.ok) {
      return resumeWith(ctx, decision);
    }
  }
}

/** The live quota check before an item. Returns the decision, or why the shift cannot continue. */
async function awaitBudget(ctx: LoopContext): Promise<BudgetWait> {
  const decision = await ctx.deps.quota.check();
  return decision.ok ? { decision } : waitForBudget(ctx, decision);
}

// ---------------------------------------------------------------------------
// Items and cycles
// ---------------------------------------------------------------------------

function limitReached(ctx: LoopContext): LoopEndReason | undefined {
  if (stopRequested(ctx)) {
    return 'signal';
  }
  const { maxItems } = ctx.options;
  return maxItems !== undefined && ctx.stats.started >= maxItems ? 'item-limit' : undefined;
}

function noteFailure(ctx: LoopContext, item: ShiftItemInput, error: string): void {
  const count = (ctx.failures.get(item.id) ?? 0) + 1;
  ctx.failures.set(item.id, count);
  ctx.stats.failed += 1;
  say(ctx, `failed (${count}/${MAX_ITEM_FAILURES}): ${error}`, item.id);
  if (count >= MAX_ITEM_FAILURES) {
    say(ctx, `giving up on this item for the rest of the shift after ${count} failed attempts`, item.id);
  }
}

type ItemFlow = 'continue' | 'stop-cycle';

function record(ctx: LoopContext, item: ShiftItemInput, result: ItemRunResult): ItemFlow {
  if (result.status === 'skipped') {
    ctx.stats.skipped += 1;
    return 'continue';
  }
  ctx.stats.started += 1;
  if (result.status === 'interrupted') {
    return 'stop-cycle';
  }
  if (result.status === 'failed') {
    noteFailure(ctx, item, result.error);
    return 'continue';
  }
  ctx.failures.delete(item.id);
  if (result.context.outcome === 'DEFERRED') {
    return recordDeferred(ctx, item, result.context);
  }
  ctx.stats.completed += 1;
  return 'continue';
}

/** A provider deferral ends the cycle; a mutation-infrastructure deferral only concerns its own item. */
function recordDeferred(ctx: LoopContext, item: ShiftItemInput, context: ItemContext): ItemFlow {
  ctx.stats.deferred += 1;
  const reason = context.reason ?? 'no reason recorded';
  if (context.deferral === 'mutation') {
    say(ctx, `deferred: ${reason}; moving on to the next item`, item.id);
    return 'continue';
  }
  say(ctx, `deferred: ${reason}; the provider connection stayed down, so no more items this cycle`, item.id);
  return 'stop-cycle';
}

/** A stop that surfaced as a throw is no failure: it is not counted, and the item resumes at the same step. */
function resultOfThrown(ctx: LoopContext, item: ShiftItemInput, error: unknown): ItemRunResult {
  if (error instanceof ShiftInterruptedError) {
    say(ctx, `interrupted: ${error.message}; nothing was recorded, the next start resumes at the same step`, item.id);
    return { status: 'interrupted', itemId: item.id, reason: error.message };
  }
  return { status: 'failed', itemId: item.id, error: describe(error) };
}

async function runOne(ctx: LoopContext, item: ShiftItemInput): Promise<ItemFlow> {
  say(ctx, `starting in cycle ${ctx.cycle}`, item.id);
  let result: ItemRunResult;
  try {
    result = await ctx.deps.workflow.runItem(item);
  } catch (error) {
    result = resultOfThrown(ctx, item, error);
  }
  return record(ctx, item, result);
}

function blockedIds(ctx: LoopContext): Set<string> {
  const blocked = new Set<string>();
  for (const [id, count] of ctx.failures) {
    if (count >= MAX_ITEM_FAILURES) {
      blocked.add(id);
    }
  }
  return blocked;
}

/** MAX_ITEMS_PER_CYCLE=auto rises above 1 only when the budget affords more items than cycles remain, up to MAX_PARALLEL_ITEMS. */
function cycleLimit(ctx: LoopContext, decision: BudgetDecision): number {
  const { config } = ctx.deps;
  let perCycle: number;
  if (typeof config.maxItemsPerCycle === 'number') {
    perCycle = config.maxItemsPerCycle;
  } else {
    const cyclesLeft = Math.max(1, Math.ceil((ctx.endsAt.getTime() - nowOf(ctx).getTime()) / ctx.cycleMs));
    perCycle = Math.min(Math.max(1, Math.ceil(decision.affordable / cyclesLeft)), Math.max(1, config.maxParallelItems));
  }
  const { maxItems } = ctx.options;
  return Math.max(0, maxItems === undefined ? perCycle : Math.min(perCycle, maxItems - ctx.stats.started));
}

async function pickItems(ctx: LoopContext, decision: BudgetDecision): Promise<ShiftItemInput[]> {
  const limit = cycleLimit(ctx, decision);
  const blocked = blockedIds(ctx);
  try {
    const picked = await ctx.deps.workflow.selectItems(limit + blocked.size);
    return picked.filter((item) => !blocked.has(item.id)).slice(0, limit);
  } catch (error) {
    ctx.stats.scoutErrors += 1;
    say(ctx, `scout failed: ${describe(error)}; the next cycle tries again`);
    return [];
  }
}

async function processItems(ctx: LoopContext, items: ShiftItemInput[]): Promise<LoopEndReason | undefined> {
  for (const [index, item] of items.entries()) {
    if (index > 0) {
      const budget = await awaitBudget(ctx);
      if ('end' in budget) {
        return budget.end;
      }
    }
    const flow = await runOne(ctx, item);
    beat(ctx);
    const end = limitReached(ctx);
    if (end !== undefined || flow === 'stop-cycle') {
      return end;
    }
  }
  return undefined;
}

function beginCycle(ctx: LoopContext): void {
  ctx.cycle += 1;
  ctx.nextCycleAt = new Date(nowOf(ctx).getTime() + ctx.cycleMs);
  say(ctx, `cycle ${ctx.cycle} started; the next one is due at ${iso(ctx.nextCycleAt)}`);
}

async function runCycle(ctx: LoopContext): Promise<LoopEndReason | undefined> {
  beginCycle(ctx);
  const budget = await awaitBudget(ctx);
  if ('end' in budget) {
    return budget.end;
  }
  const items = await pickItems(ctx, budget.decision);
  if (items.length === 0) {
    say(ctx, `cycle ${ctx.cycle}: no item to work on`);
    return ctx.options.stopWhenIdle === true ? 'idle' : undefined;
  }
  return processItems(ctx, items);
}

async function regenerate(ctx: LoopContext, quiet = false): Promise<void> {
  const regenerateReport = ctx.deps.regenerateReport ?? noopReportRegenerator(ctx.deps.logger);
  try {
    await regenerateReport({ quiet });
  } catch (error) {
    if (quiet) {
      return;
    }
    say(ctx, `report regeneration failed: ${describe(error)}`);
  }
}

/** The shift's first reading. A resumed shift only takes one when none was ever recorded (its start was never read). */
async function recordStartCoverage(ctx: LoopContext, opened: OpenedManifest): Promise<void> {
  const { coverage } = ctx.deps;
  if (coverage !== undefined && (!opened.resumed || !coverage.hasReadings())) {
    await coverage.record('start');
  }
}

async function runCycles(ctx: LoopContext): Promise<LoopEndReason> {
  for (;;) {
    if (stopRequested(ctx)) {
      return 'signal';
    }
    if (nowOf(ctx).getTime() >= ctx.endsAt.getTime()) {
      return 'shift-ended';
    }
    const end = await runCycle(ctx);
    await regenerate(ctx);
    if (end !== undefined) {
      return end;
    }
    const idle = await idleUntil(ctx, ctx.nextCycleAt);
    if (idle.kind === 'signal' || idle.kind === 'ended') {
      return idleEnd(idle.kind);
    }
  }
}

// ---------------------------------------------------------------------------
// Shift
// ---------------------------------------------------------------------------

function createContext(deps: LoopDeps, options: LoopOptions, opened: OpenedManifest, now: Date): LoopContext {
  return {
    deps,
    options,
    endsAt: new Date(opened.startedAt.getTime() + deps.config.shiftDurationHours * MS_PER_HOUR),
    heartbeatMs: deps.config.heartbeatMinutes * MS_PER_MINUTE,
    cycleMs: deps.config.cycleIntervalMinutes * MS_PER_MINUTE,
    lastBeatAt: now,
    cycle: 0,
    nextCycleAt: now,
    stats: { started: 0, completed: 0, skipped: 0, failed: 0, deferred: 0, scoutErrors: 0 },
    failures: new Map(),
  };
}

function announceStart(ctx: LoopContext, opened: OpenedManifest): void {
  const { config } = ctx.deps;
  const plan = `cycle every ${config.cycleIntervalMinutes} min, heartbeat every ${config.heartbeatMinutes} min, ends at ${iso(ctx.endsAt)}`;
  say(
    ctx,
    opened.resumed
      ? `shift resumed after a restart (restart #${opened.restarts}); original start ${iso(opened.startedAt)}; ${plan}`
      : `shift started at ${iso(opened.startedAt)}; ${plan}`,
  );
}

function summarise(ctx: LoopContext, reason: LoopEndReason, restarts: number): LoopSummary {
  return { reason, cycles: ctx.cycle, restarts, ...ctx.stats };
}

async function finish(ctx: LoopContext, summary: LoopSummary): Promise<void> {
  const { reason, cycles, started, completed, skipped, failed, deferred, scoutErrors } = summary;
  say(
    ctx,
    `shift stopped: reason=${reason} cycles=${cycles} items started=${started} completed=${completed} skipped=${skipped} failed=${failed} deferred=${deferred} scout-errors=${scoutErrors}`,
  );
  if (reason === 'signal') {
    say(ctx, 'stopped by a signal; the manifest stays open so the next start resumes this shift');
  }
  if (reason !== 'signal') {
    // Not on a signal: the shift is only paused, and a coverage run would hold up the shutdown.
    await ctx.deps.coverage?.record('end');
  }
  await regenerate(ctx);
  if (reason !== 'signal') {
    finalizeManifest(ctx.deps.manifest.path, ctx.deps.manifest.logPath);
    // The report above was built before the manifest was sealed. Rebuild it once more, silently (a log line now would
    // break the hash just written), so the final report shows the finished shift and its log hash.
    await regenerate(ctx, true);
  }
}

/**
 * One shift: cycles every CYCLE_INTERVAL_MINUTES until SHIFT_DURATION_HOURS have passed, a heartbeat every
 * HEARTBEAT_MINUTES, a live quota check before every item, the report regenerated after each cycle and at the end.
 * A graceful stop (signal) leaves the manifest open; every other normal end writes the end time and the log hash.
 * An unexpected error propagates without finalising, so the next start counts as a restart.
 */
export async function runShift(deps: LoopDeps, options: LoopOptions = {}): Promise<LoopSummary> {
  const now = deps.clock.now();
  const opened = openManifest(deps, now);
  const ctx = createContext(deps, options, opened, now);
  announceStart(ctx, opened);
  let reason: LoopEndReason;
  try {
    await recordStartCoverage(ctx, opened);
    reason = await runCycles(ctx);
  } catch (error) {
    say(ctx, `shift aborted by an unexpected error: ${describe(error)}`);
    throw error;
  }
  const summary = summarise(ctx, reason, opened.restarts);
  await finish(ctx, summary);
  return summary;
}
