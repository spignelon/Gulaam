import { afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createReportRegenerator, defaultReportFactory, writeReport } from '../src/cli/report.js';
import type { ShiftLogger } from '../src/logging/shiftLogger.js';
import type { GenerateResult } from '../src/report/morningReport.js';

const root = mkdtempSync(join(tmpdir(), 'gulaam-report-'));

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function recording(): { logger: ShiftLogger; lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    logger: { log: (stage, id, message) => void lines.push(`${stage} item=${id} ${message}`), heartbeat: () => undefined },
  };
}

const RESULT = { mdPath: '/r/morning-report.md', htmlPath: '/r/morning-report.html' } as GenerateResult;

describe('writeReport', () => {
  it('generates the report for the given runs directory and logs both paths as a [STATE] line', async () => {
    const { logger, lines } = recording();
    const generate = vi.fn(async () => RESULT);

    expect(await writeReport({ runsDir: '/r', logger, generate })).toBe(true);
    expect(generate).toHaveBeenCalledWith({ runsDir: '/r' });
    expect(lines).toEqual(['STATE item=- morning report written: /r/morning-report.md and /r/morning-report.html']);
  });

  it('never throws: a failure becomes a [STATE] line and a false result', async () => {
    const { logger, lines } = recording();
    const generate = vi.fn(async () => Promise.reject(new Error('runs/ is unreadable')));

    expect(await writeReport({ runsDir: '/r', logger, generate })).toBe(false);
    expect(lines).toEqual(['STATE item=- morning report generation failed: runs/ is unreadable']);
  });

  it('describes a non-Error failure too', async () => {
    const { logger, lines } = recording();

    await writeReport({ runsDir: '/r', logger, generate: async () => Promise.reject('plain text') });

    expect(lines[0]).toContain('failed: plain text');
  });

  it('writes no log line at all when quiet, success or failure', async () => {
    const { logger, lines } = recording();

    expect(await writeReport({ runsDir: '/r', logger, generate: async () => RESULT }, { quiet: true })).toBe(true);
    expect(await writeReport({ runsDir: '/r', logger, generate: async () => Promise.reject(new Error('x')) }, { quiet: true })).toBe(false);
    expect(lines).toEqual([]);
  });
});

describe('createReportRegenerator and defaultReportFactory', () => {
  it('passes the quiet option through', async () => {
    const { logger, lines } = recording();
    const regenerate = createReportRegenerator({ runsDir: '/r', logger, generate: async () => RESULT });

    await regenerate({ quiet: true });
    expect(lines).toEqual([]);
    await regenerate();
    expect(lines).toHaveLength(1);
  });

  it('the default factory writes the real report files into the runs directory it is given', async () => {
    const runsDir = join(root, 'runs');
    mkdirSync(runsDir, { recursive: true });
    const { logger, lines } = recording();

    await defaultReportFactory(logger, runsDir)();

    expect(existsSync(join(runsDir, 'morning-report.md'))).toBe(true);
    expect(existsSync(join(runsDir, 'morning-report.html'))).toBe(true);
    expect(lines[0]).toContain(`morning report written: ${join(runsDir, 'morning-report.md')}`);
  });
});
