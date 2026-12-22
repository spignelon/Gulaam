import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { escapeHtml, mdText, safeHttpUrl, truncate } from '../src/report/escape.js';
import {
  classificationsText,
  formatDuration,
  formatPercent,
  killRateLine,
  outcomeLabel,
} from '../src/report/format.js';
import { parseLogLine, splitResultName } from '../src/report/load.js';
import { main } from '../src/report/cli.js';
import { buildOpener, closestCall, stubbornFile } from '../src/report/opener.js';
import type { ItemRow } from '../src/report/model.js';
import { buildNormalRun, makeRoot, put } from './helpers/reportFixture.js';

const root = makeRoot('support');

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function row(partial: Partial<ItemRow>): ItemRow {
  return {
    id: 'x',
    file: 'src/x.ts',
    title: 't',
    outcome: 'MERGED',
    stage: 'MERGED',
    attempts: 1,
    tirionRounds: 1,
    sonar: 's',
    survivors: [],
    ...partial,
  };
}

describe('escape helpers', () => {
  it('escapes all five HTML metacharacters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
    expect(escapeHtml(42)).toBe('42');
  });

  it('accepts only http(s) URLs', () => {
    expect(safeHttpUrl('https://github.com/o/r/pull/1')).toBe('https://github.com/o/r/pull/1');
    expect(safeHttpUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeHttpUrl('data:text/html,hi')).toBeUndefined();
    expect(safeHttpUrl('not a url')).toBeUndefined();
    expect(safeHttpUrl(undefined)).toBeUndefined();
  });

  it('flattens Markdown text to one safe line', () => {
    expect(mdText('a | b\n<i>c</i> `d` [e]')).toBe('a \\| b &lt;i&gt;c&lt;/i&gt; \\`d\\` \\[e\\]');
    expect(truncate('abcdef', 4)).toBe('abc…');
    expect(truncate('abc', 4)).toBe('abc');
  });
});

describe('format helpers', () => {
  it('formats durations, percentages and labels', () => {
    expect(formatDuration(undefined)).toBe('unknown');
    expect(formatDuration(45_000)).toBe('45s');
    expect(formatDuration(125_000)).toBe('2m 5s');
    expect(formatDuration(6 * 3600_000 + 30 * 60_000)).toBe('6h 30m');
    expect(formatPercent(undefined)).toBe('not measured');
    expect(formatPercent(80)).toBe('80%');
    expect(outcomeLabel('REFUSED')).toBe('Refused to merge');
    expect(classificationsText({})).toBe('none');
    expect(classificationsText({ b: 1, a: 2 })).toBe('a 2, b 1');
    expect(killRateLine({ measured: 0 })).toContain('not measured');
    expect(killRateLine({ measured: 1, mean: 90, min: 90, max: 90 })).toBe('90% mean over 1 scored file');
  });
});

describe('log and file name parsing', () => {
  it('parses a well-formed log line and rejects the rest', () => {
    const event = parseLogLine('2026-12-23T02:14:05+05:30 [STAGE] item=abc some message here', 7);
    expect(event).toMatchObject({ index: 7, stage: 'STAGE', itemId: 'abc', message: 'some message here' });
    expect(parseLogLine('2026-12-23T02:14:05+05:30 [STAGE] item=abc', 0)?.message).toBe('');
    for (const bad of ['', 'nospaces', 'yesterday [A] item=x m', '2026-12-23T02:14:05+05:30 STAGE item=x', '2026-12-23T02:14:05+05:30 [A', '2026-12-23T02:14:05+05:30 [A] nothing']) {
      expect(parseLogLine(bad, 0)).toBeUndefined();
    }
  });

  it('splits result file names into item and attempt', () => {
    expect(splitResultName('src-sdk-events-2.json')).toEqual({ itemId: 'src-sdk-events', attempt: 2 });
    expect(splitResultName('a%2Fb-1.json')).toEqual({ itemId: 'a/b', attempt: 1 });
    expect(splitResultName('plain.json')).toEqual({ itemId: 'plain', attempt: 1 });
    expect(splitResultName('x-0.json')).toEqual({ itemId: 'x-0', attempt: 1 });
    expect(splitResultName('%E0%A4%A-3.json')).toEqual({ itemId: '%E0%A4%A', attempt: 3 });
  });
});

describe('template wording', () => {
  const counts = { total: 3, merged: 1, refused: 1, quarantined: 1, keptLocal: 0, deferred: 0, unfinished: 0 };

  it('builds the opener from counts only', () => {
    expect(buildOpener({ ...counts, total: 0, merged: 0, refused: 0, quarantined: 0 }, false)).toContain('nothing to hide');
    expect(buildOpener(counts, false)).toContain('1 merged, 1 refused, 1 quarantined');
    expect(buildOpener(counts, false)).toContain('Not every file behaved');
    expect(buildOpener({ ...counts, merged: 3, refused: 0, quarantined: 0 }, false)).toContain('quiet night');
    expect(buildOpener({ ...counts, unfinished: 2 }, true)).toContain('2 unfinished');
    expect(buildOpener({ ...counts, unfinished: 2 }, true)).toContain('snapshot');
    expect(buildOpener({ ...counts, total: 1, merged: 0, refused: 1, quarantined: 0 }, false)).toContain('1 file:');
  });

  it('describes a local-mode night as finished work kept local, not as unfinished', () => {
    const local = { total: 5, merged: 0, refused: 0, quarantined: 0, keptLocal: 5, deferred: 0, unfinished: 0 };
    const opener = buildOpener(local, false);

    expect(opener).toContain('5 files got mutation-verified tests, kept local (RUN_MODE=local: no push, PR, Sonar gate or merge)');
    expect(opener).toContain('by design, not a failure');
    expect(opener).not.toContain('unfinished');
    expect(opener).not.toContain('safe outcome');
    expect(buildOpener({ ...local, total: 1, keptLocal: 1 }, false)).toContain('1 file got mutation-verified tests');
  });

  it('keeps kept-local, deferred and unfinished apart in a mixed night', () => {
    const mixed = { total: 5, merged: 1, refused: 0, quarantined: 0, keptLocal: 2, deferred: 1, unfinished: 1 };
    const opener = buildOpener(mixed, false);

    expect(opener).toContain('1 merged, 0 refused, 0 quarantined, 2 kept local (RUN_MODE=local');
    expect(opener).toContain('1 deferred, 1 unfinished');
    expect(opener).toContain('Not every file behaved');
  });

  it('words kept-local and deferred files honestly in the closest call', () => {
    expect(closestCall([row({ mutationScore: 91, outcome: 'LOCAL_ONLY' })])).toContain('and was kept local');
    expect(closestCall([row({ mutationScore: 91, outcome: 'DEFERRED' })])).toContain('and was deferred');
    expect(outcomeLabel('LOCAL_ONLY')).toBe('Kept local');
    expect(outcomeLabel('DEFERRED')).toBe('Deferred');
  });

  it('picks the closest call and the most stubborn file', () => {
    expect(closestCall([])).toContain('No file got far enough');
    expect(closestCall([row({ mutationScore: 71 })])).toContain('the only scored file');
    expect(closestCall([row({ id: 'a', mutationScore: 90 }), row({ id: 'b', file: 'src/b.ts', mutationScore: 71, outcome: 'UNFINISHED' })])).toContain(
      'src/b.ts scraped by with a 71% mutation kill-rate (the lowest of the night) and is unfinished',
    );
    expect(stubbornFile([])).toContain('nobody put up a fight');
    expect(stubbornFile([row({})])).toContain('first Tirion round');
    expect(stubbornFile([row({ tirionRounds: 3 })])).toContain('3 Tirion rounds and ended merged');
    expect(stubbornFile([row({ id: 'a' }), row({ id: 'b', file: 'src/b.ts', outcome: 'REFUSED', tirionRounds: 1 })])).toContain(
      'src/b.ts needed 1 Tirion round and ended refused',
    );
  });
});

describe('report CLI', () => {
  it('writes both report files for the given runs directory and exits 0', async () => {
    const runsDir = join(root, 'runs');
    await buildNormalRun(runsDir);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    expect(await main([runsDir])).toBe(0);
    expect(existsSync(join(runsDir, 'morning-report.md'))).toBe(true);
    expect(readFileSync(join(runsDir, 'morning-report.html'), 'utf8')).toContain('Gulaam morning report');
    expect(String(write.mock.calls.at(-1)?.[0])).toContain('morning-report.html');
  });

  it('exits 1 with a message when the report cannot be written', async () => {
    const blocker = join(root, 'blocker');
    put(blocker, 'a file where a directory should be');
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(await main([join(blocker, 'runs')])).toBe(1);
    expect(String(err.mock.calls.at(-1)?.[0])).toContain('morning report failed');
  });
});
