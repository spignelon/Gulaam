/** Facts a pull request body is written from. Everything here is measured, never invented. */
export interface PrFacts {
  itemId: string;
  file: string;
  branch: string;
  /** Mutation kill-rate in percent, or null when no mutants were measured. */
  killRate: number | null;
  killed: number;
  survived: number;
  timeouts: number;
  /** 1 when the first round of tests passed the mutation check, 2 after the one allowed retry. */
  mutationRounds: number;
  /** Open SonarQube issues the file had when TestForge was briefed. */
  issuesTargeted: number;
  tirionSessionId: string;
  tirionRequests: number;
}

export const FACTS_OPEN = '<facts>';
export const FACTS_CLOSE = '</facts>';
const SESSION_LINE_PREFIX = 'Tirion-session:';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringOf(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  return typeof value === 'string' ? value : undefined;
}

function countOf(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function killRateOf(source: Record<string, unknown>): number | null | undefined {
  const value = source.killRate;
  if (value === null) {
    return null;
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Validates untrusted JSON (a model request, a checkpoint) into PrFacts. */
export function parsePrFacts(raw: unknown): PrFacts | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const strings = [stringOf(raw, 'itemId'), stringOf(raw, 'file'), stringOf(raw, 'branch'), stringOf(raw, 'tirionSessionId')];
  const counts = ['killed', 'survived', 'timeouts', 'mutationRounds', 'issuesTargeted', 'tirionRequests'].map((key) =>
    countOf(raw, key),
  );
  const killRate = killRateOf(raw);
  if (strings.some((s) => s === undefined) || counts.some((c) => c === undefined) || killRate === undefined) {
    return undefined;
  }
  const [itemId, file, branch, tirionSessionId] = strings as string[];
  const [killed, survived, timeouts, mutationRounds, issuesTargeted, tirionRequests] = counts as number[];
  return {
    itemId: itemId as string,
    file: file as string,
    branch: branch as string,
    killRate,
    killed: killed as number,
    survived: survived as number,
    timeouts: timeouts as number,
    mutationRounds: mutationRounds as number,
    issuesTargeted: issuesTargeted as number,
    tirionSessionId: tirionSessionId as string,
    tirionRequests: tirionRequests as number,
  };
}

export function renderPrTitle(facts: Pick<PrFacts, 'file'>): string {
  return `test: harden ${facts.file}`;
}

/** The line every body ends with; the supervisor's disclosure tooling reads it. */
export function renderPrFooter(facts: Pick<PrFacts, 'tirionSessionId'>): string {
  return `${SESSION_LINE_PREFIX} ${facts.tirionSessionId}`;
}

function describeKillRate(facts: PrFacts): string {
  const rate = facts.killRate === null ? 'not measured' : `${facts.killRate}%`;
  return `${rate} (killed ${facts.killed}, survived ${facts.survived}, timeouts ${facts.timeouts})`;
}

/** The deterministic body: used when the LLM is off, over quota, refused, rate limited or broken. */
export function renderPrBodyTemplate(facts: PrFacts): string {
  return [
    `## Gulaam: harden \`${facts.file}\``,
    '',
    `Gulaam wrote tests for \`${facts.file}\` with headless Tirion and checked them with Stryker mutation testing.`,
    '',
    `- Mutation kill-rate: ${describeKillRate(facts)}`,
    `- Mutation rounds: ${facts.mutationRounds}`,
    `- Open SonarQube issues in the file when briefed: ${facts.issuesTargeted}`,
    `- Tirion model requests: ${facts.tirionRequests}`,
    `- Branch: \`${facts.branch}\``,
    '',
    'This pull request stays a draft until the SonarQube Cloud quality gate passes with zero new issues.',
    '',
    renderPrFooter(facts),
  ].join('\n');
}

/** Adds the footer to model-written text unless it is already there. Never changes the model's own words. */
export function ensurePrFooter(text: string, facts: Pick<PrFacts, 'tirionSessionId'>): string {
  const trimmed = text.trim();
  if (trimmed.includes(`${SESSION_LINE_PREFIX} ${facts.tirionSessionId}`)) {
    return trimmed;
  }
  return `${trimmed}\n\n${renderPrFooter(facts)}`;
}

const SENTENCE_BREAKS: ReadonlySet<string> = new Set(['.', '!', '?', ';', '\n', '\r']);
const GATE_SUBJECTS: ReadonlySet<string> = new Set(['gate', 'gates', 'sonar', 'sonarqube', 'sonarcloud']);
const VERDICT_WORDS: ReadonlySet<string> = new Set([
  'pass', 'passes', 'passed', 'passing', 'approved', 'approves', 'green', 'ok', 'okay', 'succeeded', 'succeeds',
  'success', 'successful', 'successfully', 'cleared', 'clear', 'clean', 'met', 'satisfied', 'accepted', 'verified',
  'validated', 'confirmed', 'zero', 'no', 'none', 'without', 'failed', 'fails', 'fail',
]);
const ISSUE_WORDS: ReadonlySet<string> = new Set([
  'issue', 'issues', 'finding', 'findings', 'smell', 'smells', 'bug', 'bugs', 'vulnerability', 'vulnerabilities',
  'violation', 'violations', 'hotspot', 'hotspots',
]);
const RESOLUTION_WORDS: ReadonlySet<string> = new Set([
  'resolved', 'resolves', 'resolve', 'resolving', 'fixed', 'fixes', 'fix', 'fixing', 'closed', 'closes',
  'addressed', 'addresses', 'eliminated', 'eliminates', 'removed', 'removes', 'cleared', 'clears',
]);
const NEW_ISSUE_REACH = 3;

/** Lower-cased words of a text: runs of letters and digits, found with one index scan (no regex). */
function wordsOf(text: string): string[] {
  const words: string[] = [];
  let current = '';
  for (const char of text.toLowerCase()) {
    const isWordChar = (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9');
    if (isWordChar) {
      current += char;
    } else if (current !== '') {
      words.push(current);
      current = '';
    }
  }
  if (current !== '') {
    words.push(current);
  }
  return words;
}

function sentencesOf(text: string): string[] {
  const sentences: string[] = [];
  let current = '';
  for (const char of text) {
    if (SENTENCE_BREAKS.has(char)) {
      sentences.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  sentences.push(current);
  return sentences;
}

function hasAny(words: readonly string[], set: ReadonlySet<string>): boolean {
  return words.some((word) => set.has(word));
}

/** "new issues", "new SonarQube issues", "new findings": the word `new` with an issue word right behind it. */
function mentionsNewIssues(words: readonly string[]): boolean {
  return words.some(
    (word, index) => word === 'new' && words.slice(index + 1, index + 1 + NEW_ISSUE_REACH).some((next) => ISSUE_WORDS.has(next)),
  );
}

function claimInSentence(sentence: string): string | undefined {
  const words = wordsOf(sentence);
  if (hasAny(words, GATE_SUBJECTS) && hasAny(words, VERDICT_WORDS)) {
    return 'it states a SonarQube gate or analysis result';
  }
  if (mentionsNewIssues(words)) {
    return 'it states how many new issues there are';
  }
  if (hasAny(words, ISSUE_WORDS) && hasAny(words, RESOLUTION_WORDS)) {
    return 'it says an issue was resolved or fixed';
  }
  return undefined;
}

/**
 * The PR body is written before the PR exists, so no Sonar verdict is known and no source issue was fixed. Returns why
 * a model-written body must not be used (it states a gate or analysis result, a count of new issues, or a resolved or
 * fixed issue), or undefined. Deliberately strict: conditional wording ("merges only when the gate is OK") is rejected
 * too, because a false reject only costs the template while a false claim ends up in the PR. Index scans only.
 */
export function findUnsupportedClaim(text: string): string | undefined {
  for (const sentence of sentencesOf(text)) {
    const reason = claimInSentence(sentence);
    if (reason !== undefined) {
      return `${reason}: "${sentence.trim().slice(0, 120)}"`;
    }
  }
  return undefined;
}

/** The one user message of the PR-body agent step: instructions plus the facts as a JSON block. */
export function buildPrBodyPrompt(facts: PrFacts): string {
  return [
    'Write a short pull request description in Markdown (under 150 words) from the facts below.',
    'Use only these facts. Do not invent numbers, test names or results. Do not add a Tirion-session line.',
    'The pull request does not exist yet, so there is no SonarQube verdict: say nothing about the quality gate, about',
    'SonarQube or its analysis, about new issues, or about whether anything passes, passed or will pass.',
    'No source issue has been fixed: the tests only cover gaps. Never say an issue was resolved, fixed or addressed.',
    '',
    FACTS_OPEN,
    JSON.stringify(facts),
    FACTS_CLOSE,
  ].join('\n');
}

/** Finds the facts block with index scans (no backtracking regex) and validates it. */
export function extractPrFacts(text: string): PrFacts | undefined {
  const start = text.indexOf(FACTS_OPEN);
  const end = text.indexOf(FACTS_CLOSE, start + FACTS_OPEN.length);
  if (start < 0 || end < 0) {
    return undefined;
  }
  try {
    return parsePrFacts(JSON.parse(text.slice(start + FACTS_OPEN.length, end)) as unknown);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  }
}

/** Used only when even the facts cannot be read back from the request. */
export const GENERIC_PR_BODY = 'Gulaam test-hardening pull request. It stays a draft until the SonarQube Cloud gate passes.';
