import { beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'fs';
import { existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createQuarantineMemory } from '../src/state/quarantineMemory.js';
import {
  FILE,
  ITEM,
  newWorld,
  PR_BODY_TEXT,
  infrastructureFailure,
  mutationResult,
  readEffectKeys,
  readLedgerStage,
  runUntilDone,
  startProcess,
  type World,
} from './helpers/shiftHarness.js';

beforeAll(() => {
  // Omega seals its run store with a per-user key; keep it inside the test's own temp directory.
  process.env.OMEGA_HOME = mkdtempSync(join(tmpdir(), 'gulaam-omega-home-'));
});

function logsContaining(world: World, text: string): string[] {
  return world.logs.filter((line) => line.includes(text));
}

interface Snapshot {
  context: unknown;
  ledgerStage: string | undefined;
  tirionAttempts: number[];
  commits: string[];
  pushes: string[];
  prs: number;
  merges: number[];
  labels: number[];
  comments: number;
  scans: string[];
  branchDeletes: string[];
  mutationCalls: number;
  effects: string[];
}

async function finish(world: World): Promise<{ snapshot: Snapshot; restarts: number }> {
  const { result, restarts } = await runUntilDone(world);
  if (result.status === 'failed') {
    throw new Error(result.error);
  }
  if (result.status === 'interrupted') {
    throw new Error(`interrupted: ${result.reason}`);
  }
  return {
    restarts,
    snapshot: {
      context: result.context,
      ledgerStage: readLedgerStage(world),
      tirionAttempts: world.tirionCalls.map((call) => call.attempt),
      commits: world.commits,
      pushes: world.pushes,
      prs: world.prs.length,
      merges: world.merges,
      labels: world.labels,
      comments: world.comments.length,
      scans: world.scans,
      branchDeletes: world.branchDeletes,
      mutationCalls: world.mutationCalls,
      effects: readEffectKeys(world).sort(),
    },
  };
}

function retryWorld(): World {
  return newWorld({ mutations: [mutationResult(false, 40, 2), mutationResult(true, 85)] });
}

function quarantineWorld(): World {
  return newWorld({ mutations: [mutationResult(false, 40, 2), mutationResult(false, 50, 1)] });
}

function refusedWorld(): World {
  return newWorld({ gate: { status: 'ERROR', newIssues: 0, conditions: [{ metric: 'new_coverage', status: 'ERROR', actualValue: '40', errorThreshold: '80' }] } });
}

describe('shift workflow paths', () => {
  it('reads the coverage once, after the base branch re-scan of a merged item, and at no other point', async () => {
    const world = newWorld();
    await finish(world);

    expect(world.coverageReadings).toEqual([`after-merge:${ITEM.id} after scans pr-12,base`]);
  });

  it('reads no coverage when the item is refused at the gate, quarantined, or refused because the Sonar scan failed', async () => {
    const refused = refusedWorld();
    await finish(refused);
    const quarantined = quarantineWorld();
    await finish(quarantined);
    const scanFails = newWorld({ scanFails: true });
    await finish(scanFails);

    expect(refused.coverageReadings).toEqual([]);
    expect(quarantined.coverageReadings).toEqual([]);
    expect(scanFails.coverageReadings).toEqual([]);
  });

  it('happy path: Scout to MERGED, Sonar passes before the merge, then the base branch is re-scanned', async () => {
    const world = newWorld();
    const { snapshot, restarts } = await finish(world);
    expect(restarts).toBe(0);
    expect(snapshot.context).toMatchObject({ outcome: 'MERGED', merged: true, prNumber: 12, mutationRounds: 1 });
    expect(snapshot.ledgerStage).toBe('MERGED');
    expect(snapshot.tirionAttempts).toEqual([1]);
    expect(snapshot.commits).toEqual(['tests-r1']);
    expect(snapshot.pushes).toHaveLength(1);
    expect(snapshot.merges).toEqual([12]);
    expect(world.events).toEqual(['scan:pr', 'gate', 'merge', 'scan:base']);
    expect(world.bodyCalls).toBe(1);
    expect(world.prBodies[0]).toContain(PR_BODY_TEXT);
    expect(world.prBodies[0]).toMatch(/Tirion-session: sess-1\s*$/);
  });

  it('logs every handoff between the four roles', async () => {
    const world = newWorld();
    await finish(world);
    expect(logsContaining(world, '→ [TESTFORGE]').some((line) => line.startsWith('SCOUT '))).toBe(true);
    expect(logsContaining(world, '→ [MUTATIONJUDGE]').some((line) => line.startsWith('TESTFORGE '))).toBe(true);
    expect(logsContaining(world, '→ [GATEKEEPER]').some((line) => line.startsWith('MUTATIONJUDGE '))).toBe(true);
  });

  it('briefs Tirion with the file and its open Sonar issues', async () => {
    const world = newWorld();
    await finish(world);
    const prompt = world.tirionCalls[0]?.prompt ?? '';
    expect(prompt).toContain(FILE);
    expect(prompt).toContain('Remove this unused variable');
  });

  it('retry path: one retry with the surviving mutants, then merged', async () => {
    const world = retryWorld();
    const { snapshot } = await finish(world);
    expect(snapshot.context).toMatchObject({ outcome: 'MERGED', mutationRounds: 2 });
    expect(snapshot.tirionAttempts).toEqual([1, 2]);
    expect(snapshot.commits).toEqual(['tests-r1', 'tests-r2']);
    expect(world.tirionCalls[1]?.prompt).toContain('was mutated to');
    expect(snapshot.mutationCalls).toBe(2);
    expect(logsContaining(world, '2 surviving mutants sent back for the one Tirion retry')).toHaveLength(1);
  });

  it('a Stryker timeout is run again in place, spends no Tirion retry, and merges when the rerun passes', async () => {
    const world = newWorld({ mutations: [infrastructureFailure('stryker-timeout'), mutationResult(true, 85)] });
    const { snapshot } = await finish(world);
    expect(snapshot.context).toMatchObject({ outcome: 'MERGED', mutationRounds: 1 });
    expect(snapshot.tirionAttempts).toEqual([1]);
    expect(snapshot.commits).toEqual(['tests-r1']);
    expect(snapshot.mutationCalls).toBe(2);
    expect(logsContaining(world, 'running Stryker once more in place')).toHaveLength(1);
  });

  it('two Stryker timeouts end the item DEFERRED: no Tirion retry, nothing pushed, not quarantined', async () => {
    const world = newWorld({ mutations: [infrastructureFailure('stryker-timeout'), infrastructureFailure('stryker-timeout')] });
    const { snapshot } = await finish(world);
    expect(snapshot.context).toMatchObject({ outcome: 'DEFERRED', deferral: 'mutation', reason: expect.stringContaining('stryker-timeout') });
    expect(snapshot.ledgerStage).not.toBe('QUARANTINED');
    expect(snapshot.tirionAttempts).toEqual([1]);
    expect(snapshot.commits).toEqual(['tests-r1']);
    expect(snapshot.mutationCalls).toBe(2);
    expect(snapshot.pushes).toEqual([]);
    expect(snapshot.prs).toBe(0);
    expect(snapshot.scans).toEqual([]);
    expect(snapshot.branchDeletes).toEqual([]);
    expect(logsContaining(world, 'DEFERRED (tests stay committed on the local branch')).toHaveLength(1);
    expect(await startProcess(world).selectItems(3)).not.toEqual([]);
  });

  it.each(['stryker-failed', 'report-missing'] as const)(
    'a %s failure is infrastructure: DEFERRED straight away, no in-place rerun, no Tirion retry',
    async (reason) => {
      const world = newWorld({ mutations: [infrastructureFailure(reason)] });
      const { snapshot } = await finish(world);
      expect(snapshot.context).toMatchObject({ outcome: 'DEFERRED' });
      expect(snapshot.tirionAttempts).toEqual([1]);
      expect(snapshot.mutationCalls).toBe(1);
      expect(snapshot.branchDeletes).toEqual([]);
    },
  );

  it('a Stryker timeout in the retry round also defers instead of quarantining', async () => {
    const world = newWorld({
      mutations: [mutationResult(false, 40, 2), infrastructureFailure('stryker-timeout'), infrastructureFailure('stryker-timeout')],
    });
    const { snapshot } = await finish(world);
    expect(snapshot.context).toMatchObject({ outcome: 'DEFERRED' });
    expect(snapshot.tirionAttempts).toEqual([1, 2]);
    expect(snapshot.branchDeletes).toEqual([]);
  });

  it('quarantine path: two failed mutation rounds revert the branch, quarantine the file and open no PR', async () => {
    const world = quarantineWorld();
    const { snapshot } = await finish(world);
    expect(snapshot.context).toMatchObject({ outcome: 'QUARANTINED' });
    expect(snapshot.ledgerStage).toBe('QUARANTINED');
    expect(snapshot.tirionAttempts).toEqual([1, 2]);
    expect(snapshot.branchDeletes).toEqual(['gulaam/harden-src-sdk-events']);
    expect(snapshot.pushes).toEqual([]);
    expect(snapshot.prs).toBe(0);
    expect(snapshot.scans).toEqual([]);
    expect(world.mergeCalls).toBe(0);
    expect(world.bodyCalls).toBe(0);
  });

  it('a quarantined file is skipped by Scout in later cycles and its item is never run again', async () => {
    const world = quarantineWorld();
    await finish(world);
    const process2 = startProcess(world);
    expect(await process2.selectItems(5)).toEqual([]);
    const again = await process2.runItem(ITEM);
    expect(again.status).toBe('skipped');
    expect(world.tirionCalls).toHaveLength(2);
    expect(logsContaining(world, 'skipped (checkpoint)')).toHaveLength(1);
  });

  it('a Tirion failure quarantines the file after reverting', async () => {
    const world = newWorld({ tirionStatus: 'failed' });
    const { snapshot } = await finish(world);
    expect(snapshot.context).toMatchObject({ outcome: 'QUARANTINED' });
    expect(snapshot.tirionAttempts).toEqual([1]);
    expect(snapshot.mutationCalls).toBe(0);
  });

  it('commits a round that only touched test files', async () => {
    const world = newWorld({ pending: ['tests/events.test.ts', 'test/helpers/x.ts', 'src/sdk/events.spec.ts'] });
    const { snapshot } = await finish(world);
    expect(snapshot.context).toMatchObject({ outcome: 'MERGED' });
    expect(snapshot.commits).toEqual(['tests-r1']);
  });

  it.each([
    ['a source edit', ['tests/events.test.ts', 'src/sdk/events.ts']],
    ['a new non-test file', ['src/sdk/extra.ts']],
    ['a deleted source file', ['src/sdk/events.ts']],
    ['a renamed source file (old and new path)', ['src/sdk/events.ts', 'tests/events.test.ts', 'docs/events.md']],
  ])('%s: nothing is committed, pushed or merged; the item is quarantined and reverted', async (_name, pending) => {
    const world = newWorld({ pending });
    const { snapshot } = await finish(world);
    expect(snapshot.context).toMatchObject({ outcome: 'QUARANTINED' });
    expect(snapshot.commits).toEqual([]);
    expect(snapshot.pushes).toEqual([]);
    expect(snapshot.prs).toBe(0);
    expect(snapshot.merges).toEqual([]);
    expect(snapshot.mutationCalls).toBe(0);
    expect(snapshot.branchDeletes).toEqual(['gulaam/harden-src-sdk-events']);
    const reason = (snapshot.context as { reason: string }).reason;
    expect(reason).toContain('tirion-failed: changed non-test files:');
    expect(reason).toContain(pending.find((path) => !path.includes('test'))!);
    expect(reason).not.toContain('tests/events.test.ts');
    expect(logsContaining(world, 'rejected, nothing committed')).toHaveLength(1);
  });

  it('names at most five non-test files and counts the rest', async () => {
    const pending = Array.from({ length: 8 }, (_, index) => `src/f${index}.ts`);
    const { snapshot } = await finish(newWorld({ pending }));
    const reason = (snapshot.context as { reason: string }).reason;
    expect(reason).toContain('src/f4.ts');
    expect(reason).not.toContain('src/f5.ts');
    expect(reason).toContain('(+3 more)');
  });

  it('a deferred Tirion (connection lost) is not quarantined and starts afresh in a later cycle', async () => {
    const world = newWorld({ tirionStatus: 'deferred' });
    const first = await startProcess(world).runItem(ITEM);
    expect(first).toMatchObject({ status: 'completed', context: { outcome: 'DEFERRED', deferral: 'provider' } });
    expect(world.mutationCalls).toBe(0);
    world.tirionStatus = 'success';
    const second = await startProcess(world).runItem(ITEM);
    expect(second).toMatchObject({ status: 'completed', context: { outcome: 'MERGED' } });
    expect(world.tirionCalls).toHaveLength(2);
  });

  it('Sonar gate ERROR: REFUSED, labelled needs-human, commented, never merged', async () => {
    const world = refusedWorld();
    const { snapshot } = await finish(world);
    expect(snapshot.context).toMatchObject({ outcome: 'REFUSED' });
    expect(snapshot.ledgerStage).toBe('REFUSED');
    expect(world.mergeCalls).toBe(0);
    expect(snapshot.merges).toEqual([]);
    expect(snapshot.labels).toEqual([12]);
    expect(snapshot.comments).toBe(1);
    expect(world.comments[0]).toContain('new_coverage=40');
    expect(snapshot.scans).toEqual(['pr-12']);
  });

  it('gate OK but new issues > 0: REFUSED, never merged', async () => {
    const world = newWorld({ gate: { status: 'OK', newIssues: 2, conditions: [] } });
    const { snapshot } = await finish(world);
    expect(snapshot.context).toMatchObject({ outcome: 'REFUSED' });
    expect(world.mergeCalls).toBe(0);
    expect(world.comments[0]).toContain('2 new issues');
  });

  it('a Sonar scan failure refuses instead of merging unverified', async () => {
    const world = newWorld({ scanFails: true });
    const { snapshot } = await finish(world);
    expect(snapshot.context).toMatchObject({ outcome: 'REFUSED' });
    expect(world.mergeCalls).toBe(0);
    expect(world.comments[0]).toContain('Sonar analysis did not complete');
  });

  it('RUN_MODE=local stops after the verified local commit: no push, PR, Sonar or merge', async () => {
    const world = newWorld({ local: true });
    const { snapshot } = await finish(world);
    expect(snapshot.context).toMatchObject({ outcome: 'LOCAL_ONLY' });
    expect(snapshot.commits).toEqual(['tests-r1']);
    expect(snapshot.pushes).toEqual([]);
    expect(snapshot.scans).toEqual([]);
    expect(world.mergeCalls).toBe(0);
    expect(await startProcess(world).selectItems(3)).toEqual([]);
  });

  it('Scout lists a fresh file once and honours the limit', async () => {
    const world = newWorld();
    const items = await startProcess(world).selectItems(1);
    expect(items).toEqual([{ id: 'src-sdk-events', file: FILE, uncoveredLines: 12, uncoveredConditions: 3, complexity: 9 }]);
    expect(await startProcess(world).selectItems(0)).toEqual([]);
  });

  it('a merged item is skipped by Scout and by the workflow afterwards', async () => {
    const world = newWorld();
    await finish(world);
    const next = startProcess(world);
    expect(await next.selectItems(3)).toEqual([]);
    expect((await next.runItem(ITEM)).status).toBe('skipped');
    expect(world.tirionCalls).toHaveLength(1);
  });
});

const HAPPY_POINTS = [
  'scout',
  'branch',
  'tirion-after',
  'commit-before:tests-r1',
  'commit-after:tests-r1',
  'mutation',
  'push-after',
  'pr-after',
  'scan',
  'gate',
  'merge-after',
  'rescan',
];
const RETRY_POINTS = [
  'mutation',
  'tirion-retry-after',
  'commit-before:tests-r2',
  'commit-after:tests-r2',
  'mutation-retry',
  'pr-after',
  'merge-after',
];
const QUARANTINE_POINTS = ['tirion-after', 'mutation-retry', 'revert'];
const REFUSED_POINTS = ['scan', 'gate'];

async function assertCrashSafe(make: () => World, points: string[]): Promise<void> {
  const baselineWorld = make();
  const baseline = await finish(baselineWorld);
  for (const point of points) {
    const world = make();
    world.crashes = [point];
    const crashed = await finish(world);
    expect(crashed.restarts, `crash at ${point} fired once`).toBe(1);
    expect(crashed.snapshot, `final state after a crash at ${point}`).toEqual(baseline.snapshot);
    const keys = readEffectKeys(world);
    expect(new Set(keys).size, `no duplicate effects after a crash at ${point}`).toBe(keys.length);
    expect(world.tirionCalls.length, `one Tirion call per attempt after a crash at ${point}`).toBe(
      baselineWorld.tirionCalls.length,
    );
    expect(world.bodyCalls).toBe(baselineWorld.bodyCalls);
  }
}

describe('crash at every stage boundary, then resume over the same runs/ directory', () => {
  it('happy path', async () => {
    await assertCrashSafe(() => newWorld(), HAPPY_POINTS);
  }, 120_000);

  it('retry path', async () => {
    await assertCrashSafe(retryWorld, RETRY_POINTS);
  }, 120_000);

  it('quarantine path', async () => {
    await assertCrashSafe(quarantineWorld, QUARANTINE_POINTS);
  }, 120_000);

  it('refused path', async () => {
    await assertCrashSafe(refusedWorld, REFUSED_POINTS);
  }, 120_000);

  it('survives several crashes in a row', async () => {
    const baseline = await finish(newWorld());
    const world = newWorld();
    world.crashes = ['branch', 'tirion-after', 'mutation', 'pr-after', 'gate', 'merge-after'];
    const crashed = await finish(world);
    expect(crashed.restarts).toBe(6);
    expect(crashed.snapshot).toEqual(baseline.snapshot);
  }, 120_000);

  it('resume logs where it continues, and a finished item logs skipped (checkpoint)', async () => {
    const world = newWorld();
    world.crashes = ['gate'];
    await runUntilDone(world);
    expect(logsContaining(world, 'resuming from Omega checkpoint')).toHaveLength(1);
    expect(logsContaining(world, 'workflow stopped at')).toHaveLength(1);
    expect((await startProcess(world).runItem(ITEM)).status).toBe('skipped');
    expect(logsContaining(world, 'skipped (checkpoint)')).toHaveLength(1);
  });
});

describe('resume on the right branch', () => {
  const OTHER = 'gulaam/harden-other-item';
  const OWN = 'gulaam/harden-src-sdk-events';

  async function crashAt(world: World, point: string): Promise<void> {
    world.crashes = [point];
    expect((await startProcess(world).runItem(ITEM)).status).toBe('failed');
  }

  it('a resume at verify with another item\'s branch checked out ends on the item\'s own branch and sees its files', async () => {
    const world = newWorld({ branchFiles: { [OTHER]: ['src/other.ts'] } });
    await crashAt(world, 'mutation');
    world.branches.push(OTHER);
    world.currentBranch = OTHER;
    const { result } = await runUntilDone(world);
    expect(result.status).toBe('completed');
    expect(world.gateBranches).toEqual([OWN]);
    expect(world.gateChanged).toEqual([[FILE, 'tests/events.test.ts']]);
    expect(logsContaining(world, `checked out ${OWN} before continuing`)).toHaveLength(1);
  });

  it('does nothing when the item\'s branch is already checked out', async () => {
    const world = newWorld();
    await crashAt(world, 'mutation');
    await runUntilDone(world);
    expect(logsContaining(world, 'before continuing')).toHaveLength(0);
  });

  it('a branch that no longer exists is logged and the step continues where it is', async () => {
    const world = newWorld();
    await crashAt(world, 'mutation');
    world.branches = ['main'];
    world.currentBranch = 'main';
    const { result } = await runUntilDone(world);
    expect(result.status).toBe('completed');
    expect(world.currentBranch).toBe('main');
    expect(logsContaining(world, 'no longer exists')).not.toHaveLength(0);
  });
});

describe('Scout resumes unfinished items first', () => {
  const OTHER_FILE = 'src/sdk/other.ts';

  it('puts the half-done item before higher-scoring new files and says so in the SCOUT line', async () => {
    const world = newWorld();
    await (async () => {
      world.crashes = ['branch'];
      await startProcess(world).runItem(ITEM);
    })();
    world.uncovered = [
      { path: OTHER_FILE, uncoveredLines: 90, uncoveredConditions: 9, complexity: 9, score: 900 },
      { path: FILE, uncoveredLines: 12, uncoveredConditions: 3, complexity: 9, score: 135 },
    ];
    world.logs.length = 0;
    const picked = await startProcess(world).selectItems(2);
    expect(picked.map((item) => item.file)).toEqual([FILE, OTHER_FILE]);
    const lines = logsContaining(world, 'selected ');
    expect(lines[0]).toContain('resuming unfinished item');
    expect(lines[1]).not.toContain('resuming unfinished item');
  });

  it('keeps the skip rules: a finished item is not picked and an unfinished file Sonar no longer lists is ignored', async () => {
    const world = newWorld();
    await finish(world);
    world.uncovered = [{ path: OTHER_FILE, uncoveredLines: 5, uncoveredConditions: 1, complexity: 2, score: 10 }];
    const picked = await startProcess(world).selectItems(3);
    expect(picked.map((item) => item.file)).toEqual([OTHER_FILE]);
    expect(logsContaining(world, 'resuming unfinished item')).toHaveLength(0);
  });
});

describe('a stop request ends a child mid-step', () => {
  const tirionKey = (attempt: number): string => `${ITEM.id}:tirion:r${attempt}`;

  function effectKeysOf(world: World): string[] {
    return existsSync(join(world.runsDir, 'effects.jsonl')) ? readEffectKeys(world) : [];
  }

  /** Runs the item until a stop interrupts it, and checks nothing was recorded that a later start would trust. */
  async function stopped(world: World): Promise<void> {
    const result = await startProcess(world).runItem(ITEM);
    expect(result.status).toBe('interrupted');
    expect(logsContaining(world, 'interrupted at')).toHaveLength(1);
    expect(logsContaining(world, 'REFUSED')).toEqual([]);
    expect(logsContaining(world, 'QUARANTINED')).toEqual([]);
    expect(world.labels).toEqual([]);
    expect(world.comments).toEqual([]);
    expect(world.mergeCalls).toBe(0);
    expect(await createQuarantineMemory({ dir: join(world.runsDir, 'memory') }).isQuarantined(FILE)).toBe(false);
    const stage = existsSync(join(world.runsDir, 'items', `${encodeURIComponent(ITEM.id)}.json`)) ? readLedgerStage(world) : undefined;
    expect(stage).not.toBe('QUARANTINED');
    expect(stage).not.toBe('REFUSED');
  }

  async function resumed(world: World): Promise<Awaited<ReturnType<typeof runUntilDone>>> {
    const done = await runUntilDone(world);
    expect(done.restarts).toBe(0);
    expect(done.result.status).toBe('completed');
    if (done.result.status === 'completed') {
      expect(done.result.context).toMatchObject({ outcome: 'MERGED', merged: true });
    }
    expect(readLedgerStage(world)).toBe('MERGED');
    const keys = effectKeysOf(world);
    expect(new Set(keys).size).toBe(keys.length);
    return done;
  }

  it('during a Tirion round: the round is not journalled, the file is not quarantined, and the next start repeats the round', async () => {
    const world = newWorld({ interrupts: ['tirion-start'] });
    await stopped(world);
    expect(effectKeysOf(world)).not.toContain(tirionKey(1));
    expect(world.tirionCalls.map((call) => call.attempt)).toEqual([1]);

    await resumed(world);
    expect(world.tirionCalls.map((call) => call.attempt)).toEqual([1, 1]);
    expect(effectKeysOf(world).filter((key) => key === tirionKey(1))).toHaveLength(1);
    expect(logsContaining(world, 'resuming from Omega checkpoint')).toHaveLength(1);
  });

  it('during the Tirion retry round: round 1 stays journalled, round 2 is not, nothing is quarantined', async () => {
    const world = retryWorld();
    world.interrupts = ['tirion-retry-start'];
    await stopped(world);
    expect(effectKeysOf(world)).toContain(tirionKey(1));
    expect(effectKeysOf(world)).not.toContain(tirionKey(2));

    await resumed(world);
    expect(world.tirionCalls.map((call) => call.attempt)).toEqual([1, 2, 2]);
  });

  it('during the first mutation check (Vitest or Stryker): the one Tirion retry is not spent', async () => {
    const world = newWorld({ interrupts: ['mutation'] });
    await stopped(world);
    expect(world.tirionCalls.map((call) => call.attempt)).toEqual([1]);
    expect(world.mutationCalls).toBe(0);

    const { result } = await resumed(world);
    expect(world.tirionCalls.map((call) => call.attempt)).toEqual([1]);
    expect(world.mutationCalls).toBe(1);
    expect(result.status === 'completed' && result.context.mutationRounds).toBe(1);
    expect(logsContaining(world, 'effect_already_applied key=src-sdk-events:tirion:r1')).toHaveLength(0);
  });

  it('during the mutation check after the retry: no quarantine, no revert, and the next start judges the retry', async () => {
    const world = retryWorld();
    world.interrupts = ['mutation-retry'];
    await stopped(world);
    expect(world.branchDeletes).toEqual([]);
    expect(world.mutationCalls).toBe(1);

    await resumed(world);
    expect(world.tirionCalls.map((call) => call.attempt)).toEqual([1, 2]);
    expect(world.mutationCalls).toBe(2);
    expect(world.branchDeletes).toEqual([]);
  });

  it('during the Sonar scan: no REFUSED, no label, no comment, and the next start scans again and merges', async () => {
    const world = newWorld({ interrupts: ['scan'] });
    await stopped(world);
    expect(readLedgerStage(world)).toBe('PR_SYNCED');
    expect(world.prs).toHaveLength(1);
    expect(world.scans).toEqual([]);

    await resumed(world);
    expect(world.prs).toHaveLength(1);
    expect(world.pushes).toHaveLength(1);
    expect(world.merges).toEqual([12]);
    expect(world.events).toEqual(['scan:pr', 'gate', 'merge', 'scan:base']);
  });

  it('a scan that really fails (no stop requested) is still REFUSED', async () => {
    const world = newWorld({ scanFails: true });
    const { result } = await runUntilDone(world);
    expect(result.status === 'completed' && result.context.outcome).toBe('REFUSED');
  });
});
