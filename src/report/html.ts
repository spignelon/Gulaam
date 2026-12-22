import { escapeHtml as e, safeHttpUrl } from './escape.js';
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
import type { ItemRow, LogHashStatus, ReportStats, TimelineKind } from './model.js';

const STYLE = `
:root{color-scheme:light dark;--bg:#faf8f4;--fg:#1d2330;--muted:#5b6475;--card:#fff;--line:#ddd7cb;--accent:#27408b;--ok:#17653a;--okbg:#dff3e6;--bad:#9b1c1c;--badbg:#fbe3e1;--warn:#7a4b00;--warnbg:#fdf0d2;--info:#27408b;--infobg:#e3e9fb}
@media (prefers-color-scheme:dark){:root{--bg:#12151c;--fg:#e8eaf0;--muted:#a2a9b8;--card:#1b2029;--line:#303847;--accent:#9db4ff;--ok:#7fdca0;--okbg:#17301f;--bad:#ff9d9d;--badbg:#3a1a1a;--warn:#ffd27a;--warnbg:#3a2d10;--info:#9db4ff;--infobg:#1c2644}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:860px;margin:0 auto;padding:16px}
h1{font-size:1.6rem;margin:.2em 0}
h2{font-size:1.25rem;margin:1.8em 0 .6em;padding-bottom:.25em;border-bottom:2px solid var(--line)}
h3{font-size:1.05rem;margin:1.2em 0 .4em}
a{color:var(--accent)}
p,li,dd,dt,td,th,code{overflow-wrap:anywhere}
.opener{font-size:1.1rem;padding:12px 14px;border-left:4px solid var(--accent);background:var(--card);border-radius:6px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:12px 0}
.stat{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 12px}
.stat .num{display:block;font-size:1.5rem;font-weight:700}
.stat .lbl{color:var(--muted);font-size:.85rem}
dl.facts{display:grid;grid-template-columns:minmax(120px,max-content) 1fr;gap:4px 14px;margin:0}
dl.facts dt{color:var(--muted)}
dl.facts dd{margin:0}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 14px;margin:10px 0}
.card h3{margin:.1em 0 .3em}
.badge{display:inline-block;padding:1px 9px;border-radius:999px;font-size:.8rem;font-weight:700;border:1px solid currentColor}
.badge.merged{color:var(--ok);background:var(--okbg)}
.badge.refused,.badge.quarantined{color:var(--bad);background:var(--badbg)}
.badge.unfinished,.badge.deferred{color:var(--warn);background:var(--warnbg)}
.badge.local_only{color:var(--info);background:var(--infobg)}
.note{padding:10px 14px;border-radius:6px;margin:10px 0}
.note.good{background:var(--okbg);color:var(--ok)}
.note.warn{background:var(--warnbg);color:var(--warn)}
.note.bad{background:var(--badbg);color:var(--bad)}
.callouts{display:grid;gap:10px}
.timeline{list-style:none;margin:0;padding:0 0 0 12px;border-left:3px solid var(--line)}
.timeline li{margin:0 0 10px;padding-left:12px}
.timeline .when{display:block;color:var(--muted);font-size:.8rem}
.timeline .kind{font-weight:700;font-size:.8rem;text-transform:uppercase;letter-spacing:.04em;margin-right:6px}
.timeline .merged .kind{color:var(--ok)}
.timeline .refused .kind,.timeline .quarantined .kind{color:var(--bad)}
.timeline .resume .kind{color:var(--warn)}
ul.plain{margin:.3em 0;padding-left:1.2em}
code{font:.9em ui-monospace,Menlo,Consolas,monospace;background:var(--infobg);color:var(--info);padding:0 4px;border-radius:4px}
footer{margin-top:2em;color:var(--muted);font-size:.85rem}
@media (max-width:480px){main{padding:12px}h1{font-size:1.35rem}dl.facts{grid-template-columns:1fr}dl.facts dt{margin-top:6px}}
`;

const KIND_LABELS: Record<TimelineKind, string> = {
  start: 'Clock in',
  pick: 'Picked',
  merged: 'Merged',
  refused: 'Refused',
  quarantined: 'Quarantined',
  resume: 'Restart',
  end: 'Clock out',
};

const HASH_CLASSES: Record<LogHashStatus, string> = {
  final: 'good',
  'final-mismatch': 'bad',
  provisional: 'warn',
  missing: 'bad',
};

function stat(value: string | number, label: string): string {
  return `<div class="stat"><span class="num">${e(value)}</span><span class="lbl">${e(label)}</span></div>`;
}

function fact(label: string, value: string | number): string {
  return `<dt>${e(label)}</dt><dd>${e(value)}</dd>`;
}

/** The headline, then one list item per reading and metric. Every piece of text is escaped. */
function coverageFact(stats: ReportStats): string {
  const lines = coverageDetailLines(stats.coverage);
  const list = lines.length === 0 ? '' : `<ul class="plain">${lines.map((line) => `<li>${e(line)}</li>`).join('')}</ul>`;
  return `<dt>Coverage delta</dt><dd>${e(stats.coverage.headline)}${list}</dd>`;
}

function badge(row: ItemRow): string {
  return `<span class="badge ${row.outcome.toLowerCase()}">${e(outcomeLabel(row.outcome))}</span>`;
}

function prLink(row: ItemRow): string {
  if (row.prNumber === undefined) {
    return 'no PR';
  }
  const url = safeHttpUrl(row.prUrl);
  const label = `PR #${row.prNumber}`;
  return url === undefined ? e(label) : `<a href="${e(url)}" rel="noopener noreferrer">${e(label)}</a>`;
}

function summarySection(stats: ReportStats): string {
  const c = stats.counts;
  const cards = [
    stat(formatDuration(stats.durationMs), 'duration'),
    stat(stats.cycles ?? 'unknown', 'cycles'),
    stat(c.total, 'files looked at'),
    stat(c.merged, 'merged'),
    stat(c.refused, 'refused'),
    stat(c.quarantined, 'quarantined'),
    ...(c.keptLocal > 0 ? [stat(c.keptLocal, 'kept local')] : []),
    ...(c.deferred > 0 ? [stat(c.deferred, 'deferred')] : []),
    stat(c.prsOpened, 'PRs opened'),
  ].join('');
  const end = stats.endedAt === undefined ? 'unknown' : formatAt(stats.endedAt);
  const facts = [
    fact('Started', stats.startedAt === undefined ? 'unknown' : formatAt(stats.startedAt)),
    fact(stats.unfinalised ? 'Last log line' : 'Ended', end),
    fact('Mutation kill-rate', killRateLine(stats.killRate)),
    coverageFact(stats),
  ].join('');
  const warn = stats.unfinalised
    ? '<p class="note warn">No end time is recorded in the manifest: the shift is still running, or the process died without finalising. Durations run to the last log line.</p>'
    : '';
  return `<section id="summary"><h2>Shift summary</h2><div class="stats">${cards}</div><dl class="facts">${facts}</dl>${warn}</section>`;
}

function highlightsSection(stats: ReportStats): string {
  const items = stats.timeline
    .map(
      (entry) =>
        `<li class="${entry.kind}"><span class="when">${e(formatAt(entry.at))}</span><span class="kind">${e(KIND_LABELS[entry.kind])}</span>${e(entry.text)}</li>`,
    )
    .join('');
  const more = stats.timelineOmitted > 0 ? `<p>… and ${e(stats.timelineOmitted)} more events, see the log.</p>` : '';
  return (
    '<section id="highlights"><h2>Highlights</h2><div class="callouts">' +
    `<div class="card"><h3>Closest call</h3><p>${e(stats.closestCall)}</p></div>` +
    `<div class="card"><h3>Most stubborn file</h3><p>${e(stats.stubbornFile)}</p></div></div>` +
    `<h3>The night, in order</h3><ol class="timeline">${items}</ol>${more}</section>`
  );
}

function prCard(row: ItemRow): string {
  const score = row.mutationScore === undefined ? 'n/a' : `${row.mutationScore}%`;
  return (
    `<div class="card"><h3>${prLink(row)}: ${e(row.title)}</h3><p>${badge(row)}</p>` +
    `<dl class="facts">${fact('File', row.file)}${fact('Kill-rate', score)}${fact('Sonar verdict', row.sonar)}</dl></div>`
  );
}

function prSection(stats: ReportStats): string {
  const withPr = stats.items.filter((row) => row.prNumber !== undefined);
  const body = withPr.length === 0 ? '<p>No pull requests were opened.</p>' : withPr.map(prCard).join('');
  return `<section id="prs"><h2>Pull requests opened</h2>${body}</section>`;
}

function survivorHtml(row: ItemRow): string {
  const shown = row.survivors.slice(0, MAX_SURVIVORS_SHOWN);
  const items = shown
    .map(
      (m) =>
        `<li>line ${e(m.line)}, ${e(m.mutator)}: <code>${e(m.original)}</code> became <code>${e(m.mutated)}</code> and no test noticed</li>`,
    )
    .join('');
  const more =
    row.survivors.length > shown.length ? `<li>… and ${e(row.survivors.length - shown.length)} more surviving mutants.</li>` : '';
  return items === '' ? '' : `<p>Surviving mutants:</p><ul class="plain">${items}${more}</ul>`;
}

function problemCard(row: ItemRow): string {
  const reverted = row.outcome === 'QUARANTINED' ? '<p>Target changes were reverted and the file will not be retried.</p>' : '';
  return (
    `<div class="card"><h3>${e(row.file)}</h3><p>${badge(row)}</p>` +
    `<dl class="facts">${fact('Item', row.id)}${fact('PR', row.prNumber === undefined ? 'none' : `#${row.prNumber}`)}` +
    `${fact('Why', row.reason ?? 'not recorded')}${fact('Sonar', row.sonar)}</dl>${reverted}${survivorHtml(row)}</div>`
  );
}

function groupHtml(title: string, rows: ItemRow[], emptyText: string): string {
  const body = rows.length === 0 ? `<p class="note good">${e(emptyText)}</p>` : rows.map(problemCard).join('');
  return `<h3>${e(title)}</h3>${body}`;
}

function keptLocalCard(row: ItemRow): string {
  const kill = row.mutationScore === undefined ? 'not recorded' : `${row.mutationScore}%`;
  return (
    `<div class="card"><h3>${e(row.file)}</h3><p>${badge(row)}</p>` +
    `<dl class="facts">${fact('Item', row.id)}${fact('Kill-rate', kill)}` +
    `${fact('Test commit', row.testCommit ?? 'not in the log')}${fact('Branch', row.branch ?? 'unrecorded')}</dl></div>`
  );
}

function keptLocalSection(stats: ReportStats): string {
  const kept = stats.items.filter((row) => row.outcome === 'LOCAL_ONLY');
  if (kept.length === 0) {
    return '';
  }
  const note = `These files finished: their tests passed the mutation check and are committed on local branches. ${LOCAL_MODE_NOTE}, so there is no PR and nothing was merged, by design.`;
  return `<section id="kept-local"><h2>Kept local</h2><p>${e(note)}</p>${kept.map(keptLocalCard).join('')}</section>`;
}

function problemsSection(stats: ReportStats): string {
  const of = (outcome: ItemRow['outcome']): ItemRow[] => stats.items.filter((row) => row.outcome === outcome);
  const none = stats.counts.total === 0;
  const refused = none ? 'Nothing refused, but there were no items on record either.' : nothingRefusedLine();
  const quarantined = none ? 'Nothing quarantined, but there were no items on record either.' : nothingQuarantinedLine();
  const tail = [['Deferred', 'DEFERRED'], ['Unfinished', 'UNFINISHED']]
    .map(([title, outcome]) => ({ title, rows: of(outcome as ItemRow['outcome']) }))
    .filter((group) => group.rows.length > 0)
    .map((group) => groupHtml(group.title ?? '', group.rows, ''))
    .join('');
  return (
    '<section id="problems"><h2>Refused to merge / Quarantined</h2>' +
    groupHtml('Refused to merge', of('REFUSED'), refused) +
    groupHtml('Quarantined', of('QUARANTINED'), quarantined) +
    `${tail}</section>`
  );
}

function resilienceSection(stats: ReportStats): string {
  const r = stats.resilience;
  const dupes = r.duplicateKeys.length === 0 ? '' : `<p class="note bad">Duplicated keys: ${e(r.duplicateKeys.join(', '))}</p>`;
  const facts = [
    fact('Restarts', restartsText(r.restarts)),
    fact('Steps skipped via checkpoint', r.skippedViaCheckpoint),
    fact('Resumed after an interruption', r.resumedFromCheckpoint),
    fact('Duplicate effects', `${r.duplicateEffects} (of ${r.effectsRecorded} journal entries)`),
    fact('Recovery markers in effects journal', r.recoveryMarkers),
  ].join('');
  return `<section id="resilience"><h2>Crash resilience</h2><dl class="facts">${facts}</dl>${dupes}</section>`;
}

function tirionSection(stats: ReportStats): string {
  const t = stats.tirion;
  const wall = t.timings.length === 0 ? 'not available' : `about ${formatDuration(t.approxTotalMs)} (gaps between log lines)`;
  const facts = [
    fact('Invocations', `${t.invocations} (retries ${t.retries}, not successful ${t.notSuccessful})`),
    fact('Exit classifications', classificationsText(t.classifications)),
    fact('Provider requests', t.requests),
    fact('Tokens', `${t.inputTokens} in, ${t.outputTokens} out`),
    fact('Tirion wall time', wall),
  ].join('');
  const rounds = t.timings.map((x) => `<li>${e(x.itemId)} round ${e(x.attempt)}: about ${e(formatDuration(x.durationMs))}</li>`).join('');
  const list = rounds === '' ? '' : `<ul class="plain">${rounds}</ul>`;
  return `<section id="tirion"><h2>Tirion and model efficiency</h2><dl class="facts">${facts}</dl>${list}</section>`;
}

function tracesSection(stats: ReportStats): string {
  const t = stats.omegaTraces;
  if (t.total === 0) {
    return `<section id="traces"><h2>Omega traces</h2><p>${e(NO_TRACES_TEXT)}</p></section>`;
  }
  const facts = [
    fact('Spans', t.total),
    fact('Total duration', formatSpanDuration(t.totalMs)),
    fact('Median duration', formatSpanDuration(t.medianMs ?? 0)),
  ].join('');
  const rows = t.groups.map((group) => `<li>${e(traceGroupText(group))}</li>`).join('');
  return `<section id="traces"><h2>Omega traces</h2><dl class="facts">${facts}</dl><ul class="plain">${rows}</ul></section>`;
}

function logSection(stats: ReportStats): string {
  const now = stats.log.status === 'final-mismatch' && stats.log.computedSha256 !== undefined ? fact('SHA-256 of log now', stats.log.computedSha256) : '';
  const b = stats.build;
  const facts = [
    fact('Log lines', stats.log.lines),
    fact('SHA-256', stats.log.sha256 ?? 'unavailable'),
    now,
    fact('Gulaam build', `${b.gitSha ?? 'unknown'}, Node ${b.nodeVersion ?? 'unknown'}, pid ${b.pid ?? 'unknown'}`),
  ].join('');
  const cls = HASH_CLASSES[stats.log.status];
  return `<section id="log"><h2>Log integrity</h2><dl class="facts">${facts}</dl><p class="note ${cls}">${e(hashNote(stats.log.status))}</p></section>`;
}

function dataSection(stats: ReportStats): string {
  const body =
    stats.problems.length === 0
      ? '<p class="note good">No missing, unreadable or corrupt state files were found.</p>'
      : `<ul class="plain">${stats.problems.map((p) => `<li>${e(p)}</li>`).join('')}</ul>`;
  return `<section id="data"><h2>Data problems</h2>${body}</section>`;
}

export function renderHtml(stats: ReportStats): string {
  const sections = [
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
  ].join('\n');
  return (
    '<!DOCTYPE html>\n<html lang="en-AU"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="color-scheme" content="light dark"><title>Gulaam morning report</title>' +
    `<style>${STYLE}</style></head><body><main><h1>Gulaam morning report</h1>` +
    `<p class="opener">${e(stats.opener)}</p>\n${sections}\n` +
    `<footer>Generated ${e(stats.generatedAt)} from saved state in runs/ alone: no model calls, nothing edited or backfilled.</footer>` +
    '</main></body></html>\n'
  );
}
