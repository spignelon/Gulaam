import { COVERAGE_METRICS, type CoverageMetric, type CoverageReading, type CoverageSource } from '../state/coverageJournal.js';
import type { CoverageDelta, CoverageMark, CoverageMetricDelta } from './model.js';

const SOURCE_LABELS: Record<CoverageSource, string> = {
  sonar: 'SonarQube Cloud',
  local: 'local Vitest',
};

const METRIC_LABELS: Record<CoverageMetric, string> = {
  coverage: 'Overall coverage',
  line_coverage: 'Line coverage',
  branch_coverage: 'Branch coverage',
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function markOf(reading: CoverageReading): CoverageMark {
  const mark: CoverageMark = { at: reading.ts, phase: reading.phase };
  if (reading.itemId !== undefined) {
    mark.itemId = reading.itemId;
  }
  if (reading.ref !== undefined) {
    mark.ref = reading.ref;
  }
  return mark;
}

function metricDelta(metric: CoverageMetric, first: CoverageReading, last: CoverageReading): CoverageMetricDelta {
  const from = first.metrics[metric];
  const to = last.metrics[metric];
  const delta: CoverageMetricDelta = { label: METRIC_LABELS[metric] };
  if (from !== undefined) {
    delta.first = from;
  }
  if (to !== undefined) {
    delta.last = to;
  }
  if (from !== undefined && to !== undefined) {
    delta.change = round2(to - from);
  }
  return delta;
}

function shortage(count: number): string {
  return `Not enough coverage readings to show a delta: ${count} recorded, at least 2 are needed (a shift start and a later reading). Nothing is estimated.`;
}

function timeOrder(a: CoverageReading, b: CoverageReading): number {
  return Date.parse(a.ts) - Date.parse(b.ts);
}

/**
 * First reading against last reading, per metric. Readings are those of the newest reading's source, since Sonar's
 * figures and a local Vitest run are not comparable; an earlier reading of the other source is counted and left out.
 * With fewer than two usable readings there is no delta and the headline says so.
 */
export function computeCoverageDelta(readings: readonly CoverageReading[]): CoverageDelta {
  const ordered = [...readings].sort(timeOrder);
  const newest = ordered.at(-1);
  if (newest === undefined) {
    return { computed: false, readings: 0, headline: shortage(0), metrics: [] };
  }
  const usable = ordered.filter((reading) => reading.source === newest.source);
  const source = newest.source;
  const sourceLabel = SOURCE_LABELS[source];
  const first = usable[0];
  const last = usable.at(-1);
  if (first === undefined || last === undefined || usable.length < 2) {
    return { computed: false, readings: usable.length, source, sourceLabel, headline: shortage(usable.length), metrics: [] };
  }
  const left = ordered.length - usable.length;
  const ignored = left === 0 ? '' : `; ${left} earlier reading${left === 1 ? '' : 's'} from another source left out`;
  return {
    computed: true,
    readings: usable.length,
    source,
    sourceLabel,
    headline: `${sourceLabel}: first reading against last reading, ${usable.length} readings in all${ignored}.`,
    first: markOf(first),
    last: markOf(last),
    metrics: COVERAGE_METRICS.map((metric) => metricDelta(metric, first, last)),
  };
}
