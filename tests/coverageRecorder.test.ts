import { describe, expect, it, vi } from 'vitest';
import { createCoverageRecorder, type CoverageSample } from '../src/workflow/coverageRecorder.js';
import type { CoverageJournal, CoverageReading } from '../src/state/coverageJournal.js';

const NOW = new Date('2026-12-23T00:00:05Z');

function setup(options: { read?: () => Promise<CoverageSample>; append?: (reading: CoverageReading) => void } = {}) {
  const stored: CoverageReading[] = [];
  const journal: CoverageJournal = {
    append: options.append ?? ((reading) => void stored.push(reading)),
    readings: () => stored,
  };
  const lines: string[] = [];
  const logger = { log: (stage: string, id: string, message: string) => void lines.push(`${stage} item=${id} ${message}`) };
  const read = vi.fn(options.read ?? (async () => ({ metrics: { coverage: 41.2, line_coverage: 44 } })));
  const recorder = createCoverageRecorder({
    journal,
    source: 'sonar',
    phases: ['start', 'after-merge'],
    read,
    logger: logger as never,
    now: () => NOW,
  });
  return { recorder, stored, lines, read };
}

describe('createCoverageRecorder', () => {
  it('appends a reading with an ISO timestamp, the source, the phase and the metrics, and logs a STATE line', async () => {
    const w = setup();
    await w.recorder.record('start');

    expect(w.stored).toHaveLength(1);
    expect(w.stored[0]).toEqual({
      ts: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:05[+-]\d\d:\d\d$/),
      source: 'sonar',
      phase: 'start',
      metrics: { coverage: 41.2, line_coverage: 44 },
    });
    expect(w.lines).toEqual(['STATE item=- coverage reading (sonar, start): coverage=41.2% line_coverage=44%']);
  });

  it('records the item and the branch when there are some', async () => {
    const w = setup({ read: async () => ({ metrics: { coverage: 50 }, ref: 'gulaam/harden-a' }) });
    await w.recorder.record('after-merge', 'src-a');

    expect(w.stored[0]).toMatchObject({ phase: 'after-merge', itemId: 'src-a', ref: 'gulaam/harden-a' });
    expect(w.lines[0]).toContain('item=src-a');
  });

  it('does not read at a phase its source has no use for', async () => {
    const w = setup();
    await w.recorder.record('end');

    expect(w.read).not.toHaveBeenCalled();
    expect(w.stored).toEqual([]);
    expect(w.lines).toEqual([]);
  });

  it('logs a failed reading as a STATE line and never throws', async () => {
    const w = setup({
      read: async () => {
        throw new Error('HTTP 503');
      },
    });
    await expect(w.recorder.record('start')).resolves.toBeUndefined();

    expect(w.stored).toEqual([]);
    expect(w.lines).toEqual(['STATE item=- coverage reading (sonar, start) failed: HTTP 503; the shift continues without it']);
  });

  it('logs a reading it could not write, and one that threw a non-error', async () => {
    const full = setup({
      append: () => {
        throw new Error('ENOSPC');
      },
    });
    await full.recorder.record('start');

    expect(full.lines[0]).toContain('failed: ENOSPC');

    const odd = setup({ read: () => Promise.reject('plain') });
    await odd.recorder.record('start', 'src-b');

    expect(odd.lines[0]).toContain('item=src-b coverage reading (sonar, start) failed: plain');
  });

  it('says whether the journal already holds a reading', async () => {
    const w = setup();

    expect(w.recorder.hasReadings()).toBe(false);

    await w.recorder.record('start');

    expect(w.recorder.hasReadings()).toBe(true);
  });

  it('uses the real clock when none is injected', async () => {
    const stored: CoverageReading[] = [];
    const recorder = createCoverageRecorder({
      journal: { append: (reading) => void stored.push(reading), readings: () => stored },
      source: 'local',
      phases: ['end'],
      read: async () => ({ metrics: { coverage: 1 } }),
      logger: { log: () => undefined },
    });
    await recorder.record('end');

    expect(stored[0]?.ts).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
  });
});
