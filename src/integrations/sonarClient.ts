import { SonarApiError, SonarTaskError, SonarTimeoutError } from './errors.js';
import { COVERAGE_METRICS, type CoverageMetrics } from '../state/coverageJournal.js';
import { isExcluded, isTestFile } from './glob.js';

export type FetchFn = (input: URL, init?: { headers?: Record<string, string> }) => Promise<Response>;

export type SonarScope = { pullRequest: string } | { branch: string };

export type QualityGateStatus = 'OK' | 'WARN' | 'ERROR' | 'NONE';
export type CeTaskStatus = 'PENDING' | 'IN_PROGRESS' | 'SUCCESS' | 'FAILED' | 'CANCELED';

export interface UncoveredFile {
  path: string;
  uncoveredLines: number;
  uncoveredConditions: number;
  complexity: number;
  /** (uncoveredLines + uncoveredConditions) x max(1, complexity) */
  score: number;
}

export interface SonarIssue {
  key: string;
  rule: string;
  severity: string;
  component: string;
  /** Repo-relative path derived from the component key. */
  path: string;
  line: number | undefined;
  message: string;
}

export interface QualityGateCondition {
  metric: string;
  status: string;
  actualValue: string | undefined;
  errorThreshold: string | undefined;
}

export interface QualityGate {
  status: QualityGateStatus;
  conditions: QualityGateCondition[];
}

/** What the merge step needs: the gate verdict plus the number of new issues on the changed files. */
export interface GateResult {
  status: QualityGateStatus;
  newIssues: number;
  conditions: QualityGateCondition[];
}

export interface PollOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

export interface SonarClientOptions {
  hostUrl: string;
  token: string;
  projectKey: string;
  fetch?: FetchFn;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface SonarClient {
  getUncoveredFiles(excludeGlobs?: readonly string[]): Promise<UncoveredFile[]>;
  /** The project's overall coverage on its main branch: coverage, line_coverage and branch_coverage, as percentages. */
  getOverallCoverage(): Promise<CoverageMetrics>;
  getOpenIssues(path?: string, scope?: SonarScope): Promise<SonarIssue[]>;
  getNewIssues(scope: SonarScope, changedFiles?: readonly string[]): Promise<SonarIssue[]>;
  countNewIssues(scope: SonarScope, changedFiles?: readonly string[]): Promise<number>;
  getQualityGate(scope: SonarScope): Promise<QualityGate>;
  waitForQualityGate(scope: SonarScope, options?: PollOptions): Promise<QualityGate>;
  waitForTask(ceTaskId: string, options?: PollOptions): Promise<void>;
  evaluateGate(scope: SonarScope, changedFiles?: readonly string[], options?: PollOptions): Promise<GateResult>;
}

export const DEFAULT_POLL_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_POLL_INTERVAL_MS = 5000;
const PAGE_SIZE = 500;
const MAX_PAGES = 200;
const MAX_PERCENT = 100;
const GATE_STATUSES: readonly string[] = ['OK', 'WARN', 'ERROR', 'NONE'];
const TASK_STATUSES: readonly string[] = ['PENDING', 'IN_PROGRESS', 'SUCCESS', 'FAILED', 'CANCELED'];
const MEASURE_METRICS = 'uncovered_lines,uncovered_conditions,lines_to_cover,complexity';

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function field(obj: Json, key: string, endpoint: string): unknown {
  if (!(key in obj)) {
    throw new SonarApiError(endpoint, `missing field "${key}"`);
  }
  return obj[key];
}

function recordField(obj: Json, key: string, endpoint: string): Json {
  const value = field(obj, key, endpoint);
  if (!isRecord(value)) {
    throw new SonarApiError(endpoint, `field "${key}" must be an object`);
  }
  return value;
}

function arrayField(obj: Json, key: string, endpoint: string): unknown[] {
  const value = field(obj, key, endpoint);
  if (!Array.isArray(value)) {
    throw new SonarApiError(endpoint, `field "${key}" must be an array`);
  }
  return value;
}

function stringField(obj: Json, key: string, endpoint: string): string {
  const value = field(obj, key, endpoint);
  if (typeof value !== 'string' || value === '') {
    throw new SonarApiError(endpoint, `field "${key}" must be a non-empty string`);
  }
  return value;
}

function optionalString(obj: Json, key: string): string | undefined {
  const value = obj[key];
  return typeof value === 'string' ? value : undefined;
}

function nonNegativeNumber(value: unknown, what: string, endpoint: string): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
    throw new SonarApiError(endpoint, `${what} must be a non-negative number`);
  }
  return n;
}

function parseMeasures(component: Json, endpoint: string): Record<string, number> {
  const measures: Record<string, number> = {};
  const entries = component.measures === undefined ? [] : arrayField(component, 'measures', endpoint);
  for (const entry of entries) {
    if (!isRecord(entry)) {
      throw new SonarApiError(endpoint, 'measure entries must be objects');
    }
    const metric = stringField(entry, 'metric', endpoint);
    measures[metric] = nonNegativeNumber(entry.value, `measure ${metric}`, endpoint);
  }
  return measures;
}

/** The coverage measures of `/api/measures/component`. A metric Sonar did not report (no branches, say) is left out. */
function parseOverallCoverage(body: Json, endpoint: string): CoverageMetrics {
  const measures = parseMeasures(recordField(body, 'component', endpoint), endpoint);
  const metrics: CoverageMetrics = {};
  for (const key of COVERAGE_METRICS) {
    const value = measures[key];
    if (value === undefined) {
      continue;
    }
    if (value > MAX_PERCENT) {
      throw new SonarApiError(endpoint, `measure ${key} must be a percentage between 0 and 100`);
    }
    metrics[key] = value;
  }
  if (Object.keys(metrics).length === 0) {
    throw new SonarApiError(endpoint, `no ${COVERAGE_METRICS.join(', ')} measure reported yet`);
  }
  return metrics;
}

function parseUncoveredFile(entry: unknown, endpoint: string): UncoveredFile {
  if (!isRecord(entry)) {
    throw new SonarApiError(endpoint, 'component entries must be objects');
  }
  const path = stringField(entry, 'path', endpoint);
  const measures = parseMeasures(entry, endpoint);
  const uncoveredLines = measures.uncovered_lines ?? 0;
  const uncoveredConditions = measures.uncovered_conditions ?? 0;
  const complexity = measures.complexity ?? 0;
  return {
    path,
    uncoveredLines,
    uncoveredConditions,
    complexity,
    score: (uncoveredLines + uncoveredConditions) * Math.max(1, complexity),
  };
}

function parseIssue(entry: unknown, projectKey: string, endpoint: string): SonarIssue {
  if (!isRecord(entry)) {
    throw new SonarApiError(endpoint, 'issue entries must be objects');
  }
  const component = stringField(entry, 'component', endpoint);
  const prefix = `${projectKey}:`;
  const line = entry.line;
  if (line !== undefined && (typeof line !== 'number' || !Number.isInteger(line))) {
    throw new SonarApiError(endpoint, 'issue "line" must be an integer when present');
  }
  return {
    key: stringField(entry, 'key', endpoint),
    rule: stringField(entry, 'rule', endpoint),
    severity: optionalString(entry, 'severity') ?? 'UNKNOWN',
    component,
    path: component.startsWith(prefix) ? component.slice(prefix.length) : component,
    line,
    message: optionalString(entry, 'message') ?? '',
  };
}

function parseCondition(entry: unknown, endpoint: string): QualityGateCondition {
  if (!isRecord(entry)) {
    throw new SonarApiError(endpoint, 'condition entries must be objects');
  }
  return {
    metric: stringField(entry, 'metricKey', endpoint),
    status: stringField(entry, 'status', endpoint),
    actualValue: optionalString(entry, 'actualValue'),
    errorThreshold: optionalString(entry, 'errorThreshold'),
  };
}

function parseGate(body: Json, endpoint: string): QualityGate {
  const projectStatus = recordField(body, 'projectStatus', endpoint);
  const status = stringField(projectStatus, 'status', endpoint);
  if (!GATE_STATUSES.includes(status)) {
    throw new SonarApiError(endpoint, `unknown quality gate status "${status}"`);
  }
  const rawConditions = projectStatus.conditions === undefined ? [] : arrayField(projectStatus, 'conditions', endpoint);
  return {
    status: status as QualityGateStatus,
    conditions: rawConditions.map((entry) => parseCondition(entry, endpoint)),
  };
}

function parseTaskStatus(body: Json, endpoint: string): CeTaskStatus {
  const task = recordField(body, 'task', endpoint);
  const status = stringField(task, 'status', endpoint);
  if (!TASK_STATUSES.includes(status)) {
    throw new SonarApiError(endpoint, `unknown task status "${status}"`);
  }
  return status as CeTaskStatus;
}

function pagingTotal(body: Json, endpoint: string): number {
  const total = body.total ?? (isRecord(body.paging) ? body.paging.total : undefined);
  return nonNegativeNumber(total, 'total', endpoint);
}

function scopeParams(scope: SonarScope | undefined): Record<string, string> {
  if (scope === undefined) {
    return {};
  }
  return 'pullRequest' in scope ? { pullRequest: scope.pullRequest } : { branch: scope.branch };
}

function pathFilter(changedFiles: readonly string[] | undefined): (issue: SonarIssue) => boolean {
  if (changedFiles === undefined) {
    return () => true;
  }
  const wanted = new Set(changedFiles);
  return (issue) => wanted.has(issue.path);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isMergeableGate(gate: { status: string; newIssues: number }): boolean {
  return gate.status === 'OK' && gate.newIssues === 0;
}

export function createSonarClient(options: SonarClientOptions): SonarClient {
  const { hostUrl, token, projectKey } = options;
  const fetchFn: FetchFn = options.fetch ?? ((input, init) => fetch(input, init));
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;

  function redact(text: string): string {
    return token === '' ? text : text.split(token).join('***');
  }

  async function getJson(endpoint: string, params: Record<string, string>): Promise<Json> {
    const url = new URL(endpoint, hostUrl);
    for (const [name, value] of Object.entries(params)) {
      url.searchParams.set(name, value);
    }
    let response: Response;
    try {
      response = await fetchFn(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    } catch (error) {
      throw new SonarApiError(endpoint, `request failed: ${redact(describeError(error))}`, undefined, { cause: error });
    }
    if (!response.ok) {
      throw new SonarApiError(endpoint, `HTTP ${response.status}`, response.status);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      throw new SonarApiError(endpoint, 'response is not valid JSON', response.status, { cause: error });
    }
    if (!isRecord(body)) {
      throw new SonarApiError(endpoint, 'response must be a JSON object', response.status);
    }
    return body;
  }

  /** Fetches every page of a paginated endpoint; `extract` returns the items of one page. */
  async function getAllPages<T>(
    endpoint: string,
    params: Record<string, string>,
    extract: (body: Json) => T[],
  ): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const body = await getJson(endpoint, { ...params, ps: String(PAGE_SIZE), p: String(page) });
      const pageItems = extract(body);
      items.push(...pageItems);
      if (pageItems.length === 0 || page * PAGE_SIZE >= pagingTotal(body, endpoint)) {
        return items;
      }
    }
    throw new SonarApiError(endpoint, `more than ${MAX_PAGES} pages; refusing to continue`);
  }

  async function pollUntil<T>(
    what: string,
    poll: () => Promise<T | undefined>,
    { timeoutMs = DEFAULT_POLL_TIMEOUT_MS, intervalMs = DEFAULT_POLL_INTERVAL_MS }: PollOptions,
  ): Promise<T> {
    const deadline = now() + timeoutMs;
    for (;;) {
      const value = await poll();
      if (value !== undefined) {
        return value;
      }
      const remaining = deadline - now();
      if (remaining <= 0) {
        throw new SonarTimeoutError(what, timeoutMs);
      }
      await sleep(Math.min(intervalMs, remaining));
    }
  }

  async function getUncoveredFiles(excludeGlobs: readonly string[] = []): Promise<UncoveredFile[]> {
    const endpoint = '/api/measures/component_tree';
    const all = await getAllPages(
      endpoint,
      { component: projectKey, metricKeys: MEASURE_METRICS, qualifiers: 'FIL' },
      (body) => arrayField(body, 'components', endpoint).map((entry) => parseUncoveredFile(entry, endpoint)),
    );
    return all
      .filter((file) => file.uncoveredLines + file.uncoveredConditions > 0)
      .filter((file) => !isTestFile(file.path) && !isExcluded(file.path, excludeGlobs))
      .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  }

  async function getOverallCoverage(): Promise<CoverageMetrics> {
    const endpoint = '/api/measures/component';
    const body = await getJson(endpoint, { component: projectKey, metricKeys: COVERAGE_METRICS.join(',') });
    return parseOverallCoverage(body, endpoint);
  }

  function searchIssues(params: Record<string, string>): Promise<SonarIssue[]> {
    const endpoint = '/api/issues/search';
    return getAllPages(endpoint, { resolved: 'false', ...params }, (body) =>
      arrayField(body, 'issues', endpoint).map((entry) => parseIssue(entry, projectKey, endpoint)),
    );
  }

  function getOpenIssues(path?: string, scope?: SonarScope): Promise<SonarIssue[]> {
    const componentKeys = path === undefined ? projectKey : `${projectKey}:${path}`;
    return searchIssues({ componentKeys, ...scopeParams(scope) });
  }

  async function getNewIssues(scope: SonarScope, changedFiles?: readonly string[]): Promise<SonarIssue[]> {
    const issues = await searchIssues({ componentKeys: projectKey, ...scopeParams(scope), inNewCodePeriod: 'true' });
    return issues.filter(pathFilter(changedFiles));
  }

  async function countNewIssues(scope: SonarScope, changedFiles?: readonly string[]): Promise<number> {
    return (await getNewIssues(scope, changedFiles)).length;
  }

  async function getQualityGate(scope: SonarScope): Promise<QualityGate> {
    const endpoint = '/api/qualitygates/project_status';
    const body = await getJson(endpoint, { projectKey, ...scopeParams(scope) });
    return parseGate(body, endpoint);
  }

  /** Polls until the gate has a verdict; `NONE` means the analysis has not produced one yet. */
  function waitForQualityGate(scope: SonarScope, pollOptions: PollOptions = {}): Promise<QualityGate> {
    return pollUntil(
      'the quality gate verdict',
      async () => {
        const gate = await getQualityGate(scope);
        return gate.status === 'NONE' ? undefined : gate;
      },
      pollOptions,
    );
  }

  async function waitForTask(ceTaskId: string, pollOptions: PollOptions = {}): Promise<void> {
    const endpoint = '/api/ce/task';
    await pollUntil(
      `analysis task ${ceTaskId}`,
      async () => {
        const status = parseTaskStatus(await getJson(endpoint, { id: ceTaskId }), endpoint);
        if (status === 'FAILED' || status === 'CANCELED') {
          throw new SonarTaskError(ceTaskId, status);
        }
        return status === 'SUCCESS' ? true : undefined;
      },
      pollOptions,
    );
  }

  async function evaluateGate(
    scope: SonarScope,
    changedFiles?: readonly string[],
    pollOptions: PollOptions = {},
  ): Promise<GateResult> {
    const gate = await waitForQualityGate(scope, pollOptions);
    const newIssues = await countNewIssues(scope, changedFiles);
    return { status: gate.status, newIssues, conditions: gate.conditions };
  }

  return {
    getUncoveredFiles,
    getOverallCoverage,
    getOpenIssues,
    getNewIssues,
    countNewIssues,
    getQualityGate,
    waitForQualityGate,
    waitForTask,
    evaluateGate,
  };
}
