import { isAbsolute } from 'path';

export interface GulaamConfig {
  tirionProviderProfile: string;
  tirionBaseModel: string;
  tirionMaxModelRequests: 'auto' | number;
  tirionCapMin: number;
  tirionCapMax: number;
  tirionTimeoutSeconds: number;
  quotaSource: 'openrouter-key' | 'static' | 'unlimited';
  dailyRequestCap: number | undefined;
  quotaResetAtUtc: string;
  quotaSafety: number;
  minItemsToStart: number;
  warnMinItems: number;
  prBodyLlm: 'auto' | 'on' | 'off';
  openrouterApiKey: string;
  openrouterBaseUrl: string;
  omegaModel: string;
  sonarToken: string;
  sonarHostUrl: string;
  sonarTargetProjectKey: string;
  sonarTargetOrg: string;
  targetRepoPath: string;
  targetGithubRepo: string;
  targetUpstream: string;
  targetBaseBranch: string;
  targetExcludeGlobs: string[];
  /** Directories handed to `sonar.tests`; only those that exist in the target are passed. */
  sonarTargetTests: string[];
  /** `sonar.test.inclusions`: which files under sonar.tests are test files. */
  sonarTargetTestInclusions: string[];
  /** `sonar.exclusions`: test-file patterns only, so a test file is not indexed as both source and test. */
  sonarTargetSourceExclusions: string[];
  runMode: 'real' | 'local';
  shiftDurationHours: number;
  cycleIntervalMinutes: number;
  maxItemsPerCycle: 'auto' | number;
  maxParallelItems: number;
  heartbeatMinutes: number;
  minMutationScore: number;
  strykerTimeoutMinutes: number;
  minCallIntervalMs: number;
}

export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: string[]) {
    super(problems.join('\n'));
    this.name = 'ConfigError';
    this.problems = Object.freeze(problems);
  }
}

const SECRET_FIELDS = ['openrouterApiKey', 'sonarToken'] as const;

/**
 * Sonar test classification of the target (env: SONAR_TARGET_TESTS, SONAR_TARGET_TEST_INCLUSIONS,
 * SONAR_TARGET_SOURCE_EXCLUSIONS; all comma-separated).
 * - SONAR_TARGET_TESTS (`sonar.tests`, default `src,test`): directories that hold tests. Only those that exist in the
 *   target are passed to the scanner, which fails on a missing directory.
 * - SONAR_TARGET_TEST_INCLUSIONS (`sonar.test.inclusions`, default below): which files under them are test files.
 * - SONAR_TARGET_SOURCE_EXCLUSIONS (`sonar.exclusions`, default: the same patterns as the test inclusions): takes test
 *   files out of the sources, so none is indexed as both source and test. It must list test-file patterns only.
 */
const DEFAULT_SONAR_TESTS = 'src,test';
const DEFAULT_SONAR_TEST_INCLUSIONS = '**/*.test.ts,**/*.spec.ts,test/**';

/** A comma-separated list without blanks; an unset or empty variable uses the default. */
function parseList(raw: string | undefined, defaultValue: string): string[] {
  const text = raw === undefined || raw.trim() === '' ? defaultValue : raw;
  return text
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function parseIntegerField(raw: string | undefined, defaultValue: number): { value: number; ok: boolean } {
  if (raw === undefined || raw === '') {
    return { value: defaultValue, ok: true };
  }
  const n = Number(raw);
  const ok = Number.isFinite(n) && Number.isInteger(n);
  return { value: ok ? n : defaultValue, ok };
}

function parseFiniteField(raw: string | undefined, defaultValue: number): { value: number; ok: boolean } {
  if (raw === undefined || raw === '') {
    return { value: defaultValue, ok: true };
  }
  const n = Number(raw);
  const ok = Number.isFinite(n);
  return { value: ok ? n : defaultValue, ok };
}

function parseAutoOrPositiveInt(raw: string | undefined, defaultValue: 'auto' | number): {
  value: 'auto' | number;
  ok: boolean;
} {
  if (raw === undefined || raw === '') {
    return { value: defaultValue, ok: true };
  }
  const trimmed = raw.trim();
  if (trimmed === 'auto') {
    return { value: 'auto', ok: true };
  }
  const n = Number(trimmed);
  const ok = Number.isFinite(n) && Number.isInteger(n) && n >= 1;
  return { value: ok ? n : defaultValue, ok };
}

function parseEnumField(raw: string | undefined, allowed: readonly string[], defaultValue: string): {
  value: string;
  ok: boolean;
} {
  if (raw === undefined || raw === '') {
    return { value: defaultValue, ok: true };
  }
  const ok = allowed.includes(raw);
  return { value: ok ? raw : defaultValue, ok };
}

function parseQuotaReset(raw: string | undefined, defaultValue: string): { value: string; ok: boolean } {
  if (raw === undefined || raw === '') {
    return { value: defaultValue, ok: true };
  }
  const ok = /^([01]\d|2[0-3]):[0-5]\d$/.test(raw);
  return { value: ok ? raw : defaultValue, ok };
}

type FieldKind = 'int' | 'finite' | 'autoOrPositiveInt' | 'enum' | 'quotaReset' | 'dailyCap';

interface FieldSpec {
  env: string;
  key: keyof GulaamConfig;
  kind: FieldKind;
  default: string | number | undefined;
  min?: number;
  allowed?: readonly string[];
}

const FIELD_SPECS: FieldSpec[] = [
  { env: 'TIRION_CAP_MIN', key: 'tirionCapMin', kind: 'int', default: 10 },
  { env: 'TIRION_CAP_MAX', key: 'tirionCapMax', kind: 'int', default: 60 },
  { env: 'TIRION_TIMEOUT_SECONDS', key: 'tirionTimeoutSeconds', kind: 'int', default: 300, min: 1 },
  { env: 'QUOTA_SAFETY', key: 'quotaSafety', kind: 'finite', default: 0.8 },
  { env: 'MIN_ITEMS_TO_START', key: 'minItemsToStart', kind: 'int', default: 1, min: 1 },
  { env: 'WARN_MIN_ITEMS', key: 'warnMinItems', kind: 'int', default: 6, min: 1 },
  { env: 'SHIFT_DURATION_HOURS', key: 'shiftDurationHours', kind: 'finite', default: 6.5 },
  { env: 'CYCLE_INTERVAL_MINUTES', key: 'cycleIntervalMinutes', kind: 'int', default: 30, min: 1 },
  { env: 'MAX_PARALLEL_ITEMS', key: 'maxParallelItems', kind: 'int', default: 1, min: 1 },
  { env: 'HEARTBEAT_MINUTES', key: 'heartbeatMinutes', kind: 'int', default: 5, min: 1 },
  { env: 'MIN_MUTATION_SCORE', key: 'minMutationScore', kind: 'int', default: 70 },
  { env: 'STRYKER_TIMEOUT_MINUTES', key: 'strykerTimeoutMinutes', kind: 'int', default: 30, min: 1 },
  { env: 'MIN_CALL_INTERVAL_MS', key: 'minCallIntervalMs', kind: 'int', default: 0 },
  { env: 'TIRION_MAX_MODEL_REQUESTS', key: 'tirionMaxModelRequests', kind: 'autoOrPositiveInt', default: 'auto' },
  { env: 'MAX_ITEMS_PER_CYCLE', key: 'maxItemsPerCycle', kind: 'autoOrPositiveInt', default: 'auto' },
  { env: 'QUOTA_SOURCE', key: 'quotaSource', kind: 'enum', default: 'openrouter-key', allowed: ['openrouter-key', 'static', 'unlimited'] },
  { env: 'RUN_MODE', key: 'runMode', kind: 'enum', default: 'real', allowed: ['real', 'local'] },
  { env: 'PR_BODY_LLM', key: 'prBodyLlm', kind: 'enum', default: 'auto', allowed: ['auto', 'on', 'off'] },
  { env: 'QUOTA_RESET_AT_UTC', key: 'quotaResetAtUtc', kind: 'quotaReset', default: '00:00' },
  { env: 'DAILY_REQUEST_CAP', key: 'dailyRequestCap', kind: 'dailyCap', default: undefined },
];

function parseField(spec: FieldSpec, raw: string | undefined): { value: unknown; ok: boolean } {
  switch (spec.kind) {
    case 'int': {
      const result = parseIntegerField(raw, Number(spec.default));
      const minOk = spec.min === undefined || result.value >= spec.min;
      return { value: result.value, ok: result.ok && minOk };
    }
    case 'finite': {
      const result = parseFiniteField(raw, Number(spec.default));
      return { value: result.value, ok: result.ok };
    }
    case 'autoOrPositiveInt': {
      const result = parseAutoOrPositiveInt(raw, spec.default as 'auto' | number);
      return { value: result.value, ok: result.ok };
    }
    case 'enum': {
      const result = parseEnumField(raw, spec.allowed ?? [], String(spec.default));
      return { value: result.value, ok: result.ok };
    }
    case 'quotaReset': {
      const result = parseQuotaReset(raw, String(spec.default));
      return { value: result.value, ok: result.ok };
    }
    case 'dailyCap': {
      if (raw === undefined || raw === '') {
        return { value: undefined, ok: true };
      }
      const n = Number(raw);
      const ok = Number.isFinite(n) && Number.isInteger(n) && n >= 0;
      return { value: ok ? n : undefined, ok };
    }
  }
}

function parseProblem(spec: FieldSpec, raw: string | undefined): string {
  switch (spec.kind) {
    case 'int':
      return spec.min !== undefined
        ? `${spec.env}: must be an integer >= 1, got "${raw}"`
        : `${spec.env}: must be an integer, got "${raw}"`;
    case 'finite':
      return `${spec.env}: must be a number, got "${raw}"`;
    case 'autoOrPositiveInt':
      return `${spec.env}: must be 'auto' or a positive integer, got "${raw}"`;
    case 'enum':
      return `${spec.env}: must be one of ${(spec.allowed ?? []).join(', ')}, got "${raw}"`;
    case 'quotaReset':
      return `${spec.env}: must be HH:MM, got "${raw}"`;
    case 'dailyCap':
      return `${spec.env}: must be a non-negative integer, got "${raw}"`;
  }
}

/** Which target files the Sonar scan treats as tests; the source exclusion defaults to the test inclusions. */
function sonarClassification(
  env: Record<string, string | undefined>,
): Pick<GulaamConfig, 'sonarTargetTests' | 'sonarTargetTestInclusions' | 'sonarTargetSourceExclusions'> {
  const inclusions = parseList(env.SONAR_TARGET_TEST_INCLUSIONS, DEFAULT_SONAR_TEST_INCLUSIONS);
  return {
    sonarTargetTests: parseList(env.SONAR_TARGET_TESTS, DEFAULT_SONAR_TESTS),
    sonarTargetTestInclusions: inclusions,
    sonarTargetSourceExclusions: parseList(env.SONAR_TARGET_SOURCE_EXCLUSIONS, inclusions.join(',')),
  };
}

function buildConfigFromEnv(env: Record<string, string | undefined>): {
  config: GulaamConfig;
  problems: string[];
} {
  const problems: string[] = [];
  const values: Record<string, unknown> = {};

  for (const spec of FIELD_SPECS) {
    const raw = env[spec.env];
    const parsed = parseField(spec, raw);
    if (!parsed.ok) {
      problems.push(parseProblem(spec, raw));
    }
    values[spec.key] = parsed.value;
  }

  const targetGithubRepo = env.TARGET_GITHUB_REPO ?? '';
  if (targetGithubRepo === '') {
    problems.push('TARGET_GITHUB_REPO: must be a non-empty "user/repo" value');
  }
  values.targetGithubRepo = targetGithubRepo;
  values.targetRepoPath = env.TARGET_REPO_PATH ?? '';

  values.tirionProviderProfile = env.TIRION_PROVIDER_PROFILE ?? '';
  values.tirionBaseModel = env.TIRION_BASE_MODEL ?? '';
  values.openrouterApiKey = env.OPENROUTER_API_KEY ?? '';
  values.openrouterBaseUrl = env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1';
  values.omegaModel = env.OMEGA_MODEL ?? 'openrouter:openrouter/free';
  values.sonarToken = env.SONAR_TOKEN ?? '';
  values.sonarHostUrl = env.SONAR_HOST_URL ?? 'https://sonarcloud.io';
  values.sonarTargetProjectKey = env.SONAR_TARGET_PROJECT_KEY ?? '';
  values.sonarTargetOrg = env.SONAR_TARGET_ORG ?? '';
  values.targetUpstream = env.TARGET_UPSTREAM ?? 'Comfy-Org/comfy-typescript-sdk';
  values.targetBaseBranch = env.TARGET_BASE_BRANCH ?? 'main';
  values.targetExcludeGlobs = (env.TARGET_EXCLUDE_GLOBS ?? '')
    .split(',')
    .map((glob) => glob.trim())
    .filter((glob) => glob.length > 0);
  Object.assign(values, sonarClassification(env));

  const config = values as unknown as GulaamConfig;
  return { config, problems };
}

interface RangeSpec {
  key: keyof GulaamConfig;
  check: (cfg: GulaamConfig) => boolean;
  message: (cfg: GulaamConfig) => string;
}

const RANGE_SPECS: RangeSpec[] = [
  {
    key: 'tirionCapMin',
    check: (cfg) => cfg.tirionCapMin < 1,
    message: (cfg) => `TIRION_CAP_MIN: must be >= 1, got ${cfg.tirionCapMin}`,
  },
  {
    key: 'tirionCapMax',
    check: (cfg) => cfg.tirionCapMax < 1,
    message: (cfg) => `TIRION_CAP_MAX: must be >= 1, got ${cfg.tirionCapMax}`,
  },
  {
    key: 'tirionCapMax',
    check: (cfg) => cfg.tirionCapMax >= 1 && cfg.tirionCapMin > cfg.tirionCapMax,
    message: (cfg) => `TIRION_CAP_MAX: must be >= TIRION_CAP_MIN (${cfg.tirionCapMin}), got ${cfg.tirionCapMax}`,
  },
  {
    key: 'tirionTimeoutSeconds',
    check: (cfg) => cfg.tirionTimeoutSeconds < 1,
    message: (cfg) => `TIRION_TIMEOUT_SECONDS: must be >= 1, got ${cfg.tirionTimeoutSeconds}`,
  },
  {
    key: 'quotaSafety',
    check: (cfg) => !Number.isFinite(cfg.quotaSafety) || cfg.quotaSafety <= 0 || cfg.quotaSafety > 1,
    message: (cfg) => `QUOTA_SAFETY: must be in (0, 1], got ${cfg.quotaSafety}`,
  },
  {
    key: 'minItemsToStart',
    check: (cfg) => cfg.minItemsToStart < 1,
    message: (cfg) => `MIN_ITEMS_TO_START: must be >= 1, got ${cfg.minItemsToStart}`,
  },
  {
    key: 'warnMinItems',
    check: (cfg) => cfg.warnMinItems < 1,
    message: (cfg) => `WARN_MIN_ITEMS: must be >= 1, got ${cfg.warnMinItems}`,
  },
  {
    key: 'shiftDurationHours',
    check: (cfg) => !Number.isFinite(cfg.shiftDurationHours) || cfg.shiftDurationHours <= 0,
    message: (cfg) => `SHIFT_DURATION_HOURS: must be > 0, got ${cfg.shiftDurationHours}`,
  },
  {
    key: 'cycleIntervalMinutes',
    check: (cfg) => cfg.cycleIntervalMinutes < 1,
    message: (cfg) => `CYCLE_INTERVAL_MINUTES: must be >= 1, got ${cfg.cycleIntervalMinutes}`,
  },
  {
    key: 'maxParallelItems',
    check: (cfg) => cfg.maxParallelItems < 1,
    message: (cfg) => `MAX_PARALLEL_ITEMS: must be >= 1, got ${cfg.maxParallelItems}`,
  },
  {
    key: 'heartbeatMinutes',
    check: (cfg) => cfg.heartbeatMinutes < 1,
    message: (cfg) => `HEARTBEAT_MINUTES: must be >= 1, got ${cfg.heartbeatMinutes}`,
  },
  {
    key: 'minMutationScore',
    check: (cfg) => cfg.minMutationScore < 0 || cfg.minMutationScore > 100,
    message: (cfg) => `MIN_MUTATION_SCORE: must be between 0 and 100, got ${cfg.minMutationScore}`,
  },
  {
    key: 'strykerTimeoutMinutes',
    check: (cfg) => !Number.isInteger(cfg.strykerTimeoutMinutes) || cfg.strykerTimeoutMinutes < 1,
    message: (cfg) => `STRYKER_TIMEOUT_MINUTES: must be an integer >= 1, got ${cfg.strykerTimeoutMinutes}`,
  },
  {
    key: 'minCallIntervalMs',
    check: (cfg) => cfg.minCallIntervalMs < 0,
    message: (cfg) => `MIN_CALL_INTERVAL_MS: must be >= 0, got ${cfg.minCallIntervalMs}`,
  },
];

function validateNumberRanges(config: GulaamConfig): string[] {
  const problems: string[] = [];
  for (const spec of RANGE_SPECS) {
    if (spec.check(config)) {
      problems.push(spec.message(config));
    }
  }
  return problems;
}

function validateStructure(config: GulaamConfig): string[] {
  const problems: string[] = [];

  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(config.quotaResetAtUtc)) {
    problems.push(`QUOTA_RESET_AT_UTC: must be HH:MM, got ${config.quotaResetAtUtc}`);
  }
  if (!isAbsolute(config.targetRepoPath)) {
    problems.push(`TARGET_REPO_PATH: must be an absolute path, got "${config.targetRepoPath}"`);
  }

  return problems;
}

function applyOverrides(config: GulaamConfig, overrides: Partial<GulaamConfig> | undefined): void {
  if (overrides === undefined) {
    return;
  }
  for (const key of Object.keys(overrides) as Array<keyof GulaamConfig>) {
    const value = overrides[key];
    if (value !== undefined) {
      (config as Record<keyof GulaamConfig, unknown>)[key] = value;
    }
  }
}

function freezeConfig(config: GulaamConfig): void {
  Object.freeze(config.targetExcludeGlobs);
  Object.freeze(config.sonarTargetTests);
  Object.freeze(config.sonarTargetTestInclusions);
  Object.freeze(config.sonarTargetSourceExclusions);
  Object.freeze(config);
}

export function loadConfig(
  env: Record<string, string | undefined>,
  overrides?: Partial<GulaamConfig>,
): GulaamConfig {
  const { config, problems: parseProblems } = buildConfigFromEnv(env);
  applyOverrides(config, overrides);
  const problems = [...parseProblems, ...validateNumberRanges(config), ...validateStructure(config)];
  if (problems.length > 0) {
    throw new ConfigError(problems);
  }
  freezeConfig(config);
  return config;
}

export function redactConfig(cfg: GulaamConfig): GulaamConfig {
  const redacted: GulaamConfig = { ...cfg };
  for (const field of SECRET_FIELDS) {
    const value = cfg[field];
    if (typeof value === 'string' && value.length > 0) {
      redacted[field] = '***';
    }
  }
  return redacted;
}

export function plannedItems(
  cfg: Pick<GulaamConfig, 'shiftDurationHours' | 'cycleIntervalMinutes' | 'maxItemsPerCycle' | 'maxParallelItems'>,
): number {
  const cycles = Math.floor(cfg.shiftDurationHours * 60 / cfg.cycleIntervalMinutes);
  const perCycle =
    cfg.maxItemsPerCycle === 'auto' ? Math.max(1, cfg.maxParallelItems) : Math.max(1, cfg.maxItemsPerCycle);
  return Math.max(1, cycles * perCycle);
}

/** The fields the Tirion cap maths reads, so callers with a narrower config can use it. */
export type TirionCapConfig = Pick<
  GulaamConfig,
  | 'tirionMaxModelRequests'
  | 'tirionCapMin'
  | 'tirionCapMax'
  | 'quotaSafety'
  | 'shiftDurationHours'
  | 'cycleIntervalMinutes'
  | 'maxItemsPerCycle'
  | 'maxParallelItems'
>;

export function resolveTirionCap(cfg: TirionCapConfig, remaining: number): number {
  if (typeof cfg.tirionMaxModelRequests === 'number') {
    return cfg.tirionMaxModelRequests;
  }
  const planned = plannedItems(cfg);
  const raw = Math.floor((remaining * cfg.quotaSafety) / (2 * planned));
  return Math.min(Math.max(raw, cfg.tirionCapMin), cfg.tirionCapMax);
}

export function itemCost(cap: number, prBodyLlm: boolean): number {
  return 2 * cap + (prBodyLlm ? 1 : 0);
}

export function affordableItems(remaining: number, cost: number, safety: number): number {
  if (remaining === Infinity) {
    return Number.MAX_SAFE_INTEGER;
  }
  if (!Number.isFinite(remaining) || remaining < 0 || !Number.isFinite(cost) || cost <= 0) {
    return 0;
  }
  return Math.floor((remaining * safety) / cost);
}

export function effectiveRemaining(liveRemaining: number, dailyCap?: number): number {
  if (dailyCap === undefined || !Number.isFinite(dailyCap)) {
    return liveRemaining;
  }
  return Math.min(liveRemaining, dailyCap);
}
