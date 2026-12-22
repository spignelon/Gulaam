import { createHash } from 'crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { createQuarantineMemory } from '../../src/state/quarantineMemory.js';
import type { QueueItem, Stage } from '../../src/types.js';

export function makeRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `gulaam-report-${prefix}-`));
}

export function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { encoding: 'utf8' });
}

export function item(id: string, stage: Stage, extra: Partial<QueueItem> = {}): QueueItem {
  return {
    id,
    stage,
    file: `src/${id}.ts`,
    targetRepoPath: '/tmp/target',
    uncoveredLines: 10,
    complexity: 5,
    sonarIssueKeys: [],
    attempts: 1,
    createdAt: `2026-12-23T00:0${id.length % 10}:00.000Z`,
    updatedAt: '2026-12-23T03:00:00.000Z',
    ...extra,
  };
}

export function writeItems(runsDir: string, items: QueueItem[]): void {
  for (const entry of items) {
    put(join(runsDir, 'items', `${encodeURIComponent(entry.id)}.json`), `${JSON.stringify(entry, null, 2)}\n`);
  }
}

export function logLine(time: string, stage: string, itemId: string, message: string): string {
  return `2026-12-23T${time}+10:00 [${stage}] item=${itemId} ${message}`;
}

export function writeLog(runsDir: string, lines: string[]): string {
  const text = `${lines.join('\n')}\n`;
  put(join(runsDir, 'night-shift.log'), text);
  return createHash('sha256').update(text).digest('hex');
}

export function writeEffects(runsDir: string, entries: Array<{ key: string; meta?: Record<string, unknown> }>): void {
  const lines = entries.map((e) => JSON.stringify({ key: e.key, meta: e.meta ?? {}, at: '2026-12-23T01:00:00.000Z' }));
  put(join(runsDir, 'effects.jsonl'), `${lines.join('\n')}\n`);
}

export function writeManifest(runsDir: string, fields: Record<string, unknown>): void {
  const base = { start: '2026-12-23T00:00:00+10:00', end: null, pid: 4242, nodeVersion: 'v22.18.0', gitSha: 'abc1234', config: {}, restartCount: 0, logSha256: null };
  put(join(runsDir, 'shift-manifest.json'), `${JSON.stringify({ ...base, ...fields }, null, 2)}\n`);
}

export function writeTirionResult(runsDir: string, itemId: string, attempt: number, classification = 'success'): void {
  const body = {
    session_id: `sess-${itemId}-${attempt}`,
    exit_code: classification === 'success' ? 0 : 1,
    exit_classification: classification,
    outcome: { status: classification === 'success' ? 'completed' : 'failed' },
    final_text: 'done',
    usage: { turn: { provider_request_attempts: 7, input_tokens: 1000, output_tokens: 250 } },
  };
  put(join(runsDir, 'tirion', `${encodeURIComponent(itemId)}-${attempt}.json`), JSON.stringify(body));
}

export async function writeQuarantine(runsDir: string, file: string, reason: { at: string; survivors: number }): Promise<void> {
  const memory = createQuarantineMemory({ dir: join(runsDir, 'memory') });
  await memory.quarantine(file, {
    stage: 'TESTS_WRITTEN',
    survivingMutants: Array.from({ length: reason.survivors }, (_, i) => ({
      line: 10 + i,
      mutator: 'ConditionalExpression',
      original: `a${i} > b`,
      mutated: 'true',
    })),
    gateStatus: 'n/a',
    attempts: 2,
    at: reason.at,
  });
}

export const LOCAL_NOTE = 'RUN_MODE=local: no push, PR, Sonar gate or merge';

/** The log lines of one item that ran to a finished local-mode outcome, as the workflow writes them. */
export function localItemLog(id: string, sha: string, minute: number, outcomeLine = `workflow finished outcome=LOCAL_ONLY (${LOCAL_NOTE})`): string[] {
  const at = (offset: number): string => `00:${String(minute + offset).padStart(2, '0')}:00`;
  return [
    logLine(at(0), 'STATE', id, 'starting in cycle 1'),
    logLine(at(1), 'TESTFORGE', id, 'tirion round 1 success session=sess-1 requests=7'),
    logLine(at(2), 'TESTS_WRITTEN', id, `committed ${sha}`),
    logLine(at(3), 'GATEKEEPER', id, `${LOCAL_NOTE}; tests stay on local branch gulaam/harden-${id}`),
    logLine(at(4), 'STATE', id, outcomeLine),
  ];
}

/** A local-mode (demo) night: three files, all mutation-verified and kept local. No PR, no gate, no merge. */
export function buildLocalRun(runsDir: string): void {
  const ids = ['kilo', 'lima', 'mike'];
  writeItems(
    runsDir,
    ids.map((id, index) => item(id, 'MUTATION_VERIFIED', { mutationScore: [90.57, 100, 95][index] ?? 100, branch: `gulaam/harden-${id}` })),
  );
  const lines = ids.flatMap((id, index) => localItemLog(id, `abc${index}def00000`.slice(0, 12), index * 10));
  const sha = writeLog(runsDir, [logLine('00:00:00', 'STATE', '-', 'shift started'), ...lines]);
  writeEffects(runsDir, ids.map((id) => ({ key: `${id}:tirion:r1`, meta: { attempt: 1 } })));
  writeManifest(runsDir, { end: '2026-12-23T01:00:00+10:00', logSha256: sha });
}

export const URL_MERGED = 'https://github.com/example-owner/gulaam-target/pull/11';
export const URL_REFUSED = 'https://github.com/example-owner/gulaam-target/pull/12';

/** A mixed night: one merged, one refused at the Sonar gate, one quarantined, one still unfinished. */
export async function buildNormalRun(runsDir: string): Promise<void> {
  writeItems(runsDir, [
    item('alpha', 'MERGED', { prNumber: 11, prUrl: URL_MERGED, mutationScore: 88.5, branch: 'gulaam/alpha' }),
    item('bravo', 'REFUSED', { prNumber: 12, prUrl: URL_REFUSED, mutationScore: 72, branch: 'gulaam/bravo' }),
    item('charlie', 'QUARANTINED', { attempts: 2 }),
    item('delta', 'TESTS_WRITTEN'),
  ]);
  const sha = writeLog(runsDir, [
    logLine('00:00:01', 'STATE', '-', 'shift started'),
    logLine('00:01:00', 'SCOUT', 'alpha', 'selected src/alpha.ts: score 9, 2 files skipped as quarantined or finished'),
    logLine('00:02:00', 'TESTFORGE', 'alpha', 'tirion round 1 success session=sess-alpha-1 requests=7'),
    logLine('00:30:00', 'SONAR_VERIFIED', 'alpha', 'Sonar gate OK with 0 new issues; merging PR #11'),
    logLine('00:31:00', 'MERGED', 'alpha', 'merged PR #11 into main of example-owner/gulaam-target'),
    logLine('00:32:00', 'HEARTBEAT', '-', 'cycle=1 next=00:50 budget=14/200'),
    logLine('01:00:00', 'SCOUT', 'bravo', 'selected src/bravo.ts: score 8, 3 files skipped as quarantined or finished'),
    logLine('01:10:00', 'TESTFORGE', 'bravo', 'tirion round 1 success session=sess-bravo-1 requests=7'),
    logLine('01:40:00', 'REFUSED', 'bravo', 'not merged: Sonar gate ERROR with 2 new issues; failing conditions: new_violations=2 (ERROR)'),
    logLine('02:00:00', 'SCOUT', 'charlie', 'selected src/charlie.ts: score 7, 4 files skipped as quarantined or finished'),
    logLine('02:10:00', 'TESTFORGE', 'charlie', 'tirion round 1 success session=sess-charlie-1 requests=7'),
    logLine('02:30:00', 'TESTFORGE', 'charlie', 'tirion round 2 failed session=sess-charlie-2 requests=7'),
    logLine('02:31:00', 'QUARANTINED', 'charlie', 'src/charlie.ts quarantined and will not be retried: mutation-failed: kill-rate below threshold'),
    logLine('02:40:00', 'STATE', 'delta', 'resuming from Omega checkpoint n3 (next: judge)'),
    logLine('02:41:00', 'STATE', 'alpha', 'skipped (checkpoint)'),
    logLine('03:00:00', 'HEARTBEAT', '-', 'cycle=2 next=03:20 budget=40/200'),
  ]);
  writeEffects(runsDir, [
    { key: 'alpha:tirion:r1', meta: { attempt: 1 } },
    { key: 'alpha:pr-create:gulaam/alpha', meta: { branch: 'gulaam/alpha', title: 'Harden src/alpha.ts' } },
    { key: 'bravo:tirion:r1', meta: { attempt: 1 } },
    { key: 'charlie:tirion:r1', meta: { attempt: 1 } },
    { key: 'charlie:tirion:r2', meta: { attempt: 2 } },
  ]);
  writeTirionResult(runsDir, 'alpha', 1);
  writeTirionResult(runsDir, 'bravo', 1);
  writeTirionResult(runsDir, 'charlie', 1);
  writeTirionResult(runsDir, 'charlie', 2, 'failure');
  writeManifest(runsDir, { end: '2026-12-23T07:00:00+10:00', restartCount: 1, logSha256: sha });
  await writeQuarantine(runsDir, 'src/charlie.ts', { at: '2026-12-23T02:31:00.000Z', survivors: 12 });
}
