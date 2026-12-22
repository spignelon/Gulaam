import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as omegaCore from '@future-agi/omega-core';
import {
  createWorkflowCheckpointer,
  defineWorkflow,
  FileWorkflowRunStore,
  inputStep,
  outputStep,
  toolStep,
  type JsonObject,
  type ToolDefinition,
} from '@future-agi/omega-core';
import { createOmega, tool } from '@future-agi/omega-sdk';
import { markFailedRunResumable, RESUME_MARKER_KEY } from '../src/workflow/omegaResume.js';

beforeAll(() => {
  // Omega seals its run store with a per-user key; keep it inside the test's own temp directory.
  process.env.OMEGA_HOME = mkdtempSync(join(tmpdir(), 'gulaam-omega-home-'));
});

describe('the Omega constant the resume marker relies on', () => {
  it('is still exported by @future-agi/omega-core, with the value Gulaam documents', () => {
    // Fails loudly after an Omega upgrade that renames or removes it: src/workflow/omegaResume.ts must then be revisited.
    expect(omegaCore.WORKFLOW_CHECKPOINT_RUNNING_METADATA_KEY).toBe('workflowCheckpointRunning');
    expect(RESUME_MARKER_KEY).toBe(omegaCore.WORKFLOW_CHECKPOINT_RUNNING_METADATA_KEY);
  });
});

describe('markFailedRunResumable', () => {
  function counting(name: string, counts: Record<string, number>, failFirst = false): ToolDefinition {
    return tool({
      name,
      description: `test step ${name}`,
      annotations: { readOnly: false, idempotent: true },
      execute: (): JsonObject => {
        counts[name] = (counts[name] ?? 0) + 1;
        if (failFirst && counts[name] === 1) {
          throw new Error(`${name} fails the first time`);
        }
        return { done: name };
      },
    }) as ToolDefinition;
  }

  async function setup() {
    const counts: Record<string, number> = {};
    const first = counting('first', counts);
    const second = counting('second', counts, true);
    const workflow = defineWorkflow({
      id: 'resume-probe',
      name: 'Resume probe',
      description: 'Two tool steps; the second fails once.',
      steps: [
        inputStep(),
        toolStep('first', first, { arguments: {} }),
        toolStep('second', second, { arguments: {} }),
        outputStep('final', { inputFrom: 'nodes.second.content' }),
      ],
    });
    const store = new FileWorkflowRunStore(join(mkdtempSync(join(tmpdir(), 'gulaam-resume-')), 'runs.json'));
    const checkpointer = createWorkflowCheckpointer({ store, durability: 'sync' });
    const app = createOmega({ tools: [first, second] });
    const run = () => app.runWorkflow(workflow, {}, { threadId: 'thread-1', checkpointer });
    return { counts, store, run };
  }

  it('makes a failed thread continue from its last checkpoint instead of starting over', async () => {
    const { counts, store, run } = await setup();
    expect((await run()).status).toBe('failed');
    const head = (await store.listByThread('thread-1', { limit: 1 }))[0];
    expect(head?.run.status).toBe('failed');
    expect(head?.metadata?.[RESUME_MARKER_KEY]).toBeUndefined();

    expect(await markFailedRunResumable(store, head!)).toBe(true);
    const marked = (await store.listByThread('thread-1', { limit: 1 }))[0];
    expect(typeof marked?.metadata?.[RESUME_MARKER_KEY]).toBe('string');
    expect(await markFailedRunResumable(store, marked!)).toBe(false);

    expect((await run()).status).toBe('succeeded');
    expect(counts).toEqual({ first: 1, second: 2 });
  });

  it('leaves a run that did not fail alone', async () => {
    const { store, run } = await setup();
    await run();
    expect((await run()).status).toBe('succeeded');
    const head = (await store.listByThread('thread-1', { limit: 1 }))[0];
    expect(head?.run.status).toBe('succeeded');
    expect(await markFailedRunResumable(store, head!)).toBe(false);
  });

  it('does nothing for a store that cannot save conditionally', async () => {
    const { store, run } = await setup();
    await run();
    const head = (await store.listByThread('thread-1', { limit: 1 }))[0];
    expect(await markFailedRunResumable({}, head!)).toBe(false);
  });
});
