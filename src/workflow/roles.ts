import { agent, type OmegaAgent } from '@future-agi/omega-core';
import { PR_BODY_PROVIDER_ID } from '../integrations/models.js';
import type { RoleName } from './types.js';

/**
 * The four named roles as declared Omega agents, in the planner / solver / verifier style of cookbook 46. Each
 * owns a prefix of workflow steps (scout_*, testforge_*, judge_*, gatekeeper_*). None is offered a tool: the
 * deterministic steps are workflow toolSteps, so no model can ever call git, Stryker, the Sonar scanner or the
 * merge. Only Gatekeeper's agent ever runs a step, and that one step is the short PR-body write.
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
    'Use only those facts. Never invent numbers, test names or results.',
};

const NAMES: Record<RoleName, string> = {
  SCOUT: 'Scout',
  TESTFORGE: 'TestForge',
  MUTATIONJUDGE: 'MutationJudge',
  GATEKEEPER: 'Gatekeeper',
};

export function createRoleAgents(): Record<RoleName, OmegaAgent> {
  const roles = {} as Record<RoleName, OmegaAgent>;
  for (const role of Object.keys(ROLE_AGENT_IDS) as RoleName[]) {
    roles[role] = agent({
      id: ROLE_AGENT_IDS[role],
      name: NAMES[role],
      instructions: INSTRUCTIONS[role],
      model: PR_BODY_PROVIDER_ID,
      tools: [],
    });
  }
  return roles;
}
