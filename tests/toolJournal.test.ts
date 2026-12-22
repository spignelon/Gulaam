import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { FileOmegaDurableTaskJournalStore, type ToolDefinition } from '@future-agi/omega-core';
import { buildShiftWorkflow, toolJournalPath, toolJournalRunId } from '../src/workflow/shiftWorkflow.js';
import type { WorkflowDeps } from '../src/workflow/types.js';
import { ITEM, newWorld, runUntilDone, type World } from './helpers/shiftHarness.js';

const ABSENT_CODE = 'OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT';
/** Every tool node of the shift graph: scout, branch, write, commit, verify, retry, commit_retry, verify_retry, quarantine, brief, open_pr, scan, gate, merge, rescan. */
const TOOL_NODE_COUNT = 15;

beforeAll(() => {
  // Omega seals its run store with a per-user key; keep it inside the test's own temp directory.
  process.env.OMEGA_HOME = mkdtempSync(join(tmpdir(), 'gulaam-omega-home-'));
});

let warningCodes: string[] = [];
const onWarning = (warning: Error): void => {
  warningCodes.push((warning as NodeJS.ErrnoException).code ?? warning.name);
};

beforeEach(() => {
  warningCodes = [];
  process.on('warning', onWarning);
});

afterEach(() => {
  process.off('warning', onWarning);
});

/** process.emitWarning delivers on a later tick: let it land before asserting on what was captured. */
async function settleWarnings(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

async function journalRecords(world: World) {
  const store = new FileOmegaDurableTaskJournalStore(toolJournalPath(world.runsDir));
  return store.list({ taskId: toolJournalRunId(ITEM.id) });
}

function shiftTools(): ToolDefinition[] {
  return buildShiftWorkflow({} as WorkflowDeps).tools;
}

describe('the Omega tool journal', () => {
  it('the warning capture sees an Omega-style process warning (control)', async () => {
    process.emitWarning('control', { code: 'GULAAM_CONTROL' });
    await settleWarnings();
    expect(warningCodes).toContain('GULAAM_CONTROL');
  });

  it('is a file journal under runs/omega/ keyed by a run id derived from the item thread', async () => {
    const world = newWorld();
    await runUntilDone(world);
    expect(toolJournalPath(world.runsDir)).toBe(join(world.runsDir, 'omega', 'tool-journal.json'));
    expect(existsSync(toolJournalPath(world.runsDir))).toBe(true);
    expect(toolJournalRunId(ITEM.id)).toBe(toolJournalRunId(ITEM.id));
    expect(toolJournalRunId(ITEM.id)).toContain(`item-${ITEM.id}`);
    expect(toolJournalRunId('another-item')).not.toBe(toolJournalRunId(ITEM.id));
    const records = await journalRecords(world);
    expect(records).toHaveLength(TOOL_NODE_COUNT);
    expect(records.every((record) => record.status === 'succeeded' && record.stepKind === 'activity')).toBe(true);
    await settleWarnings();
    expect(warningCodes).not.toContain(ABSENT_CODE);
  }, 60_000);

  it.each([['mutation'], ['gate'], ['tirion-after']])(
    'a crash mid tool step (%s) resumes without re-running finished steps and without the absent-journal warning',
    async (point) => {
      const baselineWorld = newWorld();
      await runUntilDone(baselineWorld);
      const world = newWorld();
      world.crashes = [point];
      const { result, restarts } = await runUntilDone(world);
      expect(restarts).toBe(1);
      expect(result).toMatchObject({ status: 'completed', context: { outcome: 'MERGED' } });
      expect(world.tirionCalls).toHaveLength(baselineWorld.tirionCalls.length);
      expect(world.mutationCalls).toBe(baselineWorld.mutationCalls);
      expect(world.pushes).toEqual(baselineWorld.pushes);
      expect(world.merges).toEqual(baselineWorld.merges);
      const records = await journalRecords(world);
      const unfinished = records.filter((record) => record.status !== 'succeeded');
      expect(unfinished.length).toBeLessThanOrEqual(1);
      expect(unfinished.every((record) => record.status === 'started' || record.status === 'failed')).toBe(true);
      expect(records.filter((record) => record.status === 'succeeded').length).toBeGreaterThanOrEqual(TOOL_NODE_COUNT - 1);
      await settleWarnings();
      expect(warningCodes).not.toContain(ABSENT_CODE);
    },
    60_000,
  );
});

describe('tool annotations', () => {
  it('every tool step is annotated read-only or idempotent', () => {
    const tools = shiftTools();
    expect(tools).toHaveLength(TOOL_NODE_COUNT);
    for (const definition of tools) {
      expect(definition.annotations, `${definition.name} has annotations`).toBeDefined();
      expect(definition.annotations?.idempotent, `${definition.name} is idempotent`).toBe(true);
    }
  });

  it('only the PR-body brief is read-only; every step that writes is marked as not read-only', () => {
    const readOnly = shiftTools()
      .filter((definition) => definition.annotations?.readOnly === true)
      .map((definition) => definition.name);
    expect(readOnly).toEqual(['gatekeeper_brief']);
    for (const definition of shiftTools().filter((candidate) => candidate.name !== 'gatekeeper_brief')) {
      expect(definition.annotations?.readOnly, `${definition.name} is not read-only`).toBe(false);
    }
  });
});
