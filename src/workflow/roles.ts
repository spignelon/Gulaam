import type { ToolDefinition } from '@future-agi/omega-core';
import { agent, type OmegaAgent } from '@future-agi/omega-sdk';
import { PR_BODY_PROVIDER_ID } from '../integrations/models.js';
import type { RoleName } from './types.js';

/** The tool definitions each role owns: the same objects the workflow's toolSteps execute. */
export type RoleTools = Record<RoleName, readonly ToolDefinition[]>;

/**
 * The four named roles as declared Omega agents, in the planner / solver / verifier style of cookbook 46. Each
 * owns the tool definitions of its workflow steps (scout_*, testforge_*, judge_*, gatekeeper_*), so Omega's own
 * registry shows who owns what (`agent.spec.tools`).
 *
 * Ownership is not model access. agent({ tools }) is the list a MODEL may call when that agent runs (framework.d.ts,
 * DefineAgentOptions.tools), and the Gatekeeper's agent does run a model: the PR-body agentStep. Listing the merge or
 * the push there would offer them to that model call. So every role also sets `deniedTools` to everything it owns:
 * "names this agent is not offered and cannot call ... a denied name wins over the tools list" (DefineAgentOptions /
 * AgentSpec.deniedTools). The tools stay registered and owned, run only as workflow toolSteps (deterministic, journalled,
 * checkpointed), and no model can ever call git, Stryker, the Sonar scanner or the merge. The only role step a model
 * runs is the short PR-body write, and it sees no tools at all.
 */
export const ROLE_AGENT_IDS: Record<RoleName, string> = {
  SCOUT: 'scout',
  TESTFORGE: 'testforge',
  MUTATIONJUDGE: 'mutationjudge',
  GATEKEEPER: 'gatekeeper',
};

const INSTRUCTIONS: Record<RoleName, string> = {
  SCOUT:
    'Scout ranks the files SonarQube Cloud reports as uncovered, skips quarantined files and hands each chosen file ' +
    'and its open Sonar issues to TestForge. Deterministic: it never calls a model.',
  TESTFORGE:
    'TestForge supervises headless Tirion as a CLI worker. It prepares the branch, briefs Tirion with the coverage ' +
    'gaps and Sonar issues, commits the tests it writes and hands them to MutationJudge. Deterministic supervision.',
  MUTATIONJUDGE:
    'MutationJudge runs Vitest and file-scoped Stryker, compares the kill-rate with the minimum, sends surviving ' +
    'mutants back to TestForge once and otherwise reverts and quarantines. Deterministic: it never calls a model.',
  GATEKEEPER:
    'Gatekeeper opens the draft PR, runs the SonarQube analysis and merges only when the gate is OK with zero new ' +
    'issues. Its one model step writes a short pull request description from the measured facts you are given. ' +
    'Use only those facts. Never invent numbers, test names or results. The PR does not exist yet, so state no ' +
    'SonarQube verdict and never say an issue was fixed.',
};

const NAMES: Record<RoleName, string> = {
  SCOUT: 'Scout',
  TESTFORGE: 'TestForge',
  MUTATIONJUDGE: 'MutationJudge',
  GATEKEEPER: 'Gatekeeper',
};

export function createRoleAgents(owned: RoleTools): Record<RoleName, OmegaAgent> {
  const roles = {} as Record<RoleName, OmegaAgent>;
  for (const role of Object.keys(ROLE_AGENT_IDS) as RoleName[]) {
    const tools = owned[role];
    roles[role] = agent({
      id: ROLE_AGENT_IDS[role],
      name: NAMES[role],
      instructions: INSTRUCTIONS[role],
      model: PR_BODY_PROVIDER_ID,
      tools: [...tools],
      deniedTools: tools.map((tool) => tool.name),
    });
  }
  return roles;
}
