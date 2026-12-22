export type Stage =
  | 'QUEUED'
  | 'BRANCH_READY'
  | 'TESTS_WRITTEN'
  | 'MUTATION_VERIFIED'
  | 'PR_SYNCED'
  | 'SONAR_VERIFIED'
  | 'MERGED'
  | 'QUARANTINED'
  | 'REFUSED';

/** The happy path, in order. QUARANTINED and REFUSED are terminal side exits, not part of the order. */
export const STAGE_ORDER: readonly Stage[] = [
  'QUEUED',
  'BRANCH_READY',
  'TESTS_WRITTEN',
  'MUTATION_VERIFIED',
  'PR_SYNCED',
  'SONAR_VERIFIED',
  'MERGED',
];

/** Stages an item never leaves. */
export const TERMINAL_STAGES: readonly Stage[] = ['MERGED', 'QUARANTINED', 'REFUSED'];

export interface QueueItem {
  id: string;
  stage: Stage;
  file: string;
  targetRepoPath: string;
  uncoveredLines: number;
  complexity: number;
  sonarIssueKeys: string[];
  attempts: number;
  createdAt: string;
  updatedAt: string;
  branch?: string;
  prNumber?: number;
  prUrl?: string;
  mutationScore?: number;
  tirionSessionId?: string;
}

export interface ShiftMetrics {
  cycle: number;
  startedAt: string;
  itemsQueued: number;
  itemsStarted: number;
  itemsCompleted: number;
  itemsRefused: number;
  itemsQuarantined: number;
  mutationKillRate: number;
  coverageDelta: number | undefined;
  tirionInvocations: number;
  tirionRetries: number;
  quotaRemaining: number | undefined;
}

export interface MutantSummary {
  file: string;
  total: number;
  killed: number;
  survived: number;
  timeouts: number;
  killRate: number;
  survivingMutants: Array<{
    line: number;
    mutator: string;
    original: string;
    mutated: string;
  }>;
}

export interface EffectRecord {
  key: string;
  itemId: string;
  action: 'push' | 'pr-create' | 'pr-comment' | 'merge';
  target: string;
  appliedAt: string;
  applied: boolean;
}
