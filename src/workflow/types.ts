import type { ModelProvider } from '@future-agi/omega-core';
import type { GulaamConfig } from '../config.js';
import type { CommandRunner } from '../integrations/commandRunner.js';
import type { GitHubClient, MergeGate } from '../integrations/githubClient.js';
import type { GitOps } from '../integrations/gitOps.js';
import type { MutationCheckResult } from '../integrations/mutationRunner.js';
import type { PullRequestScan } from '../integrations/sonarScan.js';
import type { PollOptions, SonarClient } from '../integrations/sonarClient.js';
import type { TirionOptions, TirionRunOutcome } from '../integrations/tirionWorker.js';
import type { ShiftLogger } from '../logging/shiftLogger.js';
import type { EffectsJournal } from '../state/effectsJournal.js';
import type { ItemLedger } from '../state/itemLedger.js';
import type { QuarantineMemory } from '../state/quarantineMemory.js';
import type { CoverageRecorder } from './coverageRecorder.js';

/** The four named roles. Each is a declared Omega agent (see roles.ts) that owns a prefix of workflow steps. */
export type RoleName = 'SCOUT' | 'TESTFORGE' | 'MUTATIONJUDGE' | 'GATEKEEPER';

/** What Scout hands to the workflow: one file to harden. */
export interface ShiftItemInput {
  id: string;
  file: string;
  uncoveredLines: number;
  uncoveredConditions: number;
  complexity: number;
}

/**
 * How an item's workflow ended. MERGED, QUARANTINED and REFUSED are the terminal stages. DEFERRED means Tirion's
 * provider connection stayed down, so a later cycle starts the item again. LOCAL_ONLY is RUN_MODE=local: tests are
 * committed and mutation-verified on a local branch, with no push, PR, Sonar gate or merge.
 */
export type ItemOutcome = 'MERGED' | 'QUARANTINED' | 'REFUSED' | 'DEFERRED' | 'LOCAL_ONLY';

/**
 * Why an item was DEFERRED. 'provider' means Tirion's provider connection stayed down, so the rest of the cycle
 * would fail the same way. 'mutation' means the mutation check could not run (Stryker timeout or crash), which
 * says nothing about other items.
 */
export type DeferralKind = 'provider' | 'mutation';

export interface IssueBrief {
  key: string;
  rule: string;
  line: number;
  message: string;
}

export interface TirionRound {
  attempt: number;
  status: 'success' | 'failed';
  sessionId: string;
  requests: number;
  reason: string;
}

export interface SurvivorBrief {
  line: number;
  mutator: string;
  original: string;
  mutated: string;
}

export interface MutationBrief {
  pass: boolean;
  reason: string;
  killRate: number | null;
  killed: number;
  survived: number;
  timeouts: number;
  detail: string;
  survivorsText: string;
  survivors: SurvivorBrief[];
}

/**
 * Everything one item carries from step to step. It is plain JSON, passed between Omega steps through the
 * checkpointed node outputs, so a resumed run sees exactly what the interrupted run had.
 */
export interface ItemContext {
  itemId: string;
  file: string;
  uncoveredLines: number;
  uncoveredConditions: number;
  complexity: number;
  issues: IssueBrief[];
  rounds: TirionRound[];
  mutationRounds: number;
  needsRetry: boolean;
  merged: boolean;
  branch?: string;
  mutation?: MutationBrief;
  prNumber?: number;
  prUrl?: string;
  scanTaskId?: string;
  gate?: MergeGate;
  /** Set when the item cannot become trustworthy. The quarantine step acts on it. */
  quarantineReason?: string;
  outcome?: ItemOutcome;
  reason?: string;
  /** Set with outcome DEFERRED. Absent is treated as a provider deferral. */
  deferral?: DeferralKind;
}

export type TirionInvoker = (options: TirionOptions) => Promise<TirionRunOutcome>;
export type MutationInvoker = (relativeFile: string) => Promise<MutationCheckResult>;
/** Runs the Sonar analysis and waits for its compute-engine task. Returns the task id. A branch scan omits the PR. */
export type ScanInvoker = (scan: { pullRequest?: PullRequestScan }) => Promise<string>;

export type WorkflowConfig = Pick<
  GulaamConfig,
  | 'targetRepoPath'
  | 'targetBaseBranch'
  | 'targetExcludeGlobs'
  | 'sonarTargetTestInclusions'
  | 'tirionProviderProfile'
  | 'tirionBaseModel'
  | 'tirionTimeoutSeconds'
  | 'runMode'
>;

export type WorkflowGitHub = Pick<
  GitHubClient,
  'recoverCleanTree' | 'prepareBranch' | 'commit' | 'push' | 'createDraftPr' | 'comment' | 'markReadyAndMerge' | 'labelNeedsHuman'
> & { git: Pick<GitOps, 'checkoutBranch' | 'changedFiles' | 'currentBranch' | 'branchExists' | 'pendingPaths'> };

export interface WorkflowDeps {
  config: WorkflowConfig;
  /** The runs/ directory: Omega checkpoints live in runs/omega, Tirion result files in runs/tirion. */
  runsDir: string;
  logger: ShiftLogger;
  journal: EffectsJournal;
  ledger: ItemLedger;
  quarantine: QuarantineMemory;
  github: WorkflowGitHub;
  sonar: Pick<SonarClient, 'getUncoveredFiles' | 'getOpenIssues' | 'evaluateGate'>;
  run: CommandRunner;
  tirion: TirionInvoker;
  mutation: MutationInvoker;
  scan: ScanInvoker;
  /** Reads the target's overall coverage after the post-merge re-scan of the base branch. Absent in tests that do not need it. */
  coverage?: CoverageRecorder;
  /** The provider behind the PR-body agent step (createPrBodyModel, or a scripted model in tests). */
  prBodyModel: ModelProvider;
  /** Per-call Tirion request cap, resolved live by the caller (AGENTS.md section 4.1). */
  tirionCap: () => number | Promise<number>;
  houseStyle?: string;
  gatePoll?: PollOptions;
  now?: () => Date;
}

export type ItemRunResult =
  | { status: 'completed'; context: ItemContext }
  | { status: 'skipped'; context: ItemContext }
  | { status: 'failed'; itemId: string; error: string }
  /** A stop request ended a child mid-step. Nothing was recorded; the next start resumes the item at the same step. */
  | { status: 'interrupted'; itemId: string; reason: string };
