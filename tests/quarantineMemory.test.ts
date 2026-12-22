import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createQuarantineMemory } from '../src/state/quarantineMemory.js';
import type { QuarantineReason } from '../src/state/quarantineMemory.js';

const root = mkdtempSync(join(tmpdir(), 'gulaam-quarantine-'));
let dir = '';
let counter = 0;

const reason = (at: string, attempts = 2): QuarantineReason => ({
  stage: 'TESTS_WRITTEN',
  survivingMutants: [{ line: 14, mutator: 'ConditionalExpression', original: 'a > b', mutated: 'true' }],
  gateStatus: 'NONE',
  attempts,
  at,
});

beforeEach(() => {
  counter += 1;
  dir = join(root, `case-${counter}`, 'quarantine');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('quarantineMemory', () => {
  it('starts empty', async () => {
    const memory = createQuarantineMemory({ dir });
    expect(await memory.list()).toEqual([]);
    expect(await memory.isQuarantined('src/a.ts')).toBe(false);
  });

  it('stores a structured reason and reports it back exactly', async () => {
    const memory = createQuarantineMemory({ dir });
    const r = reason('2026-12-23T03:00:00.000Z');
    expect(await memory.quarantine('src/a.ts', r)).toBe(true);
    expect(await memory.isQuarantined('src/a.ts')).toBe(true);
    expect(await memory.isQuarantined('src/b.ts')).toBe(false);
    expect(await memory.list()).toEqual([{ file: 'src/a.ts', reason: r }]);
  });

  it('survives re-creating the wrapper over the same directory', async () => {
    const r = reason('2026-12-23T03:00:00.000Z');
    await createQuarantineMemory({ dir }).quarantine('src/a.ts', r);

    const reopened = createQuarantineMemory({ dir });
    expect(await reopened.isQuarantined('src/a.ts')).toBe(true);
    expect(await reopened.list()).toEqual([{ file: 'src/a.ts', reason: r }]);
  });

  it('keeps the first record when a file is quarantined twice', async () => {
    const memory = createQuarantineMemory({ dir });
    const first = reason('2026-12-23T03:00:00.000Z', 1);
    expect(await memory.quarantine('src/a.ts', first)).toBe(true);
    expect(await memory.quarantine('src/a.ts', reason('2026-12-23T04:00:00.000Z', 5))).toBe(false);
    expect(await memory.list()).toEqual([{ file: 'src/a.ts', reason: first }]);
  });

  it('lists several files ordered by time then name, with empty mutant lists allowed', async () => {
    const memory = createQuarantineMemory({ dir });
    await memory.quarantine('src/z.ts', reason('2026-12-23T01:00:00.000Z'));
    await memory.quarantine('src/b.ts', { ...reason('2026-12-23T02:00:00.000Z'), survivingMutants: [], gateStatus: 'ERROR' });
    const listed = await createQuarantineMemory({ dir }).list();
    expect(listed.map((e) => e.file)).toEqual(['src/z.ts', 'src/b.ts']);
    expect(listed[1]?.reason).toMatchObject({ survivingMutants: [], gateStatus: 'ERROR', stage: 'TESTS_WRITTEN' });
  });
});
