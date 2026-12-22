import { spawn, type ChildProcess } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { commandMatches, execPs, reapOrphans } from '../src/integrations/orphanReaper.js';
import { killProcessGroup } from '../src/integrations/processGroup.js';
import { createChildRegistry } from '../src/state/childRegistry.js';

/**
 * No fakes: a real detached child that has a real grandchild, a real child registry on disk, the real `ps` and the
 * real kill. The child prints its grandchild's pid and then both sleep on timers until something kills them.
 */
const CHILD_SCRIPT = [
  "const { spawn } = require('child_process');",
  "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
  'process.stdout.write(`${grandchild.pid}\\n`);',
  'setInterval(() => {}, 1000);',
].join('\n');

const POLL_MS = 50;
const GONE_TIMEOUT_MS = 5_000;
const TEST_TIMEOUT_MS = 30_000;

const tempDirs: string[] = [];
const spawned: ChildProcess[] = [];
const loosePids: number[] = [];

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : undefined;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (errorCode(error) === 'ESRCH') {
      return false;
    }
    throw error;
  }
}

async function waitUntilGone(pid: number): Promise<boolean> {
  const deadline = Date.now() + GONE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return !isAlive(pid);
}

function firstLine(child: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error('the child did not print its grandchild pid in time')), GONE_TIMEOUT_MS);
    child.stdout?.on('data', (chunk: Buffer) => {
      text += chunk.toString('utf8');
      if (text.includes('\n')) {
        clearTimeout(timer);
        resolve(text.split('\n')[0] ?? '');
      }
    });
    child.once('error', reject);
  });
}

interface Started {
  child: ChildProcess;
  pid: number;
  grandchildPid: number;
}

/** Spawns the child the way Gulaam does: detached, so it leads its own process group. */
async function startChildWithGrandchild(): Promise<Started> {
  const child = spawn(process.execPath, ['-e', CHILD_SCRIPT], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  spawned.push(child);
  const pid = child.pid;
  if (pid === undefined) {
    throw new Error('the child did not start');
  }
  loosePids.push(pid);
  const grandchildPid = Number(await firstLine(child));
  if (!Number.isInteger(grandchildPid) || grandchildPid <= 1) {
    throw new Error(`the child printed an unusable grandchild pid: ${grandchildPid}`);
  }
  loosePids.push(grandchildPid);
  return { child, pid, grandchildPid };
}

function tempRegistry() {
  const dir = mkdtempSync(join(tmpdir(), 'gulaam-reap-real-'));
  tempDirs.push(dir);
  return createChildRegistry({ path: join(dir, 'children.json') });
}

function collectingLogger() {
  const lines: string[] = [];
  return { lines, logger: { log: (stage: string, id: string, message: string) => void lines.push(`[${stage}] item=${id} ${message}`) } };
}

afterEach(() => {
  // Whatever the test did, leave nothing running: kill every group and every loose pid it started.
  for (const child of spawned) {
    if (child.pid !== undefined) {
      killProcessGroup(child.pid, 'SIGKILL');
    }
  }
  for (const pid of loosePids) {
    if (isAlive(pid)) {
      process.kill(pid, 'SIGKILL');
    }
  }
  spawned.length = 0;
  loosePids.length = 0;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('reapOrphans with real processes', () => {
  it(
    'kills a recorded detached child and its grandchild, matching the recorded command against the real `ps -o comm=`',
    async () => {
      const { pid, grandchildPid } = await startChildWithGrandchild();
      expect(isAlive(pid)).toBe(true);
      expect(isAlive(grandchildPid)).toBe(true);

      // What this OS really prints for the child, and whether the recorded program name matches it.
      const recorded = basename(process.execPath);
      const live = (await execPs('ps', ['-o', 'comm=', '-p', String(pid)])).stdout.trim();
      expect(live).not.toBe('');
      expect(commandMatches(recorded, live), `recorded "${recorded}" against ps comm "${live}"`).toBe(true);

      const registry = tempRegistry();
      registry.add({ pid, command: recorded, startedAt: new Date().toISOString(), itemId: 'real-orphan' });
      const { lines, logger } = collectingLogger();

      const killed = await reapOrphans({ registry, logger, graceMs: 200 });

      expect(killed).toBe(1);
      expect(registry.list()).toEqual([]);
      expect(lines).toEqual([`[RECOVERY] item=real-orphan killed orphaned ${recorded} pid=${pid} from a previous run`]);
      expect(await waitUntilGone(pid), 'the child is still running').toBe(true);
      expect(await waitUntilGone(grandchildPid), 'the grandchild is still running').toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'leaves a live process alone when the recorded command is not what ps shows (pid reuse), and clears the entry',
    async () => {
      const { pid, grandchildPid } = await startChildWithGrandchild();
      const registry = tempRegistry();
      registry.add({ pid, command: 'definitely-not-node', startedAt: new Date().toISOString() });
      const { lines, logger } = collectingLogger();

      const killed = await reapOrphans({ registry, logger, graceMs: 200 });

      expect(killed).toBe(0);
      expect(registry.list()).toEqual([]);
      expect(lines.join('\n')).toContain('pid reused); not killed');
      expect(isAlive(pid)).toBe(true);
      expect(isAlive(grandchildPid)).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );
});
