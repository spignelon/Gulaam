import { mdText } from './escape.js';
import {
  MAX_SURVIVORS_SHOWN,
  classificationsText,
  coverageDetailLines,
  formatAt,
  formatDuration,
  hashNote,
  killRateLine,
  LOCAL_MODE_NOTE,
  formatSpanDuration,
  NO_TRACES_TEXT,
  nothingQuarantinedLine,
  nothingRefusedLine,
  outcomeLabel,
  restartsText,
  traceGroupText,
} from './format.js';
import type { ItemRow, ReportStats } from './model.js';

function prCell(row: ItemRow): string {
  if (row.prNumber === undefined) {
    return 'none';
  }
  return row.prUrl === undefined ? `#${row.prNumber}` : `[#${row.prNumber}](${mdUrl(row.prUrl)})`;
}

function mdUrl(url: string): string {
  return url.replace(/[()\s<>]/g, (char) => encodeURIComponent(char));
}

function summarySection(stats: ReportStats): string[] {
  const { counts } = stats;
  return [
    '## Shift summary',
    '',
    `- Started: ${stats.startedAt === undefined ? 'unknown' : mdText(formatAt(stats.startedAt))}`,
    `- ${stats.unfinalised ? 'Last log line' : 'Ended'}: ${stats.endedAt === undefined ? 'unknown' : mdText(formatAt(stats.endedAt))}`,
    `- Duration: ${formatDuration(stats.durationMs)}${stats.unfinalised ? ' (no end time recorded; measured to the last log line)' : ''}`,
    `- Cycles: ${stats.cycles ?? 'unknown (no heartbeat lines)'}`,
    `- Files: ${counts.total} (merged ${counts.merged}, refused ${counts.refused}, quarantined ${counts.quarantined}, kept local ${counts.keptLocal}, deferred ${counts.deferred}, unfinished ${counts.unfinished})`,
    `- Pull requests opened: ${counts.prsOpened}`,
    `- Mutation kill-rate: ${killRateLine(stats.killRate)}`,
    `- Coverage delta: ${mdText(stats.coverage.headline)}`,
    ...coverageDetailLines(stats.coverage).map((line) => `  - ${mdText(line)}`),
    '',
  ];
}

function highlightsSection(stats: ReportStats): string[] {
  const lines = ['## Highlights', '', `- **Closest call:** ${mdText(stats.closestCall)}`, `- **Most stubborn file:** ${mdText(stats.stubbornFile)}`, ''];
  lines.push('### The night, in order', '');
  for (const entry of stats.timeline) {
    lines.push(`- ${mdText(formatAt(entry.at))} (${entry.kind}): ${mdText(entry.text)}`);
  }
  if (stats.timelineOmitted > 0) {
    lines.push(`- ... and ${stats.timelineOmitted} more events, see the log.`);
  }
  return [...lines, ''];
}

function prSection(stats: ReportStats): string[] {
  const withPr = stats.items.filter((row) => row.prNumber !== undefined);
  const lines = ['## Pull requests opened', ''];
  if (withPr.length === 0) {
    return [...lines, 'No pull requests were opened.', ''];
  }
  lines.push('| PR | Title | Outcome | Kill-rate | Sonar verdict |', '| --- | --- | --- | --- | --- |');
  for (const row of withPr) {
    const score = row.mutationScore === undefined ? 'n/a' : `${row.mutationScore}%`;
    lines.push(`| ${prCell(row)} | ${mdText(row.title)} | ${outcomeLabel(row.outcome)} | ${score} | ${mdText(row.sonar)} |`);
  }
  return [...lines, ''];
}

function survivorLines(row: ItemRow): string[] {
  const shown = row.survivors.slice(0, MAX_SURVIVORS_SHOWN);
  const lines = shown.map(
    (m) => `  - line ${m.line}, ${mdText(m.mutator)}: "${mdText(m.original)}" became "${mdText(m.mutated)}" and no test noticed`,
  );
  if (row.survivors.length > shown.length) {
    lines.push(`  - ... and ${row.survivors.length - shown.length} more surviving mutants.`);
  }
  return lines;
}

function problemItem(row: ItemRow): string[] {
  const lines = [
    `- **${mdText(row.file)}** (${outcomeLabel(row.outcome)}, item ${mdText(row.id)}, PR ${prCell(row)})`,
    `  - Why: ${mdText(row.reason ?? 'not recorded')}`,
    `  - Sonar: ${mdText(row.sonar)}`,
  ];
  if (row.outcome === 'QUARANTINED') {
    lines.push('  - Target changes were reverted and the file will not be retried.');
    lines.push(...survivorLines(row));
  }
  return lines;
}

function keptLocalItem(row: ItemRow): string[] {
  const kill = row.mutationScore === undefined ? 'not recorded' : `${row.mutationScore}%`;
  const commit = row.testCommit === undefined ? 'not in the log' : row.testCommit;
  return [
    `- **${mdText(row.file)}** (item ${mdText(row.id)})`,
    `  - Mutation kill-rate: ${kill}`,
    `  - Test commit: ${mdText(commit)} on ${mdText(row.branch ?? 'an unrecorded branch')}`,
  ];
}

function keptLocalSection(stats: ReportStats): string[] {
  const kept = stats.items.filter((row) => row.outcome === 'LOCAL_ONLY');
  if (kept.length === 0) {
    return [];
  }
  const note = `These files finished: their tests passed the mutation check and are committed on local branches. ${LOCAL_MODE_NOTE}, so there is no PR and nothing was merged, by design.`;
  return ['## Kept local', '', note, '', ...kept.flatMap(keptLocalItem), ''];
}

function problemsSection(stats: ReportStats): string[] {
  const refused = stats.items.filter((row) => row.outcome === 'REFUSED');
  const quarantined = stats.items.filter((row) => row.outcome === 'QUARANTINED');
  const lines = ['## Refused to merge / Quarantined', '', '### Refused to merge', ''];
  if (refused.length === 0) {
    lines.push(stats.counts.total === 0 ? 'Nothing refused, but there were no items on record either.' : nothingRefusedLine());
  }
  lines.push(...refused.flatMap(problemItem), '', '### Quarantined', '');
  if (quarantined.length === 0) {
    lines.push(stats.counts.total === 0 ? 'Nothing quarantined, but there were no items on record either.' : nothingQuarantinedLine());
  }
  lines.push(...quarantined.flatMap(problemItem), '');
  for (const [title, outcome] of [['Deferred', 'DEFERRED'], ['Unfinished', 'UNFINISHED']] as const) {
    const rows = stats.items.filter((row) => row.outcome === outcome);
    if (rows.length > 0) {
      lines.push(`### ${title}`, '', ...rows.flatMap(problemItem), '');
    }
  }
  return lines;
}

function resilienceSection(stats: ReportStats): string[] {
  const r = stats.resilience;
  const dupes = r.duplicateKeys.length === 0 ? '' : `: ${r.duplicateKeys.map(mdText).join(', ')}`;
  return [
    '## Crash resilience',
    '',
    `- Restarts: ${restartsText(r.restarts)}`,
    `- Steps skipped via checkpoint: ${r.skippedViaCheckpoint}`,
    `- Resumed from a checkpoint after an interruption: ${r.resumedFromCheckpoint}`,
    `- Duplicate effects: ${r.duplicateEffects} (of ${r.effectsRecorded} journal entries)${dupes}`,
    `- Truncated-line recovery markers in the effects journal: ${r.recoveryMarkers}`,
    '',
  ];
}

function tirionSection(stats: ReportStats): string[] {
  const t = stats.tirion;
  return [
    '## Tirion and model efficiency',
    '',
    `- Invocations: ${t.invocations} (retries: ${t.retries}, not successful: ${t.notSuccessful})`,
    `- Exit classifications: ${mdText(classificationsText(t.classifications))}`,
    `- Provider requests: ${t.requests}`,
    `- Tokens: ${t.inputTokens} in, ${t.outputTokens} out`,
    `- Approximate Tirion wall time (gaps between log lines): ${t.timings.length === 0 ? 'not available' : formatDuration(t.approxTotalMs)}`,
    ...t.timings.map((x) => `  - ${mdText(x.itemId)} round ${x.attempt}: about ${formatDuration(x.durationMs)}`),
    '',
  ];
}

function tracesSection(stats: ReportStats): string[] {
  const t = stats.omegaTraces;
  if (t.total === 0) {
    return ['## Omega traces', '', NO_TRACES_TEXT, ''];
  }
  return [
    '## Omega traces',
    '',
    `- Spans: ${t.total}`,
    `- Total duration: ${formatSpanDuration(t.totalMs)}`,
    `- Median duration: ${formatSpanDuration(t.medianMs ?? 0)}`,
    ...t.groups.map((group) => `  - ${mdText(traceGroupText(group))}`),
    '',
  ];
}

function logSection(stats: ReportStats): string[] {
  const sha = stats.log.sha256 ?? 'unavailable';
  const lines = ['## Log integrity', '', `- Log lines: ${stats.log.lines}`, `- SHA-256: ${mdText(sha)}`, `- ${hashNote(stats.log.status)}`];
  if (stats.log.status === 'final-mismatch' && stats.log.computedSha256 !== undefined) {
    lines.push(`- SHA-256 of the log on disk now: ${mdText(stats.log.computedSha256)}`);
  }
  const build = stats.build;
  lines.push(`- Gulaam build: ${mdText(build.gitSha ?? 'unknown')}, Node ${mdText(build.nodeVersion ?? 'unknown')}, pid ${build.pid ?? 'unknown'}`);
  return [...lines, ''];
}

function dataSection(stats: ReportStats): string[] {
  const lines = ['## Data problems', ''];
  if (stats.problems.length === 0) {
    return [...lines, 'No missing, unreadable or corrupt state files were found.', ''];
  }
  return [...lines, ...stats.problems.map((problem) => `- ${mdText(problem)}`), ''];
}

export function renderMarkdown(stats: ReportStats): string {
  const parts = [
    ['# Gulaam morning report', '', `_${mdText(stats.opener)}_`, ''],
    summarySection(stats),
    highlightsSection(stats),
    prSection(stats),
    keptLocalSection(stats),
    problemsSection(stats),
    resilienceSection(stats),
    tirionSection(stats),
    tracesSection(stats),
    logSection(stats),
    dataSection(stats),
    [`Generated ${mdText(stats.generatedAt)} from saved state in runs/ alone: no model calls, nothing edited or backfilled.`, ''],
  ];
  return `${parts.flat().join('\n')}\n`;
}
