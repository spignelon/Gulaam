import { appendFileSync, mkdirSync } from 'fs';
import { dirname } from 'path';
import { Stage } from '../types.js';

/** SCOUT, TESTFORGE, MUTATIONJUDGE and GATEKEEPER are the four roles of the shift workflow. */
export type LogStage =
  | Stage
  | 'HEARTBEAT'
  | 'STATE'
  | 'QUOTA'
  | 'PREFLIGHT'
  | 'RECOVERY'
  | 'SCOUT'
  | 'TESTFORGE'
  | 'MUTATIONJUDGE'
  | 'GATEKEEPER';

export interface ShiftLogger {
  log(stage: LogStage, itemId: string, message: string): void;
  /** `max` may be Infinity (no limit); it is printed as `unlimited`. */
  heartbeat(cycle: number, nextAt: Date, used: number, max: number): void;
}

export interface ShiftLoggerOptions {
  logPath: string;
  now?: () => Date;
  secrets?: string[];
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatLocalIso(date: Date, offsetMinutes: number = -date.getTimezoneOffset()): string {
  const local = new Date(date.getTime() + offsetMinutes * 60 * 1000);
  const absOffset = Math.abs(offsetMinutes);
  const sign = offsetMinutes >= 0 ? '+' : '-';
  return (
    `${local.getUTCFullYear()}-${pad2(local.getUTCMonth() + 1)}-${pad2(local.getUTCDate())}T` +
    `${pad2(local.getUTCHours())}:${pad2(local.getUTCMinutes())}:${pad2(local.getUTCSeconds())}${sign}` +
    `${pad2(Math.floor(absOffset / 60))}:${pad2(absOffset % 60)}`
  );
}

function formatHhMm(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function createShiftLogger({ logPath, now = () => new Date(), secrets = [] }: ShiftLoggerOptions): ShiftLogger {
  const orderedSecrets = [...secrets].filter(Boolean).sort((a, b) => b.length - a.length);
  mkdirSync(dirname(logPath), { recursive: true });

  function redact(message: string): string {
    let redacted = message;
    for (const secret of orderedSecrets) {
      if (secret.length === 0) {
        continue;
      }
      redacted = redacted.split(secret).join('***');
    }
    return redacted;
  }

  function writeLine(line: string): void {
    appendFileSync(logPath, `${line}\n`, { encoding: 'utf8' });
    process.stdout.write(`${line}\n`);
  }

  return {
    log(stage, itemId, message) {
      writeLine(`${formatLocalIso(now())} [${stage}] item=${itemId} ${redact(message)}`);
    },
    heartbeat(cycle, nextAt, used, max) {
      writeLine(
        `${formatLocalIso(now())} [HEARTBEAT] item=- cycle=${cycle} next=${formatHhMm(nextAt)} budget=${used}/${Number.isFinite(max) ? max : 'unlimited'}`,
      );
    },
  };
}
