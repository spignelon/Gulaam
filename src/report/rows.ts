import type { QuarantineEntry } from '../state/quarantineMemory.js';
import type { QueueItem } from '../types.js';
import { LOCAL_MODE_NOTE } from './format.js';
import type { EffectRecordLine, ItemOutcomeLabel, ItemRow, LogEvent, SurvivorRow } from './model.js';

const NOT_MERGED_PREFIX = 'not merged: ';
const QUARANTINE_MARKER = 'will not be retried: ';

export type EventIndex = Map<string, LogEvent[]>;

export interface RowContext {
  events: EventIndex;
  effects: EffectRecordLine[];
  quarantine: QuarantineEntry[];
  /** itemId -> attempt numbers Tirion was invoked for. */
  rounds: Map<string, Set<number>>;
}

export function indexEvents(events: LogEvent[]): EventIndex {
  const index: EventIndex = new Map();
  for (const event of events) {
    const list = index.get(event.itemId);
    if (list === undefined) {
      index.set(event.itemId, [event]);
    } else {
      list.push(event);
    }
  }
  return index;
}

function lastEvent(events: LogEvent[] | undefined, test: (event: LogEvent) => boolean): LogEvent | undefined {
  return [...(events ?? [])].reverse().find(test);
}

const FINISHED_PREFIX = 'workflow finished outcome=';
const STARTING_PREFIX = 'starting in cycle';
const SKIPPED_MESSAGE = 'skipped (checkpoint)';
const COMMITTED_PREFIX = 'committed ';

/**
 * The `workflow finished outcome=...` line that ends the item's latest run, or undefined when the item was started
 * again after it (a restart that never finished) or never finished. A `skipped (checkpoint)` after a start is a
 * finished item seen again, not a new run.
 */
function finishedEvent(events: LogEvent[] | undefined): LogEvent | undefined {
  let skipped = false;
  for (const event of [...(events ?? [])].reverse()) {
    if (event.stage !== 'STATE') {
      continue;
    }
    if (event.message === SKIPPED_MESSAGE) {
      skipped = true;
    } else if (event.message.startsWith(FINISHED_PREFIX)) {
      return event;
    } else if (event.message.startsWith(STARTING_PREFIX) && !skipped) {
      return undefined;
    }
  }
  return undefined;
}

function loggedOutcome(events: LogEvent[] | undefined): 'LOCAL_ONLY' | 'DEFERRED' | undefined {
  const name = finishedEvent(events)?.message.slice(FINISHED_PREFIX.length).split(' ')[0];
  return name === 'LOCAL_ONLY' || name === 'DEFERRED' ? name : undefined;
}

/** The ledger stage decides terminal outcomes; the log only adds the two non-terminal ones. */
export function outcomeOf(stage: string, events?: LogEvent[]): ItemOutcomeLabel {
  if (stage === 'MERGED' || stage === 'REFUSED' || stage === 'QUARANTINED') {
    return stage;
  }
  return loggedOutcome(events) ?? 'UNFINISHED';
}

function testCommitOf(events: LogEvent[] | undefined): string | undefined {
  const event = lastEvent(events, (e) => e.stage === 'TESTS_WRITTEN' && e.message.startsWith(COMMITTED_PREFIX));
  return event?.message.slice(COMMITTED_PREFIX.length).split(' ')[0];
}

function refusalReason(events: LogEvent[] | undefined): string | undefined {
  const event = lastEvent(events, (e) => e.stage === 'REFUSED' && e.message.startsWith(NOT_MERGED_PREFIX));
  return event?.message.slice(NOT_MERGED_PREFIX.length);
}

function quarantineLogReason(events: LogEvent[] | undefined): string | undefined {
  const event = lastEvent(events, (e) => e.stage === 'QUARANTINED' && e.message.includes(QUARANTINE_MARKER));
  if (event === undefined) {
    return undefined;
  }
  return event.message.slice(event.message.indexOf(QUARANTINE_MARKER) + QUARANTINE_MARKER.length);
}

function sonarVerdict(item: QueueItem, outcome: ItemOutcomeLabel, events: LogEvent[] | undefined): string {
  const verified = lastEvent(events, (e) => e.stage === 'SONAR_VERIFIED');
  if (verified !== undefined) {
    return verified.message.split(';')[0] ?? verified.message;
  }
  const refusal = refusalReason(events);
  if (refusal !== undefined) {
    return `Not passed: ${refusal}`;
  }
  if (outcome === 'LOCAL_ONLY') {
    return 'Not run: RUN_MODE=local has no Sonar gate';
  }
  if (item.prNumber === undefined) {
    return 'No PR, so no Sonar verdict';
  }
  return outcome === 'MERGED' ? 'Gate passed (verdict text is not in the log)' : 'No verdict recorded yet';
}

function reasonFor(
  outcome: ItemOutcomeLabel,
  events: LogEvent[] | undefined,
  memory: QuarantineEntry | undefined,
): string | undefined {
  if (outcome === 'REFUSED') {
    return refusalReason(events) ?? 'Refused, but the reason is not in the log.';
  }
  if (outcome === 'QUARANTINED') {
    const fromLog = quarantineLogReason(events);
    const fromMemory = memory === undefined ? undefined : `stage ${memory.reason.stage}, gate ${memory.reason.gateStatus}`;
    return fromLog ?? fromMemory ?? 'Quarantined, but the reason is not in the log.';
  }
  if (outcome === 'LOCAL_ONLY') {
    return `Mutation-verified tests kept on a local branch (${LOCAL_MODE_NOTE}).`;
  }
  if (outcome === 'DEFERRED') {
    const detail = finishedEvent(events)?.message.slice(FINISHED_PREFIX.length) ?? 'DEFERRED';
    return `Not finished; a later cycle starts it again (${detail}).`;
  }
  if (outcome === 'UNFINISHED') {
    const last = events?.at(-1);
    return last === undefined ? 'No log lines for this item.' : `Last log line: [${last.stage}] ${last.message}`;
  }
  return undefined;
}

function survivorsOf(memory: QuarantineEntry | undefined): SurvivorRow[] {
  return (memory?.reason.survivingMutants ?? []).map((m) => ({
    line: m.line,
    mutator: m.mutator,
    original: m.original,
    mutated: m.mutated,
  }));
}

function titleOf(item: QueueItem, effects: EffectRecordLine[]): string {
  const created = effects.find((entry) => entry.key.startsWith(`${item.id}:pr-create:`));
  const title = created?.meta.title;
  return typeof title === 'string' && title !== '' ? title : `Tests for ${item.file}`;
}

export function buildRow(item: QueueItem, ctx: RowContext): ItemRow {
  const events = ctx.events.get(item.id);
  const outcome = outcomeOf(item.stage, events);
  const memory = ctx.quarantine.find((entry) => entry.file === item.file);
  const row: ItemRow = {
    id: item.id,
    file: item.file,
    title: titleOf(item, ctx.effects),
    outcome,
    stage: item.stage,
    attempts: item.attempts,
    tirionRounds: ctx.rounds.get(item.id)?.size ?? 0,
    sonar: sonarVerdict(item, outcome, events),
    survivors: outcome === 'QUARANTINED' ? survivorsOf(memory) : [],
  };
  const reason = reasonFor(outcome, events, memory);
  const testCommit = outcome === 'LOCAL_ONLY' ? testCommitOf(events) : undefined;
  const optional = {
    reason,
    branch: item.branch,
    prNumber: item.prNumber,
    prUrl: item.prUrl,
    mutationScore: item.mutationScore,
    testCommit,
  };
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined) {
      Object.assign(row, { [key]: value });
    }
  }
  return row;
}

/** A quarantine memory entry no item file accounts for still has to be shown, so it becomes its own row. */
export function memoryOnlyRow(entry: QuarantineEntry): ItemRow {
  return {
    id: '(quarantine memory)',
    file: entry.file,
    title: `Quarantined ${entry.file}`,
    outcome: 'QUARANTINED',
    stage: entry.reason.stage,
    attempts: entry.reason.attempts,
    tirionRounds: 0,
    sonar: 'No PR, so no Sonar verdict',
    reason: `stage ${entry.reason.stage}, gate ${entry.reason.gateStatus} (from quarantine memory; no item file or log line found)`,
    survivors: survivorsOf(entry),
  };
}
