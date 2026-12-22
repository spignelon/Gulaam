import { afterAll, describe, expect, it } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { createCoverageJournal, readCoverageFile, toCoverageReading, type CoverageReading } from '../src/state/coverageJournal.js';

const root = mkdtempSync(join(tmpdir(), 'gulaam-covjournal-'));
let counter = 0;

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function path(): string {
  counter += 1;
  return join(root, `case-${counter}`, 'coverage.jsonl');
}

const START: CoverageReading = {
  ts: '2026-12-23T00:00:05+10:00',
  source: 'sonar',
  phase: 'start',
  metrics: { coverage: 41.2, line_coverage: 44, branch_coverage: 30.5 },
};
const MERGED: CoverageReading = {
  ts: '2026-12-23T03:00:00+10:00',
  source: 'sonar',
  phase: 'after-merge',
  metrics: { coverage: 55 },
  itemId: 'src-a',
};

describe('toCoverageReading', () => {
  it('accepts a complete reading, with the optional fields', () => {
    expect(toCoverageReading({ ...MERGED, ref: 'gulaam/harden-a' })).toEqual({ ...MERGED, ref: 'gulaam/harden-a' });
  });

  it('keeps only the known metrics and drops an empty itemId', () => {
    expect(toCoverageReading({ ...START, itemId: '', metrics: { coverage: 1, mystery: 99 } })).toEqual({
      ...START,
      metrics: { coverage: 1 },
    });
  });

  it.each([
    ['not an object', 'x'],
    ['an array', []],
    ['no timestamp', { ...START, ts: undefined }],
    ['an empty timestamp', { ...START, ts: '' }],
    ['a timestamp that is not a date', { ...START, ts: 'yesterday' }],
    ['an unknown source', { ...START, source: 'jenkins' }],
    ['a non-string source', { ...START, source: 3 }],
    ['an unknown phase', { ...START, phase: 'middle' }],
    ['a non-string phase', { ...START, phase: null }],
    ['no metrics', { ...START, metrics: undefined }],
    ['metrics that are not an object', { ...START, metrics: [1] }],
    ['an empty metrics object', { ...START, metrics: {} }],
    ['only unknown metrics', { ...START, metrics: { mystery: 5 } }],
    ['a metric above 100', { ...START, metrics: { coverage: 101 } }],
    ['a negative metric', { ...START, metrics: { coverage: -1 } }],
    ['a string metric', { ...START, metrics: { coverage: '50' } }],
    ['a NaN metric', { ...START, metrics: { coverage: Number.NaN } }],
  ])('rejects %s', (_name, raw) => {
    expect(toCoverageReading(raw)).toBeUndefined();
  });
});

describe('createCoverageJournal', () => {
  it('appends one JSON line per reading, creating the directory, and reads them back', () => {
    const file = path();
    const journal = createCoverageJournal({ path: file });
    expect(journal.readings()).toEqual([]);

    journal.append(START);
    journal.append(MERGED);

    expect(readFileSync(file, 'utf8').split('\n')).toEqual([JSON.stringify(START), JSON.stringify(MERGED), '']);
    expect(journal.readings()).toEqual([START, MERGED]);
  });

  it('never rewrites an earlier line', () => {
    const file = path();
    const journal = createCoverageJournal({ path: file });
    journal.append(START);
    const before = readFileSync(file, 'utf8');
    journal.append(MERGED);

    expect(readFileSync(file, 'utf8').startsWith(before)).toBe(true);
  });

  it('tolerates a truncated last line: it is skipped, kept as it is, and the next reading starts a fresh line', () => {
    const file = path();
    const journal = createCoverageJournal({ path: file });
    journal.append(START);
    const cut = JSON.stringify(MERGED).slice(0, 30);
    appendFileSync(file, cut);

    expect(journal.readings()).toEqual([START]);

    journal.append(MERGED);

    expect(readFileSync(file, 'utf8')).toBe(`${JSON.stringify(START)}\n${cut}\n${JSON.stringify(MERGED)}\n`);
    expect(journal.readings()).toEqual([START, MERGED]);
  });

  it('starts a fresh line after a file that is empty', () => {
    const file = path();
    const journal = createCoverageJournal({ path: file });
    journal.append(START);
    writeFileSync(file, '');
    journal.append(MERGED);

    expect(readFileSync(file, 'utf8')).toBe(`${JSON.stringify(MERGED)}\n`);
  });
});

describe('readCoverageFile', () => {
  it('reports a missing file as not present', () => {
    expect(readCoverageFile(path())).toEqual({ present: false, readings: [], unreadable: [] });
  });

  it('separates valid readings from damaged lines and ignores blank lines', () => {
    const file = path();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(START)}\n\nnot json\n{"ts":"2026-12-23T01:00:00+10:00"}\n${JSON.stringify(MERGED)}\n{"ts":"2026`);
    const read = readCoverageFile(file);

    expect(read.present).toBe(true);
    expect(read.readings).toEqual([START, MERGED]);
    expect(read.unreadable).toEqual(['not json', '{"ts":"2026-12-23T01:00:00+10:00"}', '{"ts":"2026']);
  });
});
