import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ShiftLogger } from '../src/logging/shiftLogger.js';
import { STAGE_ORDER } from '../src/types.js';
import type { Stage } from '../src/types.js';

const control = vi.hoisted(() => ({ failRename: false, renames: [] as Array<[string, string]> }));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    renameSync: (from: string, to: string): void => {
      control.renames.push([from, to]);
      if (control.failRename) {
        throw new Error('simulated crash before rename');
      }
      actual.renameSync(from, to);
    },
  };
});

const { canTransition, createItemLedger, isTerminal, parseQueueItem } = await import('../src/state/itemLedger.js');

const root = mkdtempSync(join(tmpdir(), 'gulaam-ledger-'));
let dir = '';
let counter = 0;
let tick = 0;

function fakeLogger(): ShiftLogger & { log: ReturnType<typeof vi.fn> } {
  return { log: vi.fn(), heartbeat: vi.fn() };
}

const now = (): Date => new Date(Date.UTC(2026, 11, 23, 0, 0, (tick += 1)));

const init = (id: string) => ({
  id,
  file: `src/${id}.ts`,
  targetRepoPath: '/tmp/target',
  uncoveredLines: 12,
  complexity: 3,
  sonarIssueKeys: ['AX-1'],
});

function ledger(logger: ShiftLogger = fakeLogger()) {
  return createItemLedger({ dir, logger, now });
}

beforeEach(() => {
  counter += 1;
  tick = 0;
  control.failRename = false;
  control.renames.length = 0;
  dir = join(root, `case-${counter}`, 'runs', 'items');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('create / get', () => {
  it('writes runs/items/<id>.json via <path>.tmp.<pid> then rename, leaving no tmp file', () => {
    const l = ledger();
    const item = l.create(init('item-1'));
    expect(item).toMatchObject({ id: 'item-1', stage: 'QUEUED', attempts: 0 });
    expect(control.renames).toEqual([[`${l.pathFor('item-1')}.tmp.${process.pid}`, l.pathFor('item-1')]]);
    expect(readdirSync(dir)).toEqual(['item-1.json']);
    expect(JSON.parse(readFileSync(l.pathFor('item-1'), 'utf8'))).toEqual(item);
  });

  it('is idempotent: creating an existing item returns it unchanged', () => {
    const l = ledger();
    l.create(init('item-1'));
    l.transition('item-1', 'BRANCH_READY', { branch: 'task/x' });
    expect(l.create(init('item-1')).stage).toBe('BRANCH_READY');
  });

  it('returns undefined for an unknown id and encodes unsafe ids in the file name', () => {
    const l = ledger();
    expect(l.get('nope')).toBeUndefined();
    l.create(init('../evil/id'));
    expect(l.pathFor('../evil/id').startsWith(dir)).toBe(true);
    expect(readdirSync(dir)).toHaveLength(1);
    expect(l.get('../evil/id')?.id).toBe('../evil/id');
  });
});

describe('crash between tmp write and rename', () => {
  it('keeps the old file valid, never loads the leftover tmp file, and recovers on the next write', () => {
    const l = ledger();
    l.create(init('item-1'));
    const path = l.pathFor('item-1');
    const before = readFileSync(path, 'utf8');

    control.failRename = true;
    expect(() => l.transition('item-1', 'BRANCH_READY')).toThrow('simulated crash');
    control.failRename = false;

    const tmp = `${path}.tmp.${process.pid}`;
    expect(existsSync(tmp)).toBe(true);
    expect(JSON.parse(readFileSync(tmp, 'utf8')).stage).toBe('BRANCH_READY');
    expect(readFileSync(path, 'utf8')).toBe(before);

    const logger = fakeLogger();
    const reloaded = createItemLedger({ dir, logger, now });
    expect(reloaded.get('item-1')?.stage).toBe('QUEUED');
    expect(reloaded.listItems().map((i) => i.stage)).toEqual(['QUEUED']);
    expect(logger.log).not.toHaveBeenCalled();

    expect(reloaded.transition('item-1', 'BRANCH_READY').stage).toBe('BRANCH_READY');
    expect(existsSync(tmp)).toBe(false);
  });
});

describe('validated load', () => {
  it('reports and ignores a corrupt item file, in get and listItems', () => {
    const l = ledger();
    l.create(init('good'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'bad.json'), '{ not json', { encoding: 'utf8' });
    const logger = fakeLogger();
    const reader = createItemLedger({ dir, logger, now });
    expect(reader.get('bad')).toBeUndefined();
    expect(reader.listItems().map((i) => i.id)).toEqual(['good']);
    expect(logger.log).toHaveBeenCalledWith('STATE', 'bad', expect.stringContaining('unreadable'));
  });

  it('reports and ignores well-formed JSON with the wrong shape', () => {
    writeFileSync(join(ledger().pathFor('x').replace('x.json', ''), 'x.json'), JSON.stringify({ id: 'x', stage: 'NOPE' }));
    const logger = fakeLogger();
    expect(createItemLedger({ dir, logger, now }).get('x')).toBeUndefined();
    expect(logger.log).toHaveBeenCalledWith('STATE', 'x', expect.stringContaining('invalid fields: stage'));
  });

  it('parseQueueItem rejects non-objects and bad optional fields, accepts a full item', () => {
    expect(parseQueueItem([]).problem).toBe('not a JSON object');
    expect(parseQueueItem(null).problem).toBe('not a JSON object');
    const full = {
      ...init('a'),
      stage: 'MERGED',
      attempts: 1,
      createdAt: 'x',
      updatedAt: 'y',
      branch: 'b',
      prNumber: 3,
      prUrl: 'u',
      mutationScore: 80,
      tirionSessionId: 's',
    };
    expect(parseQueueItem(full).item).toEqual(full);
    expect(parseQueueItem({ ...full, prNumber: 'three' }).problem).toBe('invalid fields: prNumber');
  });

  it('a corrupt file for an id makes transition throw not-found, and create replaces it', () => {
    const l = ledger();
    writeFileSync(l.pathFor('c'), 'garbage', { encoding: 'utf8' });
    expect(() => l.transition('c', 'BRANCH_READY')).toThrow('not found');
    expect(l.create(init('c')).stage).toBe('QUEUED');
  });
});

describe('transitions', () => {
  it('walks the full pipeline in order and applies patches', () => {
    const l = ledger();
    l.create(init('item-1'));
    for (const stage of STAGE_ORDER.slice(1)) {
      l.transition('item-1', stage, { attempts: 1 });
    }
    expect(l.get('item-1')).toMatchObject({ stage: 'MERGED', attempts: 1 });
  });

  it.each<[Stage, Stage]>([
    ['QUEUED', 'TESTS_WRITTEN'],
    ['BRANCH_READY', 'QUEUED'],
    ['QUEUED', 'QUEUED'],
    ['QUEUED', 'MERGED'],
    ['MERGED', 'QUARANTINED'],
    ['QUARANTINED', 'REFUSED'],
    ['REFUSED', 'QUEUED'],
  ])('illegal: %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(false);
  });

  it('throws on an illegal transition and leaves the item untouched', () => {
    const l = ledger();
    l.create(init('item-1'));
    expect(() => l.transition('item-1', 'PR_SYNCED')).toThrow('illegal stage transition');
    expect(l.get('item-1')?.stage).toBe('QUEUED');
    expect(() => l.transition('missing', 'BRANCH_READY')).toThrow('not found');
  });

  it('allows QUARANTINED or REFUSED from any non-terminal stage, then nothing', () => {
    for (const from of STAGE_ORDER.slice(0, -1)) {
      expect(canTransition(from, 'QUARANTINED')).toBe(true);
      expect(canTransition(from, 'REFUSED')).toBe(true);
    }
    const l = ledger();
    l.create(init('item-1'));
    l.transition('item-1', 'REFUSED');
    expect(() => l.transition('item-1', 'BRANCH_READY')).toThrow('illegal stage transition');
  });
});

describe('update / isTerminal / listItems', () => {
  it('update changes fields but not the stage', () => {
    const l = ledger();
    l.create(init('item-1'));
    const updated = l.update('item-1', { attempts: 2, prNumber: 5 });
    expect(updated).toMatchObject({ stage: 'QUEUED', attempts: 2, prNumber: 5 });
    expect(updated.updatedAt > updated.createdAt).toBe(true);
  });

  it('isTerminal is true only for MERGED, QUARANTINED and REFUSED', () => {
    const terminal = (['QUEUED', 'BRANCH_READY', 'TESTS_WRITTEN', 'MUTATION_VERIFIED', 'PR_SYNCED', 'SONAR_VERIFIED', 'MERGED', 'QUARANTINED', 'REFUSED'] as Stage[]).filter(
      (stage) => isTerminal({ stage }),
    );
    expect(terminal).toEqual(['MERGED', 'QUARANTINED', 'REFUSED']);
  });

  it('listItems returns every valid item ordered by creation time', () => {
    const l = ledger();
    l.create(init('b'));
    l.create(init('a'));
    l.create(init('c'));
    l.transition('a', 'QUARANTINED');
    const items = l.listItems();
    expect(items.map((i) => i.id)).toEqual(['b', 'a', 'c']);
    expect(items.map((i) => i.stage)).toEqual(['QUEUED', 'QUARANTINED', 'QUEUED']);
  });
});
