import { afterAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createShiftLogger, formatLocalIso } from '../src/logging/shiftLogger.js';

const dir = mkdtempSync(join(tmpdir(), 'gulaam-shift-logger-'));
const logPath = join(dir, 'runs', 'night-shift.log');
const secrets = ['test-token-placeholder', 'top-secret-sonar'];
const fixedNow = () => new Date('2026-12-23T02:14:05Z');
const logger = createShiftLogger({ logPath, now: fixedNow, secrets });

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const lineRegex = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2} \[[A-Z_]+\] item=\S+ .+$/;

function logLines(): string[] {
  return readFileSync(logPath, 'utf8').split('\n').filter((line) => line.length > 0);
}

describe('log', () => {
  it('appends exactly one line per call to the log and to stdout', () => {
    const writeSpy = vi.spyOn(process.stdout, 'write');
    logger.log('QUEUED', 'item-1', 'hello world');
    logger.log('TESTS_WRITTEN', 'item-1', 'tests written');
    expect(writeSpy).toHaveBeenCalledTimes(2);
    writeSpy.mockRestore();

    const lines = logLines();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(lineRegex);
    expect(lines[0]).toMatch(/ \[QUEUED\] item=item-1 hello world$/);
    expect(lines[1]).toMatch(lineRegex);
    expect(lines[1]).toMatch(/ \[TESTS_WRITTEN\] item=item-1 tests written$/);
  });

  it('never truncates or rewrites the log; later lines keep earlier ones', () => {
    logger.log('BRANCH_READY', 'item-2', 'branch ready');
    const lines = logLines();
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('hello world');
    expect(lines[2]).toContain('branch ready');
  });

  it('redacts configured secrets in the log message', () => {
    logger.log('PR_SYNCED', 'item-2', 'pushed with token test-token-placeholder and top-secret-sonar');
    const content = readFileSync(logPath, 'utf8');
    expect(content).not.toContain('test-token-placeholder');
    expect(content).not.toContain('top-secret-sonar');
    expect(content.split('\n').some((line) => line.includes('***'))).toBe(true);
  });
});

describe('heartbeat', () => {
  it('writes a heartbeat line with item=-', () => {
    logger.heartbeat(4, new Date('2026-12-23T02:44:00'), 612, 800);
    const line = logLines().pop();
    expect(line).toMatch(lineRegex);
    expect(line).toMatch(/ \[HEARTBEAT\] item=- cycle=4 next=02:44 budget=612\/800$/);
  });

  it('prints an infinite limit as unlimited', () => {
    logger.heartbeat(2, new Date('2026-12-23T02:44:00'), 25, Infinity);
    expect(logLines().pop()).toMatch(/ budget=25\/unlimited$/);
  });
});

describe('formatLocalIso', () => {
  it('renders local time with numeric offset at seconds precision', () => {
    expect(formatLocalIso(new Date('2026-12-23T02:14:05Z'), 330)).toBe('2026-12-23T07:44:05+05:30');
    expect(formatLocalIso(new Date('2026-12-23T02:14:05Z'), 0)).toBe('2026-12-23T02:14:05+00:00');
    expect(formatLocalIso(new Date('2026-12-23T02:14:05Z'), -420)).toBe('2026-12-22T19:14:05-07:00');
  });
});
