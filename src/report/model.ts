import type { CoverageReading, CoverageSource } from '../state/coverageJournal.js';
import type { QuarantineEntry } from '../state/quarantineMemory.js';
import type { QueueItem } from '../types.js';

/** One parsed line of runs/night-shift.log: `<ISO> [STAGE] item=<id> <message>`. */
export interface LogEvent {
  index: number;
  at: string;
  atMs: number;
  stage: string;
  itemId: string;
  message: string;
}

/** What a file looked like on disk: how many lines it had and a few unreadable ones, shown rather than hidden. */
export interface Unreadable {
  count: number;
  samples: string[];
}

export interface LogData {
  present: boolean;
  lineCount: number;
  events: LogEvent[];
  unreadable: Unreadable;
  skippedCheckpointLines: number;
  /** SHA-256 of the log bytes as they are right now, computed read-only. */
  computedSha256: string | undefined;
}

export interface EffectRecordLine {
  key: string;
  at: string;
  meta: Record<string, unknown>;
}

export interface EffectsData {
  present: boolean;
  entries: EffectRecordLine[];
  unreadable: Unreadable;
  recoveryMarkers: number;
}

export interface ItemsData {
  present: boolean;
  items: QueueItem[];
  unreadable: Unreadable;
}

export interface TirionRecord {
  itemId: string;
  attempt: number;
  sessionId: string;
  exitCode: number;
  classification: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

export interface TirionData {
  present: boolean;
  records: TirionRecord[];
  unreadable: Unreadable;
}

export interface ManifestData {
  present: boolean;
  start?: string;
  end?: string | null;
  pid?: number;
  nodeVersion?: string;
  gitSha?: string;
  restartCount?: number;
  logSha256?: string | null;
  problem?: string;
}

export interface CoverageData {
  present: boolean;
  readings: CoverageReading[];
  unreadable: Unreadable;
}

export interface QuarantineData {
  present: boolean;
  entries: QuarantineEntry[];
  problem?: string;
}

/** One span from runs/omega/traces.jsonl: what ran, as which Omega span kind, and for how long. */
export interface TraceSpanRow {
  name: string;
  kind: string;
  durationMs: number;
}

export interface TracesData {
  present: boolean;
  spans: TraceSpanRow[];
  unreadable: Unreadable;
}

/** Everything read from runs/, before any interpretation. Missing files give empty sections, never an exception. */
export interface ReportState {
  log: LogData;
  effects: EffectsData;
  items: ItemsData;
  tirion: TirionData;
  manifest: ManifestData;
  quarantine: QuarantineData;
  coverage: CoverageData;
  traces: TracesData;
}

/** The spans of one kind and name (for example tool / stryker.run). */
export interface TraceGroup {
  kind: string;
  name: string;
  count: number;
  totalMs: number;
  medianMs: number;
}

/**
 * MERGED, REFUSED and QUARANTINED are the ledger's terminal stages. LOCAL_ONLY (RUN_MODE=local: verified tests kept on a
 * local branch) and DEFERRED (Tirion's provider stayed down; a later cycle retries) come from the item's last
 * `workflow finished` log line. UNFINISHED is only an item with none of these.
 */
export type ItemOutcomeLabel = 'MERGED' | 'REFUSED' | 'QUARANTINED' | 'LOCAL_ONLY' | 'DEFERRED' | 'UNFINISHED';

export interface SurvivorRow {
  line: number;
  mutator: string;
  original: string;
  mutated: string;
}

export interface ItemRow {
  id: string;
  file: string;
  title: string;
  outcome: ItemOutcomeLabel;
  stage: string;
  branch?: string;
  prNumber?: number;
  prUrl?: string;
  mutationScore?: number;
  /** Short sha of the last test commit, read from the log. Set for kept-local items. */
  testCommit?: string;
  attempts: number;
  tirionRounds: number;
  sonar: string;
  reason?: string;
  survivors: SurvivorRow[];
}

export type TimelineKind = 'start' | 'pick' | 'merged' | 'refused' | 'quarantined' | 'resume' | 'end';

export interface TimelineEntry {
  at: string;
  kind: TimelineKind;
  text: string;
}

export interface TirionRoundTiming {
  itemId: string;
  attempt: number;
  durationMs: number;
}

/** One metric of the coverage delta. `change` (percentage points, last minus first) is set only when both readings have it. */
export interface CoverageMetricDelta {
  label: string;
  first?: number;
  last?: number;
  change?: number;
}

/** Where a coverage reading was taken, for the report's "first reading / last reading" lines. */
export interface CoverageMark {
  at: string;
  phase: string;
  itemId?: string;
  ref?: string;
}

/**
 * The coverage delta of the shift: first reading against last reading of one source. `computed` is false with fewer
 * than two readings; `headline` then says exactly that and `metrics` is empty. Nothing is estimated.
 */
export interface CoverageDelta {
  computed: boolean;
  /** Readings usable for the delta (those of `source`). */
  readings: number;
  source?: CoverageSource;
  sourceLabel?: string;
  headline: string;
  first?: CoverageMark;
  last?: CoverageMark;
  metrics: CoverageMetricDelta[];
}

export type LogHashStatus = 'final' | 'final-mismatch' | 'provisional' | 'missing';

export interface ReportStats {
  generatedAt: string;
  startedAt?: string;
  endedAt?: string;
  /** True when the manifest has no end time: still running, or the process died before finalising. */
  unfinalised: boolean;
  durationMs?: number;
  cycles?: number;
  counts: {
    total: number;
    merged: number;
    refused: number;
    quarantined: number;
    keptLocal: number;
    deferred: number;
    unfinished: number;
    prsOpened: number;
  };
  killRate: { measured: number; mean?: number; min?: number; max?: number };
  coverage: CoverageDelta;
  resilience: {
    restarts?: number;
    skippedViaCheckpoint: number;
    resumedFromCheckpoint: number;
    duplicateEffects: number;
    duplicateKeys: string[];
    effectsRecorded: number;
    recoveryMarkers: number;
  };
  tirion: {
    invocations: number;
    retries: number;
    notSuccessful: number;
    requests: number;
    inputTokens: number;
    outputTokens: number;
    classifications: Record<string, number>;
    timings: TirionRoundTiming[];
    approxTotalMs: number;
  };
  /** Omega SDK spans from runs/omega/traces.jsonl. `total` 0 means none recorded. */
  omegaTraces: { total: number; totalMs: number; medianMs?: number; groups: TraceGroup[] };
  log: { present: boolean; lines: number; sha256?: string; computedSha256?: string; status: LogHashStatus };
  build: { gitSha?: string; nodeVersion?: string; pid?: number };
  items: ItemRow[];
  opener: string;
  closestCall: string;
  stubbornFile: string;
  timeline: TimelineEntry[];
  timelineOmitted: number;
  problems: string[];
}

export interface GenerateOptions {
  runsDir: string;
  /** A fixed instant or a clock; defaults to the real time. */
  now?: Date | (() => Date);
}

export interface GenerateResult {
  mdPath: string;
  htmlPath: string;
  stats: ReportStats;
}
