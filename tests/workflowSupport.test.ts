import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { describe, expect, it, vi } from 'vitest';
import type { CommandRunner } from '../src/integrations/commandRunner.js';
import { SonarScanError } from '../src/integrations/errors.js';
import type { SonarClient } from '../src/integrations/sonarClient.js';
import type { ShiftLogger } from '../src/logging/shiftLogger.js';
import { createEffectsJournal } from '../src/state/effectsJournal.js';
import { advance, emptyContext, isStopped, parseItemContext, parseShiftItem, toJson } from '../src/workflow/context.js';
import { createRoleAgents, ROLE_AGENT_IDS } from '../src/workflow/roles.js';
import { createTestForgeTools, tirionKey } from '../src/workflow/testForgeRole.js';
import { createMutationInvoker, createScanInvoker, createTirionInvoker } from '../src/workflow/wiring.js';
import { createItemLedger } from '../src/state/itemLedger.js';
import { ITEM } from './helpers/shiftHarness.js';

function quietLogger(lines: string[] = []): ShiftLogger {
  return { log: (stage, id, message) => void lines.push(`${stage} ${id} ${message}`), heartbeat: vi.fn() };
}

const classification = {
  sonarTargetTests: ['src', 'test'],
  sonarTargetTestInclusions: ['**/*.test.ts'],
  sonarTargetSourceExclusions: ['**/*.test.ts'],
};

describe('workflow context', () => {
  it('validates the item a run starts with', () => {
    expect(parseShiftItem(ITEM)).toEqual(ITEM);
    expect(() => parseShiftItem(null)).toThrow(TypeError);
    expect(() => parseShiftItem({ ...ITEM, id: '' })).toThrow(/non-empty/);
    expect(() => parseShiftItem({ ...ITEM, complexity: 'x' })).toThrow(/numeric/);
  });

  it('validates a context read back from a checkpoint', () => {
    const ctx = emptyContext(ITEM);
    expect(parseItemContext(toJson(ctx))).toEqual(ctx);
    expect(() => parseItemContext('x')).toThrow(TypeError);
    expect(() => parseItemContext({ itemId: 1, file: 'a' })).toThrow(/itemId/);
    expect(() => parseItemContext({ itemId: 'a', file: 'a' })).toThrow(/arrays/);
    expect(() => parseItemContext({ itemId: 'a', file: 'a', issues: [], rounds: [] })).toThrow(/mutationRounds/);
  });

  it('knows when an item has stopped', () => {
    const ctx = emptyContext(ITEM);
    expect(isStopped(ctx)).toBe(false);
    expect(isStopped({ ...ctx, outcome: 'REFUSED' })).toBe(true);
    expect(isStopped({ ...ctx, quarantineReason: 'x' })).toBe(true);
  });

  it('advances the derived ledger idempotently and ignores a missing record', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gulaam-ledger-'));
    const ledger = createItemLedger({ dir, logger: quietLogger() });
    advance(ledger, 'none', 'BRANCH_READY');
    ledger.create({ id: 'a', file: 'a.ts', targetRepoPath: '/t', uncoveredLines: 1, complexity: 1, sonarIssueKeys: [] });
    advance(ledger, 'a', 'BRANCH_READY', { branch: 'b' });
    advance(ledger, 'a', 'BRANCH_READY', { attempts: 2 });
    advance(ledger, 'a', 'MERGED');
    expect(ledger.get('a')).toMatchObject({ stage: 'BRANCH_READY', branch: 'b', attempts: 2 });
  });
});

describe('roles', () => {
  it('declares four distinct named agents that are offered no tools', () => {
    const roles = createRoleAgents();
    const ids = Object.values(roles).map((role) => role.spec.id);
    expect(new Set(ids).size).toBe(4);
    expect(ids.sort()).toEqual(Object.values(ROLE_AGENT_IDS).sort());
    expect(roles.TESTFORGE.spec.name).toBe('TestForge');
    for (const role of Object.values(roles)) {
      expect(role.tools).toEqual([]);
    }
  });
});

describe('TestForge journal reuse', () => {
  function forgeDeps(runsDir: string, tirion: ReturnType<typeof vi.fn>) {
    const logger = quietLogger();
    const journal = createEffectsJournal({ path: join(runsDir, 'effects.jsonl'), logger });
    const ledger = createItemLedger({ dir: join(runsDir, 'items'), logger });
    const github = {
      commit: vi.fn(async () => undefined),
      prepareBranch: vi.fn(async () => 'b'),
    };
    return {
      journal,
      deps: {
        logger,
        ledger,
        journal,
        github: github as never,
        tirion: tirion as never,
        tirionCap: () => 10,
        config: {
          targetRepoPath: '/t',
          targetBaseBranch: 'main',
          targetExcludeGlobs: [],
          tirionProviderProfile: '',
          tirionBaseModel: '',
          tirionTimeoutSeconds: 5,
          runMode: 'real' as const,
        },
        runsDir,
      },
    };
  }

  it('does not call Tirion again when its round is already journalled', async () => {
    const runsDir = mkdtempSync(join(tmpdir(), 'gulaam-forge-'));
    const tirion = vi.fn();
    const { journal, deps } = forgeDeps(runsDir, tirion);
    journal.record(tirionKey(ITEM.id, 1), { attempt: 1, status: 'success', sessionId: 's1', requests: 4, reason: 'success' });
    const tools = createTestForgeTools(deps);
    const out = await tools.write.execute({ ctx: toJson(emptyContext(ITEM)) } as never, {} as never);
    expect(tirion).not.toHaveBeenCalled();
    expect(out).toMatchObject({ rounds: [{ attempt: 1, sessionId: 's1' }] });
  });

  it('reuses the result file of a Tirion call that finished before a crash', async () => {
    const runsDir = mkdtempSync(join(tmpdir(), 'gulaam-forge-'));
    const tirion = vi.fn();
    const { deps } = forgeDeps(runsDir, tirion);
    const file = join(runsDir, 'tirion', `${encodeURIComponent(ITEM.id)}-1.json`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({ session_id: 'late', exit_code: 0, exit_classification: 'success', outcome: { status: 'completed' } }),
    );
    const out = await createTestForgeTools(deps).write.execute({ ctx: toJson(emptyContext(ITEM)) } as never, {} as never);
    expect(tirion).not.toHaveBeenCalled();
    expect(out).toMatchObject({ rounds: [{ sessionId: 'late' }] });
  });

  it('ignores a truncated result file and calls Tirion', async () => {
    const runsDir = mkdtempSync(join(tmpdir(), 'gulaam-forge-'));
    const tirion = vi.fn(async () => ({ status: 'failed', reason: 'exit_1', exitCode: 1, attempts: 1 }));
    const { deps } = forgeDeps(runsDir, tirion);
    const file = join(runsDir, 'tirion', `${encodeURIComponent(ITEM.id)}-1.json`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '{"session_id":');
    const out = await createTestForgeTools(deps).write.execute({ ctx: toJson(emptyContext(ITEM)) } as never, {} as never);
    expect(tirion).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ quarantineReason: 'tirion-failed: exit_1' });
  });
});

describe('wiring', () => {
  const ok = { code: 0, stdout: '', stderr: '' };

  it('runs the mutation check in the target for the item file', async () => {
    const run = vi.fn<CommandRunner>(async () => ({ code: 1, stdout: '', stderr: 'tests fail' }));
    const result = await createMutationInvoker(run, { targetRepoPath: '/t', minMutationScore: 70, strykerTimeoutMinutes: 30 })('src/a.ts');
    expect(result).toMatchObject({ pass: false, reason: 'tests-failed' });
    expect(run).toHaveBeenCalledWith('npx', ['vitest', 'run'], expect.objectContaining({ cwd: '/t' }));
  });

  it('passes STRYKER_TIMEOUT_MINUTES to Stryker as milliseconds', async () => {
    const run = vi.fn<CommandRunner>(async (_cmd, args) => ({ code: args[0] === 'vitest' ? 0 : -1, stdout: '', stderr: 'boom' }));
    await createMutationInvoker(run, { targetRepoPath: '/t', minMutationScore: 70, strykerTimeoutMinutes: 45 })('src/a.ts');
    expect(run).toHaveBeenLastCalledWith('npx', expect.arrayContaining(['stryker']), expect.objectContaining({ timeoutMs: 2_700_000 }));
  });

  it('adapts runTirion into an invoker', async () => {
    const invoke = createTirionInvoker({
      spawn: () => {
        throw new Error('spawn is not expected to be reached');
      },
    });
    await expect(
      invoke({ targetRepoPath: '/t', prompt: 'p', resultFile: join(mkdtempSync(join(tmpdir(), 'gulaam-tirion-')), 'x.json'), timeoutSeconds: 1, maxModelRequests: 1 }),
    ).rejects.toThrow();
  });

  it('scans after a coverage run and waits for the task', async () => {
    const calls: string[][] = [];
    const run: CommandRunner = async (_cmd, args) => {
      calls.push([...args]);
      return ok;
    };
    const waitForTask = vi.fn(async () => undefined);
    const dir = mkdtempSync(join(tmpdir(), 'gulaam-scan-'));
    mkdirSync(join(dir, '.scannerwork'));
    writeFileSync(join(dir, '.scannerwork', 'report-task.txt'), 'ceTaskId=AX-9\n');
    const scan = createScanInvoker(
      run,
      { waitForTask } as Pick<SonarClient, 'waitForTask'>,
      {
        targetRepoPath: dir,
        sonarHostUrl: 'https://sonar.test',
        sonarToken: 'test-token-placeholder',
        sonarTargetOrg: 'o',
        sonarTargetProjectKey: 'p',
        ...classification,
      },
    );
    expect(await scan({ pullRequest: { key: '5', branch: 'b', base: 'main' } })).toBe('AX-9');
    expect(calls[0]).toContain('--coverage');
    expect(calls[1]).toContain('-Dsonar.pullrequest.key=5');
    // the temp target has neither src/ nor test/, so no sonar.tests is passed (the scanner fails on a missing directory)
    expect(calls[1]?.some((arg) => arg.startsWith('-Dsonar.tests='))).toBe(false);
    expect(waitForTask).toHaveBeenCalledWith('AX-9', {});
  });

  it('refuses to scan when the coverage run fails', async () => {
    const run: CommandRunner = async () => ({ code: 2, stdout: '', stderr: '' });
    const scan = createScanInvoker(run, { waitForTask: vi.fn() }, {
      targetRepoPath: '/t',
      sonarHostUrl: 'https://sonar.test',
      sonarToken: 'test-token-placeholder',
      sonarTargetOrg: 'o',
      sonarTargetProjectKey: 'p',
      ...classification,
    });
    await expect(scan({})).rejects.toThrow(SonarScanError);
  });
});
