export interface OpenIssue {
  rule: string;
  line: number;
  message: string;
}

export interface InitialPromptInput {
  file: string;
  /** Uncovered line numbers, or just their count when the numbers are unknown. */
  uncoveredLines: number | readonly number[];
  uncoveredConditions: number | readonly number[];
  openIssues: readonly OpenIssue[];
  houseStyle: string;
  /** Where the test file should live. When absent Tirion follows the target's existing layout. */
  testFile?: string;
}

export interface SurvivingMutant {
  line: number;
  mutator: string;
  original: string;
  mutated: string;
}

export interface RetryPromptInput {
  file: string;
  survivingMutants: readonly SurvivingMutant[];
  testFile?: string;
}

function describeCoverage(label: string, value: number | readonly number[]): string {
  if (typeof value === 'number') {
    return `- ${label}: ${value}`;
  }
  return value.length === 0 ? `- ${label}: none` : `- ${label}: ${value.length} (lines ${value.join(', ')})`;
}

function describeIssues(issues: readonly OpenIssue[]): string[] {
  if (issues.length === 0) {
    return ['- No open SonarQube issues are reported for this file.'];
  }
  return issues.map((issue) => `- line ${issue.line}: [${issue.rule}] ${issue.message}`);
}

function describeMutants(mutants: readonly SurvivingMutant[]): string[] {
  return mutants.map(
    (mutant) =>
      `- line ${mutant.line}, mutator ${mutant.mutator}: \`${mutant.original}\` was mutated to \`${mutant.mutated}\` and no test failed`,
  );
}

function testLocationRule(testFile: string | undefined): string {
  return testFile === undefined
    ? 'Put the tests in a test file that follows the existing test layout and naming of this repository.'
    : `Put the tests in \`${testFile}\`.`;
}

function constraintRules(file: string, testFile: string | undefined): string[] {
  return [
    `1. Write or extend tests only. Never edit the source file \`${file}\` or any other non-test file.`,
    `2. ${testLocationRule(testFile)}`,
    '3. Do not run any git command that changes state. Do not commit, stage, stash, branch or push.',
    '4. Run the repository\'s Vitest on the test file you wrote and make it pass before you finish.',
    '5. Assert real behaviour. Tests that only execute code without checking results are not acceptable.',
  ];
}

export function buildInitialPrompt(input: InitialPromptInput): string {
  return [
    `Write Vitest unit tests for \`${input.file}\` to raise its coverage and verify its behaviour.`,
    '',
    'Coverage gaps reported by SonarQube:',
    describeCoverage('Uncovered lines', input.uncoveredLines),
    describeCoverage('Uncovered conditions', input.uncoveredConditions),
    '',
    'Open SonarQube issues in this file. Cover the code around them and do not add new issues:',
    ...describeIssues(input.openIssues),
    '',
    'House style:',
    input.houseStyle,
    '',
    'Rules:',
    ...constraintRules(input.file, input.testFile),
    '',
    'When done, reply with a short summary of the tests you added and the result of the Vitest run.',
  ].join('\n');
}

export function buildRetryPrompt(input: RetryPromptInput): string {
  return [
    `Mutation testing found that the existing tests for \`${input.file}\` miss some behaviour.`,
    'These mutants survived, meaning the mutated code still passed every test:',
    ...describeMutants(input.survivingMutants),
    '',
    'Strengthen the tests so each of these mutants would be killed.',
    '',
    'Rules:',
    ...constraintRules(input.file, input.testFile),
    '',
    'When done, reply with a short summary of the assertions you added and the result of the Vitest run.',
  ].join('\n');
}
