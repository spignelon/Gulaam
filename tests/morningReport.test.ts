import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { generateMorningReport } from '../src/report/morningReport.js';
import {
  URL_MERGED,
  URL_REFUSED,
  buildLocalRun,
  buildNormalRun,
  item,
  localItemLog,
  logLine,
  makeRoot,
  put,
  writeEffects,
  writeItems,
  writeLog,
  writeManifest,
  writeQuarantine,
  writeTirionResult,
} from './helpers/reportFixture.js';

const root = makeRoot('main');
let counter = 0;

function freshRuns(): string {
  counter += 1;
  const dir = join(root, `case-${counter}`, 'runs');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function read(path: string): string {
  return readFileSync(path, { encoding: 'utf8' });
}

const NOW = new Date('2026-12-23T08:00:00.000Z');

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('normal run (merged + refused + quarantined + unfinished)', () => {
  it('tells each outcome plainly with its Sonar verdict', async () => {
    const runsDir = freshRuns();
    await buildNormalRun(runsDir);
    const { mdPath, htmlPath, stats } = await generateMorningReport({ runsDir, now: NOW });
    const md = read(mdPath);
    const html = read(htmlPath);

    expect(stats.counts).toMatchObject({ total: 4, merged: 1, refused: 1, quarantined: 1, unfinished: 1, prsOpened: 2 });
    expect(stats.generatedAt).toBe(NOW.toISOString());
    expect(stats.cycles).toBe(2);
    expect(stats.durationMs).toBe(7 * 3600 * 1000);
    expect(stats.killRate).toMatchObject({ measured: 2, mean: 80.25, min: 72, max: 88.5 });

    expect(md).toContain('Sonar gate OK with 0 new issues');
    expect(md).toContain('Sonar gate ERROR with 2 new issues');
    expect(md).toContain('kill-rate below threshold');
    expect(md).toContain('Harden src/alpha.ts');
    expect(md).toContain(`[#11](${URL_MERGED})`);
    expect(html).toContain(`href="${URL_REFUSED}"`);
    expect(html).toContain('Refused to merge');
    expect(html).toContain('Quarantined');
    expect(html).toContain('Closest call');
    expect(html).toContain('Most stubborn file');
    expect(html).toContain('prefers-color-scheme:dark');
    expect(html).toContain('name="viewport"');
  });

  it('lists surviving mutants, capping the list and saying how many were left out', async () => {
    const runsDir = freshRuns();
    await buildNormalRun(runsDir);
    const { mdPath, htmlPath } = await generateMorningReport({ runsDir, now: NOW });
    expect(read(mdPath)).toContain('and 2 more surviving mutants');
    expect(read(htmlPath)).toContain('and 2 more surviving mutants');
    expect(read(mdPath)).toContain('ConditionalExpression');
  });

  it('reports resilience, Tirion efficiency and a final log hash that matches the log', async () => {
    const runsDir = freshRuns();
    await buildNormalRun(runsDir);
    const { stats } = await generateMorningReport({ runsDir, now: NOW });
    expect(stats.resilience).toMatchObject({ restarts: 1, skippedViaCheckpoint: 1, resumedFromCheckpoint: 1, duplicateEffects: 0 });
    expect(stats.tirion).toMatchObject({ invocations: 4, retries: 1, notSuccessful: 1, requests: 28, inputTokens: 4000, outputTokens: 1000 });
    expect(stats.tirion.classifications).toEqual({ failure: 1, success: 3 });
    expect(stats.tirion.timings.some((t) => t.itemId === 'charlie' && t.attempt === 2)).toBe(true);
    expect(stats.log.status).toBe('final');
    expect(stats.log.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(stats.unfinalised).toBe(false);
    expect(stats.problems).toEqual([]);
  });

  it('names a closest call and a stubborn file from the data', async () => {
    const runsDir = freshRuns();
    await buildNormalRun(runsDir);
    const { stats } = await generateMorningReport({ runsDir, now: NOW });
    expect(stats.closestCall).toContain('src/bravo.ts');
    expect(stats.closestCall).toContain('72%');
    expect(stats.closestCall).toContain('ended refused');
    expect(stats.stubbornFile).toContain('src/charlie.ts');
    expect(stats.stubbornFile).toContain('2 Tirion rounds');
    expect(stats.timeline.map((t) => t.kind)).toEqual(
      expect.arrayContaining(['start', 'pick', 'merged', 'refused', 'quarantined', 'resume', 'end']),
    );
  });

  it('is idempotent and never touches the log', async () => {
    const runsDir = freshRuns();
    await buildNormalRun(runsDir);
    const logBefore = read(join(runsDir, 'night-shift.log'));
    const first = await generateMorningReport({ runsDir, now: NOW });
    const html1 = read(first.htmlPath);
    const second = await generateMorningReport({ runsDir, now: () => NOW });
    expect(read(second.htmlPath)).toBe(html1);
    expect(read(join(runsDir, 'night-shift.log'))).toBe(logBefore);
  });
});

describe('quarantine sections', () => {
  it('quarantine-only run says nothing was refused and shows the quarantine', async () => {
    const runsDir = freshRuns();
    writeItems(runsDir, [item('echo', 'QUARANTINED', { attempts: 2 })]);
    writeLog(runsDir, [logLine('00:10:00', 'QUARANTINED', 'echo', 'src/echo.ts quarantined and will not be retried: tirion-failed: step limit')]);
    await writeQuarantine(runsDir, 'src/echo.ts', { at: '2026-12-23T00:10:00.000Z', survivors: 2 });
    const { mdPath, htmlPath, stats } = await generateMorningReport({ runsDir, now: NOW });
    const md = read(mdPath);
    expect(stats.counts).toMatchObject({ total: 1, merged: 0, refused: 0, quarantined: 1 });
    expect(md).toContain('Nothing was refused');
    expect(md).not.toContain('Nothing was quarantined');
    expect(md).toContain('tirion-failed: step limit');
    expect(read(htmlPath)).toContain('Target changes were reverted');
    expect(stats.opener).toContain('0 merged, 0 refused, 1 quarantined');
    expect(stats.opener).toContain('Nothing was merged');
  });

  it('says so explicitly when nothing was quarantined', async () => {
    const runsDir = freshRuns();
    writeItems(runsDir, [item('fox', 'MERGED', { prNumber: 5, prUrl: URL_MERGED, mutationScore: 100 })]);
    writeLog(runsDir, [logLine('00:10:00', 'MERGED', 'fox', 'merged PR #5 into main of example-owner/gulaam-target')]);
    const { mdPath, htmlPath, stats } = await generateMorningReport({ runsDir, now: NOW });
    expect(read(mdPath)).toContain('Nothing was quarantined');
    expect(read(htmlPath)).toContain('Nothing was refused');
    expect(stats.opener).toContain('A quiet night');
    expect(stats.stubbornFile).toContain('first Tirion round');
    expect(stats.items[0]?.sonar).toBe('Gate passed (verdict text is not in the log)');
  });

  it('shows a quarantine memory entry even when no item file accounts for it', async () => {
    const runsDir = freshRuns();
    await writeQuarantine(runsDir, 'src/ghost.ts', { at: '2026-12-23T00:10:00.000Z', survivors: 1 });
    const { stats, mdPath } = await generateMorningReport({ runsDir, now: NOW });
    expect(stats.counts.quarantined).toBe(1);
    expect(read(mdPath)).toContain('src/ghost.ts');
    expect(read(mdPath)).toContain('from quarantine memory');
  });
});

describe('local-mode (demo) run', () => {
  it('counts finished local items as kept local, never as unfinished, and lists each with kill-rate and test commit', async () => {
    const runsDir = freshRuns();
    buildLocalRun(runsDir);
    const { mdPath, htmlPath, stats } = await generateMorningReport({ runsDir, now: NOW });
    const md = read(mdPath);
    const html = read(htmlPath);

    expect(stats.counts).toMatchObject({ total: 3, merged: 0, refused: 0, quarantined: 0, keptLocal: 3, deferred: 0, unfinished: 0, prsOpened: 0 });
    expect(stats.items.map((row) => row.outcome)).toEqual(['LOCAL_ONLY', 'LOCAL_ONLY', 'LOCAL_ONLY']);
    expect(stats.opener).toContain('3 files got mutation-verified tests, kept local (RUN_MODE=local: no push, PR, Sonar gate or merge)');
    expect(stats.opener).not.toContain('unfinished');
    expect(stats.opener).not.toContain('safe outcome');
    expect(stats.items[0]).toMatchObject({ testCommit: 'abc0def00000', mutationScore: 90.57, branch: 'gulaam/harden-kilo' });
    expect(stats.items[0]?.sonar).toBe('Not run: RUN_MODE=local has no Sonar gate');
    expect(stats.killRate).toMatchObject({ measured: 3, min: 90.57, max: 100 });

    expect(md).toContain('kept local 3, deferred 0, unfinished 0');
    expect(md).toContain('## Kept local');
    expect(md).toContain('**src/kilo.ts** (item kilo)');
    expect(md).toContain('Mutation kill-rate: 90.57%');
    expect(md).toContain('Test commit: abc0def00000 on gulaam/harden-kilo');
    expect(md).not.toContain('### Unfinished');
    expect(md).toContain('Nothing was refused');
    expect(html).toContain('id="kept-local"');
    expect(html).toContain('<span class="lbl">kept local</span>');
    expect(html).toContain('badge local_only');
    expect(html).toContain('abc0def00000');
    expect(html).not.toContain('<h3>Unfinished</h3>');
    expect(stats.problems).toEqual([]);
  });

  it('omits the Kept local section when nothing was kept local', async () => {
    const runsDir = freshRuns();
    await buildNormalRun(runsDir);
    const { mdPath, htmlPath } = await generateMorningReport({ runsDir, now: NOW });

    expect(read(mdPath)).not.toContain('## Kept local');
    expect(read(htmlPath)).not.toContain('kept-local');
  });

  it('still calls an item with no terminal outcome unfinished, including one started again after finishing', async () => {
    const runsDir = freshRuns();
    writeItems(runsDir, [
      item('nova', 'MUTATION_VERIFIED', { mutationScore: 80 }),
      item('oscar', 'MUTATION_VERIFIED', { mutationScore: 85 }),
      item('papa', 'TESTS_WRITTEN'),
    ]);
    writeLog(runsDir, [
      ...localItemLog('nova', 'aaa111bbb222', 1),
      logLine('00:20:00', 'STATE', 'nova', 'starting in cycle 2'),
      ...localItemLog('oscar', 'ccc333ddd444', 30),
      logLine('00:40:00', 'STATE', 'oscar', 'starting in cycle 3'),
      logLine('00:40:01', 'STATE', 'oscar', 'skipped (checkpoint)'),
      logLine('00:50:00', 'STATE', 'papa', 'starting in cycle 3'),
    ]);
    const { stats, mdPath } = await generateMorningReport({ runsDir, now: NOW });
    const byId = Object.fromEntries(stats.items.map((row) => [row.id, row.outcome]));

    expect(byId).toEqual({ nova: 'UNFINISHED', oscar: 'LOCAL_ONLY', papa: 'UNFINISHED' });
    expect(stats.counts).toMatchObject({ keptLocal: 1, unfinished: 2 });
    expect(stats.opener).toContain('1 kept local (RUN_MODE=local');
    expect(stats.opener).toContain('2 unfinished');
    expect(read(mdPath)).toContain('### Unfinished');
  });

  it('reports a deferred item as deferred, with its reason, apart from kept local and unfinished', async () => {
    const runsDir = freshRuns();
    writeItems(runsDir, [item('quebec', 'BRANCH_READY'), item('romeo', 'MUTATION_VERIFIED', { mutationScore: 99 })]);
    writeLog(runsDir, [
      ...localItemLog('quebec', 'zzz', 1, 'workflow finished outcome=DEFERRED (tirion deferred: connection_lost)'),
      ...localItemLog('romeo', 'eee555fff666', 20),
    ]);
    const { stats, mdPath, htmlPath } = await generateMorningReport({ runsDir, now: NOW });
    const quebec = stats.items.find((row) => row.id === 'quebec');

    expect(quebec?.outcome).toBe('DEFERRED');
    expect(quebec?.reason).toContain('tirion deferred: connection_lost');
    expect(stats.counts).toMatchObject({ deferred: 1, keptLocal: 1, unfinished: 0 });
    expect(stats.opener).toContain('1 deferred');
    expect(read(mdPath)).toContain('### Deferred');
    expect(read(htmlPath)).toContain('<h3>Deferred</h3>');
    expect(read(htmlPath)).toContain('<span class="lbl">deferred</span>');
  });

  it('trusts the ledger over the log: a merged item stays merged whatever an old log line says', async () => {
    const runsDir = freshRuns();
    writeItems(runsDir, [item('sierra', 'MERGED', { prNumber: 9, prUrl: URL_MERGED })]);
    writeLog(runsDir, localItemLog('sierra', 'ggg777hhh888', 1));
    const { stats } = await generateMorningReport({ runsDir, now: NOW });

    expect(stats.items[0]?.outcome).toBe('MERGED');
    expect(stats.items[0]?.testCommit).toBeUndefined();
  });

  it('says plainly when a kept-local item has no commit or branch on record', async () => {
    const runsDir = freshRuns();
    writeItems(runsDir, [item('tango', 'MUTATION_VERIFIED')]);
    writeLog(runsDir, [logLine('00:01:00', 'STATE', 'tango', 'workflow finished outcome=LOCAL_ONLY (x)')]);
    const { mdPath, htmlPath } = await generateMorningReport({ runsDir, now: NOW });

    expect(read(mdPath)).toContain('Mutation kill-rate: not recorded');
    expect(read(mdPath)).toContain('Test commit: not in the log on an unrecorded branch');
    expect(read(htmlPath)).toContain('unrecorded');
  });
});

describe('empty and damaged runs', () => {
  it('does not crash on a runs directory that does not exist yet', async () => {
    const runsDir = join(freshRuns(), 'never-created');
    const { stats, mdPath, htmlPath } = await generateMorningReport({ runsDir, now: NOW });
    expect(stats.counts.total).toBe(0);
    expect(stats.opener).toContain('nothing to hide');
    expect(stats.problems.length).toBeGreaterThanOrEqual(4);
    expect(stats.log.status).toBe('missing');
    expect(read(mdPath)).toContain('no items on record either');
    expect(read(htmlPath)).toContain('no items on record either');
    expect(read(mdPath)).toContain('unknown (no manifest)');
  });

  it('counts and shows corrupt lines and files instead of hiding them', async () => {
    const runsDir = freshRuns();
    writeItems(runsDir, [item('golf', 'MERGED')]);
    put(join(runsDir, 'items', 'broken.json'), '{not json');
    put(join(runsDir, 'items', 'wrong.json'), '{"id":3}');
    put(join(runsDir, 'tirion', 'golf-1.json'), '{"session_id":"x"}');
    put(join(runsDir, 'night-shift.log'), `${logLine('00:00:01', 'STATE', '-', 'ok')}\nthis line is garbage\n`);
    put(join(runsDir, 'effects.jsonl'), '{"key":"a:push:b","meta":{},"at":"t"}\n{"recovered":"truncated-line-above"}\n{"key":"a:pu');
    writeManifest(runsDir, {});
    const { stats } = await generateMorningReport({ runsDir, now: NOW });
    const joined = stats.problems.join('\n');
    expect(joined).toContain('night-shift.log: 1 unreadable entry');
    expect(joined).toContain('this line is garbage');
    expect(joined).toContain('effects.jsonl: 1 unreadable entry');
    expect(joined).toContain('runs/items: 2 unreadable entries');
    expect(joined).toContain('runs/tirion: 1 unreadable entry');
    expect(stats.resilience.recoveryMarkers).toBe(1);
    expect(stats.counts.total).toBe(1);
  });

  it('reads item files in alphabetical order whatever order they were written in', async () => {
    const runsDir = freshRuns();
    for (const name of ['zulu', 'mike', 'alpha']) {
      put(join(runsDir, 'items', `${name}.json`), '{not json');
    }
    const { stats } = await generateMorningReport({ runsDir, now: NOW });
    const joined = stats.problems.join('\n');
    expect(joined).toContain('runs/items: 3 unreadable entries');
    expect(joined.indexOf('alpha.json')).toBeGreaterThan(-1);
    expect(joined.indexOf('alpha.json')).toBeLessThan(joined.indexOf('mike.json'));
    expect(joined.indexOf('mike.json')).toBeLessThan(joined.indexOf('zulu.json'));
  });

  it('reports an unreadable manifest and an unfinalised shift with a provisional hash', async () => {
    const runsDir = freshRuns();
    const sha = writeLog(runsDir, [logLine('00:00:01', 'STATE', '-', 'ok'), logLine('00:20:01', 'HEARTBEAT', '-', 'cycle=3 next=00:30 budget=1/9')]);
    writeManifest(runsDir, { restartCount: 2 });
    const { stats, htmlPath } = await generateMorningReport({ runsDir, now: NOW });
    expect(stats.unfinalised).toBe(true);
    expect(stats.log).toMatchObject({ status: 'provisional', sha256: sha });
    expect(stats.durationMs).toBe(20 * 60 * 1000 + 1000);
    expect(read(htmlPath)).toContain('Provisional (shift still running)');

    const broken = freshRuns();
    put(join(broken, 'shift-manifest.json'), '{oops');
    const result = await generateMorningReport({ runsDir: broken, now: NOW });
    expect(result.stats.problems.join('\n')).toContain('Shift manifest:');
  });

  it('flags a manifest hash that no longer matches the log', async () => {
    const runsDir = freshRuns();
    writeLog(runsDir, [logLine('00:00:01', 'STATE', '-', 'ok')]);
    writeManifest(runsDir, { end: '2026-12-23T01:00:00+10:00', logSha256: 'a'.repeat(64) });
    const { stats, mdPath } = await generateMorningReport({ runsDir, now: NOW });
    expect(stats.log.status).toBe('final-mismatch');
    expect(read(mdPath)).toContain('WARNING');
    expect(read(mdPath)).toContain('SHA-256 of the log on disk now');
  });

  it('counts duplicate effect keys and prints them', async () => {
    const runsDir = freshRuns();
    writeEffects(runsDir, [{ key: 'a:push:b' }, { key: 'a:push:b' }, { key: 'a:tirion:r1' }]);
    const { stats, htmlPath } = await generateMorningReport({ runsDir, now: NOW });
    expect(stats.resilience.duplicateEffects).toBe(1);
    expect(read(htmlPath)).toContain('Duplicated keys: a:push:b');
  });

  it('caps the timeline and says how many events were left out', async () => {
    const runsDir = freshRuns();
    const lines = Array.from({ length: 45 }, (_, i) => logLine('00:10:00', 'SCOUT', `i${i}`, `selected src/i${i}.ts: score 1, 0 files skipped`));
    writeLog(runsDir, lines);
    const { stats, mdPath } = await generateMorningReport({ runsDir, now: NOW });
    expect(stats.timelineOmitted).toBe(5);
    expect(read(mdPath)).toContain('and 5 more events');
  });
});

describe('hostile input', () => {
  const evil = '<script>alert(1)</script> "quoted" & \'single\'';

  async function hostileRun(): Promise<{ md: string; html: string }> {
    const runsDir = freshRuns();
    const file = `src/<script>alert(1)</script>"x".ts`;
    writeItems(runsDir, [
      item('h1', 'REFUSED', { file, prNumber: 9, prUrl: 'javascript:alert(1)', mutationScore: 50 }),
      item('h2', 'QUARANTINED', { file: 'src/h2.ts' }),
      item('h3', 'MERGED', { prNumber: 10, prUrl: 'https://example.com/pr/10?a=1&b="2"' }),
    ]);
    writeLog(runsDir, [
      logLine('00:10:00', 'REFUSED', 'h1', `not merged: ${evil}`),
      logLine('00:20:00', 'QUARANTINED', 'h2', `src/h2.ts quarantined and will not be retried: ${evil}`),
    ]);
    writeEffects(runsDir, [{ key: 'h1:pr-create:b', meta: { title: evil } }, { key: 'h3:pr-create:b', meta: { title: evil } }]);
    writeManifest(runsDir, { gitSha: evil, nodeVersion: evil });
    const result = await generateMorningReport({ runsDir, now: NOW });
    return { md: read(result.mdPath), html: read(result.htmlPath) };
  }

  it('escapes every dynamic string in the HTML', async () => {
    const { html } = await hostileRun();
    expect(html).not.toContain('<script');
    expect(html).not.toContain('alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&quot;quoted&quot;');
    expect(html).toContain('&#39;single&#39;');
    expect(html).toContain('&amp;');
    expect(html).not.toContain('href="javascript:');
  });

  it('keeps raw HTML and table breakers out of the Markdown', async () => {
    const { md } = await hostileRun();
    expect(md).not.toContain('<script');
    expect(md).toContain('&lt;script&gt;');
    const tableRows = md.split('\n').filter((line) => line.startsWith('| '));
    expect(tableRows.every((line) => !line.includes('\n'))).toBe(true);
  });

  it('loads nothing external: no resource tags and URLs only in data-driven href attributes', async () => {
    const runsDir = freshRuns();
    await buildNormalRun(runsDir);
    const { htmlPath } = await generateMorningReport({ runsDir, now: NOW });
    const html = read(htmlPath);
    for (const banned of ['<link', '<script', '<img', '<iframe', '@import', 'url(', 'src=']) {
      expect(html).not.toContain(banned);
    }
    const withoutHrefs = html.replaceAll(/href="[^"]*"/g, 'href=""');
    expect(withoutHrefs).not.toContain('http://');
    expect(withoutHrefs).not.toContain('https://');
    expect(html.match(/https?:\/\//g)?.length).toBe(2);
    expect(html).toContain('<style>');
  });
});

describe('inputs with unusual shapes', () => {
  it('handles Tirion result files with odd names and a non-object manifest', async () => {
    const runsDir = freshRuns();
    writeTirionResult(runsDir, 'weird id/with slash', 3);
    writeFileSync(join(runsDir, 'tirion', 'no-attempt-suffix.json'), JSON.stringify({ session_id: 's', exit_code: 0, exit_classification: 'success', outcome: { status: 'ok' } }));
    put(join(runsDir, 'shift-manifest.json'), 'null');
    const { stats } = await generateMorningReport({ runsDir, now: NOW });
    expect(stats.tirion.invocations).toBe(2);
    expect(stats.tirion.retries).toBe(1);
    expect(stats.problems.join('\n')).toContain('not a JSON object');
  });
});
