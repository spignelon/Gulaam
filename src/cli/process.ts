import type { ShiftLogger } from '../logging/shiftLogger.js';

/** Where fatal errors and signal notices go: the shift log once a command has one, always the terminal. */
export interface FatalSink {
  attach(logger: ShiftLogger): void;
  note(message: string): void;
  fatal(message: string): void;
}

export function createFatalSink(write: (text: string) => void): FatalSink {
  let logger: ShiftLogger | undefined;
  return {
    attach(next) {
      logger = next;
    },
    note(message) {
      write(message);
      logger?.log('STATE', '-', message);
    },
    fatal(message) {
      write(`FATAL ${message}`);
      logger?.log('STATE', '-', `FATAL ${message}`);
    },
  };
}

/** The part of `process` the handlers use, so tests can pass an emitter. */
export interface ProcessLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  exit(code: number): unknown;
}

export const EXIT_FORCED_SIGNAL = 130;

function describe(reason: unknown): string {
  if (reason instanceof Error) {
    return reason.stack ?? reason.message;
  }
  return String(reason);
}

/**
 * Unhandled rejections and uncaught exceptions are logged and exit non-zero. The first SIGTERM or SIGINT asks the
 * shift to stop after the step in flight; a second one exits at once (the checkpointer and effects journal make
 * that safe).
 */
export function installProcessHandlers(proc: ProcessLike, sink: FatalSink, requestStop: () => void): void {
  let signals = 0;
  proc.on('unhandledRejection', (reason: unknown) => {
    sink.fatal(`unhandled promise rejection: ${describe(reason)}`);
    proc.exit(1);
  });
  proc.on('uncaughtException', (error: unknown) => {
    sink.fatal(`uncaught exception: ${describe(error)}`);
    proc.exit(1);
  });
  const onSignal = (name: string): void => {
    signals += 1;
    if (signals > 1) {
      sink.fatal(`${name} received again: exiting now; the next start resumes from the checkpoints`);
      proc.exit(EXIT_FORCED_SIGNAL);
      return;
    }
    sink.note(`${name} received: finishing the step in flight, then stopping (send it again to exit at once)`);
    requestStop();
  };
  proc.on('SIGTERM', () => onSignal('SIGTERM'));
  proc.on('SIGINT', () => onSignal('SIGINT'));
}
