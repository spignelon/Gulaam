import { createHash } from 'crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { formatLocalIso } from './shiftLogger.js';

export interface ShiftManifest {
  start: string;
  end: string | null;
  pid: number;
  nodeVersion: string;
  gitSha: string;
  config: Record<string, unknown>;
  restartCount: number;
  logSha256: string | null;
}

export interface ManifestInfo {
  start: string;
  pid: number;
  nodeVersion: string;
  gitSha: string;
  config: Record<string, unknown>;
  restartCount: number;
}

function tmpPath(path: string): string {
  return `${path}.tmp.${process.pid}`;
}

function writeAtomic(path: string, data: unknown): void {
  writeFileSync(tmpPath(path), JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8' });
  renameSync(tmpPath(path), path);
}

export function readManifestLenient(path: string): Partial<ShiftManifest> {
  if (!existsSync(path)) {
    return {};
  }
  try {
    return JSON.parse(readFileSync(path, { encoding: 'utf8' })) as Partial<ShiftManifest>;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`shift manifest at ${path} is unreadable: ${reason}`);
  }
}

export function createManifest(path: string, info: ManifestInfo): void {
  const manifest: ShiftManifest = {
    start: info.start,
    end: null,
    pid: info.pid,
    nodeVersion: info.nodeVersion,
    gitSha: info.gitSha,
    config: info.config,
    restartCount: info.restartCount,
    logSha256: null,
  };
  writeAtomic(path, manifest);
}

export function recordRestart(path: string): void {
  if (!existsSync(path)) {
    throw new Error(`shift manifest at ${path} is missing; cannot record restart`);
  }
  const existing = readManifestLenient(path);
  const previous = typeof existing.restartCount === 'number' ? existing.restartCount : 0;
  writeAtomic(path, {
    start: existing.start ?? '',
    end: existing.end ?? null,
    pid: process.pid,
    nodeVersion: existing.nodeVersion ?? '',
    gitSha: existing.gitSha ?? '',
    config: existing.config ?? {},
    restartCount: previous + 1,
    logSha256: existing.logSha256 ?? null,
  });
}

export function finalizeManifest(path: string, logPath: string): void {
  const existing = readManifestLenient(path);
  const logBytes = readFileSync(logPath);
  const logSha256 = createHash('sha256').update(logBytes).digest('hex');
  writeAtomic(path, {
    ...existing,
    end: formatLocalIso(new Date()),
    logSha256,
  } as ShiftManifest);
}
