import { mkdirSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import { generateMorningReport } from '../src/report/morningReport.js';
import { medianOf } from '../src/report/traceStats.js';
import { buildLocalRun, makeRoot, put } from './helpers/reportFixture.js';

const root = makeRoot('traces');
let counter = 0;

function freshRuns(): string {
  counter += 1;
  const dir = join(root, `case-${counter}`, 'runs');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function spanLine(name: string, kind: string, durationMs: number): string {
  return JSON.stringify({
    id: `evt-${name}-${durationMs}`,
    kind: 'span.custom',
    data: { name, durationMs, status: 'OK', attributes: { 'omega.span.kind': kind } },
  });
}

const NOW = new Date('2026-12-23T08:00:00.000Z');

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('the Omega traces section of the Morning Report', () => {
  it('says "none recorded" when there is no traces file', async () => {
    const runsDir = freshRuns();
    buildLocalRun(runsDir);
    const { mdPath, htmlPath, stats } = await generateMorningReport({ runsDir, now: NOW });
    expect(stats.omegaTraces).toEqual({ total: 0, totalMs: 0, groups: [] });
    expect(readFileSync(mdPath, 'utf8')).toContain('## Omega traces\n\nnone recorded');
    expect(readFileSync(htmlPath, 'utf8')).toContain('<h2>Omega traces</h2><p>none recorded</p>');
    expect(stats.problems).toEqual([]);
  });

  it('says "none recorded" for an empty traces file', async () => {
    const runsDir = freshRuns();
    put(join(runsDir, 'omega', 'traces.jsonl'), '');
    const { stats, mdPath } = await generateMorningReport({ runsDir, now: NOW });
    expect(stats.omegaTraces.total).toBe(0);
    expect(readFileSync(mdPath, 'utf8')).toContain('none recorded');
  });

  it('counts spans per kind and name with total and median durations', async () => {
    const runsDir = freshRuns();
    const lines = [
      spanLine('stryker.run', 'tool', 2000),
      spanLine('stryker.run', 'tool', 4000),
      spanLine('stryker.run', 'tool', 90_000),
      spanLine('tirion.invoke', 'chain', 120_000),
      spanLine('sonar.gate', 'tool', 500),
    ];
    put(join(runsDir, 'omega', 'traces.jsonl'), `${lines.join('\n')}\n`);
    const { stats, mdPath, htmlPath } = await generateMorningReport({ runsDir, now: NOW });

    expect(stats.omegaTraces).toMatchObject({ total: 5, totalMs: 216_500, medianMs: 4000 });
    expect(stats.omegaTraces.groups).toEqual([
      { kind: 'chain', name: 'tirion.invoke', count: 1, totalMs: 120_000, medianMs: 120_000 },
      { kind: 'tool', name: 'sonar.gate', count: 1, totalMs: 500, medianMs: 500 },
      { kind: 'tool', name: 'stryker.run', count: 3, totalMs: 96_000, medianMs: 4000 },
    ]);
    const md = readFileSync(mdPath, 'utf8');
    expect(md).toContain('- Spans: 5');
    expect(md).toContain('tool stryker.run: 3 spans, total 1m 36s, median 4.0 s');
    expect(md).toContain('tool sonar.gate: 1 span, total 500 ms, median 500 ms');
    expect(readFileSync(htmlPath, 'utf8')).toContain('<li>chain tirion.invoke: 1 span, total 2m 0s, median 2m 0s</li>');
  });

  it('escapes span names in both formats and reports an unreadable (truncated) last line as a data problem', async () => {
    const runsDir = freshRuns();
    put(join(runsDir, 'omega', 'traces.jsonl'), `${spanLine('<script>alert(1)</script>', 'tool', 10)}\n{"kind":"span.cus`);
    const { stats, htmlPath, mdPath } = await generateMorningReport({ runsDir, now: NOW });
    const html = readFileSync(htmlPath, 'utf8');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(readFileSync(mdPath, 'utf8')).not.toContain('<script>');
    expect(stats.omegaTraces.total).toBe(1);
    expect(stats.problems.join('\n')).toContain('runs/omega/traces.jsonl: 1 unreadable entry');
  });
});

describe('medianOf', () => {
  it('takes the middle value, or the mean of the two middle values', () => {
    expect(medianOf([5])).toBe(5);
    expect(medianOf([9, 1, 5])).toBe(5);
    expect(medianOf([4, 1, 2, 3])).toBe(2.5);
  });
});
