import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import type { ChildProcess, SpawnOptions } from 'child_process';
import { describe, expect, it, vi } from 'vitest';
import {
  createCommandRunner,
  EXIT_SPAWN_FAILED,
  interruptOnStop,
  EXIT_TIMED_OUT,
  withChildRegistry,
  type CommandRunner,
} from '../src/integrations/commandRunner.js';
import { ShiftInterruptedError } from '../src/integrations/errors.js';
import type { ChildEntry, ChildRegistry } from '../src/state/childRegistry.js';

function fakeChild(pid: number | undefined): ChildProcess & { emitClose: (code: number | null) => void } {
  const child = new EventEmitter() as ChildProcess & { emitClose: (code: number | null) => void };
  Object.assign(child, { pid, stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => true) });
  child.emitClose = (code) => child.emit('close', code, null);
  return child;
}

function memoryRegistry(): ChildRegistry & { entries: ChildEntry[] } {
  const entries: ChildEntry[] = [];
  return {
    entries,
    add: (entry) => void entries.push(entry),
    remove: (pid) => void entries.splice(0, entries.length, ...entries.filter((entry) => entry.pid !== pid)),
    list: () => [...entries],
  };
}

describe('createCommandRunner', () => {
  const run = createCommandRunner();

  it('captures stdout, stderr and the exit code, with stdin closed and git prompts disabled', async () => {
    const script =
      'process.stdout.write(process.env.GIT_TERMINAL_PROMPT + ":" + process.env.GULAAM_X);' +
      'process.stderr.write("err");process.stdin.on("end",()=>process.exit(3));process.stdin.resume();';
    const result = await run(process.execPath, ['-e', script], { env: { GULAAM_X: 'v' } });
    expect(result).toEqual({ code: 3, stdout: '0:v', stderr: 'err' });
  });

  it('does not interpret shell metacharacters in arguments', async () => {
    const result = await run(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', '$(echo hi); && x']);
    expect(result.stdout).toBe('$(echo hi); && x');
  });

  it('reports a spawn failure without rejecting', async () => {
    const result = await run('gulaam-no-such-program', []);
    expect(result.code).toBe(EXIT_SPAWN_FAILED);
    expect(result.stderr).not.toBe('');
  });

  it('kills a command that exceeds its timeout', async () => {
    const result = await run(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { timeoutMs: 100 });
    expect(result.code).toBe(EXIT_TIMED_OUT);
    expect(result.stderr).toContain('timed out');
  });
});

describe('createCommandRunner with an injected process layer', () => {
  it('starts every child detached with stdin ignored, and records it until it exits', async () => {
    const child = fakeChild(555);
    let seen: SpawnOptions | undefined;
    const registry = memoryRegistry();
    const run = createCommandRunner({
      spawn: (_cmd, _args, options) => {
        seen = options;
        return child;
      },
    });
    const pending = run('/usr/bin/npx', ['vitest'], { registry, itemId: 'item-1' });
    expect(seen).toMatchObject({ detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    expect(registry.entries).toEqual([
      { pid: 555, command: 'npx', startedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/), itemId: 'item-1' },
    ]);
    (child.stdout as PassThrough).write('out');
    (child.stderr as PassThrough).write('err');
    child.emitClose(0);
    expect(await pending).toEqual({ code: 0, stdout: 'out', stderr: 'err' });
    expect(registry.entries).toEqual([]);
  });

  it('on timeout kills the whole process group: SIGTERM now, SIGKILL after the grace', async () => {
    const child = fakeChild(777);
    const kill = vi.fn();
    let escalate: () => void = () => undefined;
    const registry = memoryRegistry();
    const run = createCommandRunner({
      spawn: () => child,
      kill,
      killGraceMs: 50,
      setTimer: (callback) => {
        escalate = callback;
        return {};
      },
    });
    const pending = run('npx', ['stryker'], { timeoutMs: 10, registry });
    await vi.waitFor(() => expect(kill).toHaveBeenCalledWith(-777, 'SIGTERM'));
    expect(child.kill).not.toHaveBeenCalled();
    escalate();
    expect(kill).toHaveBeenLastCalledWith(-777, 'SIGKILL');
    child.emitClose(null);
    const result = await pending;
    expect(result.code).toBe(EXIT_TIMED_OUT);
    expect(result.stderr).toContain('timed out after 10 ms');
    expect(registry.entries).toEqual([]);
  });

  it('a child without a pid is killed directly on timeout and never recorded', async () => {
    const child = fakeChild(undefined);
    const registry = memoryRegistry();
    const run = createCommandRunner({ spawn: () => child });
    const pending = run('npx', [], { timeoutMs: 5, registry });
    await vi.waitFor(() => expect(child.kill).toHaveBeenCalledWith('SIGKILL'));
    child.emitClose(null);
    expect((await pending).code).toBe(EXIT_TIMED_OUT);
    expect(registry.entries).toEqual([]);
  });

  it('reports a spawn error and removes the entry', async () => {
    const child = fakeChild(9);
    const registry = memoryRegistry();
    const run = createCommandRunner({ spawn: () => child });
    const pending = run('x', [], { registry });
    child.emit('error', new Error('boom'));
    expect(await pending).toMatchObject({ code: EXIT_SPAWN_FAILED, stderr: 'boom' });
    expect(registry.entries).toEqual([]);
  });

  it('kills the group of a real child, leaving no grandchild behind', async () => {
    const script =
      "const {spawn}=require('child_process');const c=spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'inherit'});" +
      "process.stdout.write(String(c.pid));setTimeout(()=>{},60000)";
    const result = await createCommandRunner()(process.execPath, ['-e', script], { timeoutMs: 600 });
    expect(result.code).toBe(EXIT_TIMED_OUT);
    const grandchild = Number(result.stdout);
    expect(grandchild).toBeGreaterThan(1);
    await vi.waitFor(() => expect(() => process.kill(grandchild, 0)).toThrow(), { timeout: 8000 });
  }, 15_000);
});

describe('withChildRegistry', () => {
  it('hands the registry to the wrapped runner, unless the caller names its own', async () => {
    const inner = vi.fn<CommandRunner>(async () => ({ code: 0, stdout: '', stderr: '' }));
    const registry = memoryRegistry();
    const other = memoryRegistry();
    await withChildRegistry(inner, registry)('a', ['b'], { cwd: '/x' });
    await withChildRegistry(inner, registry)('a', [], { registry: other });
    expect(inner.mock.calls[0]?.[2]).toMatchObject({ cwd: '/x', registry });
    expect(inner.mock.calls[1]?.[2]).toMatchObject({ registry: other });
  });
});

describe('interruptOnStop', () => {
  const failing: CommandRunner = async () => ({ code: 143, stdout: 'partial', stderr: 'terminated' });
  const succeeding: CommandRunner = async () => ({ code: 0, stdout: 'done', stderr: '' });

  it('returns the runner unchanged when there is no signal', () => {
    expect(interruptOnStop(failing, undefined)).toBe(failing);
  });

  it('passes every result through until a stop was requested', async () => {
    const controller = new AbortController();
    const run = interruptOnStop(failing, controller.signal);
    expect(await run('vitest', [])).toEqual({ code: 143, stdout: 'partial', stderr: 'terminated' });
  });

  it('turns an unsuccessful child into ShiftInterruptedError once a stop was requested', async () => {
    const controller = new AbortController();
    const run = interruptOnStop(async () => {
      controller.abort();
      return { code: 143, stdout: '', stderr: '' };
    }, controller.signal);
    await expect(run('/usr/bin/npx', ['stryker'])).rejects.toBeInstanceOf(ShiftInterruptedError);
    await expect(run('/usr/bin/npx', ['stryker'])).rejects.toThrow('npx ended with code 143');
  });

  it('keeps the result of a child that finished successfully, even after the stop', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await interruptOnStop(succeeding, controller.signal)('git', ['status'])).toEqual({ code: 0, stdout: 'done', stderr: '' });
  });
});
