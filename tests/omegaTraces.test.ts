import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TraceEvent, TraceSink } from '@future-agi/omega-core';
import { setTraceSink, withTraceSink } from '@future-agi/omega-sdk';
import type { CommandRunner } from '../src/integrations/commandRunner.js';
import type { SonarClient } from '../src/integrations/sonarClient.js';
import type { ShiftLogger } from '../src/logging/shiftLogger.js';
import { loadTraces } from '../src/report/load.js';
import { createTraceFileSink, installTraceSink, traceSpan, tracesPath } from '../src/tracing/omegaTraces.js';
import { createMutationInvoker, createScanInvoker, createTirionInvoker, traceSonarGate } from '../src/workflow/wiring.js';

afterEach(() => {
  setTraceSink(undefined);
});

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'gulaam-traces-'));
}

function logger(lines: string[] = []): ShiftLogger {
  return { log: (stage, id, message) => void lines.push(`${stage} ${id} ${message}`), heartbeat: vi.fn() };
}

function collector(): { sink: TraceSink; events: TraceEvent[] } {
  const events: TraceEvent[] = [];
  return { sink: { record: (event) => void events.push(event) }, events };
}

function spanOf(event: TraceEvent): { name: unknown; status: unknown; kind: unknown; attributes: Record<string, unknown> } {
  const data = event.data as Record<string, unknown>;
  const attributes = data.attributes as Record<string, unknown>;
  return { name: data.name, status: data.status, kind: attributes['omega.span.kind'], attributes };
}

function fileLines(path: string): string[] {
  return readFileSync(path, { encoding: 'utf8' }).split('\n').filter((line) => line !== '');
}

describe('the trace file sink', () => {
  it('appends one JSON line per span to runs/omega/traces.jsonl', async () => {
    const runsDir = tmp();
    const sink = createTraceFileSink({ path: tracesPath(runsDir), logger: logger() });
    await withTraceSink(sink, async () => {
      await traceSpan('first', 'tool', { file: 'a.ts' }, async () => 1, { captureOutput: true });
      await traceSpan('second', 'chain', {}, async () => 2);
    });
    const lines = fileLines(join(runsDir, 'omega', 'traces.jsonl'));
    expect(lines).toHaveLength(2);
    const first = JSON.parse(lines[0] ?? '') as TraceEvent;
    expect(first.kind).toBe('span.custom');
    expect(spanOf(first)).toMatchObject({ name: 'first', status: 'OK', kind: 'tool', attributes: { output: 1, metadata: { file: 'a.ts' } } });
    expect(typeof (first.data as { durationMs: unknown }).durationMs).toBe('number');
  });

  it('never records a call\'s arguments, and records output only when asked', async () => {
    const { sink, events } = collector();
    await withTraceSink(sink, () => traceSpan('quiet', 'tool', {}, async () => 'result'));
    const { attributes } = spanOf(events[0] as TraceEvent);
    expect('input' in attributes).toBe(false);
    expect('output' in attributes).toBe(false);
  });

  it('records a failed call as an ERROR span and still rejects with the call\'s own error', async () => {
    const { sink, events } = collector();
    await expect(
      withTraceSink(sink, () => traceSpan('boom', 'tool', {}, async () => Promise.reject(new Error('it broke')))),
    ).rejects.toThrow('it broke');
    expect(spanOf(events[0] as TraceEvent)).toMatchObject({ name: 'boom', status: 'ERROR', attributes: { 'error.message': 'it broke' } });
  });

  it('runs the work as it is when no sink is set', async () => {
    expect(await traceSpan('nobody listens', 'tool', {}, async () => 'fine')).toBe('fine');
  });

  it('starts on a new line after a truncated last line, and the reader skips the fragment', async () => {
    const runsDir = tmp();
    const path = tracesPath(runsDir);
    mkdirSync(join(runsDir, 'omega'), { recursive: true });
    writeFileSync(path, '{"kind":"span.custom","data":{"na');
    const sink = createTraceFileSink({ path, logger: logger() });
    await withTraceSink(sink, async () => {
      await traceSpan('after-crash', 'tool', {}, async () => 1);
      await traceSpan('and-another', 'tool', {}, async () => 2);
    });
    const lines = fileLines(path);
    expect(lines).toHaveLength(3);
    const loaded = loadTraces(runsDir);
    expect(loaded.spans.map((span) => span.name)).toEqual(['after-crash', 'and-another']);
    expect(loaded.unreadable.count).toBe(1);
  });

  it('never breaks the shift when it cannot write: the failure goes to the shift log', async () => {
    const dir = tmp();
    const blocker = join(dir, 'a-file');
    writeFileSync(blocker, 'not a directory');
    const lines: string[] = [];
    const sink = createTraceFileSink({ path: join(blocker, 'omega', 'traces.jsonl'), logger: logger(lines) });
    const result = await withTraceSink(sink, () => traceSpan('still works', 'tool', {}, async () => 'ok'));
    expect(result).toBe('ok');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('STATE - omega trace sink: could not write a span');
  });

  it('installTraceSink makes every traced call of the process write to the runs directory', async () => {
    const runsDir = tmp();
    installTraceSink(runsDir, logger());
    await traceSpan('global', 'tool', {}, async () => 1);
    expect(fileLines(tracesPath(runsDir))).toHaveLength(1);
  });
});

describe('what Gulaam traces', () => {
  const ok = { code: 0, stdout: '', stderr: '' };

  it('wraps the headless Tirion invocation', async () => {
    const { sink, events } = collector();
    const invoke = createTirionInvoker({
      spawn: () => {
        throw new Error('spawn is not expected to be reached');
      },
    });
    await expect(
      withTraceSink(sink, () =>
        invoke({
          targetRepoPath: '/t',
          prompt: 'p',
          resultFile: join(tmp(), 'x.json'),
          timeoutSeconds: 1,
          maxModelRequests: 1,
          accountLabel: 'item-1',
        }),
      ),
    ).rejects.toThrow();
    expect(spanOf(events[0] as TraceEvent)).toMatchObject({
      name: 'tirion.invoke',
      kind: 'chain',
      status: 'ERROR',
      attributes: { metadata: { item: 'item-1' } },
    });
  });

  it('wraps the Stryker run only, not the Vitest run before it', async () => {
    const { sink, events } = collector();
    const run = vi.fn<CommandRunner>(async (_cmd, args) => (args[0] === 'vitest' ? ok : { code: -1, stdout: '', stderr: 'boom' }));
    const invoke = createMutationInvoker(run, { targetRepoPath: '/t', minMutationScore: 70, strykerTimeoutMinutes: 1 });
    await withTraceSink(sink, () => invoke('src/a.ts'));
    expect(run).toHaveBeenCalledTimes(2);
    expect(events).toHaveLength(1);
    expect(spanOf(events[0] as TraceEvent)).toMatchObject({
      name: 'stryker.run',
      kind: 'tool',
      attributes: { metadata: { file: 'src/a.ts' } },
    });
  });

  it('wraps the Sonar scan and waits for the task inside the span', async () => {
    const { sink, events } = collector();
    const dir = tmp();
    const workingDir = join(dir, 'runs', 'scannerwork');
    mkdirSync(workingDir, { recursive: true });
    writeFileSync(join(workingDir, 'report-task.txt'), 'ceTaskId=AX-9\n');
    const scan = createScanInvoker(async () => ok, { waitForTask: vi.fn(async () => undefined) } as Pick<SonarClient, 'waitForTask'>, {
      targetRepoPath: dir,
      sonarHostUrl: 'https://sonar.test',
      sonarToken: 'test-token-placeholder',
      sonarTargetOrg: 'o',
      sonarTargetProjectKey: 'p',
      sonarTargetTests: ['src'],
      sonarTargetTestInclusions: ['**/*.test.ts'],
      sonarTargetSourceExclusions: ['**/*.test.ts'],
    }, workingDir);
    expect(await withTraceSink(sink, () => scan({ pullRequest: { key: '5', branch: 'b', base: 'main' } }))).toBe('AX-9');
    expect(spanOf(events[0] as TraceEvent)).toMatchObject({
      name: 'sonar.scan',
      status: 'OK',
      attributes: { output: 'AX-9', metadata: { scope: 'pr-5' } },
    });
  });

  it('wraps the Sonar gate wait and passes everything else through', async () => {
    const { sink, events } = collector();
    const gate = { status: 'OK', newIssues: 0, conditions: [] };
    const evaluateGate = vi.fn(async () => gate);
    const getOpenIssues = vi.fn();
    const traced = traceSonarGate({ evaluateGate, getOpenIssues } as unknown as Pick<SonarClient, 'evaluateGate' | 'getOpenIssues'>);
    expect(traced.getOpenIssues).toBe(getOpenIssues);
    const result = await withTraceSink(sink, () => traced.evaluateGate({ pullRequest: '5' }, ['a.ts'], { intervalMs: 1 }));
    expect(result).toBe(gate);
    expect(evaluateGate).toHaveBeenCalledWith({ pullRequest: '5' }, ['a.ts'], { intervalMs: 1 });
    expect(spanOf(events[0] as TraceEvent)).toMatchObject({ name: 'sonar.gate', attributes: { metadata: { scope: 'pr-5' } } });
    await withTraceSink(sink, () => traced.evaluateGate({ branch: 'main' }));
    expect(spanOf(events[1] as TraceEvent).attributes).toMatchObject({ metadata: { scope: 'branch-main' } });
  });
});

describe('loadTraces', () => {
  it('reads nothing from a missing file', () => {
    expect(loadTraces(tmp())).toMatchObject({ present: false, spans: [] });
  });

  it('skips lines that are not Omega spans and counts them', () => {
    const runsDir = tmp();
    mkdirSync(join(runsDir, 'omega'), { recursive: true });
    const span = (data: unknown, kind = 'span.custom'): string => JSON.stringify({ kind, data });
    const lines = [
      span({ name: 'ok', durationMs: 5, attributes: { 'omega.span.kind': 'tool' } }),
      span({ name: 'no-kind', durationMs: 7 }),
      span({ name: 'negative', durationMs: -1 }),
      span({ name: 'nan', durationMs: 'x' }),
      span({ durationMs: 1 }),
      span({ name: 'other event', durationMs: 1 }, 'run.finished'),
      '[1,2]',
      'null',
    ];
    appendFileSync(tracesPath(runsDir), `${lines.join('\n')}\n`, { flag: 'a' });
    const loaded = loadTraces(runsDir);
    expect(loaded.spans).toEqual([
      { name: 'ok', kind: 'tool', durationMs: 5 },
      { name: 'no-kind', kind: 'unknown', durationMs: 7 },
    ]);
    expect(loaded.unreadable.count).toBe(6);
  });
});
