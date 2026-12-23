import { join } from 'path';
import { loadConfig, redactConfig, type GulaamConfig } from '../config.js';
import type { CommandRunner } from '../integrations/commandRunner.js';
import { reapOrphans } from '../integrations/orphanReaper.js';
import type { QuotaFetchFn } from '../integrations/quotaReader.js';
import { createShiftLogger, type ShiftLogger } from '../logging/shiftLogger.js';
import { runPreflight, type PreflightDeps } from '../preflight.js';
import {
  runShift,
  type LoopDeps,
  type LoopOptions,
  type LoopSummary,
  type ReportRegenerator,
  type ShiftClock,
} from '../workflow/loop.js';
import type { CliArgs, Command } from './args.js';
import {
  DEMO_CYCLE_MINUTES,
  DEMO_HOURS,
  DEMO_UNLIMITED_QUOTA_NOTE,
  demoEnv,
  demoPaths,
  demoUsesUnlimitedQuota,
  prepareDemoTarget,
} from './demo.js';
import type { ChildShutdown } from './childShutdown.js';
import type { FatalSink } from './process.js';
import { defaultReportFactory, writeReport, type ReportFactory } from './report.js';
import { createRuntime, LOG_FILE, type Runtime } from './runtime.js';

export type Env = Record<string, string | undefined>;

export interface CommandContext {
  args: CliArgs;
  env: Env;
  gulaamRoot: string;
  run: CommandRunner;
  fetchFn: QuotaFetchFn | undefined;
  clock: ShiftClock;
  signal: AbortSignal;
  sink: FatalSink;
  pid: number;
  nodeVersion: string;
  /** Replaces the real Morning Report generator (tests inject one). */
  reportFactory?: ReportFactory;
  /** The signal handler's way to the children: a shift binds its registry to it while it runs. */
  children?: ChildShutdown;
}

export type CommandHandler = (ctx: CommandContext) => Promise<number>;

type ShiftKind = 'start' | 'once' | 'demo';

const LOOP_OPTIONS: Record<ShiftKind, LoopOptions> = {
  start: {},
  once: { maxItems: 1, stopWhenIdle: true },
  demo: { stopWhenIdle: true },
};

/** Flags beat the environment; the demo's own short defaults sit between the two. */
function configFor(ctx: CommandContext, env: Env, defaults: Partial<GulaamConfig> = {}): GulaamConfig {
  const overrides: Partial<GulaamConfig> = { ...defaults };
  if (ctx.args.hours !== undefined) {
    overrides.shiftDurationHours = ctx.args.hours;
  }
  if (ctx.args.cycleMinutes !== undefined) {
    overrides.cycleIntervalMinutes = ctx.args.cycleMinutes;
  }
  return loadConfig(env, overrides);
}

async function readGitSha(run: CommandRunner, gulaamRoot: string): Promise<string> {
  const result = await run('git', ['rev-parse', 'HEAD'], { cwd: gulaamRoot });
  const sha = result.stdout.trim();
  return result.code === 0 && sha !== '' ? sha : 'unknown';
}

function reportFor(ctx: CommandContext, logger: ShiftLogger, runsDir: string): ReportRegenerator {
  return (ctx.reportFactory ?? defaultReportFactory)(logger, runsDir);
}

async function loopDeps(ctx: CommandContext, config: GulaamConfig, runtime: Runtime, runsDir: string): Promise<LoopDeps> {
  return {
    config,
    logger: runtime.logger,
    clock: ctx.clock,
    workflow: runtime.workflow,
    quota: runtime.quota,
    signal: ctx.signal,
    regenerateReport: reportFor(ctx, runtime.logger, runsDir),
    coverage: runtime.coverage,
    manifest: {
      path: runtime.manifestPath,
      logPath: runtime.logPath,
      gitSha: await readGitSha(ctx.run, ctx.gulaamRoot),
      nodeVersion: ctx.nodeVersion,
      pid: ctx.pid,
      config: { ...redactConfig(config) },
    },
  };
}

/** `once` and `demo` are checks that something was done; `start` reports its failures in the Morning Report instead. */
export function exitCodeFor(kind: ShiftKind, summary: LoopSummary): number {
  if (kind === 'start') {
    return 0;
  }
  return summary.reason === 'quota-starved' || summary.failed > 0 || summary.scoutErrors > 0 ? 1 : 0;
}

function preflightDeps(ctx: CommandContext, config: GulaamConfig, runtime: Runtime, env: Env): PreflightDeps {
  return {
    config,
    run: runtime.run,
    logger: runtime.logger,
    gulaamRoot: ctx.gulaamRoot,
    env,
    nodeVersion: ctx.nodeVersion,
    ...(ctx.fetchFn === undefined ? {} : { fetchFn: ctx.fetchFn }),
  };
}

async function shiftCommand(ctx: CommandContext, kind: ShiftKind): Promise<number> {
  const paths = demoPaths(ctx.gulaamRoot);
  const env = kind === 'demo' ? demoEnv(ctx.env, paths) : ctx.env;
  const config = configFor(
    ctx,
    env,
    kind === 'demo' ? { shiftDurationHours: DEMO_HOURS, cycleIntervalMinutes: DEMO_CYCLE_MINUTES } : {},
  );
  const runsDir = kind === 'demo' ? paths.runsDir : join(ctx.gulaamRoot, 'runs');
  const runtime = createRuntime({
    config,
    gulaamRoot: ctx.gulaamRoot,
    runsDir,
    run: ctx.run,
    signal: ctx.signal,
    ...(ctx.fetchFn === undefined ? {} : { fetchFn: ctx.fetchFn }),
  });
  ctx.sink.attach(runtime.logger);
  // Before anything else starts a child (npm ci, preflight, Tirion): kill what a killed shift left running.
  await reapOrphans({ registry: runtime.registry, logger: runtime.logger });
  // From here on SIGINT and SIGTERM also terminate the children this shift records; unbound again when it ends.
  const unbind = ctx.children?.bind(runtime.registry);
  try {
    return await runPreparedShift({ ctx, kind, config, runtime, env, runsDir, demo: paths });
  } finally {
    unbind?.();
  }
}

interface PreparedShift {
  ctx: CommandContext;
  kind: ShiftKind;
  config: GulaamConfig;
  runtime: Runtime;
  env: Env;
  runsDir: string;
  demo: ReturnType<typeof demoPaths>;
}

async function runPreparedShift({ ctx, kind, config, runtime, env, runsDir, demo }: PreparedShift): Promise<number> {
  if (kind === 'demo') {
    if (demoUsesUnlimitedQuota(ctx.env)) {
      runtime.logger.log('QUOTA', '-', DEMO_UNLIMITED_QUOTA_NOTE);
    }
    await prepareDemoTarget({ run: ctx.run, paths: demo, note: (message) => runtime.logger.log('STATE', '-', message) });
  }
  const preflight = await runPreflight(preflightDeps(ctx, config, runtime, env));
  if (!preflight.ok) {
    return 1;
  }
  const summary = await runShift(await loopDeps(ctx, config, runtime, runsDir), LOOP_OPTIONS[kind]);
  return exitCodeFor(kind, summary);
}

async function preflightCommand(ctx: CommandContext): Promise<number> {
  const config = configFor(ctx, ctx.env);
  const logger = createShiftLogger({
    logPath: join(ctx.gulaamRoot, 'runs', LOG_FILE),
    secrets: [config.sonarToken, config.openrouterApiKey],
  });
  ctx.sink.attach(logger);
  const result = await runPreflight({
    config,
    run: ctx.run,
    logger,
    gulaamRoot: ctx.gulaamRoot,
    env: ctx.env,
    nodeVersion: ctx.nodeVersion,
    ...(ctx.fetchFn === undefined ? {} : { fetchFn: ctx.fetchFn }),
  });
  return result.ok ? 0 : 1;
}

async function reportCommand(ctx: CommandContext): Promise<number> {
  const runsDir = join(ctx.gulaamRoot, 'runs');
  const logger = createShiftLogger({ logPath: join(runsDir, LOG_FILE) });
  ctx.sink.attach(logger);
  if (ctx.reportFactory !== undefined) {
    await ctx.reportFactory(logger, runsDir)();
    return 0;
  }
  return (await writeReport({ runsDir, logger })) ? 0 : 1;
}

export const defaultCommands: Record<Command, CommandHandler> = {
  start: (ctx) => shiftCommand(ctx, 'start'),
  once: (ctx) => shiftCommand(ctx, 'once'),
  demo: (ctx) => shiftCommand(ctx, 'demo'),
  preflight: preflightCommand,
  report: reportCommand,
};
