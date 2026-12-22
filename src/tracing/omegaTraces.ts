import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readSync } from 'fs';
import { dirname, join } from 'path';
import type { JsonObject, TraceEvent, TraceSink } from '@future-agi/omega-core';
import { setTraceSink, traced, type TracedKind } from '@future-agi/omega-sdk';
import type { ShiftLogger } from '../logging/shiftLogger.js';

/** Where the spans of a shift go, relative to runs/: beside Omega's checkpoints. */
export function tracesPath(runsDir: string): string {
  return join(runsDir, 'omega', 'traces.jsonl');
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** True when the file exists, is not empty and its last byte is not a newline (a write that a kill cut short). */
function endsUnterminated(path: string): boolean {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
  try {
    const { size } = fstatSync(fd);
    if (size === 0) {
      return false;
    }
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } finally {
    closeSync(fd);
  }
}

export interface TraceFileSinkOptions {
  path: string;
  logger: ShiftLogger;
}

/**
 * A trace sink that appends one JSON line per span (the span's Omega `TraceEvent`, unchanged) to `path`. Append-only,
 * and tolerant of a truncated last line: when the file ends mid-line (a kill during a write), the next span starts on a
 * new line and the readers skip the fragment. A write that fails never reaches the shift: it is logged and dropped.
 */
export function createTraceFileSink({ path, logger }: TraceFileSinkOptions): TraceSink {
  let checkedTail = false;
  return {
    record(event: TraceEvent): void {
      try {
        mkdirSync(dirname(path), { recursive: true });
        const prefix = !checkedTail && endsUnterminated(path) ? '\n' : '';
        appendFileSync(path, `${prefix}${JSON.stringify(event)}\n`, { encoding: 'utf8' });
        checkedTail = true;
      } catch (error) {
        logger.log('STATE', '-', `omega trace sink: could not write a span to ${path}: ${describe(error)}`);
      }
    },
  };
}

/** Makes every `traced(...)` call of this process record to runs/omega/traces.jsonl. Returns the sink it installed. */
export function installTraceSink(runsDir: string, logger: ShiftLogger): TraceSink {
  const sink = createTraceFileSink({ path: tracesPath(runsDir), logger });
  setTraceSink(sink);
  return sink;
}

export interface SpanOptions {
  /** Record the call's result in the span (bounded and secret-masked by Omega). Off by default. */
  captureOutput?: boolean;
}

/**
 * Runs `work` inside one Omega SDK `traced` span. The call's arguments are never recorded (prompts and commands can be
 * large), only the name, kind, `metadata` and, if asked, the result. With no sink installed `work` simply runs.
 * The result or the rejection is `work`'s own.
 */
export function traceSpan<T>(
  name: string,
  kind: TracedKind,
  metadata: JsonObject,
  work: () => Promise<T>,
  options: SpanOptions = {},
): Promise<T> {
  return traced(work, { name, kind, metadata, captureInput: false, captureOutput: options.captureOutput === true })();
}
