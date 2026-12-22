import { describe, expect, it, vi } from 'vitest';
import { createChildShutdown, type LiveChildren } from '../src/cli/childShutdown.js';
import type { ChildEntry } from '../src/state/childRegistry.js';

const SINCE = new Date('2026-12-23T01:00:00.000Z');

const tirion: ChildEntry = { pid: 4242, command: 'tirion', startedAt: '2026-12-23T01:05:00.000Z', itemId: 'src-a' };
const vitest: ChildEntry = { pid: 4343, command: 'npx', startedAt: '2026-12-23T01:06:00.000Z' };

function setup(entries: ChildEntry[], extra: { kill?: (pid: number, signal: NodeJS.Signals) => unknown } = {}) {
  const notes: string[] = [];
  const kill = vi.fn(extra.kill ?? (() => true));
  const timers: Array<() => void> = [];
  const registry: LiveChildren = { list: () => entries };
  const shutdown = createChildShutdown({
    note: (message) => void notes.push(message),
    since: SINCE,
    kill,
    graceMs: 9,
    setTimer: (callback) => {
      timers.push(callback);
      return {};
    },
  });
  return { shutdown, registry, notes, kill, timers };
}

describe('createChildShutdown', () => {
  it('does nothing before a registry is bound', () => {
    const w = setup([tirion]);

    expect(w.shutdown.terminate()).toBe(0);
    expect(w.kill).not.toHaveBeenCalled();
    expect(w.notes).toEqual([]);
  });

  it('sends SIGTERM to the process group of every recorded child, with one line each', () => {
    const w = setup([tirion, vitest]);
    w.shutdown.bind(w.registry);

    expect(w.shutdown.terminate()).toBe(2);
    expect(w.kill.mock.calls).toEqual([
      [-4242, 'SIGTERM'],
      [-4343, 'SIGTERM'],
    ]);
    expect(w.notes).toHaveLength(2);
    expect(w.notes[0]).toContain('shutdown: tirion pid=4242 (item src-a): SIGTERM sent to its process group');
    expect(w.notes[1]).toContain('shutdown: npx pid=4343: SIGTERM sent');
  });

  it('follows with SIGKILL after the grace period, without a second line', () => {
    const w = setup([tirion]);
    w.shutdown.bind(w.registry);
    w.shutdown.terminate();
    w.timers.forEach((fire) => fire());

    expect(w.kill.mock.calls).toEqual([
      [-4242, 'SIGTERM'],
      [-4242, 'SIGKILL'],
    ]);
    expect(w.notes).toHaveLength(1);
  });

  it('reports a child that is already gone and does not schedule a SIGKILL for it', () => {
    const w = setup([tirion], {
      kill: () => {
        throw Object.assign(new Error('x'), { code: 'ESRCH' });
      },
    });
    w.shutdown.bind(w.registry);

    expect(w.shutdown.terminate()).toBe(1);
    expect(w.notes[0]).toContain('already gone');
    expect(w.timers).toEqual([]);
  });

  it('reports a child it is not allowed to signal', () => {
    const w = setup([tirion], {
      kill: () => {
        throw Object.assign(new Error('x'), { code: 'EPERM' });
      },
    });
    w.shutdown.bind(w.registry);
    w.shutdown.terminate();

    expect(w.notes[0]).toContain('not allowed to signal it');
  });

  it('leaves alone an entry recorded before this process started (it may name a reused pid) and one with no valid time', () => {
    const stale: ChildEntry = { pid: 5151, command: 'tirion', startedAt: '2026-12-22T01:00:00.000Z' };
    const unreadable: ChildEntry = { pid: 5252, command: 'tirion', startedAt: 'not a date' };
    const w = setup([stale, unreadable, vitest]);
    w.shutdown.bind(w.registry);

    expect(w.shutdown.terminate()).toBe(1);
    expect(w.kill.mock.calls).toEqual([[-4343, 'SIGTERM']]);
  });

  it('stops signalling once the registry is unbound, and ignores a stale unbind', () => {
    const w = setup([tirion]);
    const other: LiveChildren = { list: () => [vitest] };
    const unbind = w.shutdown.bind(w.registry);
    const unbindOther = w.shutdown.bind(other);
    unbind();

    expect(w.shutdown.terminate()).toBe(1);
    expect(w.kill.mock.calls).toEqual([[-4343, 'SIGTERM']]);

    unbindOther();

    expect(w.shutdown.terminate()).toBe(0);
  });

  it('uses the real kill and timer when none are injected', () => {
    const notes: string[] = [];
    const shutdown = createChildShutdown({ note: (message) => void notes.push(message), since: SINCE });
    // pid 1 is refused by the group-kill guard before anything is signalled, so this never touches a real process.
    shutdown.bind({ list: () => [{ pid: 1, command: 'init', startedAt: '2026-12-23T01:05:00.000Z' }] });

    expect(shutdown.terminate()).toBe(1);
    expect(notes[0]).toContain('already gone');
  });
});
