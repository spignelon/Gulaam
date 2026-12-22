import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import {
  createManifest,
  finalizeManifest,
  readManifestLenient,
  recordRestart,
} from '../src/logging/manifest.js';

const root = mkdtempSync(join(tmpdir(), 'gulaam-manifest-'));
let dir = root;
let path = '';
let logPath = '';
let counter = 0;

const info = {
  start: '2026-12-23T00:00:00+05:30',
  pid: 42,
  nodeVersion: 'v22.18.0',
  gitSha: 'a1b2c3d',
  config: { foo: 'bar', openrouterApiKey: '***' },
  restartCount: 0,
};

const LOCAL_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, { encoding: 'utf8' })) as Record<string, unknown>;
}

beforeEach(() => {
  counter += 1;
  dir = join(root, `case-${counter}`);
  mkdirSync(dir, { recursive: true });
  path = join(dir, 'shift-manifest.json');
  logPath = join(dir, 'runs', 'night-shift.log');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('readManifestLenient', () => {
  it('returns {} when the manifest does not exist', () => {
    expect(readManifestLenient(path)).toEqual({});
  });

  it('throws "is unreadable" when the manifest is not valid JSON', () => {
    writeFileSync(path, '{ not json', { encoding: 'utf8' });
    expect(() => readManifestLenient(path)).toThrow(`shift manifest at ${path} is unreadable`);
  });
});

describe('createManifest', () => {
  it('writes the manifest atomically with no leftover tmp file', () => {
    createManifest(path, info);
    expect(existsSync(`${path}.tmp.${process.pid}`)).toBe(false);
    expect(readJson(path)).toMatchObject({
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
  it('increments restartCount from 0 to 2 over two restarts and preserves other fields', () => {
    createManifest(path, info);
    recordRestart(path);
    expect(readJson(path).restartCount).toBe(1);
    recordRestart(path);
    const content = readJson(path);
    expect(content.restartCount).toBe(2);
    expect(content.start).toBe(info.start);
    expect(content.gitSha).toBe(info.gitSha);
    expect(content.config).toEqual(info.config);
    expect(existsSync(`${path}.tmp.${process.pid}`)).toBe(false);
  });

  it('throws when the manifest is missing and does not create one', () => {
    expect(() => recordRestart(path)).toThrow('missing');
    expect(existsSync(path)).toBe(false);
  });

  it('throws when the manifest is corrupt and leaves it untouched', () => {
    writeFileSync(path, 'garbage', { encoding: 'utf8' });
    expect(() => recordRestart(path)).toThrow('is unreadable');
    expect(readFileSync(path, { encoding: 'utf8' })).toBe('garbage');
  });
});

describe('finalizeManifest', () => {
  it('writes the sha256 of the log bytes and leaves the log byte-identical', () => {
    createManifest(path, info);
    mkdirSync(dirname(logPath), { recursive: true });
    writeFileSync(logPath, 'line one\nline two\n', { encoding: 'utf8' });
    const before = readFileSync(logPath);

    finalizeManifest(path, logPath);

    const after = readFileSync(logPath);
    expect(after.equals(before)).toBe(true);
    const content = readJson(path);
    expect(content.logSha256).toBe(createHash('sha256').update(before).digest('hex'));
    expect(content.start).toBe(info.start);
  });

  it('writes end in local ISO-8601 format with a numeric offset', () => {
    createManifest(path, info);
    mkdirSync(dirname(logPath), { recursive: true });
    writeFileSync(logPath, 'x\n', { encoding: 'utf8' });
    finalizeManifest(path, logPath);
    expect(String(readJson(path).end)).toMatch(LOCAL_ISO);
  });

  it('throws when the manifest is corrupt', () => {
    writeFileSync(path, '{', { encoding: 'utf8' });
    mkdirSync(dirname(logPath), { recursive: true });
    writeFileSync(logPath, 'x\n', { encoding: 'utf8' });
    expect(() => finalizeManifest(path, logPath)).toThrow('is unreadable');
  });
});
