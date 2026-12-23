import { join } from 'path';
import {
  agentStep,
  createWorkflowCheckpointer,
  defineWorkflow,
  FileOmegaDurableTaskJournalStore,
  FileWorkflowRunStore,
  inputStep,
  outputStep,
  toolStep,
  type AgentWorkflowRunOutput,
  type OmegaAgent,
  type OmegaApp,
  type OmegaWorkflow,
  type ToolDefinition,
  type WorkflowCheckpointer,
} from '@future-agi/omega-core';
import { createOmega } from '@future-agi/omega-sdk';
import { isInterruptedMessage } from '../integrations/errors.js';
import { emptyContext, parseItemContext, toJson } from './context.js';
import { createGatekeeperTools } from './gatekeeperRole.js';
import { createMutationJudgeTools } from './mutationJudgeRole.js';
import { markFailedRunResumable } from './omegaResume.js';
import { createRoleAgents } from './roles.js';
import { createScoutTools, selectItems } from './scoutRole.js';
import { createTestForgeTools } from './testForgeRole.js';
import type { ItemContext, ItemRunResult, RoleName, ShiftItemInput, WorkflowDeps } from './types.js';

export interface ShiftWorkflow {
  /** Runs one item end to end, or resumes it from its Omega checkpoint, or reports it finished. */
  runItem(item: ShiftItemInput): Promise<ItemRunResult>;
  /** Scout, cycle level: the next files to harden, never a quarantined or finished one. */
  selectItems(limit: number): Promise<ShiftItemInput[]>;
  readonly workflow: OmegaWorkflow;
}

export const WORKFLOW_ID = 'gulaam-shift-item';
const MAX_CHECKPOINTS = 200;

function threadIdFor(itemId: string): string {
  return `item-${itemId}`;
}

/**
 * The id of an item's tool journal run: stable across restarts because it comes from the item's thread id, as the
 * checkpointer's thread does. Omega keys each tool node's record by this id plus the workflow run's own lineage
 * (checkpointed, so every resume shares it), the node, the superstep and the attempt.
 */
export function toolJournalRunId(itemId: string): string {
  return `${WORKFLOW_ID}:${threadIdFor(itemId)}`;
}

/** Where Omega's durable tool journal lives, beside the workflow run store. */
export function toolJournalPath(runsDir: string): string {
  return join(runsDir, 'omega', 'tool-journal.json');
}

function chain(node: string): { ctx: string } {
  return { ctx: `{{nodes.${node}.content}}` };
}

/**
 * Scout -> TestForge -> MutationJudge -> Gatekeeper as one linear graph per item. Every step but one is a
 * deterministic toolStep that reads the previous step's checkpointed output; steps of a stopped item pass their
 * context through, so the graph needs no conditional edges and a resume is always "continue at the next node".
 */
export function buildShiftWorkflow(deps: WorkflowDeps): {
  workflow: OmegaWorkflow;
  tools: ToolDefinition[];
  roles: Record<RoleName, OmegaAgent>;
} {
  const scout = createScoutTools(deps);
  const forge = createTestForgeTools(deps);
  const judge = createMutationJudgeTools(deps);
  const gate = createGatekeeperTools(deps);
  // The role agents own the very ToolDefinition objects the toolSteps below execute.
  const roles = createRoleAgents({
    SCOUT: Object.values(scout),
    TESTFORGE: Object.values(forge),
    MUTATIONJUDGE: Object.values(judge),
    GATEKEEPER: Object.values(gate),
  });
  const workflow = defineWorkflow({
    id: WORKFLOW_ID,
    name: 'Gulaam shift item',
    description: 'Scout, TestForge, MutationJudge and Gatekeeper harden one file, crash-safe.',
    steps: [
      inputStep(),
      toolStep('scout', scout.scout, { label: 'Scout', arguments: { item: '{{input.item}}' } }),
      toolStep('branch', forge.branch, { label: 'TestForge', arguments: chain('scout') }),
      toolStep('write', forge.write, { label: 'TestForge', arguments: chain('branch') }),
      toolStep('commit', forge.commit, { label: 'TestForge', arguments: chain('write') }),
      toolStep('verify', judge.verify, { label: 'MutationJudge', arguments: chain('commit') }),
      toolStep('retry', forge.retry, { label: 'TestForge', arguments: chain('verify') }),
      toolStep('commit_retry', forge.commitRetry, { label: 'TestForge', arguments: chain('retry') }),
      toolStep('verify_retry', judge.verifyRetry, { label: 'MutationJudge', arguments: chain('commit_retry') }),
      toolStep('quarantine', judge.quarantine, { label: 'MutationJudge', arguments: chain('verify_retry') }),
      toolStep('brief', gate.brief, { label: 'Gatekeeper', arguments: chain('quarantine') }),
      agentStep('body', roles.GATEKEEPER, { label: 'Gatekeeper', input: '{{nodes.brief.content.prompt}}' }),
      toolStep('open_pr', gate.pr, {
        label: 'Gatekeeper',
        arguments: { ctx: '{{nodes.brief.content.ctx}}', body: '{{nodes.body.content}}' },
      }),
      toolStep('scan', gate.scan, { label: 'Gatekeeper', arguments: chain('open_pr') }),
      toolStep('gate', gate.gate, { label: 'Gatekeeper', arguments: chain('scan') }),
      toolStep('merge', gate.merge, { label: 'Gatekeeper', arguments: chain('gate') }),
      toolStep('rescan', gate.rescan, { label: 'Gatekeeper', arguments: chain('merge') }),
      outputStep('final', { inputFrom: 'nodes.rescan.content' }),
    ],
  });
  const tools = [
    ...Object.values(scout),
    ...Object.values(forge),
    ...Object.values(judge),
    ...Object.values(gate),
  ];
  return { workflow, tools, roles };
}

function describeFailure(run: AgentWorkflowRunOutput): string {
  const failed = [...run.steps].reverse().find((step) => step.status === 'failed');
  const reason = failed?.error ?? run.statusReason ?? 'unknown error';
  return `${failed?.nodeId ?? 'unknown step'}: ${typeof reason === 'string' ? reason : JSON.stringify(reason)}`;
}

function contextOf(output: unknown, item: ShiftItemInput): ItemContext {
  try {
    return parseItemContext(output);
  } catch (error) {
    if (error instanceof TypeError) {
      return emptyContext(item);
    }
    throw error;
  }
}

export function createShiftWorkflow(deps: WorkflowDeps): ShiftWorkflow {
  const { workflow, tools, roles } = buildShiftWorkflow(deps);
  const store = new FileWorkflowRunStore(join(deps.runsDir, 'omega', 'workflow-runs.json'));
  const checkpointer: WorkflowCheckpointer = createWorkflowCheckpointer({
    store,
    durability: 'sync',
    maxCheckpoints: MAX_CHECKPOINTS,
  });
  const journalStore = new FileOmegaDurableTaskJournalStore(toolJournalPath(deps.runsDir));

  /** One app per item: its runtime's journal carries that item's stable run id, so a resume replays what finished. */
  function appFor(item: ShiftItemInput): OmegaApp {
    return createOmega({
      providers: [deps.prBodyModel],
      agents: Object.values(roles),
      tools,
      journal: { store: journalStore, runId: toolJournalRunId(item.id) },
    });
  }

  async function conclude(app: OmegaApp, item: ShiftItemInput, run: AgentWorkflowRunOutput): Promise<ItemRunResult> {
    if (run.status !== 'succeeded') {
      const error = describeFailure(run);
      if (isInterruptedMessage(error)) {
        deps.logger.log('STATE', item.id, `interrupted at ${error}; nothing was recorded, the next start resumes at the same step`);
        return { status: 'interrupted', itemId: item.id, reason: error };
      }
      deps.logger.log('STATE', item.id, `workflow stopped at ${error}; the next cycle resumes from the Omega checkpoint`);
      return { status: 'failed', itemId: item.id, error };
    }
    const context = contextOf(run.output, item);
    deps.logger.log('STATE', item.id, `workflow finished outcome=${context.outcome ?? 'none'}${context.reason === undefined ? '' : ` (${context.reason})`}`);
    if (context.outcome === 'DEFERRED') {
      await app.deleteWorkflowThread(threadIdFor(item.id), { checkpointer });
    }
    return { status: 'completed', context };
  }

  async function runItem(item: ShiftItemInput): Promise<ItemRunResult> {
    const thread = threadIdFor(item.id);
    const head = (await store.listByThread(thread, { limit: 1 }))[0];
    if (head?.run.status === 'succeeded') {
      deps.logger.log('STATE', item.id, 'skipped (checkpoint)');
      return { status: 'skipped', context: contextOf(head.run.output, item) };
    }
    if (head !== undefined) {
      await markFailedRunResumable(store, head);
      const last = head.run.checkpoints.at(-1);
      deps.logger.log('STATE', item.id, `resuming from Omega checkpoint ${last?.id ?? '?'} (next: ${(last?.nextNodeIds ?? []).join(',') || 'failed step'})`);
    }
    const app = appFor(item);
    const run = await app.runWorkflow(workflow, { item: toJson(item) }, { threadId: thread, checkpointer });
    return conclude(app, item, run);
  }

  return {
    runItem,
    selectItems: (limit) => selectItems(deps, limit),
    workflow,
  };
}
