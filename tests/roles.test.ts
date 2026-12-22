import { describe, expect, it } from 'vitest';
import type { JsonObject, ToolDefinition } from '@future-agi/omega-core';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { agent, createOmega, tool } from '@future-agi/omega-sdk';
import { PR_BODY_PROVIDER_ID } from '../src/integrations/models.js';
import { createRoleAgents, ROLE_AGENT_IDS } from '../src/workflow/roles.js';
import { buildShiftWorkflow } from '../src/workflow/shiftWorkflow.js';
import type { RoleName, WorkflowDeps } from '../src/workflow/types.js';

const EXPECTED: Record<RoleName, string[]> = {
  SCOUT: ['scout_ingest'],
  TESTFORGE: ['testforge_branch', 'testforge_commit_retry', 'testforge_commit_tests', 'testforge_retry_tests', 'testforge_write_tests'],
  MUTATIONJUDGE: ['judge_quarantine', 'judge_verify_mutation', 'judge_verify_retry'],
  GATEKEEPER: [
    'gatekeeper_brief',
    'gatekeeper_merge',
    'gatekeeper_open_pr',
    'gatekeeper_rescan_base',
    'gatekeeper_sonar_gate',
    'gatekeeper_sonar_scan',
  ],
};

const ROLES = Object.keys(ROLE_AGENT_IDS) as RoleName[];

function names(tools: readonly ToolDefinition[]): string[] {
  return tools.map((definition) => definition.name).sort();
}

function stubTool(name: string, calls: string[]): ToolDefinition {
  return tool({
    name,
    description: `test double for ${name}`,
    execute: (): JsonObject => {
      calls.push(name);
      return { ok: true };
    },
  }) as ToolDefinition;
}

describe('role agents own the tools of their steps', () => {
  const built = buildShiftWorkflow({} as WorkflowDeps);

  it('declares four distinct named agents', () => {
    const ids = ROLES.map((role) => built.roles[role].spec.id);
    expect(new Set(ids).size).toBe(4);
    expect(ids.sort()).toEqual(Object.values(ROLE_AGENT_IDS).sort());
    expect(built.roles.TESTFORGE.spec.name).toBe('TestForge');
  });

  it.each(ROLES)('%s owns exactly the expected tools, in its agent and in its spec', (role) => {
    expect(names(built.roles[role].tools)).toEqual(EXPECTED[role]);
    expect([...(built.roles[role].spec.tools ?? [])].sort()).toEqual(EXPECTED[role]);
  });

  it('owns the very ToolDefinition objects the workflow registers, each by one role only', () => {
    const owned = ROLES.flatMap((role) => [...built.roles[role].tools]);
    expect(owned).toHaveLength(built.tools.length);
    for (const definition of built.tools) {
      expect(owned.filter((candidate) => candidate === definition)).toHaveLength(1);
    }
  });

  it('denies every owned tool to model calls', () => {
    for (const role of ROLES) {
      expect([...(built.roles[role].spec.deniedTools ?? [])].sort()).toEqual(EXPECTED[role]);
    }
  });
});

describe('the PR-body agent', () => {
  const MERGE = 'gatekeeper_merge';

  async function runBodyAgent(attemptMerge: boolean) {
    const calls: string[] = [];
    const merge = stubTool(MERGE, calls);
    const model = scriptedModel({
      id: PR_BODY_PROVIDER_ID,
      turns: [
        attemptMerge ? { toolCalls: [{ id: 'call-1', name: MERGE, arguments: {} }] } : 'The body.',
        'The body.',
      ],
    });
    const roles = createRoleAgents({
      SCOUT: [],
      TESTFORGE: [],
      MUTATIONJUDGE: [],
      GATEKEEPER: [merge],
    });
    const app = createOmega({ providers: [model], agents: [roles.GATEKEEPER], tools: [merge] });
    await app.run(ROLE_AGENT_IDS.GATEKEEPER, 'Write the PR description.');
    return { calls, model };
  }

  it('is offered none of the Gatekeeper tools', async () => {
    const { model } = await runBodyAgent(false);
    const offered = (model.requests[0]?.tools ?? []).map((schema) => schema.name);
    expect(offered).not.toContain(MERGE);
  });

  it('cannot call a side-effecting tool even when the model asks for it', async () => {
    const { calls } = await runBodyAgent(true);
    expect(calls).toEqual([]);
  });

  it('control: an agent that merely lists the tool IS offered it, so deniedTools is what protects the flow', async () => {
    const calls: string[] = [];
    const merge = stubTool(MERGE, calls);
    const model = scriptedModel({ id: PR_BODY_PROVIDER_ID, turns: ['The body.'] });
    const plain = agent({ id: 'plain', name: 'Plain', instructions: 'x', model: PR_BODY_PROVIDER_ID, tools: [merge] });
    await createOmega({ providers: [model], agents: [plain] }).run('plain', 'Write it.');
    expect((model.requests[0]?.tools ?? []).map((schema) => schema.name)).toContain(MERGE);
  });
});
