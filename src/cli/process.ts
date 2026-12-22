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
  off(event: string, listener: (...args: unknown[]) => void): unknown;
  exit(code: number): unknown;
}

export const EXIT_FORCED_SIGNAL = 130;

function describe(reason: unknown): string {
  if (reason instanceof Error) {
    return reason.stack ?? reason.message;
  }
  return String(reason);
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The one place a signal reaches the children: they run in their own process groups and would never see it otherwise. */
function stopChildren(sink: FatalSink, terminateChildren: () => number): void {
  try {
    terminateChildren();
  } catch (error) {
    sink.note(`shutdown: could not terminate every child: ${describeError(error)}`);
  }
}

/**
 * Unhandled rejections and uncaught exceptions are logged and exit non-zero. The first SIGTERM or SIGINT asks the
 * shift to stop after the step in flight and terminates the recorded children (`terminateChildren`, one line each);
 * a second one exits at once (the checkpointer and effects journal make that safe). Returns the function that removes
 * the SIGTERM and SIGINT listeners again, for when the command has ended.
 */
export function installProcessHandlers(
  proc: ProcessLike,
  sink: FatalSink,
  requestStop: () => void,
  terminateChildren: () => number = () => 0,
): () => void {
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
    stopChildren(sink, terminateChildren);
  };
  const onTerm = (): void => onSignal('SIGTERM');
  const onInt = (): void => onSignal('SIGINT');
  proc.on('SIGTERM', onTerm);
  proc.on('SIGINT', onInt);
  return () => {
    proc.off('SIGTERM', onTerm);
    proc.off('SIGINT', onInt);
  };
}
