import type { ToolDefinition } from '@future-agi/omega-core';
import { isTerminal } from '../state/itemLedger.js';
import { slugify } from '../integrations/gitOps.js';
import type { UncoveredFile } from '../integrations/sonarClient.js';
import type { QueueItem, Stage } from '../types.js';
import { emptyContext, parseShiftItem, toJson } from './context.js';
import { handoff, ITEM_SCHEMA, jsonTool } from './stepSupport.js';
import type { ItemContext, ShiftItemInput, WorkflowDeps } from './types.js';

type ScoutDeps = Pick<WorkflowDeps, 'logger' | 'ledger' | 'quarantine' | 'sonar' | 'config'>;

/** Files that must not be worked again: quarantined, terminal, or (RUN_MODE=local) finished their local-only run. */
function skippedFiles(deps: ScoutDeps, quarantinedFiles: string[], ledgerItems: QueueItem[]): Set<string> {
  const skip = new Set(quarantinedFiles);
  for (const item of ledgerItems) {
    if (isTerminal(item) || (deps.config.runMode === 'local' && item.stage === 'MUTATION_VERIFIED')) {
      skip.add(item.file);
    }
  }
  return skip;
}

/**
 * Half-done items (a non-terminal ledger stage) that Sonar still lists, in their original (ledger) order, then every
 * other file by Sonar score. After a crash the interrupted item's checkpoint therefore resumes first.
 */
function rankFiles(
  files: UncoveredFile[],
  skip: Set<string>,
  ledgerItems: QueueItem[],
): Array<{ file: UncoveredFile; resumeStage?: Stage }> {
  const open = files.filter((file) => !skip.has(file.path));
  const byPath = new Map(open.map((file) => [file.path, file]));
  const resumed: Array<{ file: UncoveredFile; resumeStage: Stage }> = [];
  for (const item of ledgerItems) {
    const file = byPath.get(item.file);
    if (file !== undefined) {
      resumed.push({ file, resumeStage: item.stage });
      byPath.delete(item.file);
    }
  }
  const resumedPaths = new Set(resumed.map((entry) => entry.file.path));
  return [...resumed, ...open.filter((file) => !resumedPaths.has(file.path)).map((file) => ({ file }))];
}

/**
 * Scout, cycle level: ranks Sonar's uncovered files and drops the ones that must not be worked again, namely
 * quarantined files and files whose item already reached a terminal stage (or, in RUN_MODE=local, finished its
 * local-only run). Unfinished items come first. Deterministic: Sonar REST and the ledger, zero LLM calls.
 */
export async function selectItems(deps: ScoutDeps, limit: number): Promise<ShiftItemInput[]> {
  const [files, quarantined] = await Promise.all([
    deps.sonar.getUncoveredFiles(deps.config.targetExcludeGlobs),
    deps.quarantine.list(),
  ]);
  const ledgerItems = deps.ledger.listItems();
  const skip = skippedFiles(
    deps,
    quarantined.map((entry) => entry.file),
    ledgerItems,
  );
  const picked = rankFiles(files, skip, ledgerItems.filter((item) => !skip.has(item.file))).slice(0, Math.max(0, limit));
  return picked.map(({ file, resumeStage }) => {
    const item = {
      id: slugify(file.path),
      file: file.path,
      uncoveredLines: file.uncoveredLines,
      uncoveredConditions: file.uncoveredConditions,
      complexity: file.complexity,
    };
    const resuming = resumeStage === undefined ? '' : `; resuming unfinished item (stage ${resumeStage})`;
    deps.logger.log(
      'SCOUT',
      item.id,
      `selected ${file.path}: score ${file.score}, ${skip.size} files skipped as quarantined or finished${resuming}`,
    );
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
