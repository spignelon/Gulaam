import { accessSync, constants, existsSync, mkdirSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { affordableItems, itemCost, resolveTirionCap, type GulaamConfig } from './config.js';
import type { CommandRunner } from './integrations/commandRunner.js';
import { assertForkSafe } from './integrations/forkGuard.js';
import { createRequestAccountant, stripTrailingSlashes, type QuotaFetchFn } from './integrations/quotaReader.js';
import type { ShiftLogger } from './logging/shiftLogger.js';
import { createQuotaSource, formatCount, type QuotaSource } from './workflow/quota.js';

export type PreflightStatus = 'pass' | 'warn' | 'fail' | 'skip';

export interface PreflightCheck {
  name: string;
  status: PreflightStatus;
  detail: string;
}

export interface PreflightResult {
  checks: PreflightCheck[];
  failures: number;
  warnings: number;
  ok: boolean;
}

/** The file system operations preflight needs, replaceable in tests. */
export interface PreflightFs {
  exists(path: string): boolean;
  readText(path: string): string;
  /** Creates the directory if needed. Returns undefined when it is writable, else why not. */
  ensureWritableDir(path: string): string | undefined;
}

export const defaultPreflightFs: PreflightFs = {
  exists: existsSync,
  readText: (path) => readFileSync(path, { encoding: 'utf8' }),
  ensureWritableDir: (path) => {
    try {
      mkdirSync(path, { recursive: true });
      accessSync(path, constants.W_OK);
      return undefined;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  },
};

export type PreflightConfig = Pick<
  GulaamConfig,
  | 'runMode'
  | 'quotaSource'
  | 'dailyRequestCap'
  | 'quotaResetAtUtc'
  | 'quotaSafety'
  | 'minItemsToStart'
  | 'warnMinItems'
  | 'prBodyLlm'
  | 'openrouterApiKey'
  | 'openrouterBaseUrl'
  | 'tirionProviderProfile'
  | 'tirionMaxModelRequests'
  | 'tirionCapMin'
  | 'tirionCapMax'
  | 'shiftDurationHours'
  | 'cycleIntervalMinutes'
  | 'maxItemsPerCycle'
  | 'maxParallelItems'
  | 'sonarToken'
  | 'sonarHostUrl'
  | 'sonarTargetProjectKey'
  | 'sonarTargetOrg'
  | 'targetRepoPath'
  | 'targetGithubRepo'
  | 'targetUpstream'
  | 'targetBaseBranch'
>;

export interface PreflightDeps {
  config: PreflightConfig;
  run: CommandRunner;
  logger: ShiftLogger;
  /** Directory with Gulaam's own package.json and node_modules. */
  gulaamRoot: string;
  fetchFn?: QuotaFetchFn;
  env?: Record<string, string | undefined>;
  /** Defaults to process.version. */
  nodeVersion?: string;
  homeDir?: string;
  fs?: PreflightFs;
}

export const MIN_NODE = { major: 22, minor: 18 } as const;
export const OMEGA_PACKAGES = ['@future-agi/omega-core', '@future-agi/omega-sdk', '@future-agi/omega-memory'] as const;

const AUTH_PROBLEM_WORDS = ['missing', 'not logged', 'unauthenticated', 'unauthorized', 'expired', 'invalid', 'error', 'failed'];
const OUTPUT_LIMIT = 160;
/** `git status --porcelain` line of the top-level scanner directory older runs left in the target. */
const LEFTOVER_SCANNER_DIR = '?? .scannerwork/';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function result(name: string, status: PreflightStatus, detail: string): PreflightCheck {
  return { name, status, detail };
}

function oneLine(text: string): string {
  const flat = text.split('\n').map((line) => line.trim()).filter((line) => line !== '').join(' | ');
  return flat.length > OUTPUT_LIMIT ? `${flat.slice(0, OUTPUT_LIMIT)}...` : flat;
}

function isLocal(config: Pick<PreflightConfig, 'runMode'>): boolean {
  return config.runMode === 'local';
}

export function parseNodeVersion(version: string): { major: number; minor: number } | undefined {
  const [major, minor] = version.replace(/^v/, '').split('.').map(Number);
  return major === undefined || minor === undefined || Number.isNaN(major) || Number.isNaN(minor) ? undefined : { major, minor };
}

function checkNode(version: string): PreflightCheck {
  const parsed = parseNodeVersion(version);
  const need = `${MIN_NODE.major}.${MIN_NODE.minor}`;
  if (parsed === undefined) {
    return result('node', 'fail', `cannot read the Node version "${version}"; need >= ${need}`);
  }
  const ok = parsed.major > MIN_NODE.major || (parsed.major === MIN_NODE.major && parsed.minor >= MIN_NODE.minor);
  return result('node', ok ? 'pass' : 'fail', ok ? `${version} (need >= ${need})` : `${version} is too old; need >= ${need}`);
}

async function checkCommand(run: CommandRunner, name: string, cmd: string, args: string[]): Promise<PreflightCheck> {
  const outcome = await run(cmd, args);
  if (outcome.code !== 0) {
    const why = oneLine(outcome.stderr === '' ? outcome.stdout : outcome.stderr);
    return result(name, 'fail', `\`${cmd} ${args.join(' ')}\` exited with code ${outcome.code}${why === '' ? '' : `: ${why}`}`);
  }
  return result(name, 'pass', oneLine(outcome.stdout) || 'ok');
}

/** `tirion auth status` prints one row per provider profile. It never prints key values, and neither do we. */
async function checkTirionAuth(run: CommandRunner, profile: string): Promise<PreflightCheck> {
  const outcome = await run('tirion', ['auth', 'status']);
  if (outcome.code !== 0) {
    return result('tirion auth', 'fail', `\`tirion auth status\` exited with code ${outcome.code}: ${oneLine(outcome.stderr)}`);
  }
  if (profile === '') {
    return result('tirion auth', 'pass', 'no TIRION_PROVIDER_PROFILE set; Tirion uses its default profile');
  }
  const row = outcome.stdout.split('\n').find((line) => line.split(/[\s|│┃,]+/).includes(profile));
  if (row === undefined) {
    return result('tirion auth', 'fail', `profile "${profile}" is not listed by \`tirion auth status\``);
  }
  const lowered = row.toLowerCase();
  const problem = AUTH_PROBLEM_WORDS.find((word) => lowered.includes(word));
  return problem === undefined
    ? result('tirion auth', 'pass', `profile "${profile}" is listed and shows no problem`)
    : result('tirion auth', 'fail', `profile "${profile}" shows "${problem}" in \`tirion auth status\``);
}

function checkOmegaPackages(gulaamRoot: string, fs: PreflightFs): PreflightCheck[] {
  const checks = OMEGA_PACKAGES.map((name) => {
    const manifest = join(gulaamRoot, 'node_modules', name, 'package.json');
    if (!fs.exists(manifest)) {
      return result(name, 'fail', 'not installed; run npm ci');
    }
    const parsed: unknown = JSON.parse(fs.readText(manifest));
    const version = (parsed as { version?: unknown }).version;
    return result(name, 'pass', `installed${typeof version === 'string' ? ` (${version})` : ''}`);
  });
  if (fs.exists(join(gulaamRoot, 'node_modules', '@omega'))) {
    checks.push(result('@omega scope', 'fail', 'node_modules/@omega exists; the @omega/* scope must never be installed'));
  }
  return checks;
}

function checkOmegaHome(deps: PreflightDeps, fs: PreflightFs): PreflightCheck {
  const dir = deps.env?.OMEGA_HOME ?? join(deps.homeDir ?? homedir(), '.omega');
  const problem = fs.ensureWritableDir(dir);
  return problem === undefined
    ? result('omega home', 'pass', `${dir} is writable (Omega seals its run store with a key there)`)
    : result('omega home', 'fail', `${dir} is not writable: ${problem}`);
}

async function checkSonarToken(config: PreflightConfig, fetchFn: QuotaFetchFn): Promise<PreflightCheck> {
  const missing = [
    config.sonarToken === '' ? 'SONAR_TOKEN' : '',
    config.sonarTargetProjectKey === '' ? 'SONAR_TARGET_PROJECT_KEY' : '',
    config.sonarTargetOrg === '' ? 'SONAR_TARGET_ORG' : '',
  ].filter((name) => name !== '');
  if (missing.length > 0) {
    return result('sonar', 'fail', `${missing.join(', ')} not set`);
  }
  const url = `${stripTrailingSlashes(config.sonarHostUrl)}/api/authentication/validate`;
  const response = await fetchFn(url, {
    headers: { Authorization: `Bearer ${config.sonarToken}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    return result('sonar', 'fail', `token validation returned HTTP ${response.status}`);
  }
  const body: unknown = await response.json();
  const valid = typeof body === 'object' && body !== null && (body as { valid?: unknown }).valid === true;
  return result('sonar', valid ? 'pass' : 'fail', valid ? 'token accepted' : 'SonarQube Cloud says the token is not valid');
}

async function checkTargetTree(deps: PreflightDeps, fs: PreflightFs): Promise<PreflightCheck> {
  const { config, run } = deps;
  if (!fs.exists(config.targetRepoPath)) {
    return result('target tree', 'fail', `${config.targetRepoPath} does not exist`);
  }
  const status = await run('git', ['status', '--porcelain'], { cwd: config.targetRepoPath });
  if (status.code !== 0) {
    return result('target tree', 'fail', `git status failed in ${config.targetRepoPath}: ${oneLine(status.stderr)}`);
  }
  const dirty = status.stdout.split('\n').filter((line) => line.trim() !== '');
  const changes = dirty.filter((line) => line.trimEnd() !== LEFTOVER_SCANNER_DIR);
  if (changes.length === 0) {
    if (dirty.length === 0) {
      return result('target tree', 'pass', 'clean');
    }
    const note = 'ignored untracked .scannerwork/ (left by an older Sonar scan; not deleted)';
    deps.logger.log('PREFLIGHT', '-', note);
    return result('target tree', 'pass', `clean, ${note}`);
  }
  const branch = await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: config.targetRepoPath });
  if (branch.stdout.trim().startsWith('gulaam/harden-')) {
    return result('target tree', 'warn', `uncommitted changes on ${branch.stdout.trim()}: leftovers of an interrupted item, discarded before the next item`);
  }
  return result('target tree', 'fail', `uncommitted changes outside a gulaam/harden-* branch (on ${branch.stdout.trim() || 'an unknown branch'}); commit or stash them first`);
}

async function checkBaseBranch(deps: PreflightDeps): Promise<PreflightCheck> {
  const { config, run } = deps;
  const outcome = await run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${config.targetBaseBranch}`], {
    cwd: config.targetRepoPath,
  });
  return outcome.code === 0
    ? result('base branch', 'pass', `${config.targetBaseBranch} exists locally`)
    : result('base branch', 'fail', `branch ${config.targetBaseBranch} does not exist in ${config.targetRepoPath}`);
}

async function checkForkGuard(deps: PreflightDeps): Promise<PreflightCheck> {
  await assertForkSafe(deps.run, deps.config);
  return result('fork guard', 'pass', `${deps.config.targetGithubRepo} is the target and is not ${deps.config.targetUpstream}`);
}

async function checkRemote(deps: PreflightDeps): Promise<PreflightCheck> {
  const outcome = await deps.run('git', ['ls-remote', '--heads', 'origin', deps.config.targetBaseBranch], {
    cwd: deps.config.targetRepoPath,
    timeoutMs: 60_000,
  });
  return outcome.code === 0
    ? result('target remote', 'pass', 'origin is reachable')
    : result('target remote', 'fail', `origin is not reachable: ${oneLine(outcome.stderr)}`);
}

export interface BudgetFigures {
  remaining: number;
  cap: number;
  cost: number;
  affordable: number;
}

export function budgetFigures(config: PreflightConfig, remaining: number): BudgetFigures {
  const cap = resolveTirionCap(config, remaining);
  const cost = itemCost(cap, config.prBodyLlm !== 'off');
  return { remaining, cap, cost, affordable: affordableItems(remaining, cost, config.quotaSafety) };
}

async function checkBudget(config: PreflightConfig, source: QuotaSource): Promise<PreflightCheck> {
  const reading = await source();
  if (config.quotaSource === 'unlimited') {
    return result('budget', 'pass', 'QUOTA_SOURCE=unlimited: no pre-check; only real provider errors will stop work');
  }
  const figures = budgetFigures(config, reading.remaining);
  const facts = `remaining=${formatCount(figures.remaining)}, ${figures.cost} requests per item (cap ${figures.cap} per Tirion call), safety ${config.quotaSafety}: ${figures.affordable} items affordable`;
  if (figures.affordable < config.minItemsToStart) {
    return result('budget', 'fail', `${facts}; at least ${config.minItemsToStart} are needed to start`);
  }
  if (figures.affordable < config.warnMinItems) {
    return result(
      'budget',
      'warn',
      `${facts}; below ${config.warnMinItems}. The run still meets the 6-hour rule but will do fewer items`,
    );
  }
  return result('budget', 'pass', facts);
}

/** Runs one check; an exception becomes a failed check, so one broken probe never hides the others. */
async function guarded(name: string, probe: () => Promise<PreflightCheck>): Promise<PreflightCheck> {
  try {
    return await probe();
  } catch (error) {
    return result(name, 'fail', describe(error));
  }
}

function skipped(name: string, why: string): PreflightCheck {
  return result(name, 'skip', why);
}

async function remoteChecks(deps: PreflightDeps, fetchFn: QuotaFetchFn): Promise<PreflightCheck[]> {
  if (isLocal(deps.config)) {
    const why = 'RUN_MODE=local: nothing is pushed, opened or scanned';
    return [skipped('gh auth', why), skipped('sonar', why), skipped('target remote', why)];
  }
  return [
    await guarded('gh auth', () => checkCommand(deps.run, 'gh auth', 'gh', ['auth', 'status'])),
    await guarded('sonar', () => checkSonarToken(deps.config, fetchFn)),
    await guarded('target remote', () => checkRemote(deps)),
  ];
}

async function collect(deps: PreflightDeps): Promise<PreflightCheck[]> {
  const { config, run } = deps;
  const fs = deps.fs ?? defaultPreflightFs;
  const fetchFn = deps.fetchFn ?? fetch;
  const source = createQuotaSource(config, { fetchFn, accountant: createRequestAccountant() });
  return [
    checkNode(deps.nodeVersion ?? process.version),
    await guarded('git', () => checkCommand(run, 'git', 'git', ['--version'])),
    await guarded('tirion', () => checkCommand(run, 'tirion', 'tirion', ['--version'])),
    await guarded('tirion auth', () => checkTirionAuth(run, config.tirionProviderProfile)),
    ...(await guardedPackages(deps, fs)),
    await guarded('omega home', async () => checkOmegaHome(deps, fs)),
    ...(await remoteChecks(deps, fetchFn)),
    await guarded('target tree', () => checkTargetTree(deps, fs)),
    await guarded('base branch', () => checkBaseBranch(deps)),
    await guarded('fork guard', () => checkForkGuard(deps)),
    await guarded('budget', () => checkBudget(config, source)),
  ];
}

async function guardedPackages(deps: PreflightDeps, fs: PreflightFs): Promise<PreflightCheck[]> {
  try {
    return checkOmegaPackages(deps.gulaamRoot, fs);
  } catch (error) {
    return [result('omega packages', 'fail', describe(error))];
  }
}

const LABEL: Record<PreflightStatus, string> = { pass: 'PASS', warn: 'WARN', fail: 'FAIL', skip: 'SKIP' };

/** Runs every check, prints the pass/fail list through the shift logger, and says whether the shift may start. */
export async function runPreflight(deps: PreflightDeps): Promise<PreflightResult> {
  const checks = await collect(deps);
  for (const check of checks) {
    deps.logger.log('PREFLIGHT', '-', `${LABEL[check.status]} ${check.name}: ${check.detail}`);
  }
  const failures = checks.filter((check) => check.status === 'fail').length;
  const warnings = checks.filter((check) => check.status === 'warn').length;
  deps.logger.log(
    'PREFLIGHT',
    '-',
    failures === 0
      ? `RESULT ok to start (${warnings} warning${warnings === 1 ? '' : 's'})`
      : `RESULT do not start: ${failures} check${failures === 1 ? '' : 's'} failed`,
  );
  return { checks, failures, warnings, ok: failures === 0 };
}
