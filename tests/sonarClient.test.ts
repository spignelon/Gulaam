import { describe, expect, it, vi } from 'vitest';
import { SonarApiError, SonarTaskError, SonarTimeoutError } from '../src/integrations/errors.js';
import { createSonarClient, isMergeableGate, type FetchFn } from '../src/integrations/sonarClient.js';

const TOKEN = 'test-token-placeholder';
const KEY = 'org_proj';

type Handler = (url: URL) => { status?: number; body?: unknown; raw?: string } | Error;

function fakeFetch(handler: Handler): { fetch: FetchFn; urls: URL[]; headers: Array<Record<string, string> | undefined> } {
  const urls: URL[] = [];
  const headers: Array<Record<string, string> | undefined> = [];
  const fetch: FetchFn = async (input, init) => {
    urls.push(input);
    headers.push(init?.headers);
    const out = handler(input);
    if (out instanceof Error) {
      throw out;
    }
    const status = out.status ?? 200;
    const payload = out.raw ?? JSON.stringify(out.body ?? {});
    return new Response(payload, { status });
  };
  return { fetch, urls, headers };
}

function client(handler: Handler, extra: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {}) {
  const fake = fakeFetch(handler);
  const sonar = createSonarClient({
    hostUrl: 'https://sonar.example',
    token: TOKEN,
    projectKey: KEY,
    fetch: fake.fetch,
    ...extra,
  });
  return { sonar, ...fake };
}

function component(path: string, measures: Record<string, string>): unknown {
  return { key: `${KEY}:${path}`, path, measures: Object.entries(measures).map(([metric, value]) => ({ metric, value })) };
}

describe('getUncoveredFiles', () => {
  it('ranks by (lines + conditions) x max(1, complexity), skipping excluded, test and covered files', async () => {
    const { sonar, urls, headers } = client(() => ({
      body: {
        components: [
          component('src/a.ts', { uncovered_lines: '10', uncovered_conditions: '0', complexity: '2' }),
          component('src/b.ts', { uncovered_lines: '3', uncovered_conditions: '2', complexity: '10' }),
          component('src/c.ts', { uncovered_lines: '0', uncovered_conditions: '0', complexity: '9' }),
          component('src/gen/d.ts', { uncovered_lines: '50', uncovered_conditions: '0', complexity: '1' }),
          component('src/e.test.ts', { uncovered_lines: '50', uncovered_conditions: '0', complexity: '1' }),
          component('src/f.ts', { uncovered_lines: '0', uncovered_conditions: '4' }),
        ],
        paging: { pageIndex: 1, pageSize: 500, total: 6 },
      },
    }));
    const files = await sonar.getUncoveredFiles(['src/gen/**']);
    expect(files.map((f) => [f.path, f.score])).toEqual([
      ['src/b.ts', 50],
      ['src/a.ts', 20],
      ['src/f.ts', 4],
    ]);
    expect(urls[0]?.pathname).toBe('/api/measures/component_tree');
    expect(urls[0]?.searchParams.get('qualifiers')).toBe('FIL');
    expect(headers[0]?.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('paginates until the reported total is reached', async () => {
    const pages: number[] = [];
    const { sonar } = client((url) => {
      const page = Number(url.searchParams.get('p'));
      pages.push(page);
      return {
        body: {
          components: [component(`src/p${page}.ts`, { uncovered_lines: '1' })],
          paging: { total: 501 },
        },
      };
    });
    // PAGE_SIZE is 500, so total 501 needs a second page; the second page then stops the loop.
    const files = await sonar.getUncoveredFiles();
    expect(pages).toEqual([1, 2]);
    expect(files).toHaveLength(2);
  });

  it.each([
    ['components is missing', { paging: { total: 0 } }],
    ['components is not an array', { components: {}, paging: { total: 0 } }],
    ['a component is not an object', { components: ['x'], paging: { total: 1 } }],
    ['a component has no path', { components: [{ measures: [] }], paging: { total: 1 } }],
    ['a measure value is not numeric', { components: [component('a.ts', { uncovered_lines: 'abc' })], paging: { total: 1 } }],
    ['a measure entry is not an object', { components: [{ path: 'a.ts', measures: [1] }], paging: { total: 1 } }],
    ['paging total is missing', { components: [component('a.ts', { uncovered_lines: '1' })] }],
  ])('rejects a malformed payload when %s', async (_name, body) => {
    const { sonar } = client(() => ({ body }));
    await expect(sonar.getUncoveredFiles()).rejects.toBeInstanceOf(SonarApiError);
  });
});

describe('getOverallCoverage', () => {
  const measures = (values: Record<string, unknown>): unknown => ({
    component: { key: KEY, measures: Object.entries(values).map(([metric, value]) => ({ metric, value })) },
  });

  it('asks for the three coverage metrics of the project and returns them as numbers', async () => {
    const { sonar, urls, headers } = client(() => ({
      body: measures({ coverage: '41.2', line_coverage: '44', branch_coverage: '30.5' }),
    }));

    expect(await sonar.getOverallCoverage()).toEqual({ coverage: 41.2, line_coverage: 44, branch_coverage: 30.5 });
    expect(urls[0]?.pathname).toBe('/api/measures/component');
    expect(urls[0]?.searchParams.get('component')).toBe(KEY);
    expect(urls[0]?.searchParams.get('metricKeys')).toBe('coverage,line_coverage,branch_coverage');
    expect(urls[0]?.searchParams.has('branch')).toBe(false);
    expect(headers[0]?.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('leaves out a metric Sonar did not report (a file set with no branches) and any other measure', async () => {
    const { sonar } = client(() => ({ body: measures({ coverage: '100', line_coverage: '100', ncloc: '4000' }) }));

    expect(await sonar.getOverallCoverage()).toEqual({ coverage: 100, line_coverage: 100 });
  });

  it('accepts numeric values and the 0 and 100 limits', async () => {
    const { sonar } = client(() => ({ body: measures({ coverage: 0, line_coverage: 100 }) }));

    expect(await sonar.getOverallCoverage()).toEqual({ coverage: 0, line_coverage: 100 });
  });

  it.each([
    ['component is missing', {}],
    ['component is not an object', { component: 'x' }],
    ['measures is not an array', { component: { measures: {} } }],
    ['a measure entry is not an object', { component: { measures: [3] } }],
    ['a measure has no metric name', { component: { measures: [{ value: '1' }] } }],
    ['a value is not numeric', measures({ coverage: 'high' })],
    ['a value is negative', measures({ coverage: '-3' })],
    ['a value is above 100', measures({ coverage: '101' })],
    ['no coverage measure is reported yet', measures({ ncloc: '10' })],
    ['there are no measures at all', { component: { key: KEY } }],
  ])('rejects a malformed or empty payload when %s', async (_name, body) => {
    const { sonar } = client(() => ({ body }));

    await expect(sonar.getOverallCoverage()).rejects.toBeInstanceOf(SonarApiError);
  });

  it('maps an HTTP failure to SonarApiError without leaking the token', async () => {
    const { sonar } = client(() => ({ status: 404 }));

    await expect(sonar.getOverallCoverage()).rejects.toMatchObject({ name: 'SonarApiError', status: 404 });

    const down = client(() => new Error(`connect failed for ${TOKEN}`));
    const error = await down.sonar.getOverallCoverage().catch((e: unknown) => e);
    expect((error as Error).message).not.toContain(TOKEN);
  });
});

describe('transport errors', () => {
  it('maps HTTP failures to SonarApiError with the status', async () => {
    const { sonar } = client(() => ({ status: 401 }));
    await expect(sonar.getQualityGate({ branch: 'main' })).rejects.toMatchObject({ name: 'SonarApiError', status: 401 });
  });

  it('maps a network failure and never leaks the token', async () => {
    const { sonar } = client(() => new Error(`connect failed for ${TOKEN}`));
    const error = await sonar.getQualityGate({ branch: 'main' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SonarApiError);
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it('maps invalid JSON and non-object JSON', async () => {
    const bad = client(() => ({ raw: 'not json' }));
    await expect(bad.sonar.getQualityGate({ branch: 'main' })).rejects.toThrow(/not valid JSON/);
    const arr = client(() => ({ raw: '[]' }));
    await expect(arr.sonar.getQualityGate({ branch: 'main' })).rejects.toThrow(/JSON object/);
  });
});

describe('issues', () => {
  const issue = (key: string, path: string, line?: number): unknown => ({
    key,
    rule: 'typescript:S1',
    severity: 'MAJOR',
    component: `${KEY}:${path}`,
    line,
    message: 'm',
  });

  it('lists open issues for one file', async () => {
    const { sonar, urls } = client(() => ({ body: { total: 1, issues: [issue('k1', 'src/a.ts', 4)] } }));
    const issues = await sonar.getOpenIssues('src/a.ts');
    expect(issues).toEqual([
      expect.objectContaining({ key: 'k1', path: 'src/a.ts', line: 4, rule: 'typescript:S1' }),
    ]);
    expect(urls[0]?.searchParams.get('componentKeys')).toBe(`${KEY}:src/a.ts`);
    expect(urls[0]?.searchParams.get('resolved')).toBe('false');
  });

  it('counts new issues on changed files only, in new code of the pull request', async () => {
    const { sonar, urls } = client(() => ({
      body: { total: 2, issues: [issue('k1', 'src/a.ts'), issue('k2', 'src/other.ts', 9)] },
    }));
    expect(await sonar.countNewIssues({ pullRequest: '7' }, ['src/a.ts'])).toBe(1);
    expect(await sonar.countNewIssues({ pullRequest: '7' })).toBe(2);
    expect(urls[0]?.searchParams.get('pullRequest')).toBe('7');
    expect(urls[0]?.searchParams.get('inNewCodePeriod')).toBe('true');
  });

  it.each([
    ['issues is missing', { total: 0 }],
    ['an issue is not an object', { total: 1, issues: [1] }],
    ['an issue has no key', { total: 1, issues: [{ rule: 'r', component: `${KEY}:a.ts` }] }],
    ['an issue line is not an integer', { total: 1, issues: [{ key: 'k', rule: 'r', component: 'c', line: 'x' }] }],
  ])('rejects a malformed payload when %s', async (_name, body) => {
    const { sonar } = client(() => ({ body }));
    await expect(sonar.getOpenIssues()).rejects.toBeInstanceOf(SonarApiError);
  });
});

describe('quality gate', () => {
  const gate = (status: string, extra: Record<string, unknown> = {}) => ({
    body: { projectStatus: { status, conditions: [{ metricKey: 'new_coverage', status, actualValue: '50', errorThreshold: '80' }], ...extra } },
  });

  it('parses status and conditions for a pull request and a branch', async () => {
    const { sonar, urls } = client(() => gate('ERROR'));
    const result = await sonar.getQualityGate({ pullRequest: '3' });
    expect(result.status).toBe('ERROR');
    expect(result.conditions[0]).toEqual({ metric: 'new_coverage', status: 'ERROR', actualValue: '50', errorThreshold: '80' });
    await sonar.getQualityGate({ branch: 'main' });
    expect(urls[0]?.searchParams.get('pullRequest')).toBe('3');
    expect(urls[1]?.searchParams.get('branch')).toBe('main');
  });

  it.each([
    ['projectStatus is missing', {}],
    ['status is unknown', { projectStatus: { status: 'MAYBE' } }],
    ['conditions is not an array', { projectStatus: { status: 'OK', conditions: 1 } }],
    ['a condition is not an object', { projectStatus: { status: 'OK', conditions: [1] } }],
  ])('rejects a malformed payload when %s', async (_name, body) => {
    const { sonar } = client(() => ({ body }));
    await expect(sonar.getQualityGate({ branch: 'main' })).rejects.toBeInstanceOf(SonarApiError);
  });

  it('polls past NONE until a verdict arrives', async () => {
    const statuses = ['NONE', 'NONE', 'OK'];
    const sleep = vi.fn(async () => undefined);
    const { sonar } = client(() => gate(statuses.shift() ?? 'OK', { conditions: [] }), { sleep });
    const result = await sonar.waitForQualityGate({ pullRequest: '1' }, { intervalMs: 10, timeoutMs: 1000 });
    expect(result.status).toBe('OK');
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('times out cleanly with an injected clock', async () => {
    let clock = 0;
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });
    const { sonar } = client(() => gate('NONE', { conditions: [] }), { sleep, now: () => clock });
    await expect(sonar.waitForQualityGate({ pullRequest: '1' }, { intervalMs: 400, timeoutMs: 1000 })).rejects.toBeInstanceOf(
      SonarTimeoutError,
    );
    expect(clock).toBe(1000);
  });
});

describe('evaluateGate and isMergeableGate', () => {
  it('combines the gate verdict with the new-issue count', async () => {
    const { sonar } = client((url) =>
      url.pathname === '/api/qualitygates/project_status'
        ? { body: { projectStatus: { status: 'OK' } } }
        : { body: { total: 1, issues: [{ key: 'k', rule: 'r', component: `${KEY}:src/a.ts` }] } },
    );
    const result = await sonar.evaluateGate({ pullRequest: '5' }, ['src/a.ts']);
    expect(result).toMatchObject({ status: 'OK', newIssues: 1 });
    expect(isMergeableGate(result)).toBe(false);
    expect(isMergeableGate({ status: 'OK', newIssues: 0 })).toBe(true);
    expect(isMergeableGate({ status: 'ERROR', newIssues: 0 })).toBe(false);
  });
});

describe('waitForTask', () => {
  const task = (status: string) => ({ body: { task: { status } } });

  it('resolves once the task succeeds', async () => {
    const statuses = ['PENDING', 'IN_PROGRESS', 'SUCCESS'];
    const sleep = vi.fn(async () => undefined);
    const { sonar, urls } = client(() => task(statuses.shift() ?? 'SUCCESS'), { sleep });
    await sonar.waitForTask('task-1', { intervalMs: 1, timeoutMs: 1000 });
    expect(urls[0]?.searchParams.get('id')).toBe('task-1');
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it.each(['FAILED', 'CANCELED'])('throws SonarTaskError when the task is %s', async (status) => {
    const { sonar } = client(() => task(status));
    await expect(sonar.waitForTask('t')).rejects.toBeInstanceOf(SonarTaskError);
  });

  it('times out while the task stays in progress', async () => {
    let clock = 0;
    const { sonar } = client(() => task('IN_PROGRESS'), {
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
    });
    await expect(sonar.waitForTask('t', { intervalMs: 100, timeoutMs: 250 })).rejects.toBeInstanceOf(SonarTimeoutError);
  });

  it.each([
    ['task is missing', {}],
    ['status is unknown', { task: { status: 'WAT' } }],
  ])('rejects a malformed payload when %s', async (_name, body) => {
    const { sonar } = client(() => ({ body }));
    await expect(sonar.waitForTask('t')).rejects.toBeInstanceOf(SonarApiError);
  });
});
