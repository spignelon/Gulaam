import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { GulaamConfig } from '../config.js';
import type { LogStage, ShiftLogger } from '../logging/shiftLogger.js';
import { effectKeys, type EffectsJournal } from '../state/effectsJournal.js';
import type { CommandRunner } from './commandRunner.js';
import { ForkGuardError, GitHubCommandError, MergeRefusedError } from './errors.js';
import { assertNotUpstream } from './forkGuard.js';
import { createGitOps, hardenBranchName, type GitOps } from './gitOps.js';
import { isMergeableGate } from './sonarClient.js';

export type GitHubClientConfig = Pick<
  GulaamConfig,
  'targetGithubRepo' | 'targetUpstream' | 'targetBaseBranch' | 'targetRepoPath' | 'runMode'
>;

export interface GitHubClientOptions {
  run: CommandRunner;
  journal: EffectsJournal;
  logger: ShiftLogger;
  config: GitHubClientConfig;
  /** Directory containing Gulaam's own package.json; clean-tree recovery refuses to touch it. */
  gulaamRoot: string;
}

export interface PrInfo {
  number: number;
  url: string;
  state: string;
  /** The head commit the PR points at, when `gh` reported it. */
  headRefOid?: string;
}

/** The only gate result a merge accepts. */
export interface MergeGate {
  status: string;
  newIssues: number;
}

export interface GitHubClient {
  git: GitOps;
  recoverCleanTree(itemId: string): Promise<boolean>;
  /** Creates or checks out `gulaam/harden-<slug>` from the base branch. */
  prepareBranch(itemId: string, slug: string): Promise<string>;
  /**
   * Commits everything once per `${itemId}:commit:${stageLabel}` (for example 'tests-r1'). Resolves to the sha, or
   * undefined when there was nothing to commit or the key is already journalled.
   */
  commit(itemId: string, message: string, stageLabel: string): Promise<string | undefined>;
  /** Pushes once per item and branch. Returns true when a push happened. */
  push(itemId: string, branch: string): Promise<boolean>;
  /**
   * The PR of this branch: an OPEN one, or a MERGED one whose head is the local head of the branch (the crash window
   * after a merge). An older merged or closed PR of the same branch name is never this item's PR.
   */
  findPr(branch: string): Promise<PrInfo | undefined>;
  createDraftPr(itemId: string, branch: string, title: string, body: string): Promise<PrInfo | undefined>;
  comment(itemId: string, prNumber: number, body: string): Promise<boolean>;
  /**
   * Merges only the commit that was verified: the PR's head must equal the local head of `branch` (the checked-out
   * HEAD when omitted), and the merge passes it as `--match-head-commit`.
   */
  markReadyAndMerge(itemId: string, prNumber: number, gate: MergeGate, branch?: string): Promise<boolean>;
  labelNeedsHuman(itemId: string, prNumber: number): Promise<boolean>;
}

export const NEEDS_HUMAN_LABEL = 'needs-human';
const GH_STATES = ['OPEN', 'CLOSED', 'MERGED'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(args: string[], stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new GitHubCommandError(args, 0, '', 'output is not valid JSON');
  }
}

function parsePrEntry(entry: unknown, args: string[]): PrInfo {
  if (
    !isRecord(entry) ||
    typeof entry.number !== 'number' ||
    !Number.isInteger(entry.number) ||
    typeof entry.url !== 'string' ||
    typeof entry.state !== 'string'
  ) {
    throw new GitHubCommandError(args, 0, '', 'pull request entry has an unexpected shape');
  }
  const info: PrInfo = { number: entry.number, url: entry.url, state: entry.state.toUpperCase() };
  if (typeof entry.headRefOid === 'string' && entry.headRefOid !== '') {
    info.headRefOid = entry.headRefOid;
  }
  return info;
}

function parsePrList(stdout: string, args: string[]): PrInfo[] {
  const parsed = parseJson(args, stdout);
  if (!Array.isArray(parsed)) {
    throw new GitHubCommandError(args, 0, '', 'expected a JSON array');
  }
  return parsed.map((entry) => parsePrEntry(entry, args));
}

/** An open PR, else a merged one whose head is `localSha`. Closed PRs and older merged ones are nobody's here. */
function pickPr(prs: PrInfo[], localSha: string | undefined): PrInfo | undefined {
  return (
    prs.find((pr) => pr.state === 'OPEN') ??
    prs.find((pr) => pr.state === 'MERGED' && localSha !== undefined && pr.headRefOid === localSha)
  );
}

interface PrView {
  state: string;
  isDraft: boolean;
  headRefOid: string;
}

function parsePrView(stdout: string, args: string[]): PrView {
  const parsed = parseJson(args, stdout);
  if (
    !isRecord(parsed) ||
    typeof parsed.state !== 'string' ||
    typeof parsed.isDraft !== 'boolean' ||
    typeof parsed.headRefOid !== 'string' ||
    parsed.headRefOid === ''
  ) {
    throw new GitHubCommandError(args, 0, '', 'pr view output has an unexpected shape');
  }
  const state = parsed.state.toUpperCase();
  if (!GH_STATES.includes(state)) {
    throw new GitHubCommandError(args, 0, '', `unknown pull request state "${state}"`);
  }
  return { state, isDraft: parsed.isDraft, headRefOid: parsed.headRefOid };
}

function withBodyFile<T>(body: string, use: (path: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'gulaam-gh-'));
  const path = join(dir, 'body.md');
  writeFileSync(path, body, { encoding: 'utf8' });
  return use(path).finally(() => rmSync(dir, { recursive: true, force: true }));
}

export function createGitHubClient(options: GitHubClientOptions): GitHubClient {
  const { run, journal, logger, config, gulaamRoot } = options;
  const repo = config.targetGithubRepo;
  const base = config.targetBaseBranch;
  const isLocal = config.runMode === 'local';
  try {
    assertNotUpstream(config);
  } catch (error) {
    throw error instanceof ForkGuardError ? error : new ForkGuardError(String(error));
  }
  const git = createGitOps(run, config.targetRepoPath, { githubRepo: repo, gulaamRoot });

  function log(stage: LogStage, itemId: string, message: string): void {
    logger.log(stage, itemId, message);
  }

  function skipLocal(stage: LogStage, itemId: string, what: string): boolean {
    if (isLocal) {
      log(stage, itemId, `RUN_MODE=local: skipped ${what}`);
    }
    return isLocal;
  }

  async function gh(args: string[]): Promise<string> {
    const result = await run('gh', args, { cwd: config.targetRepoPath });
    if (result.code !== 0) {
      throw new GitHubCommandError(args, result.code, result.stderr);
    }
    return result.stdout;
  }

  async function localBranchSha(branch: string): Promise<string | undefined> {
    return (await git.branchExists(branch)) ? git.branchSha(branch) : undefined;
  }

  async function findPr(branch: string): Promise<PrInfo | undefined> {
    const args = [
      'pr', 'list', '--repo', repo, '--head', branch, '--state', 'all', '--json', 'number,url,state,headRefOid',
    ];
    const prs = parsePrList(await gh(args), args);
    return pickPr(prs, await localBranchSha(branch));
  }

  async function recoverCleanTree(itemId: string): Promise<boolean> {
    const cleaned = await git.recoverCleanTree();
    if (cleaned) {
      log('QUEUED', itemId, 'discarded uncommitted leftovers from an earlier run');
    }
    return cleaned;
  }

  async function prepareBranch(itemId: string, slug: string): Promise<string> {
    const branch = hardenBranchName(slug);
    await recoverCleanTree(itemId);
    const created = await git.checkoutBranch(branch, base);
    log('BRANCH_READY', itemId, `${created ? 'created' : 'checked out existing'} branch ${branch}`);
    return branch;
  }

  async function commitNow(itemId: string, message: string): Promise<string | undefined> {
    const sha = await git.commitAll(message);
    log('TESTS_WRITTEN', itemId, sha === undefined ? 'nothing to commit' : `committed ${sha.slice(0, 12)}`);
    return sha;
  }

  async function commit(itemId: string, message: string, stageLabel: string): Promise<string | undefined> {
    const result = await journal.runOnce(
      effectKeys.commit(itemId, stageLabel),
      () => commitNow(itemId, message),
      { stage: stageLabel },
    );
    return result.applied ? result.value : undefined;
  }

  /**
   * Skips only when the remote branch is exactly the local head. A remote branch at any other commit (an old run, a
   * different history) gets a normal push; git refuses it unless it is a fast-forward, which stops the item (never forced).
   */
  async function pushOnce(itemId: string, branch: string): Promise<boolean> {
    const local = await git.branchSha(branch);
    const remote = await git.remoteBranchSha(branch);
    if (remote === local) {
      log('PR_SYNCED', itemId, `effect_already_applied remote branch ${branch} is already at ${local.slice(0, 12)}; push skipped`);
      return false;
    }
    if (remote !== undefined) {
      log('PR_SYNCED', itemId, `remote branch ${branch} is at ${remote.slice(0, 12)}, local head is ${local.slice(0, 12)}; pushing normally`);
    }
    await git.push(branch);
    log('PR_SYNCED', itemId, `pushed ${branch}`);
    return true;
  }

  async function push(itemId: string, branch: string): Promise<boolean> {
    if (skipLocal('PR_SYNCED', itemId, `push of ${branch}`)) {
      return false;
    }
    const result = await journal.runOnce(effectKeys.push(itemId, branch), () => pushOnce(itemId, branch), { branch });
    return result.applied && result.value;
  }

  async function createPr(branch: string, title: string, body: string): Promise<PrInfo> {
    await withBodyFile(body, (bodyFile) =>
      gh([
        'pr', 'create', '--repo', repo, '--base', base, '--head', branch,
        '--draft', '--title', title, '--body-file', bodyFile,
      ]),
    );
    const created = await findPr(branch);
    if (created === undefined) {
      throw new GitHubCommandError(['pr', 'create'], 0, '', `no pull request found for ${branch} after creating it`);
    }
    return created;
  }

  async function createPrOnce(itemId: string, branch: string, title: string, body: string): Promise<PrInfo> {
    const existing = await findPr(branch);
    if (existing !== undefined) {
      log('PR_SYNCED', itemId, `effect_already_applied PR #${existing.number} exists for ${branch}`);
      return existing;
    }
    const created = await createPr(branch, title, body);
    log('PR_SYNCED', itemId, `opened draft PR #${created.number} ${created.url}`);
    return created;
  }

  async function createDraftPr(
    itemId: string,
    branch: string,
    title: string,
    body: string,
  ): Promise<PrInfo | undefined> {
    if (skipLocal('PR_SYNCED', itemId, `draft PR for ${branch}`)) {
      return undefined;
    }
    const result = await journal.runOnce(
      effectKeys.prCreate(itemId, branch),
      () => createPrOnce(itemId, branch, title, body),
      { branch },
    );
    return result.applied ? result.value : findPr(branch);
  }

  async function comment(itemId: string, prNumber: number, body: string): Promise<boolean> {
    if (skipLocal('PR_SYNCED', itemId, `comment on PR #${prNumber}`)) {
      return false;
    }
    const result = await journal.runOnce(
      effectKeys.prComment(itemId, prNumber),
      () => withBodyFile(body, (file) => gh(['pr', 'comment', String(prNumber), '--repo', repo, '--body-file', file])),
      { prNumber },
    );
    return result.applied;
  }

  /** Refuses unless the PR is open at the verified local head, or already merged at exactly that head. */
  function assertMergeable(view: PrView, prNumber: number, localSha: string): void {
    if (view.state !== 'OPEN' && view.state !== 'MERGED') {
      throw new MergeRefusedError(`PR #${prNumber} is ${view.state}, not open`);
    }
    if (view.headRefOid !== localSha) {
      throw new MergeRefusedError(
        `PR #${prNumber} (${view.state}) is at ${view.headRefOid.slice(0, 12)}, not the verified local head ${localSha.slice(0, 12)}`,
      );
    }
  }

  async function readyAndMerge(itemId: string, prNumber: number, branch: string | undefined): Promise<void> {
    const localSha = branch === undefined ? await git.headSha() : await git.branchSha(branch);
    const viewArgs = ['pr', 'view', String(prNumber), '--repo', repo, '--json', 'state,isDraft,headRefOid'];
    const view = parsePrView(await gh(viewArgs), viewArgs);
    assertMergeable(view, prNumber, localSha);
    if (view.state === 'MERGED') {
      log('MERGED', itemId, `effect_already_applied PR #${prNumber} is already merged at ${localSha.slice(0, 12)}`);
      return;
    }
    if (view.isDraft) {
      await gh(['pr', 'ready', String(prNumber), '--repo', repo]);
    }
    await gh(['pr', 'merge', String(prNumber), '--repo', repo, '--merge', '--match-head-commit', localSha]);
    log('MERGED', itemId, `merged PR #${prNumber} (${localSha.slice(0, 12)}) into ${base} of ${repo}`);
  }

  async function markReadyAndMerge(itemId: string, prNumber: number, gate: MergeGate, branch?: string): Promise<boolean> {
    if (!isMergeableGate(gate)) {
      throw new MergeRefusedError(`gate status=${gate.status} newIssues=${gate.newIssues} for PR #${prNumber}`);
    }
    if (skipLocal('MERGED', itemId, `merge of PR #${prNumber}`)) {
      return false;
    }
    const result = await journal.runOnce(effectKeys.merge(itemId, prNumber), () => readyAndMerge(itemId, prNumber, branch), {
      prNumber,
    });
    return result.applied;
  }

  async function applyLabel(itemId: string, prNumber: number): Promise<void> {
    await gh(['label', 'create', NEEDS_HUMAN_LABEL, '--repo', repo, '--force']);
    await gh(['pr', 'edit', String(prNumber), '--repo', repo, '--add-label', NEEDS_HUMAN_LABEL]);
    log('REFUSED', itemId, `labelled PR #${prNumber} ${NEEDS_HUMAN_LABEL}`);
  }

  async function labelNeedsHuman(itemId: string, prNumber: number): Promise<boolean> {
    if (skipLocal('REFUSED', itemId, `label of PR #${prNumber}`)) {
      return false;
    }
    const key = `${itemId}:label:${prNumber}`;
    const result = await journal.runOnce(key, () => applyLabel(itemId, prNumber), { prNumber });
    return result.applied;
  }

  return {
    git,
    recoverCleanTree,
    prepareBranch,
    commit,
    push,
    findPr,
    createDraftPr,
    comment,
    markReadyAndMerge,
    labelNeedsHuman,
  };
}
