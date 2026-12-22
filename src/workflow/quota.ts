import {
  affordableItems,
  effectiveRemaining,
  itemCost,
  plannedItems,
  resolveTirionCap,
  type GulaamConfig,
  type TirionCapConfig,
} from '../config.js';
import { QuotaReadError } from '../integrations/errors.js';
import {
  readOpenRouterQuota,
  type QuotaFetchFn,
  type QuotaSnapshot,
  type RequestAccountant,
} from '../integrations/quotaReader.js';
import type { ShiftLogger } from '../logging/shiftLogger.js';
import type { TirionInvoker } from './types.js';

export type QuotaConfig = TirionCapConfig &
  Pick<
    GulaamConfig,
    'quotaSource' | 'dailyRequestCap' | 'quotaResetAtUtc' | 'prBodyLlm' | 'openrouterApiKey' | 'openrouterBaseUrl'
  >;

/** One reading of the budget. `remaining` and `limit` are Infinity for QUOTA_SOURCE=unlimited. */
export type QuotaReading = QuotaSnapshot;

/** Reads the budget live. It never caches: every call asks again. */
export type QuotaSource = () => Promise<QuotaReading>;

export interface QuotaSourceDeps {
  fetchFn?: QuotaFetchFn | undefined;
  accountant: RequestAccountant;
  now?: () => Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The first QUOTA_RESET_AT_UTC (HH:MM) strictly after `now`. */
export function nextResetAt(now: Date, resetAtUtc: string): Date {
  const [hours = '0', minutes = '0'] = resetAtUtc.split(':');
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), Number(hours), Number(minutes));
  return new Date(today > now.getTime() ? today : today + DAY_MS);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function formatCount(value: number): string {
  return Number.isFinite(value) ? String(value) : 'unlimited';
}

function liveSource(config: QuotaConfig, deps: QuotaSourceDeps): QuotaSource {
  return async () => {
    const live = await readOpenRouterQuota(config.openrouterApiKey, deps.fetchFn, config.openrouterBaseUrl);
    const limit = config.dailyRequestCap === undefined ? live.limit : Math.min(live.limit, config.dailyRequestCap);
    return { used: live.used, limit, remaining: effectiveRemaining(live.remaining, config.dailyRequestCap) };
  };
}

/**
 * QUOTA_SOURCE=static: DAILY_REQUEST_CAP minus the requests Tirion calls used in this process since the last
 * QUOTA_RESET_AT_UTC. A restart cannot know earlier usage, so it starts from the full cap.
 */
function staticSource(config: QuotaConfig, deps: QuotaSourceDeps): QuotaSource {
  const cap = config.dailyRequestCap;
  if (cap === undefined) {
    return async () => {
      throw new QuotaReadError('QUOTA_SOURCE=static needs DAILY_REQUEST_CAP');
    };
  }
  const now = deps.now ?? (() => new Date());
  let baseline = deps.accountant.totals().requests;
  let resetAt = nextResetAt(now(), config.quotaResetAtUtc);
  return async () => {
    if (now().getTime() >= resetAt.getTime()) {
      baseline = deps.accountant.totals().requests;
      resetAt = nextResetAt(now(), config.quotaResetAtUtc);
    }
    const used = Math.max(0, deps.accountant.totals().requests - baseline);
    return { used, limit: cap, remaining: Math.max(0, cap - used) };
  };
}

export function createQuotaSource(config: QuotaConfig, deps: QuotaSourceDeps): QuotaSource {
  switch (config.quotaSource) {
    case 'openrouter-key':
      return liveSource(config, deps);
    case 'static':
      return staticSource(config, deps);
    case 'unlimited':
      return async () => ({ used: deps.accountant.totals().requests, limit: Infinity, remaining: Infinity });
  }
}

export interface BudgetDecision {
  /** True when remaining covers what one item costs. */
  ok: boolean;
  /** True when the live quota could not be read; the item is not started. */
  unreadable: boolean;
  remaining: number;
  cost: number;
  /** The per-Tirion-call request cap this decision priced the item with. */
  cap: number;
  affordable: number;
}

export interface QuotaGuard {
  /** Reads the quota live and decides whether one more item may start (AGENTS.md section 4.1). */
  check(): Promise<BudgetDecision>;
  /** The live `--max-model-requests` for the next Tirion call. */
  tirionCap(): Promise<number>;
  /** Re-reads the counter after a Tirion call and logs it. Never throws. */
  afterTirionCall(): Promise<void>;
  /** PR_BODY_LLM=auto: true while the quota still covers every planned item's Tirion cost plus the one call. */
  prBodyAllowed(): Promise<boolean>;
  nextReset(now: Date): Date;
  last(): QuotaReading | undefined;
}

export interface QuotaGuardOptions {
  config: QuotaConfig;
  source: QuotaSource;
  logger: ShiftLogger;
}

export function createQuotaGuard({ config, source, logger }: QuotaGuardOptions): QuotaGuard {
  let lastReading: QuotaReading | undefined;

  async function read(): Promise<QuotaReading> {
    lastReading = await source();
    return lastReading;
  }

  function price(remaining: number): { cap: number; cost: number } {
    const cap = resolveTirionCap(config, remaining);
    return { cap, cost: itemCost(cap, config.prBodyLlm !== 'off') };
  }

  async function check(): Promise<BudgetDecision> {
    let reading: QuotaReading;
    try {
      reading = await read();
    } catch (error) {
      logger.log('QUOTA', '-', `could not read the live quota (${describe(error)}); not starting an item until it can be read`);
      return { ok: false, unreadable: true, remaining: lastReading?.remaining ?? 0, cost: 0, cap: 0, affordable: 0 };
    }
    const { cap, cost } = price(reading.remaining);
    return {
      ok: reading.remaining >= cost,
      unreadable: false,
      remaining: reading.remaining,
      cost,
      cap,
      affordable: affordableItems(reading.remaining, cost, config.quotaSafety),
    };
  }

  async function tirionCap(): Promise<number> {
    if (typeof config.tirionMaxModelRequests === 'number') {
      return config.tirionMaxModelRequests;
    }
    try {
      return resolveTirionCap(config, (await read()).remaining);
    } catch (error) {
      const cap = resolveTirionCap(config, lastReading?.remaining ?? 0);
      logger.log('QUOTA', '-', `could not read the live quota for the Tirion cap (${describe(error)}); using ${cap}`);
      return cap;
    }
  }

  async function afterTirionCall(): Promise<void> {
    try {
      const reading = await read();
      logger.log(
        'QUOTA',
        '-',
        `after the Tirion call: remaining=${formatCount(reading.remaining)} used=${reading.used} limit=${formatCount(reading.limit)}`,
      );
    } catch (error) {
      logger.log('QUOTA', '-', `could not re-read the live quota after the Tirion call (${describe(error)})`);
    }
  }

  async function prBodyAllowed(): Promise<boolean> {
    try {
      const { remaining } = await read();
      return remaining >= plannedItems(config) * 2 * resolveTirionCap(config, remaining) + 1;
    } catch (error) {
      logger.log('QUOTA', '-', `could not read the live quota for the PR body step (${describe(error)}); using the template`);
      return false;
    }
  }

  return {
    check,
    tirionCap,
    afterTirionCall,
    prBodyAllowed,
    nextReset: (now) => nextResetAt(now, config.quotaResetAtUtc),
    last: () => lastReading,
  };
}

/** Wraps a Tirion invoker so the quota is re-read after every call, whatever its outcome. */
export function guardTirion(invoker: TirionInvoker, guard: Pick<QuotaGuard, 'afterTirionCall'>): TirionInvoker {
  return async (options) => {
    try {
      return await invoker(options);
    } finally {
      await guard.afterTirionCall();
    }
  };
}
