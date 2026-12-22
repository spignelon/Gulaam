import type {
  CoverageDelta,
  CoverageMark,
  CoverageMetricDelta,
  ItemOutcomeLabel,
  LogHashStatus,
  ReportStats,
  TraceGroup,
} from './model.js';

export const MAX_SURVIVORS_SHOWN = 10;

const OUTCOME_LABELS: Record<ItemOutcomeLabel, string> = {
  MERGED: 'Merged',
  REFUSED: 'Refused to merge',
  QUARANTINED: 'Quarantined',
  LOCAL_ONLY: 'Kept local',
  DEFERRED: 'Deferred',
  UNFINISHED: 'Unfinished',
};

export function outcomeLabel(outcome: ItemOutcomeLabel): string {
  return OUTCOME_LABELS[outcome];
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined) {
    return 'unknown';
  }
  const totalSeconds = Math.round(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

/** A span's duration: milliseconds under a second, one decimal of seconds under a minute, else as formatDuration. */
export function formatSpanDuration(ms: number): string {
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : formatDuration(ms);
}

/** One group of spans as text: `tool stryker.run: 3 spans, total 4m 2s, median 1m 20s`. */
export function traceGroupText(group: TraceGroup): string {
  const spans = `${group.count} span${group.count === 1 ? '' : 's'}`;
  return `${group.kind} ${group.name}: ${spans}, total ${formatSpanDuration(group.totalMs)}, median ${formatSpanDuration(group.medianMs)}`;
}

export const NO_TRACES_TEXT = 'none recorded';

export function formatAt(at: string): string {
  return at.replace('T', ' ');
}

export function formatPercent(value: number | undefined): string {
  return value === undefined ? 'not measured' : `${value}%`;
}

export function killRateLine(killRate: ReportStats['killRate']): string {
  if (killRate.mean === undefined) {
    return 'not measured (no file reached mutation scoring)';
  }
  const spread = killRate.measured > 1 ? `, range ${killRate.min}% to ${killRate.max}%` : '';
  return `${killRate.mean}% mean over ${killRate.measured} scored file${killRate.measured === 1 ? '' : 's'}${spread}`;
}

function percentOrNA(value: number | undefined): string {
  return value === undefined ? 'n/a' : `${value}%`;
}

function markText(mark: CoverageMark): string {
  const where = [mark.phase.replace('-', ' '), ...(mark.itemId === undefined ? [] : [`item ${mark.itemId}`]), ...(mark.ref === undefined ? [] : [`on ${mark.ref}`])];
  return `${formatAt(mark.at)} (${where.join(', ')})`;
}

function metricText(metric: CoverageMetricDelta): string {
  const tail = metric.change === undefined ? ' (no change computed: not reported in both readings)' : ` (${metric.change > 0 ? '+' : ''}${metric.change} points)`;
  return `${metric.label}: ${percentOrNA(metric.first)} to ${percentOrNA(metric.last)}${tail}`;
}

/** The detail lines under the coverage headline; empty when there is no delta to show. */
export function coverageDetailLines(coverage: CoverageDelta): string[] {
  if (!coverage.computed || coverage.first === undefined || coverage.last === undefined) {
    return [];
  }
  return [`First reading: ${markText(coverage.first)}`, `Last reading: ${markText(coverage.last)}`, ...coverage.metrics.map(metricText)];
}

const HASH_NOTES: Record<LogHashStatus, string> = {
  final: 'Final: matches the log on disk.',
  'final-mismatch': 'WARNING: the manifest hash does not match the log on disk now. The log changed after the shift was finalised.',
  provisional: 'Provisional (shift still running). Computed read-only from the log as it is now; it will change as the log grows.',
  missing: 'The log file is missing, so this hash cannot be checked.',
};

export function hashNote(status: LogHashStatus): string {
  return HASH_NOTES[status];
}

export function restartsText(restarts: number | undefined): string {
  return restarts === undefined ? 'unknown (no manifest)' : String(restarts);
}

export function classificationsText(classifications: Record<string, number>): string {
  const parts = Object.entries(classifications)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, count]) => `${name} ${count}`);
  return parts.length === 0 ? 'none' : parts.join(', ');
}

export function nothingRefusedLine(): string {
  return 'Nothing was refused: no pull request failed the SonarQube Cloud gate or was left as a draft.';
}

/** Why a kept-local item has no PR, no Sonar verdict and no merge. */
export const LOCAL_MODE_NOTE = 'RUN_MODE=local: no push, PR, Sonar gate or merge';

export function nothingQuarantinedLine(): string {
  return 'Nothing was quarantined: every file that got tests had them trusted by the mutation check.';
}
