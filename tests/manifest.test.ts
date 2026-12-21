import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { createManifest, finalizeManifest, recordRestart } from '../src/logging/manifest.js';

const dir = mkdtempSync(join(tmpdir(), 'gulaam-manifest-'));
const path = join(dir, 'shift-manifest.json');
const logPath = join(dir, 'runs', 'night-shift.log');

const info = {
  start: '2026-12-23T00:00:00Z',
  pid: 42,
  nodeVersion: 'v22.18.0',
  gitSha: 'a1b2c3d',
  config: { foo: 'bar', openrouterApiKey: '***' },
  restartCount: 0,
};

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('createManifest', () => {
  it('writes the manifest atomically with no leftover tmp file', () => {
    createManifest(path, info);
    const tmp = `${path}.tmp.${process.pid}`;
    expect(existsSync(tmp)).toBe(false);
    const content = JSON.parse(readFileSync(path, { encoding: 'utf8' }));
    expect(content).toMatchObject({
      start: info.start,
      end: null,
      pid: info.pid,
      nodeVersion: info.nodeVersion,
      gitSha: info.gitSha,
      config: info.config,
      restartCount: 0,
      logSha256: null,
    });
  });
});

describe('recordRestart', () => {
  it('bumps restartCount and preserves other fields', () => {
    recordRestart(path);
    recordRestart(path);
    const content = JSON.parse(readFileSync(path, { encoding: 'utf8' }));
    expect(content.restartCount).toBe(2);
    expect(content.gitSha).toBe('a1b2c3d');
    expect(content.config).toEqual(info.config);
  });
});

describe('finalizeManifest', () => {
  it('sets end and the log SHA-256, and never writes to the log', () => {
    mkdirSync(dirname(logPath), { recursive: true });
    writeFileSync(logPath, 'line one\nline two\n', { encoding: 'utf8' });
    const logBytesBefore = readFileSync(logPath);
    finalizeManifest(path, logPath);
    const logBytesAfter = readFileSync(logPath);
    expect(logBytesAfter).toEqual(logBytesBefore);

    const content = JSON.parse(readFileSync(path, { encoding: 'utf8' }));
    expect(typeof content.end).toBe('string');
    expect(content.end.length).toBeGreaterThan(0);
    expect(content.logSha256).toBe(createHash('sha256').update(logBytesBefore).digest('hex'));
    expect(content.restartCount).toBe(2);
  });
});
