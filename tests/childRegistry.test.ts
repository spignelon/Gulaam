import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it, vi } from 'vitest';
import { createChildRegistry, trackChild } from '../src/state/childRegistry.js';

function setup(): { path: string; dir: string; errors: string[]; registry: ReturnType<typeof createChildRegistry> } {
  const dir = mkdtempSync(join(tmpdir(), 'gulaam-children-'));
  const path = join(dir, 'children.json');
  const errors: string[] = [];
  return { dir, path, errors, registry: createChildRegistry({ path, onError: (message) => errors.push(message) }) };
}

const entry = { pid: 4242, command: 'tirion', startedAt: '2026-12-23T01:00:00.000Z', itemId: 'a' };

describe('childRegistry', () => {
  it('starts empty and writes nothing until a child is added', () => {
    const { registry, path } = setup();
    expect(registry.list()).toEqual([]);
    expect(existsSync(path)).toBe(false);
  });

  it('records a child atomically and removes it again', () => {
    const { registry, path, dir } = setup();
    registry.add(entry);
    registry.add({ pid: 5000, command: 'npx', startedAt: entry.startedAt });
    expect(registry.list().map((e) => e.pid)).toEqual([4242, 5000]);
    expect(readdirSync(dir)).toEqual(['children.json']);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toHaveLength(2);
    registry.remove(4242);
    expect(registry.list()).toEqual([{ pid: 5000, command: 'npx', startedAt: entry.startedAt }]);
    registry.remove(9999);
    expect(registry.list()).toHaveLength(1);
  });

  it('adding the same pid again replaces the entry', () => {
    const { registry } = setup();
    registry.add(entry);
    registry.add({ ...entry, command: 'node' });
    expect(registry.list()).toEqual([{ ...entry, command: 'node' }]);
  });

  it('survives a truncated file and reports it', () => {
    const { registry, path, errors } = setup();
    writeFileSync(path, '[{"pid": 12, "comm');
    expect(registry.list()).toEqual([]);
    expect(errors[0]).toContain('unreadable');
    registry.add(entry);
    expect(registry.list()).toEqual([entry]);
  });

  it('survives a file that is not an array', () => {
    const { registry, path, errors } = setup();
    writeFileSync(path, '{"pid": 1}');
    expect(registry.list()).toEqual([]);
    expect(errors[0]).toContain('not a JSON array');
  });

  it('drops invalid entries and keeps the valid ones', () => {
    const { registry, path, errors } = setup();
    writeFileSync(
      path,
      JSON.stringify([entry, { pid: 1, command: 'x', startedAt: 'y' }, { pid: 'a' }, null, { pid: 7, command: '', startedAt: 'y' }, { pid: 8, command: 'c', startedAt: 's', itemId: '' }]),
    );
    expect(registry.list()).toEqual([entry, { pid: 8, command: 'c', startedAt: 's' }]);
    expect(errors[0]).toContain('ignored 4 invalid entries');
  });

  it('reports a write failure instead of throwing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gulaam-children-'));
    const blocker = join(dir, 'file');
    writeFileSync(blocker, 'x');
    const errors: string[] = [];
    const registry = createChildRegistry({ path: join(blocker, 'children.json'), onError: (m) => errors.push(m) });
    expect(() => registry.add(entry)).not.toThrow();
    expect(errors[0]).toContain('could not be written');
  });

  it('works without an error callback', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gulaam-children-'));
    const path = join(dir, 'children.json');
    writeFileSync(path, 'nope');
    expect(createChildRegistry({ path }).list()).toEqual([]);
  });
});

describe('trackChild', () => {
  it('adds the child and returns the function that removes it', () => {
    const registry = { add: vi.fn(), remove: vi.fn(), list: vi.fn() };
    const untrack = trackChild(registry, { pid: 31 }, { command: 'npx', startedAt: 'now' });
    expect(registry.add).toHaveBeenCalledWith({ pid: 31, command: 'npx', startedAt: 'now' });
    untrack();
    expect(registry.remove).toHaveBeenCalledWith(31);
  });

  it('does nothing without a registry or without a pid', () => {
    const registry = { add: vi.fn(), remove: vi.fn(), list: vi.fn() };
    trackChild(undefined, { pid: 1 }, { command: 'a', startedAt: 'n' })();
    trackChild(registry, {}, { command: 'a', startedAt: 'n' })();
    expect(registry.add).not.toHaveBeenCalled();
    expect(registry.remove).not.toHaveBeenCalled();
  });
});
