import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { computeCoverageDelta } from '../src/report/coverage.js';
import { loadCoverage } from '../src/report/load.js';
import { generateMorningReport } from '../src/report/morningReport.js';
import type { CoverageReading } from '../src/state/coverageJournal.js';
import { buildLocalRun, buildNormalRun, makeRoot, put } from './helpers/reportFixture.js';

const root = makeRoot('coverage');
let counter = 0;
const NOW = new Date('2026-12-23T08:00:00.000Z');

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function freshRuns(): string {
  counter += 1;
  const dir = join(root, `case-${counter}`, 'runs');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function reading(ts: string, phase: CoverageReading['phase'], metrics: CoverageReading['metrics'], extra: Partial<CoverageReading> = {}): CoverageReading {
  return { ts, source: 'sonar', phase, metrics, ...extra };
}

function writeReadings(runsDir: string, readings: unknown[], tail = ''): void {
  put(join(runsDir, 'coverage.jsonl'), `${readings.map((r) => JSON.stringify(r)).join('\n')}\n${tail}`);
}

const FIRST = reading('2026-12-23T00:00:05+10:00', 'start', { coverage: 41.2, line_coverage: 44, branch_coverage: 30 });
const LAST = reading('2026-12-23T05:00:00+10:00', 'after-merge', { coverage: 55, line_coverage: 40 }, { itemId: 'alpha' });

describe('computeCoverageDelta', () => {
  it.each([
    [0, []],
    [1, [FIRST]],
  ])('says exactly that there are too few readings when it has %i', (count, readings) => {
    const delta = computeCoverageDelta(readings);

    expect(delta.computed).toBe(false);
    expect(delta.readings).toBe(count);
    expect(delta.metrics).toEqual([]);
    expect(delta.headline).toBe(
      `Not enough coverage readings to show a delta: ${count} recorded, at least 2 are needed (a shift start and a later reading). Nothing is estimated.`,
    );
  });

  it('compares the first reading with the last, per metric, in points', () => {
    const delta = computeCoverageDelta([LAST, FIRST]);

    expect(delta).toMatchObject({
      computed: true,
      readings: 2,
      source: 'sonar',
      sourceLabel: 'SonarQube Cloud',
      first: { at: FIRST.ts, phase: 'start' },
      last: { at: LAST.ts, phase: 'after-merge', itemId: 'alpha' },
    });
    expect(delta.metrics).toEqual([
      { label: 'Overall coverage', first: 41.2, last: 55, change: 13.8 },
      { label: 'Line coverage', first: 44, last: 40, change: -4 },
      { label: 'Branch coverage', first: 30 },
    ]);
  });

  it('uses the first and last of several readings, not the neighbours', () => {
    const middle = reading('2026-12-23T02:00:00+10:00', 'after-merge', { coverage: 99 }, { itemId: 'x' });

    expect(computeCoverageDelta([FIRST, middle, LAST]).metrics[0]).toMatchObject({ first: 41.2, last: 55 });
  });

  it('labels a local reading and keeps the branch it was measured on', () => {
    const local = [
      reading('2026-12-23T00:00:00+10:00', 'start', { coverage: 10 }, { source: 'local', ref: 'main' }),
      reading('2026-12-23T01:00:00+10:00', 'end', { coverage: 12.5 }, { source: 'local', ref: 'gulaam/harden-a' }),
    ];
    const delta = computeCoverageDelta(local);

    expect(delta.sourceLabel).toBe('local Vitest');
    expect(delta.first?.ref).toBe('main');
    expect(delta.last?.ref).toBe('gulaam/harden-a');
    expect(delta.metrics[0]?.change).toBe(2.5);
  });

  it('compares only readings of the newest reading\'s source, and says how many it left out', () => {
    const stale = reading('2026-12-22T00:00:00+10:00', 'start', { coverage: 1 }, { source: 'local' });
    const delta = computeCoverageDelta([stale, FIRST, LAST]);

    expect(delta.readings).toBe(2);
    expect(delta.metrics[0]).toMatchObject({ first: 41.2, last: 55 });
    expect(delta.headline).toContain('1 earlier reading from another source left out');
    expect(computeCoverageDelta([stale, stale, FIRST, LAST]).headline).toContain('2 earlier readings from another source left out');
  });

  it('does not compute a delta when only one reading is of the newest source', () => {
    const stale = reading('2026-12-22T00:00:00+10:00', 'start', { coverage: 1 }, { source: 'local' });
    const delta = computeCoverageDelta([stale, LAST]);

    expect(delta.computed).toBe(false);
    expect(delta.readings).toBe(1);
    expect(delta.source).toBe('sonar');
  });
});

describe('loadCoverage', () => {
  it('treats a missing file as no readings', () => {
    expect(loadCoverage(freshRuns())).toEqual({ present: false, readings: [], unreadable: { count: 0, samples: [] } });
  });

  it('counts a truncated last line and damaged lines as unreadable and keeps the rest', () => {
    const runsDir = freshRuns();
    writeReadings(runsDir, [FIRST, { nonsense: true }, LAST], '{"ts":"2026-12');
    const data = loadCoverage(runsDir);

    expect(data.readings).toEqual([FIRST, LAST]);
    expect(data.unreadable.count).toBe(2);
    expect(data.unreadable.samples).toContain('{"ts":"2026-12');
  });

  it('reports a coverage.jsonl that cannot be read as a file, without throwing', () => {
    const runsDir = freshRuns();
    mkdirSync(join(runsDir, 'coverage.jsonl'));
    const data = loadCoverage(runsDir);

    expect(data.readings).toEqual([]);
    expect(data.unreadable.count).toBe(1);
    expect(data.unreadable.samples[0]).toContain('coverage.jsonl:');
  });
});

describe('the Morning Report coverage delta', () => {
  it('shows the delta in the Markdown and the HTML report, with its source', async () => {
    const runsDir = freshRuns();
    await buildNormalRun(runsDir);
    writeReadings(runsDir, [FIRST, LAST]);
    const { mdPath, htmlPath, stats } = await generateMorningReport({ runsDir, now: NOW });
    const md = readFileSync(mdPath, 'utf8');
    const html = readFileSync(htmlPath, 'utf8');

    expect(stats.coverage.computed).toBe(true);
    expect(md).toContain('- Coverage delta: SonarQube Cloud: first reading against last reading, 2 readings in all.');
    expect(md).toContain('  - First reading: 2026-12-23 00:00:05+10:00 (start)');
    expect(md).toContain('  - Last reading: 2026-12-23 05:00:00+10:00 (after merge, item alpha)');
    expect(md).toContain('  - Overall coverage: 41.2% to 55% (+13.8 points)');
    expect(md).toContain('  - Line coverage: 44% to 40% (-4 points)');
    expect(md).toContain('Branch coverage: 30% to n/a (no change computed: not reported in both readings)');
    expect(md).not.toContain('Not recorded');
    expect(html).toContain('<dt>Coverage delta</dt><dd>SonarQube Cloud: first reading against last reading');
    expect(html).toContain('<li>Overall coverage: 41.2% to 55% (+13.8 points)</li>');
    expect(html).toContain('<li>Last reading: 2026-12-23 05:00:00+10:00 (after merge, item alpha)</li>');
  });

  it('labels local readings and shows the branch they were measured on', async () => {
    const runsDir = freshRuns();
    buildLocalRun(runsDir);
    writeReadings(runsDir, [
      reading('2026-12-23T00:00:00+10:00', 'start', { coverage: 10 }, { source: 'local', ref: 'main' }),
      reading('2026-12-23T00:55:00+10:00', 'end', { coverage: 10 }, { source: 'local', ref: 'gulaam/harden-mike' }),
    ]);
    const md = readFileSync((await generateMorningReport({ runsDir, now: NOW })).mdPath, 'utf8');

    expect(md).toContain('- Coverage delta: local Vitest: first reading against last reading');
    expect(md).toContain('  - Last reading: 2026-12-23 00:55:00+10:00 (end, on gulaam/harden-mike)');
    expect(md).toContain('  - Overall coverage: 10% to 10% (0 points)');
  });

  it('says exactly that there are fewer than two readings, in both reports, when there is no file or one reading', async () => {
    const none = freshRuns();
    await buildNormalRun(none);
    const noneReport = await generateMorningReport({ runsDir: none, now: NOW });

    const one = freshRuns();
    await buildNormalRun(one);
    writeReadings(one, [FIRST]);
    const oneReport = await generateMorningReport({ runsDir: one, now: NOW });

    for (const [report, count] of [[noneReport, 0], [oneReport, 1]] as const) {
      const line = `Not enough coverage readings to show a delta: ${count} recorded, at least 2 are needed`;
      expect(readFileSync(report.mdPath, 'utf8')).toContain(`- Coverage delta: ${line}`);
      expect(readFileSync(report.htmlPath, 'utf8')).toContain(line);
      expect(report.stats.problems.join('\n')).not.toContain('coverage.jsonl');
    }
  });

  it('lists unreadable coverage lines under data problems, and still reports the readings it could use', async () => {
    const runsDir = freshRuns();
    await buildNormalRun(runsDir);
    writeReadings(runsDir, [FIRST, LAST], '{"ts":"2026-12');
    const { mdPath, stats } = await generateMorningReport({ runsDir, now: NOW });

    expect(stats.coverage.computed).toBe(true);
    expect(stats.problems.join('\n')).toContain('coverage.jsonl: 1 unreadable entry');
    expect(readFileSync(mdPath, 'utf8')).toContain('coverage.jsonl: 1 unreadable entry');
  });

  it('escapes what it prints in the HTML report', async () => {
    const runsDir = freshRuns();
    await buildNormalRun(runsDir);
    writeReadings(runsDir, [FIRST, reading(LAST.ts, 'after-merge', LAST.metrics, { itemId: '<script>alert(1)</script>' })]);
    const html = readFileSync((await generateMorningReport({ runsDir, now: NOW })).htmlPath, 'utf8');

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});
