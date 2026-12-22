import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it, vi } from 'vitest';
import { commandMatches, execPs, reapOrphans, toError, type PsExec } from '../src/integrations/orphanReaper.js';
import { createChildRegistry, type ChildEntry } from '../src/state/childRegistry.js';

function setup(entries: ChildEntry[]) {
  const dir = mkdtempSync(join(tmpdir(), 'gulaam-reap-'));
  const registry = createChildRegistry({ path: join(dir, 'children.json') });
  entries.forEach((entry) => registry.add(entry));
  const lines: string[] = [];
  const logger = { log: (stage: string, id: string, message: string) => void lines.push(`[${stage}] item=${id} ${message}`) };
  const kill = vi.fn();
  const sleep = vi.fn(async () => undefined);
  return { registry, logger, lines, kill, sleep };
}

const tirion: ChildEntry = { pid: 4242, command: 'tirion', startedAt: '2026-12-23T01:00:00.000Z', itemId: 'src-a' };
const stryker: ChildEntry = { pid: 4343, command: 'node', startedAt: '2026-12-23T01:00:00.000Z' };

function psAnswering(table: Record<number, string>): PsExec & ReturnType<typeof vi.fn> {
  return vi.fn(async (_file: string, args: readonly string[]) => ({ stdout: `${table[Number(args.at(-1))] ?? ''}\n` })) as never;
}

describe('commandMatches', () => {
  it.each([
    ['tirion', 'tirion', true],
    ['tirion', '/usr/local/bin/tirion', true],
    ['npx', 'node', true],
    ['node', 'npm', true],
    ['a-very-long-program-name', 'a-very-long-pro', true],
    ['tirion', 'bash', false],
    ['git', 'node', false],
    ['tirion', '', false],
    ['', 'tirion', false],
  ])('recorded %j against ps %j is %s', (recorded, live, expected) => {
    expect(commandMatches(recorded, live)).toBe(expected);
  });
});

describe('reapOrphans', () => {
  it('kills the process group of an alive child whose command matches, logs one RECOVERY line and clears the registry', async () => {
    const w = setup([tirion]);
    const exec = psAnswering({ 4242: 'tirion' });
    const killed = await reapOrphans({ registry: w.registry, logger: w.logger, exec, kill: w.kill, sleep: w.sleep, graceMs: 7 });
    expect(killed).toBe(1);
    expect(exec).toHaveBeenCalledWith('ps', ['-o', 'comm=', '-p', '4242']);
    expect(w.kill.mock.calls).toEqual([[-4242, 'SIGTERM'], [-4242, 'SIGKILL']]);
    expect(w.sleep).toHaveBeenCalledWith(7);
    expect(w.lines).toEqual(['[RECOVERY] item=src-a killed orphaned tirion pid=4242 from a previous run']);
    expect(w.registry.list()).toEqual([]);
  });

  it('logs item=- when the item is unknown', async () => {
    const w = setup([stryker]);
    await reapOrphans({ registry: w.registry, logger: w.logger, exec: psAnswering({ 4343: 'node' }), kill: w.kill, sleep: w.sleep });
    expect(w.lines).toEqual(['[RECOVERY] item=- killed orphaned node pid=4343 from a previous run']);
  });

  it('does not kill an alive pid that now runs something else (pid reuse), and clears the entry', async () => {
    const w = setup([tirion]);
    const killed = await reapOrphans({ registry: w.registry, logger: w.logger, exec: psAnswering({ 4242: 'Safari' }), kill: w.kill, sleep: w.sleep });
    expect(killed).toBe(0);
    expect(w.kill).not.toHaveBeenCalled();
    expect(w.lines[0]).toContain('not killed');
    expect(w.registry.list()).toEqual([]);
  });

  it('does not kill a dead pid (ps prints nothing) and clears the entry', async () => {
    const w = setup([tirion]);
    const killed = await reapOrphans({ registry: w.registry, logger: w.logger, exec: psAnswering({}), kill: w.kill, sleep: w.sleep });
    expect(killed).toBe(0);
    expect(w.kill).not.toHaveBeenCalled();
    expect(w.lines).toEqual([]);
    expect(w.registry.list()).toEqual([]);
  });

  it('handles a group that vanished between ps and the kill', async () => {
    const w = setup([tirion]);
    const gone = vi.fn(() => { throw Object.assign(new Error('x'), { code: 'ESRCH' }); });
    expect(await reapOrphans({ registry: w.registry, logger: w.logger, exec: psAnswering({ 4242: 'tirion' }), kill: gone, sleep: w.sleep })).toBe(0);
    expect(w.registry.list()).toEqual([]);
  });

  it('keeps an entry it was not allowed to kill, and one it could not inspect', async () => {
    const w = setup([tirion, stryker]);
    const denied = vi.fn(() => { throw Object.assign(new Error('x'), { code: 'EPERM' }); });
    const exec: PsExec = async (_file, args) => {
      if (args.at(-1) === '4343') {
        throw new Error('ps is missing');
      }
      return { stdout: 'tirion\n' };
    };
    expect(await reapOrphans({ registry: w.registry, logger: w.logger, exec, kill: denied, sleep: w.sleep })).toBe(0);
    expect(w.registry.list().map((e) => e.pid)).toEqual([4242, 4343]);
    expect(w.lines.join('\n')).toContain('not allowed to kill');
    expect(w.lines.join('\n')).toContain('could not inspect');
  });

  it('does nothing with an empty registry', async () => {
    const w = setup([]);
    const exec = psAnswering({});
    expect(await reapOrphans({ registry: w.registry, logger: w.logger, exec })).toBe(0);
    expect(exec).not.toHaveBeenCalled();
  });
});

describe('toError', () => {
  it('keeps an Error as the same instance', () => {
    const error = new Error('boom');
    expect(toError(error)).toBe(error);
  });

  it('wraps a non-Error value in an Error carrying its string form', () => {
    const wrapped = toError('plain text');
    expect(wrapped).toBeInstanceOf(Error);
    expect(wrapped.message).toBe('plain text');
    expect(toError(42).message).toBe('42');
    expect(toError(undefined).message).toBe('undefined');
  });
});

describe('execPs', () => {
  it('runs a program with an argument array', async () => {
    const result = await execPs(process.execPath, ['-e', 'process.stdout.write("hi")']);
    expect(result.stdout).toBe('hi');
  });

  it('treats a non-zero exit as an answer, like ps for a missing pid', async () => {
    const result = await execPs(process.execPath, ['-e', 'process.exit(1)']);
    expect(result.stdout).toBe('');
  });

  it('rejects when the program cannot be started', async () => {
    await expect(execPs('gulaam-no-such-program', [])).rejects.toThrow();
  });
});
