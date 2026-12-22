import type { ToolDefinition } from '@future-agi/omega-core';
import { isTerminal } from '../state/itemLedger.js';
import { slugify } from '../integrations/gitOps.js';
import { emptyContext, parseShiftItem, toJson } from './context.js';
import { handoff, ITEM_SCHEMA, jsonTool } from './stepSupport.js';
import type { ItemContext, ShiftItemInput, WorkflowDeps } from './types.js';

type ScoutDeps = Pick<WorkflowDeps, 'logger' | 'ledger' | 'quarantine' | 'sonar' | 'config'>;

/**
 * Scout, cycle level: ranks Sonar's uncovered files and drops the ones that must not be worked again, namely
 * quarantined files and files whose item already reached a terminal stage (or, in RUN_MODE=local, finished its
 * local-only run). Deterministic: Sonar REST and the ledger, zero LLM calls.
 */
export async function selectItems(deps: ScoutDeps, limit: number): Promise<ShiftItemInput[]> {
  const [files, quarantined] = await Promise.all([
    deps.sonar.getUncoveredFiles(deps.config.targetExcludeGlobs),
    deps.quarantine.list(),
  ]);
  const skip = new Set(quarantined.map((entry) => entry.file));
  for (const item of deps.ledger.listItems()) {
    if (isTerminal(item) || (deps.config.runMode === 'local' && item.stage === 'MUTATION_VERIFIED')) {
      skip.add(item.file);
    }
  }
  const picked = files.filter((file) => !skip.has(file.path)).slice(0, Math.max(0, limit));
  return picked.map((file) => {
    const item = {
      id: slugify(file.path),
      file: file.path,
      uncoveredLines: file.uncoveredLines,
      uncoveredConditions: file.uncoveredConditions,
      complexity: file.complexity,
    };
    deps.logger.log('SCOUT', item.id, `selected ${file.path}: score ${file.score}, ${skip.size} files skipped as quarantined or finished`);
    return item;
  });
}

/** Scout, item level: records the item, pulls the file's open Sonar issues and briefs TestForge. */
async function ingest(deps: ScoutDeps, item: ShiftItemInput): Promise<ItemContext> {
  const base = emptyContext(item);
  if (await deps.quarantine.isQuarantined(item.file)) {
    deps.logger.log('SCOUT', item.id, `${item.file} is quarantined; nothing to hand over`);
    return { ...base, outcome: 'QUARANTINED', reason: 'file is already quarantined' };
  }
  deps.ledger.create({
    id: item.id,
    file: item.file,
    targetRepoPath: deps.config.targetRepoPath,
    uncoveredLines: item.uncoveredLines,
    complexity: item.complexity,
    sonarIssueKeys: [],
  });
  const issues = (await deps.sonar.getOpenIssues(item.file)).map((issue) => ({
    key: issue.key,
    rule: issue.rule,
    line: issue.line ?? 0,
    message: issue.message,
  }));
  deps.ledger.update(item.id, { sonarIssueKeys: issues.map((issue) => issue.key) });
  handoff(
    deps,
    'SCOUT',
    'TESTFORGE',
    item.id,
    `${item.file}: ${item.uncoveredLines} uncovered lines, complexity ${item.complexity}, ${issues.length} open Sonar issues`,
  );
  return { ...base, issues };
}

export function createScoutTools(deps: ScoutDeps): Record<'scout', ToolDefinition> {
  return {
    scout: jsonTool(
      'scout_ingest',
      'Scout: record the item, pull its open Sonar issues, hand the brief to TestForge. Deterministic, no model.',
      ITEM_SCHEMA,
      async (input) => toJson(await ingest(deps, parseShiftItem(input.item))),
    ),
  };
}
