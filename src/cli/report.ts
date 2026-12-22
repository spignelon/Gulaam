import {
  generateMorningReport,
  type GenerateOptions,
  type GenerateResult,
} from '../report/morningReport.js';
import type { ShiftLogger } from '../logging/shiftLogger.js';
import type { ReportRegenerator } from '../workflow/loop.js';

export interface ReportDeps {
  /** The runs directory of this shift (runs/, or runs/demo/ for the demo). */
  runsDir: string;
  logger: ShiftLogger;
  /** Replaces the real generator in tests. */
  generate?: (options: GenerateOptions) => Promise<GenerateResult>;
}

export interface ReportRunOptions {
  /** Write no log line. Used after the manifest is finalised, so the log hash stays true. */
  quiet?: boolean;
}

/** Builds the report for one runs directory. Builds a factory per logger so tests can inject their own. */
export type ReportFactory = (logger: ShiftLogger, runsDir: string) => ReportRegenerator;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Regenerates runs/morning-report.{md,html} and logs where they went. It never throws: a failure is logged as a
 * [STATE] line (unless quiet) and reported through the return value, so a broken report can never stop a shift.
 */
export async function writeReport(deps: ReportDeps, options: ReportRunOptions = {}): Promise<boolean> {
  const generate = deps.generate ?? generateMorningReport;
  try {
    const { mdPath, htmlPath } = await generate({ runsDir: deps.runsDir });
    if (options.quiet !== true) {
      deps.logger.log('STATE', '-', `morning report written: ${mdPath} and ${htmlPath}`);
    }
    return true;
  } catch (error) {
    if (options.quiet !== true) {
      deps.logger.log('STATE', '-', `morning report generation failed: ${describe(error)}`);
    }
    return false;
  }
}

export function createReportRegenerator(deps: ReportDeps): ReportRegenerator {
  return async (options) => {
    await writeReport(deps, options);
  };
}

export const defaultReportFactory: ReportFactory = (logger, runsDir) => createReportRegenerator({ logger, runsDir });
