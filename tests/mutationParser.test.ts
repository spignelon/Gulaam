import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import {
  computeKillRate,
  formatSurvivorsForPrompt,
  parseStrykerReport,
  sliceSource,
  truncateSnippet,
  type MutationSummary,
} from '../src/integrations/mutationParser.js';

const FILE = 'src/sdk/events.ts';

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/stryker/${name}`, import.meta.url), 'utf8');
}

function parseOk(text: string, file = FILE, maxSurvivors?: number): MutationSummary {
  const result = parseStrykerReport(text, file, maxSurvivors === undefined ? {} : { maxSurvivors });
  if (!result.ok) {
    throw new Error(`expected ok, got ${result.reason}`);
  }
  return result.summary;
}

function reportWith(mutants: unknown, source = 'const x = a + b;\nline two\nline three\n', file = FILE): string {
  return JSON.stringify({ schemaVersion: '1.0', files: { [file]: { language: 'typescript', source, mutants } } });
}

function mutant(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '1',
    mutatorName: 'ArithmeticOperator',
    replacement: '-',
    status: 'Survived',
    location: { start: { line: 1, column: 15 }, end: { line: 1, column: 16 } },
    ...overrides,
  };
}

describe('computeKillRate', () => {
  it.each([
    [57, 7, 0, 89.06],
    [3, 1, 0, 75],
    [1, 1, 1, 33.33],
    [2, 0, 1, 66.67],
    [0, 5, 0, 0],
    [4, 0, 0, 100],
  ])('killed=%i survived=%i timeout=%i -> %f', (killed, survived, timeouts, expected) => {
    expect(computeKillRate(killed, survived, timeouts)).toBe(expected);
  });

  it('is null when the denominator is zero', () => {
    expect(computeKillRate(0, 0, 0)).toBeNull();
  });
});

describe('parseStrykerReport fixtures', () => {
  it('matches the real events.ts counts: 57 killed, 7 survived, 7 no coverage = 57/64 = 89.06%', () => {
    const summary = parseOk(fixture('mixed.json'));
    expect(summary).toMatchObject({
      file: FILE,
      total: 71,
      killed: 57,
      survived: 7,
      timeouts: 0,
      noCoverage: 7,
      killRate: 89.06,
    });
  });

  it('keeps the top 10 survivors and no-coverage mutants ordered by line', () => {
    const summary = parseOk(fixture('mixed.json'));
    expect(summary.survivingMutants.map((m) => [m.line, m.noCoverage])).toEqual([
      [1, true],
      [3, false],
      [7, false],
      [9, true],
      [12, false],
      [16, false],
      [17, true],
      [21, false],
      [23, true],
      [26, true],
    ]);
    expect(summary.survivingMutants[1]).toEqual({
      file: FILE,
      line: 3,
      mutator: 'ConditionalExpression',
      original: 'a > b',
      mutated: 'false',
      noCoverage: false,
    });
  });

  it('honours a custom survivor limit, including zero', () => {
    expect(parseOk(fixture('mixed.json'), FILE, 3).survivingMutants.map((m) => m.line)).toEqual([1, 3, 7]);
    expect(parseOk(fixture('mixed.json'), FILE, 0).survivingMutants).toEqual([]);
  });

  it('reports a null kill-rate for zero mutants', () => {
    expect(parseOk(fixture('zero-mutants.json'))).toMatchObject({ total: 0, killRate: null, survivingMutants: [] });
  });

  it('reports 100% when every mutant is killed', () => {
    const summary = parseOk(fixture('all-killed.json'));
    expect(summary).toMatchObject({ total: 6, killed: 6, killRate: 100, survivingMutants: [] });
  });

  it('reports 0% when every mutant survives', () => {
    const summary = parseOk(fixture('all-survived.json'));
    expect(summary).toMatchObject({ total: 5, killed: 0, survived: 5, killRate: 0 });
    expect(summary.survivingMutants).toHaveLength(5);
  });

  it('returns a typed failure for malformed JSON', () => {
    const result = parseStrykerReport(fixture('malformed.json'), FILE);
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? '' : result.reason).toContain('malformed JSON');
  });
});

describe('parseStrykerReport edge cases', () => {
  it('counts timeouts in the denominator and ignores other statuses', () => {
    const statuses = ['Killed', 'Timeout', 'Survived', 'CompileError', 'RuntimeError', 'Ignored', 'Pending'];
    const summary = parseOk(reportWith(statuses.map((status) => mutant({ status }))));
    expect(summary).toMatchObject({ total: 7, killed: 1, timeouts: 1, survived: 1, noCoverage: 0, killRate: 33.33 });
    expect(summary.survivingMutants).toHaveLength(1);
  });

  it.each([
    ['not an object', '[]'],
    ['null', 'null'],
    ['no files', '{"schemaVersion":"1.0"}'],
    ['files not an object', '{"files":[]}'],
    ['empty text', ''],
  ])('fails typed for %s', (_name, text) => {
    expect(parseStrykerReport(text, FILE).ok).toBe(false);
  });

  it('fails when the file is not in the report', () => {
    const result = parseStrykerReport(fixture('mixed.json'), 'src/other.ts');
    expect(result).toEqual({ ok: false, reason: 'file src/other.ts is not in the report' });
  });

  it('matches the file ignoring ./ and backslashes', () => {
    expect(parseStrykerReport(fixture('mixed.json'), './src\\sdk\\events.ts').ok).toBe(true);
  });

  it.each([
    ['entry is not an object', '{"files":{"src/sdk/events.ts":5}}'],
    ['no source', JSON.stringify({ files: { [FILE]: { mutants: [] } } })],
    ['mutants not an array', JSON.stringify({ files: { [FILE]: { source: 'x', mutants: {} } } })],
  ])('fails when the entry is invalid: %s', (_name, text) => {
    expect(parseStrykerReport(text, FILE).ok).toBe(false);
  });

  it.each([
    ['mutant not an object', 5],
    ['no status', mutant({ status: undefined })],
    ['no mutator', mutant({ mutatorName: 7 })],
    ['replacement not a string', mutant({ replacement: 3 })],
    ['no location', mutant({ location: undefined })],
    ['location not an object', mutant({ location: 'x' })],
    ['bad start', mutant({ location: { start: { line: 'a', column: 1 }, end: { line: 1, column: 2 } } })],
    ['no end', mutant({ location: { start: { line: 1, column: 1 } } })],
  ])('fails when a mutant is invalid: %s', (_name, bad) => {
    const result = parseStrykerReport(reportWith([mutant(), bad]), FILE);
    expect(result.ok ? '' : result.reason).toContain('does not match the schema');
  });

  it('treats a missing replacement as an empty string', () => {
    const summary = parseOk(reportWith([mutant({ replacement: undefined, mutatorName: 'BlockStatement' })]));
    expect(summary.survivingMutants[0]?.mutated).toBe('');
  });

  it('slices a multi-line original and trims and truncates long snippets', () => {
    const location = { start: { line: 1, column: 7 }, end: { line: 3, column: 5 } };
    const summary = parseOk(reportWith([mutant({ location })]));
    expect(summary.survivingMutants[0]?.original).toBe('x = a + b;\nline two\nline');

    const long = `${'x'.repeat(200)}\n`;
    const wide = { start: { line: 1, column: 1 }, end: { line: 1, column: 201 } };
    const truncated = parseOk(reportWith([mutant({ location: wide })], long)).survivingMutants[0]?.original ?? '';
    expect(truncated).toHaveLength(120);
    expect(truncated.endsWith('…')).toBe(true);
  });

  it('flags a location outside the source instead of failing', () => {
    const location = { start: { line: 99, column: 1 }, end: { line: 99, column: 2 } };
    const summary = parseOk(reportWith([mutant({ location })]));
    expect(summary.survivingMutants[0]?.original).toBe('<source unavailable>');
  });

  it('orders survivors on the same line by column', () => {
    const at = (column: number) => ({ start: { line: 1, column }, end: { line: 1, column: column + 1 } });
    const summary = parseOk(reportWith([mutant({ location: at(9), replacement: 'b' }), mutant({ location: at(5), replacement: 'a' })]));
    expect(summary.survivingMutants.map((m) => m.mutated)).toEqual(['a', 'b']);
  });
});

describe('sliceSource and truncateSnippet', () => {
  const source = 'abc\r\ndef\r\nghi';

  it('handles CRLF sources', () => {
    expect(sliceSource(source, { line: 2, column: 2 }, { line: 2, column: 4 })).toBe('ef');
    expect(sliceSource(source, { line: 1, column: 2 }, { line: 3, column: 3 })).toBe('bc\ndef\ngh');
  });

  it.each([
    [{ line: 0, column: 1 }, { line: 1, column: 2 }],
    [{ line: 2, column: 1 }, { line: 1, column: 2 }],
    [{ line: 1, column: 1 }, { line: 9, column: 2 }],
    [{ line: 1, column: 0 }, { line: 1, column: 2 }],
    [{ line: 1, column: 1 }, { line: 1, column: 0 }],
  ])('rejects an invalid location %j -> %j', (start, end) => {
    expect(sliceSource(source, start, end)).toBeUndefined();
  });

  it('leaves a snippet of exactly the limit untouched', () => {
    expect(truncateSnippet(`  ${'y'.repeat(120)}  `)).toBe('y'.repeat(120));
    expect(truncateSnippet('y'.repeat(121))).toHaveLength(120);
  });
});

describe('formatSurvivorsForPrompt', () => {
  it('lists each survivor and flags uncovered code', () => {
    const text = formatSurvivorsForPrompt(parseOk(fixture('mixed.json'), FILE, 2));
    expect(text.split('\n')).toEqual([
      'Mutation testing of src/sdk/events.ts: 7 mutants survived and 7 were not covered by any test (showing 2, ordered by line). ' +
        'Add or strengthen tests so each of these changes would make a test fail:',
      '1. line 1 [ConditionalExpression] NOT COVERED by any test: `a > b` became `true`',
      '2. line 3 [ConditionalExpression] SURVIVED: `a > b` became `false`',
    ]);
  });

  it('numbers survivors 1..N in order, one line each, in a pinned format', () => {
    const summary = parseOk(fixture('mixed.json'), FILE, 4);
    const lines = formatSurvivorsForPrompt(summary).split('\n').slice(1);
    expect(lines).toEqual([
      '1. line 1 [ConditionalExpression] NOT COVERED by any test: `a > b` became `true`',
      '2. line 3 [ConditionalExpression] SURVIVED: `a > b` became `false`',
      '3. line 7 [ConditionalExpression] SURVIVED: `a > b` became `true`',
      '4. line 9 [ConditionalExpression] NOT COVERED by any test: `a > b` became `false`',
    ]);
  });

  it('is empty when nothing survived', () => {
    expect(formatSurvivorsForPrompt(parseOk(fixture('all-killed.json')))).toBe('');
  });
});
