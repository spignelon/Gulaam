import type { ReportStats, TraceGroup, TraceSpanRow, TracesData } from './model.js';

export function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? upper) + upper) / 2;
}

function groupSpans(spans: TraceSpanRow[]): TraceGroup[] {
  const byKey = new Map<string, TraceSpanRow[]>();
  for (const span of spans) {
    const key = `${span.kind}\u0000${span.name}`;
    byKey.set(key, [...(byKey.get(key) ?? []), span]);
  }
  return [...byKey.values()]
    .map((rows) => {
      const durations = rows.map((row) => row.durationMs);
      const first = rows[0];
      return {
        kind: first?.kind ?? 'unknown',
        name: first?.name ?? 'unknown',
        count: rows.length,
        totalMs: durations.reduce((sum, ms) => sum + ms, 0),
        medianMs: medianOf(durations),
      };
    })
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

/** Span count, total and median duration per kind and name, from runs/omega/traces.jsonl. No spans means `total` 0. */
export function traceStats(traces: TracesData): ReportStats['omegaTraces'] {
  const durations = traces.spans.map((span) => span.durationMs);
  return {
    total: traces.spans.length,
    totalMs: durations.reduce((sum, ms) => sum + ms, 0),
    ...(durations.length === 0 ? {} : { medianMs: medianOf(durations) }),
    groups: groupSpans(traces.spans),
  };
}
