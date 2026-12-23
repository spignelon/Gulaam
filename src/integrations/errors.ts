/** Typed errors for the Sonar, git and GitHub integrations. None of them ever carries a token. */

export class SonarApiError extends Error {
  readonly endpoint: string;
  readonly status: number | undefined;

  constructor(endpoint: string, message: string, status?: number, options?: ErrorOptions) {
    super(`Sonar ${endpoint}: ${message}`, options);
    this.name = 'SonarApiError';
    this.endpoint = endpoint;
    this.status = status;
  }
}

/** The compute-engine task finished as FAILED or CANCELED. */
export class SonarTaskError extends Error {
  readonly ceTaskId: string;
  readonly taskStatus: string;

  constructor(ceTaskId: string, taskStatus: string) {
    super(`Sonar analysis task ${ceTaskId} ended as ${taskStatus}`);
    this.name = 'SonarTaskError';
    this.ceTaskId = ceTaskId;
    this.taskStatus = taskStatus;
  }
}

export class SonarTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(what: string, timeoutMs: number) {
    super(`Timed out after ${timeoutMs} ms waiting for ${what}`);
    this.name = 'SonarTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export class SonarScanError extends Error {
  constructor(message: string) {
    super(`SonarScanner: ${message}`);
    this.name = 'SonarScanError';
  }
}

export class GitCommandError extends Error {
  readonly args: readonly string[];
  readonly code: number;
  readonly stderr: string;

  constructor(args: readonly string[], code: number, stderr: string) {
    super(`git ${args.join(' ')} failed with code ${code}: ${stderr.trim()}`);
    this.name = 'GitCommandError';
    this.args = args;
    this.code = code;
    this.stderr = stderr;
  }
}

export class GitHubCommandError extends Error {
  readonly args: readonly string[];
  readonly code: number;
  readonly stderr: string;

  constructor(args: readonly string[], code: number, stderr: string, detail?: string) {
    const suffix = detail === undefined ? stderr.trim() : detail;
    super(`gh ${args.join(' ')} failed with code ${code}: ${suffix}`);
    this.name = 'GitHubCommandError';
    this.args = args;
    this.code = code;
    this.stderr = stderr;
  }
}

/** The fork safety guard refused to start (AGENTS.md §4.3b). */
export class ForkGuardError extends Error {
  constructor(message: string) {
    super(`Fork guard: ${message}`);
    this.name = 'ForkGuardError';
  }
}

/** Clean-tree recovery (reset --hard, clean -fd) refused because the repository is not provably the target. */
export class RecoveryRefusedError extends Error {
  constructor(message: string) {
    super(`Recovery refused: ${message}`);
    this.name = 'RecoveryRefusedError';
  }
}

/** A merge was requested without a passing gate result. */
export class MergeRefusedError extends Error {
  constructor(message: string) {
    super(`Merge refused: ${message}`);
    this.name = 'MergeRefusedError';
  }
}

/** The Tirion result file was missing or did not match the expected shape. */
export class TirionResultError extends Error {
  readonly resultFile: string;

  constructor(resultFile: string, message: string, options?: ErrorOptions) {
    super(`Tirion result ${resultFile}: ${message}`, options);
    this.name = 'TirionResultError';
    this.resultFile = resultFile;
  }
}

/** Tirion rejected our invocation (exit 2/3) or could not be started. This is a bug in Gulaam, so it is loud. */
export class TirionInvocationError extends Error {
  readonly exitCode: number | undefined;
  readonly stderr: string;

  constructor(message: string, exitCode: number | undefined, stderr: string, options?: ErrorOptions) {
    super(`Tirion invocation: ${message}`, options);
    this.name = 'TirionInvocationError';
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

/** Text every ShiftInterruptedError message starts with; a failed Omega step carries only the message, so this is how it is recognised. */
export const INTERRUPTED_MARKER = 'interrupted by a stop request';

/**
 * A stop (first SIGINT or SIGTERM) ended a child before it finished. This is an interruption, never a result: nothing
 * may journal it, quarantine for it, refuse for it or spend a retry on it. The next start resumes at the same step.
 */
export class ShiftInterruptedError extends Error {
  constructor(what: string) {
    super(`${INTERRUPTED_MARKER}: ${what}`);
    this.name = 'ShiftInterruptedError';
  }
}

export function isInterruptedMessage(text: string): boolean {
  return text.includes(INTERRUPTED_MARKER);
}

/** The live quota endpoint failed or returned an unexpected payload. Never carries the API key. */
export class QuotaReadError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(`Quota read: ${message}`);
    this.name = 'QuotaReadError';
    this.status = status;
  }
}
