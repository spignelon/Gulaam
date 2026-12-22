import { LOCAL_MODE_NOTE } from './format.js';
import type { ItemRow } from './model.js';

export interface Counts {
  total: number;
  merged: number;
  refused: number;
  quarantined: number;
  keptLocal: number;
  deferred: number;
  unfinished: number;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function keptLocalText(count: number): string {
  return `${plural(count, 'file')} got mutation-verified tests, kept local (${LOCAL_MODE_NOTE})`;
}

function tally(counts: Counts): string {
  if (counts.keptLocal === counts.total) {
    return keptLocalText(counts.keptLocal);
  }
  const parts = [`${counts.merged} merged`, `${counts.refused} refused`, `${counts.quarantined} quarantined`];
  if (counts.keptLocal > 0) {
    parts.push(`${counts.keptLocal} kept local (${LOCAL_MODE_NOTE})`);
  }
  if (counts.deferred > 0) {
    parts.push(`${counts.deferred} deferred`);
  }
  if (counts.unfinished > 0) {
    parts.push(`${counts.unfinished} unfinished`);
  }
  return parts.join(', ');
}

function aside(counts: Counts): string {
  if (counts.keptLocal === counts.total) {
    return 'Nothing was pushed or merged because local mode never does; that is by design, not a failure.';
  }
  if (counts.merged === counts.total) {
    return 'A quiet night: every file that reached the gate walked through it.';
  }
  if (counts.merged === 0 && counts.keptLocal === 0) {
    return 'Nothing was merged, which is the safe outcome rather than a pretty one.';
  }
  return 'Not every file behaved, and the sections below say exactly which ones and why.';
}

/** One plain sentence from the counts alone. A template, never a model. */
export function buildOpener(counts: Counts, unfinalised: boolean): string {
  if (counts.total === 0) {
    return 'The night shift clocked in, found nothing on the board and put the kettle on. There are no items on record, so there is nothing to brag about and nothing to hide.';
  }
  const lead = `While you slept, Gulaam looked at ${plural(counts.total, 'file')}: ${tally(counts)}.`;
  const tail = unfinalised ? ' The shift has no recorded end yet, so treat these numbers as a snapshot.' : '';
  return `${lead} ${aside(counts)}${tail}`;
}

const SCORED = (row: ItemRow): row is ItemRow & { mutationScore: number } => row.mutationScore !== undefined;

function endedAs(row: ItemRow): string {
  switch (row.outcome) {
    case 'UNFINISHED':
      return 'is unfinished';
    case 'LOCAL_ONLY':
      return 'was kept local';
    case 'DEFERRED':
      return 'was deferred';
    default:
      return `ended ${row.outcome.toLowerCase()}`;
  }
}

/** The lowest mutation kill-rate of the night, named honestly. */
export function closestCall(rows: ItemRow[]): string {
  const scored = rows.filter(SCORED).sort((a, b) => a.mutationScore - b.mutationScore || a.id.localeCompare(b.id));
  const lowest = scored[0];
  if (lowest === undefined) {
    return 'No file got far enough to be mutation-scored, so there was no close call to measure.';
  }
  const only = scored.length === 1 ? 'the only scored file' : 'the lowest of the night';
  return `${lowest.file} scraped by with a ${lowest.mutationScore}% mutation kill-rate (${only}) and ${endedAs(lowest)}.`;
}

function stubbornness(row: ItemRow): number {
  const failed = row.outcome === 'QUARANTINED' || row.outcome === 'REFUSED' ? 1000 : 0;
  return failed + row.tirionRounds * 10 + row.survivors.length;
}

/** The file that took the most effort, or a plain statement that none did. */
export function stubbornFile(rows: ItemRow[]): string {
  const ranked = [...rows].sort((a, b) => stubbornness(b) - stubbornness(a) || a.id.localeCompare(b.id));
  const top = ranked[0];
  if (top === undefined) {
    return 'No files on record, so nobody put up a fight.';
  }
  const failed = top.outcome === 'QUARANTINED' || top.outcome === 'REFUSED';
  if (!failed && top.tirionRounds < 2) {
    return 'None. Every file went through on the first Tirion round.';
  }
  return `${top.file} needed ${plural(top.tirionRounds, 'Tirion round')} and ${endedAs(top)}.`;
}
