import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import type { ShiftLogger } from '../src/logging/shiftLogger.js';
import { createEffectsJournal, effectKeys } from '../src/state/effectsJournal.js';

const root = mkdtempSync(join(tmpdir(), 'gulaam-effects-'));
let path = '';
let counter = 0;

function fakeLogger(): ShiftLogger & { log: ReturnType<typeof vi.fn> } {
  return { log: vi.fn(), heartbeat: vi.fn() };
}

function logMessages(logger: { log: ReturnType<typeof vi.fn> }): string[] {
  return logger.log.mock.calls.map((call) => String(call[2]));
}

beforeEach(() => {
  counter += 1;
  const dir = join(root, `case-${counter}`);
  path = join(dir, 'runs', 'effects.jsonl');
  mkdirSync(dirname(path), { recursive: true });
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('effectKeys', () => {
  it('builds the documented key formats', () => {
    expect(effectKeys.push('i1', 'task/x')).toBe('i1:push:task/x');
    expect(effectKeys.prCreate('i1', 'task/x')).toBe('i1:pr-create:task/x');
    expect(effectKeys.prComment('i1', 7)).toBe('i1:pr-comment:7');
    expect(effectKeys.commit('i1', 'abc123')).toBe('i1:commit:abc123');
    expect(effectKeys.merge('i1', 7)).toBe('i1:merge:7');
  });
});

describe('record / has', () => {
  it('appends one JSON object per line with key, meta and at, and ignores duplicates', () => {
    const journal = createEffectsJournal({ path, logger: fakeLogger(), now: () => new Date('2026-12-23T00:00:00Z') });
    expect(journal.has('a:push:b')).toBe(false);
    expect(journal.record('a:push:b', { sha: 'abc' })).toBe(true);
    expect(journal.record('a:push:b', { sha: 'other' })).toBe(false);
    expect(journal.has('a:push:b')).toBe(true);

    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual({ key: 'a:push:b', meta: { sha: 'abc' }, at: '2026-12-23T00:00:00.000Z' });
    expect(journal.entries()).toHaveLength(1);
  });

  it('defaults meta to an empty object', () => {
    const journal = createEffectsJournal({ path, logger: fakeLogger() });
    journal.record('a:commit:s');
    expect(journal.entries()[0]?.meta).toEqual({});
  });
});

describe('runOnce', () => {
  it('runs the effect exactly once across two calls and logs effect_already_applied', async () => {
    const logger = fakeLogger();
    const journal = createEffectsJournal({ path, logger });
    const fn = vi.fn(async () => 'pushed');

    const first = await journal.runOnce(effectKeys.push('item-1', 'task/a'), fn);
    const second = await journal.runOnce(effectKeys.push('item-1', 'task/a'), fn);

    expect(first).toEqual({ applied: true, value: 'pushed' });
    expect(second).toEqual({ applied: false });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(logger.log).toHaveBeenCalledTimes(1);
    expect(logger.log).toHaveBeenCalledWith('PR_SYNCED', 'item-1', 'effect_already_applied key=item-1:push:task/a');
  });

  it('runs the effect exactly once across a reload from disk', async () => {
    const key = effectKeys.merge('item-2', 9);
    const fn = vi.fn(() => 42);
    await createEffectsJournal({ path, logger: fakeLogger() }).runOnce(key, fn, { pr: 9 });

    const logger = fakeLogger();
    const reloaded = createEffectsJournal({ path, logger });
    expect(reloaded.has(key)).toBe(true);
    expect(await reloaded.runOnce(key, fn)).toEqual({ applied: false });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(logger.log).toHaveBeenCalledWith('MERGED', 'item-2', expect.stringContaining('effect_already_applied'));
  });

  it('does not record the key when the effect throws, so a retry runs it again', async () => {
    const journal = createEffectsJournal({ path, logger: fakeLogger() });
    const key = effectKeys.prCreate('item-3', 'b');
    await expect(
      journal.runOnce(key, () => {
        throw new Error('gh failed');
      }),
    ).rejects.toThrow('gh failed');
    expect(journal.has(key)).toBe(false);
    expect(await journal.runOnce(key, () => 'ok')).toEqual({ applied: true, value: 'ok' });
  });

  it('falls back to the STATE stage and "-" item for an unrecognised key', async () => {
    const logger = fakeLogger();
    const journal = createEffectsJournal({ path, logger });
    journal.record('weird');
    journal.record(':x');
    await journal.runOnce('weird', () => 1);
    await journal.runOnce(':x', () => 1);
    expect(logger.log).toHaveBeenNthCalledWith(1, 'STATE', 'weird', expect.any(String));
    expect(logger.log).toHaveBeenNthCalledWith(2, 'STATE', '-', expect.any(String));
  });
});

describe('loading a damaged journal', () => {
  const good = (key: string): string => `${JSON.stringify({ key, meta: {}, at: '2026-12-23T00:00:00.000Z' })}\n`;

  it('skips a truncated last line, reports it, and keeps the earlier entries', () => {
    writeFileSync(path, `${good('a:push:x')}{"key":"b:push:y","me`, { encoding: 'utf8' });
    const logger = fakeLogger();
    const journal = createEffectsJournal({ path, logger });
    expect(journal.has('a:push:x')).toBe(true);
    expect(journal.has('b:push:y')).toBe(false);
    expect(logMessages(logger).some((m) => m.includes('skipped corrupt or truncated last line'))).toBe(true);
    expect(logger.log.mock.calls[0]?.[0]).toBe('STATE');
  });

  it('never rewrites the file: the fragment stays, later appends survive another reload', () => {
    const fragment = '{"key":"b:push:y","me';
    writeFileSync(path, `${good('a:push:x')}${fragment}`, { encoding: 'utf8' });
    const before = readFileSync(path, 'utf8');

    const journal = createEffectsJournal({ path, logger: fakeLogger() });
    expect(readFileSync(path, 'utf8')).toBe(before);
    journal.record('c:push:z');

    const text = readFileSync(path, 'utf8');
    expect(text.startsWith(before)).toBe(true);
    const reloaded = createEffectsJournal({ path, logger: fakeLogger() });
    expect(reloaded.has('a:push:x')).toBe(true);
    expect(reloaded.has('c:push:z')).toBe(true);
    expect(reloaded.has('b:push:y')).toBe(false);
  });

  it('skips a fully corrupt but newline-terminated last line', () => {
    writeFileSync(path, `${good('a:push:x')}garbage\n`, { encoding: 'utf8' });
    const logger = fakeLogger();
    const journal = createEffectsJournal({ path, logger });
    expect(journal.has('a:push:x')).toBe(true);
    expect(logger.log).toHaveBeenCalledTimes(1);
  });

  it('treats a valid last line without a trailing newline as an entry and appends on a new line', () => {
    writeFileSync(path, good('a:push:x').trimEnd(), { encoding: 'utf8' });
    const journal = createEffectsJournal({ path, logger: fakeLogger() });
    expect(journal.has('a:push:x')).toBe(true);
    journal.record('b:push:y');
    const reloaded = createEffectsJournal({ path, logger: fakeLogger() });
    expect(reloaded.entries().map((e) => e.key)).toEqual(['a:push:x', 'b:push:y']);
  });

  it('throws when a corrupt line is not the last line', () => {
    writeFileSync(path, `${good('a:push:x')}garbage\n${good('b:push:y')}`, { encoding: 'utf8' });
    expect(() => createEffectsJournal({ path, logger: fakeLogger() })).toThrow('not the last line');
  });

  it('rejects entries with a wrong shape as corrupt', () => {
    writeFileSync(path, `${good('a:push:x')}{"key":"b","meta":[],"at":"x"}\n`, { encoding: 'utf8' });
    const journal = createEffectsJournal({ path, logger: fakeLogger() });
    expect(journal.has('b')).toBe(false);
  });

  it('keeps the first of two entries with the same key', () => {
    appendFileSync(path, `${JSON.stringify({ key: 'k', meta: { n: 1 }, at: 'a' })}\n${JSON.stringify({ key: 'k', meta: { n: 2 }, at: 'b' })}\n`);
    const journal = createEffectsJournal({ path, logger: fakeLogger() });
    expect(journal.entries()).toHaveLength(1);
    expect(journal.entries()[0]?.meta).toEqual({ n: 1 });
  });

  it('starts empty for a missing or empty file without creating it', () => {
    rmSync(dirname(path), { recursive: true, force: true });
    const journal = createEffectsJournal({ path, logger: fakeLogger() });
    expect(journal.entries()).toEqual([]);
    expect(() => statSync(path)).toThrow();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '', { encoding: 'utf8' });
    expect(createEffectsJournal({ path, logger: fakeLogger() }).entries()).toEqual([]);
  });
});
