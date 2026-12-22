import { describe, expect, it, vi } from 'vitest';
import { QuotaReadError } from '../src/integrations/errors.js';
import {
  createRequestAccountant,
  parseQuotaPayload,
  readOpenRouterQuota,
  stripTrailingSlashes,
  type QuotaFetchFn,
} from '../src/integrations/quotaReader.js';

const KEY = 'test-token-placeholder';

function payload(used: number, limit: number, remaining: number): unknown {
  return { data: { free_model_daily_requests: { used, limit, remaining } } };
}

function respond(body: unknown, status = 200): QuotaFetchFn {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

describe('readOpenRouterQuota', () => {
  it('GETs /key with a Bearer header and returns the live values', async () => {
    const fetchFn = respond(payload(3, 50, 47));
    const quota = await readOpenRouterQuota(KEY, fetchFn);
    expect(quota).toEqual({ used: 3, limit: 50, remaining: 47 });
    const mock = vi.mocked(fetchFn);
    expect(mock.mock.calls[0]?.[0]).toBe('https://openrouter.ai/api/v1/key');
    expect(mock.mock.calls[0]?.[1]?.headers?.Authorization).toBe(`Bearer ${KEY}`);
  });

  it('treats the reported limit as data: 50 and 10000 are both accepted as is', async () => {
    expect((await readOpenRouterQuota(KEY, respond(payload(0, 50, 50)))).limit).toBe(50);
    expect(await readOpenRouterQuota(KEY, respond(payload(120, 10_000, 9_880)))).toEqual({
      used: 120,
      limit: 10_000,
      remaining: 9_880,
    });
  });

  it('follows the counter when remaining jumps back up after a reset', async () => {
    const responses = [payload(50, 50, 0), payload(0, 50, 50)];
    const fetchFn: QuotaFetchFn = async () => new Response(JSON.stringify(responses.shift()), { status: 200 });
    expect((await readOpenRouterQuota(KEY, fetchFn)).remaining).toBe(0);
    expect((await readOpenRouterQuota(KEY, fetchFn)).remaining).toBe(50);
  });

  it('honours a configured base URL', async () => {
    const fetchFn = respond(payload(0, 1, 1));
    await readOpenRouterQuota(KEY, fetchFn, 'https://proxy.example/v1/');
    expect(vi.mocked(fetchFn).mock.calls[0]?.[0]).toBe('https://proxy.example/v1/key');
  });

  it.each([
    ['no data object', {}],
    ['a missing daily object', { data: {} }],
    ['an array payload', []],
    ['a null remaining', { data: { free_model_daily_requests: { used: 0, limit: 50, remaining: null } } }],
    ['a negative used', payload(-1, 50, 51)],
    ['a fractional limit', payload(0, 50.5, 50)],
    ['a string remaining', { data: { free_model_daily_requests: { used: 0, limit: 50, remaining: '50' } } }],
  ])('rejects a malformed payload: %s', async (_name, body) => {
    await expect(readOpenRouterQuota(KEY, respond(body))).rejects.toBeInstanceOf(QuotaReadError);
  });

  it('reports HTTP 401 with its status and never leaks the key', async () => {
    const error = await readOpenRouterQuota(KEY, respond({ error: 'no' }, 401)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QuotaReadError);
    expect((error as QuotaReadError).status).toBe(401);
    expect((error as QuotaReadError).message).toContain('401');
    expect((error as QuotaReadError).message).not.toContain(KEY);
  });

  it('redacts the key from network failure messages', async () => {
    const fetchFn: QuotaFetchFn = async () => {
      throw new Error(`socket hang up for ${KEY}`);
    };
    const error = await readOpenRouterQuota(KEY, fetchFn).catch((e: unknown) => e);
    expect((error as Error).message).toContain('request failed');
    expect((error as Error).message).not.toContain(KEY);
  });

  it('rejects a non-JSON body and a missing key', async () => {
    const html: QuotaFetchFn = async () => new Response('<html>', { status: 200 });
    await expect(readOpenRouterQuota(KEY, html)).rejects.toThrow(/not valid JSON/);
    await expect(readOpenRouterQuota('', html)).rejects.toThrow(/no API key/);
  });

  it('strips trailing slashes in linear time, even for a pathological input', () => {
    expect(stripTrailingSlashes('https://x.example/v1///')).toBe('https://x.example/v1');
    expect(stripTrailingSlashes('https://x.example/v1')).toBe('https://x.example/v1');
    expect(stripTrailingSlashes('///')).toBe('');
    expect(stripTrailingSlashes('')).toBe('');
    const pathological = `${'/'.repeat(200_000)}a${'/'.repeat(200_000)}`;
    const started = Date.now();
    expect(stripTrailingSlashes(pathological)).toBe(`${'/'.repeat(200_000)}a`);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('parseQuotaPayload validates directly', () => {
    expect(parseQuotaPayload(payload(1, 2, 1))).toEqual({ used: 1, limit: 2, remaining: 1 });
  });
});

describe('createRequestAccountant', () => {
  it('accumulates per-call usage and per-label totals', () => {
    const accountant = createRequestAccountant();
    expect(accountant.totals()).toEqual({ calls: 0, requests: 0, inputTokens: 0, outputTokens: 0, estimatedUsdMicros: 0 });
    accountant.record({ requests: 9, inputTokens: 10, outputTokens: 5, estimatedUsdMicros: 100 }, 'a');
    accountant.record({ requests: 4, inputTokens: 1, outputTokens: 2 }, 'b');
    accountant.record({ requests: 6, inputTokens: 3, outputTokens: 3 }, 'a');
    accountant.record({ requests: 1, inputTokens: 0, outputTokens: 0 });
    expect(accountant.totals()).toEqual({ calls: 4, requests: 20, inputTokens: 14, outputTokens: 10, estimatedUsdMicros: 100 });
    expect(accountant.totalsFor('a')).toMatchObject({ calls: 2, requests: 15 });
    expect(accountant.totalsFor('missing').calls).toBe(0);
    expect(accountant.entries()).toHaveLength(4);
    expect(accountant.entries()[3]?.label).toBe('');
  });
});
