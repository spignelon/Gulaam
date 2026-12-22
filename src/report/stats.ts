import type {
  ItemRow,
  LogEvent,
  LogHashStatus,
  ManifestData,
  ReportState,
  ReportStats,
  TimelineEntry,
  TirionRoundTiming,
  Unreadable,
} from './model.js';
import { computeCoverageDelta } from './coverage.js';
import { closestCall, buildOpener, stubbornFile } from './opener.js';
import { buildRow, indexEvents, memoryOnlyRow, type RowContext } from './rows.js';
import { traceStats } from './traceStats.js';

const MAX_TIMELINE = 40;
const TIRION_KEY_MARKER = ':tirion:r';
const ROUND_PREFIX = 'tirion round ';

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** itemId -> attempt numbers, from the result files and the effects journal's `<item>:tirion:r<n>` keys. */
export function tirionRounds(state: ReportState): Map<string, Set<number>> {
  const rounds = new Map<string, Set<number>>();
  const add = (itemId: string, attempt: number): void => {
    const set = rounds.get(itemId) ?? new Set<number>();
    set.add(attempt);
    rounds.set(itemId, set);
  };
  for (const record of state.tirion.records) {
    add(record.itemId, record.attempt);
  }
  for (const entry of state.effects.entries) {
    const at = entry.key.lastIndexOf(TIRION_KEY_MARKER);
    const attempt = at < 0 ? Number.NaN : Number(entry.key.slice(at + TIRION_KEY_MARKER.length));
    if (Number.isInteger(attempt) && attempt >= 1) {
      add(entry.key.slice(0, at), attempt);
    }
  }
  return rounds;
}

function buildRows(state: ReportState, rounds: Map<string, Set<number>>): ItemRow[] {
  const ctx: RowContext = {
    events: indexEvents(state.log.events),
    effects: state.effects.entries,
    quarantine: state.quarantine.entries,
    rounds,
  };
  const rows = state.items.items.map((item) => buildRow(item, ctx));
  const known = new Set(state.items.items.filter((i) => i.stage === 'QUARANTINED').map((i) => i.file));
  const orphans = state.quarantine.entries.filter((entry) => !known.has(entry.file)).map(memoryOnlyRow);
  return [...rows, ...orphans];
}

function countOutcome(rows: ItemRow[], outcome: ItemRow['outcome']): number {
  return rows.filter((row) => row.outcome === outcome).length;
}

function killRateStats(rows: ItemRow[]): ReportStats['killRate'] {
  const scores = rows.map((row) => row.mutationScore).filter((score): score is number => score !== undefined);
  if (scores.length === 0) {
    return { measured: 0 };
  }
  const sum = scores.reduce((total, score) => total + score, 0);
  return { measured: scores.length, mean: round2(sum / scores.length), min: Math.min(...scores), max: Math.max(...scores) };
}

function duplicateKeys(keys: string[]): string[] {
  const seen = new Map<string, number>();
  for (const key of keys) {
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return [...seen.entries()].filter(([, count]) => count > 1).map(([key]) => key);
}

function cyclesOf(events: LogEvent[]): number | undefined {
  const cycles = events
    .filter((event) => event.stage === 'HEARTBEAT')
    .map((event) => /cycle=(\d+)/.exec(event.message)?.[1])
    .filter((value): value is string => value !== undefined)
    .map(Number);
  return cycles.length === 0 ? undefined : Math.max(...cycles);
}

function roundNumber(message: string): number | undefined {
  if (!message.startsWith(ROUND_PREFIX)) {
    return undefined;
  }
  const attempt = Number(message.slice(ROUND_PREFIX.length).split(' ')[0]);
  return Number.isInteger(attempt) && attempt >= 1 ? attempt : undefined;
}

/** Approximate Tirion wall time per round: the gap before the round's log line, from the same item's previous line. */
function tirionTimings(events: LogEvent[]): TirionRoundTiming[] {
  const previous = new Map<string, number>();
  const timings: TirionRoundTiming[] = [];
  for (const event of events) {
    const before = previous.get(event.itemId);
    const attempt = event.stage === 'TESTFORGE' ? roundNumber(event.message) : undefined;
    if (attempt !== undefined && before !== undefined && event.atMs >= before) {
      timings.push({ itemId: event.itemId, attempt, durationMs: event.atMs - before });
    }
    previous.set(event.itemId, event.atMs);
  }
  return timings;
}

function tirionStats(state: ReportState, rounds: Map<string, Set<number>>): ReportStats['tirion'] {
  const records = state.tirion.records;
  const all = [...rounds.values()].flatMap((set) => [...set]);
  const classifications: Record<string, number> = {};
  for (const record of records) {
    classifications[record.classification] = (classifications[record.classification] ?? 0) + 1;
  }
  const timings = tirionTimings(state.log.events);
  return {
    invocations: all.length,
    retries: all.filter((attempt) => attempt >= 2).length,
    notSuccessful: records.filter((record) => record.classification !== 'success').length,
    requests: records.reduce((sum, record) => sum + record.requests, 0),
    inputTokens: records.reduce((sum, record) => sum + record.inputTokens, 0),
    outputTokens: records.reduce((sum, record) => sum + record.outputTokens, 0),
    classifications,
    timings,
    approxTotalMs: timings.reduce((sum, timing) => sum + timing.durationMs, 0),
  };
}

function logStats(state: ReportState): ReportStats['log'] {
  const { log, manifest } = state;
  const base = { present: log.present, lines: log.lineCount };
  const declared = typeof manifest.logSha256 === 'string' && manifest.logSha256 !== '' ? manifest.logSha256 : undefined;
  const finalised = typeof manifest.end === 'string' && declared !== undefined;
  if (!log.present) {
    return { ...base, ...(declared === undefined ? {} : { sha256: declared }), status: 'missing' };
  }
  if (finalised) {
    const status: LogHashStatus = log.computedSha256 === declared ? 'final' : 'final-mismatch';
    return { ...base, sha256: declared, ...(log.computedSha256 === undefined ? {} : { computedSha256: log.computedSha256 }), status };
  }
  return { ...base, ...(log.computedSha256 === undefined ? {} : { sha256: log.computedSha256 }), status: 'provisional' };
}

function parseMs(value: string | undefined): number | undefined {
  const ms = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isNaN(ms) ? undefined : ms;
}

interface Span {
  startedAt?: string;
  endedAt?: string;
  unfinalised: boolean;
  durationMs?: number;
}

function spanOf(manifest: ManifestData, events: LogEvent[]): Span {
  const first = events[0];
  const last = events.at(-1);
  const startedAt = manifest.start ?? first?.at;
  const ended = typeof manifest.end === 'string' ? manifest.end : undefined;
  const endedAt = ended ?? last?.at;
  const startMs = parseMs(startedAt);
  const endMs = parseMs(endedAt);
  const span: Span = { unfinalised: ended === undefined };
  if (startedAt !== undefined) {
    span.startedAt = startedAt;
  }
  if (endedAt !== undefined) {
    span.endedAt = endedAt;
  }
  if (startMs !== undefined && endMs !== undefined && endMs >= startMs) {
    span.durationMs = endMs - startMs;
  }
  return span;
}

function timelineFor(event: LogEvent): TimelineEntry | undefined {
  const { stage, message, itemId, at } = event;
  if (stage === 'SCOUT' && message.startsWith('selected ')) {
    return { at, kind: 'pick', text: `Scout picks the next victim (${itemId}): ${message}` };
  }
  if (stage === 'MERGED' && message.startsWith('merged PR')) {
    return { at, kind: 'merged', text: `${itemId}: ${message}` };
  }
  if (stage === 'REFUSED' && message.startsWith('not merged:')) {
    return { at, kind: 'refused', text: `${itemId}: ${message}` };
  }
  if (stage === 'QUARANTINED' && message.includes('will not be retried')) {
    return { at, kind: 'quarantined', text: `${itemId}: ${message}` };
  }
  if (stage === 'STATE' && message.startsWith('resuming from Omega checkpoint')) {
    return { at, kind: 'resume', text: `Back after a restart (${itemId}): ${message}` };
  }
  return undefined;
}

function buildTimeline(events: LogEvent[], span: Span): { entries: TimelineEntry[]; omitted: number } {
  const middle = events.map(timelineFor).filter((entry): entry is TimelineEntry => entry !== undefined);
  const shown = middle.slice(0, MAX_TIMELINE);
  const entries: TimelineEntry[] = [];
  if (span.startedAt !== undefined) {
    entries.push({ at: span.startedAt, kind: 'start', text: 'The shift clocks in.' });
  }
  entries.push(...shown);
  if (span.endedAt !== undefined) {
    const text = span.unfinalised
      ? 'Last line in the log. No end time was recorded: still running, or the process died without finalising.'
      : 'The shift clocks out.';
    entries.push({ at: span.endedAt, kind: 'end', text });
  }
  return { entries, omitted: middle.length - shown.length };
}

function unreadableProblem(label: string, unreadable: Unreadable): string[] {
  if (unreadable.count === 0) {
    return [];
  }
  const shown = unreadable.samples.map((sample) => `"${sample}"`).join('; ');
  return [`${label}: ${unreadable.count} unreadable entr${unreadable.count === 1 ? 'y' : 'ies'}, counted here and not used. First seen: ${shown}`];
}

function missingProblems(state: ReportState): string[] {
  const missing: Array<[boolean, string]> = [
    [!state.log.present, 'runs/night-shift.log is missing: no timeline, Sonar verdicts or reasons can be read.'],
    [!state.items.present, 'runs/items/ is missing: no per-item records, so the item counts are zero.'],
    [!state.effects.present, 'runs/effects.jsonl is missing: duplicate-effect and Tirion-round figures are incomplete.'],
    [!state.manifest.present, 'runs/shift-manifest.json is missing: restart count and log hash cannot be read from it.'],
  ];
  return missing.filter(([isMissing]) => isMissing).map(([, text]) => text);
}

function problemsOf(state: ReportState): string[] {
  return [
    ...missingProblems(state),
    ...(state.manifest.problem === undefined ? [] : [`Shift manifest: ${state.manifest.problem}`]),
    ...(state.quarantine.problem === undefined ? [] : [state.quarantine.problem]),
    ...unreadableProblem('night-shift.log', state.log.unreadable),
    ...unreadableProblem('effects.jsonl', state.effects.unreadable),
    ...unreadableProblem('runs/items', state.items.unreadable),
    ...unreadableProblem('runs/tirion', state.tirion.unreadable),
    ...unreadableProblem('coverage.jsonl', state.coverage.unreadable),
    ...unreadableProblem('runs/omega/traces.jsonl', state.traces.unreadable),
  ];
}

function resilienceOf(state: ReportState, dupes: string[]): ReportStats['resilience'] {
  const resumed = state.log.events.filter((e) => e.message.startsWith('resuming from Omega checkpoint')).length;
  return {
    ...(state.manifest.restartCount === undefined ? {} : { restarts: state.manifest.restartCount }),
    skippedViaCheckpoint: state.log.skippedCheckpointLines,
    resumedFromCheckpoint: resumed,
    duplicateEffects: dupes.length,
    duplicateKeys: dupes,
    effectsRecorded: state.effects.entries.length,
    recoveryMarkers: state.effects.recoveryMarkers,
  };
}

export function computeStats(state: ReportState, now: Date): ReportStats {
  const rounds = tirionRounds(state);
  const items = buildRows(state, rounds);
  const counts = {
    total: items.length,
    merged: countOutcome(items, 'MERGED'),
    refused: countOutcome(items, 'REFUSED'),
    quarantined: countOutcome(items, 'QUARANTINED'),
    keptLocal: countOutcome(items, 'LOCAL_ONLY'),
    deferred: countOutcome(items, 'DEFERRED'),
    unfinished: countOutcome(items, 'UNFINISHED'),
    prsOpened: items.filter((row) => row.prNumber !== undefined).length,
  };
  const span = spanOf(state.manifest, state.log.events);
  const timeline = buildTimeline(state.log.events, span);
  const cycles = cyclesOf(state.log.events);
  const { startedAt, endedAt, unfinalised, durationMs } = span;
  return {
    generatedAt: now.toISOString(),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(endedAt === undefined ? {} : { endedAt }),
    unfinalised,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(cycles === undefined ? {} : { cycles }),
    counts,
    killRate: killRateStats(items),
    coverage: computeCoverageDelta(state.coverage.readings),
    resilience: resilienceOf(state, duplicateKeys(state.effects.entries.map((entry) => entry.key))),
    tirion: tirionStats(state, rounds),
    omegaTraces: traceStats(state.traces),
    log: logStats(state),
    build: {
      ...(state.manifest.gitSha === undefined ? {} : { gitSha: state.manifest.gitSha }),
      ...(state.manifest.nodeVersion === undefined ? {} : { nodeVersion: state.manifest.nodeVersion }),
      ...(state.manifest.pid === undefined ? {} : { pid: state.manifest.pid }),
    },
    items,
    opener: buildOpener(counts, unfinalised),
    closestCall: closestCall(items),
    stubbornFile: stubbornFile(items),
    timeline: timeline.entries,
    timelineOmitted: timeline.omitted,
    problems: problemsOf(state),
  };
}
