import { QuotaReadError } from './errors.js';

export interface QuotaSnapshot {
  used: number;
  limit: number;
  remaining: number;
}

export type QuotaFetchFn = (
  input: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<Response>;

export const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const DEFAULT_QUOTA_TIMEOUT_MS = 15_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readCount(source: Record<string, unknown>, field: string): number {
  const value = source[field];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new QuotaReadError(`data.free_model_daily_requests.${field} must be a non-negative integer`);
  }
  return value;
}

/** Validates a /key payload. The reported limit is data: it is returned as is and never compared to a constant. */
export function parseQuotaPayload(payload: unknown): QuotaSnapshot {
  const data = isRecord(payload) ? payload.data : undefined;
  const daily = isRecord(data) ? data.free_model_daily_requests : undefined;
  if (!isRecord(daily)) {
    throw new QuotaReadError('response has no data.free_model_daily_requests object');
  }
  return { used: readCount(daily, 'used'), limit: readCount(daily, 'limit'), remaining: readCount(daily, 'remaining') };
}

/** Linear scan; avoids a backtracking-prone regex on untrusted-length input. */
export function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

function redact(message: string, secret: string): string {
  return secret === '' ? message : message.split(secret).join('***');
}

async function fetchKeyResponse(apiKey: string, fetchFn: QuotaFetchFn, url: string, timeoutMs: number): Promise<Response> {
  try {
    return await fetchFn(url, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new QuotaReadError(`request failed: ${redact(reason, apiKey)}`);
  }
}

async function parseBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new QuotaReadError('response body is not valid JSON', response.status);
  }
}

/** GET {baseUrl}/key with the shift key. The key is sent only as a header and never appears in errors. */
export async function readOpenRouterQuota(
  apiKey: string,
  fetchFn: QuotaFetchFn = fetch,
  baseUrl: string = DEFAULT_OPENROUTER_BASE_URL,
  timeoutMs: number = DEFAULT_QUOTA_TIMEOUT_MS,
): Promise<QuotaSnapshot> {
  if (apiKey === '') {
    throw new QuotaReadError('no API key configured');
  }
  const response = await fetchKeyResponse(apiKey, fetchFn, `${stripTrailingSlashes(baseUrl)}/key`, timeoutMs);
  if (!response.ok) {
    throw new QuotaReadError(`HTTP ${response.status}`, response.status);
  }
  return parseQuotaPayload(await parseBody(response));
}

export interface RequestUsage {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  estimatedUsdMicros?: number | undefined;
}

export interface AccountedCall extends RequestUsage {
  label: string;
}

export interface UsageTotals {
  calls: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  estimatedUsdMicros: number;
}

/** Accumulates what each Tirion call really used, so the budget guard can read totals. */
export interface RequestAccountant {
  record(usage: RequestUsage, label?: string): void;
  totals(): UsageTotals;
  totalsFor(label: string): UsageTotals;
  entries(): readonly AccountedCall[];
}

function sumCalls(calls: readonly AccountedCall[]): UsageTotals {
  const totals: UsageTotals = { calls: calls.length, requests: 0, inputTokens: 0, outputTokens: 0, estimatedUsdMicros: 0 };
  for (const call of calls) {
    totals.requests += call.requests;
    totals.inputTokens += call.inputTokens;
    totals.outputTokens += call.outputTokens;
    totals.estimatedUsdMicros += call.estimatedUsdMicros ?? 0;
  }
  return totals;
}

export function createRequestAccountant(): RequestAccountant {
  const calls: AccountedCall[] = [];
  return {
    record(usage, label = '') {
      calls.push({ ...usage, label });
    },
    totals: () => sumCalls(calls),
    totalsFor: (label) => sumCalls(calls.filter((call) => call.label === label)),
    entries: () => [...calls],
  };
}
