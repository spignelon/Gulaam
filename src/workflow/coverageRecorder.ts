import { formatLocalIso, type ShiftLogger } from '../logging/shiftLogger.js';
import type {
  CoverageJournal,
  CoverageMetrics,
  CoveragePhase,
  CoverageReading,
  CoverageSource,
} from '../state/coverageJournal.js';

/** What one coverage reading returned: the figures, and where they were measured when the source knows. */
export interface CoverageSample {
  metrics: CoverageMetrics;
  ref?: string | undefined;
}

export interface CoverageRecorder {
  /** Takes one reading and appends it to runs/coverage.jsonl. Never throws: a failure is logged and the shift goes on. */
  record(phase: CoveragePhase, itemId?: string): Promise<void>;
  /** True once runs/coverage.jsonl holds any reading, so a resumed shift does not take a second "start". */
  hasReadings(): boolean;
}

export interface CoverageRecorderOptions {
  journal: CoverageJournal;
  source: CoverageSource;
  /** The phases this source reads at. Any other phase is a no-op (Sonar has no "end", local mode has no merge). */
  phases: readonly CoveragePhase[];
  read: () => Promise<CoverageSample>;
  logger: Pick<ShiftLogger, 'log'>;
  now?: () => Date;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toReading(options: CoverageRecorderOptions, phase: CoveragePhase, sample: CoverageSample, itemId?: string): CoverageReading {
  const reading: CoverageReading = {
    ts: formatLocalIso((options.now ?? (() => new Date()))()),
    source: options.source,
    phase,
    metrics: sample.metrics,
  };
  if (itemId !== undefined) {
    reading.itemId = itemId;
  }
  if (sample.ref !== undefined) {
    reading.ref = sample.ref;
  }
  return reading;
}

function format(metrics: CoverageMetrics): string {
  return Object.entries(metrics)
    .map(([name, value]) => `${name}=${value}%`)
    .join(' ');
}

export function createCoverageRecorder(options: CoverageRecorderOptions): CoverageRecorder {
  const { journal, logger, source, phases } = options;
  return {
    hasReadings: () => journal.readings().length > 0,
    async record(phase, itemId) {
      if (!phases.includes(phase)) {
        return;
      }
      const item = itemId ?? '-';
      try {
        const reading = toReading(options, phase, await options.read(), itemId);
        journal.append(reading);
        logger.log('STATE', item, `coverage reading (${source}, ${phase}): ${format(reading.metrics)}`);
      } catch (error) {
        logger.log('STATE', item, `coverage reading (${source}, ${phase}) failed: ${describe(error)}; the shift continues without it`);
      }
    },
  };
}
