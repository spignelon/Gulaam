import { describe, expect, it, vi } from 'vitest';
import { killProcessGroup, terminateChild, terminateProcessGroup } from '../src/integrations/processGroup.js';

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

describe('killProcessGroup', () => {
  it('signals the negative pid, which is the whole group', () => {
    const kill = vi.fn();
    expect(killProcessGroup(4321, 'SIGTERM', kill)).toBe('sent');
    expect(kill).toHaveBeenCalledWith(-4321, 'SIGTERM');
  });

  it('reports ESRCH as gone and EPERM as denied, and rethrows anything else', () => {
    expect(killProcessGroup(10, 'SIGTERM', () => { throw errno('ESRCH'); })).toBe('gone');
    expect(killProcessGroup(10, 'SIGTERM', () => { throw errno('EPERM'); })).toBe('denied');
    expect(() => killProcessGroup(10, 'SIGTERM', () => { throw errno('EINVAL'); })).toThrow('EINVAL');
    expect(() => killProcessGroup(10, 'SIGTERM', () => { throw 'plain'; })).toThrow();
  });

  it.each([0, 1, -5, 1.5, Number.NaN])('never signals pid %s (kill(-1) would hit every process)', (pid) => {
    const kill = vi.fn();
    expect(killProcessGroup(pid, 'SIGKILL', kill)).toBe('gone');
    expect(kill).not.toHaveBeenCalled();
  });
});

describe('terminateProcessGroup', () => {
  it('sends SIGTERM now and SIGKILL to the group after the grace, without keeping the loop alive', () => {
    const kill = vi.fn();
    const results: string[] = [];
    let fire: () => void = () => undefined;
    const unref = vi.fn();
    const setTimer = vi.fn((callback: () => void, ms: number) => {
      fire = callback;
      expect(ms).toBe(250);
      return { unref };
    });
    terminateProcessGroup(77, { kill, graceMs: 250, setTimer, onResult: (signal, result) => results.push(`${signal}:${result}`) });
    expect(kill).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenLastCalledWith(-77, 'SIGTERM');
    expect(unref).toHaveBeenCalled();
    fire();
    expect(kill).toHaveBeenLastCalledWith(-77, 'SIGKILL');
    expect(results).toEqual(['SIGTERM:sent', 'SIGKILL:sent']);
  });

  it('stops after SIGTERM when the group is already gone, and reports it', () => {
    const setTimer = vi.fn(() => ({}));
    const results: string[] = [];
    terminateProcessGroup(77, {
      kill: () => { throw errno('ESRCH'); },
      setTimer,
      onResult: (signal, result) => results.push(`${signal}:${result}`),
    });
    expect(setTimer).not.toHaveBeenCalled();
    expect(results).toEqual(['SIGTERM:gone']);
  });

  it('uses real timers and process.kill by default, with a pid that cannot exist', () => {
    expect(() => terminateProcessGroup(2_000_000_000, { graceMs: 1 })).not.toThrow();
  });
});

describe('terminateChild', () => {
  it('kills the group of a child that has a pid', () => {
    const kill = vi.fn();
    const childKill = vi.fn(() => true);
    terminateChild({ pid: 9, kill: childKill }, { kill, setTimer: () => ({}) });
    expect(kill).toHaveBeenCalledWith(-9, 'SIGTERM');
    expect(childKill).not.toHaveBeenCalled();
  });

  it('falls back to a plain SIGKILL for a child that never started', () => {
    const childKill = vi.fn(() => true);
    terminateChild({ kill: childKill });
    expect(childKill).toHaveBeenCalledWith('SIGKILL');
  });
});
