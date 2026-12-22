import { describe, expect, it } from 'vitest';
import { buildInitialPrompt, buildRetryPrompt } from '../src/integrations/prompts.js';

const issues = [{ rule: 'typescript:S1234', line: 12, message: 'Remove this unused variable' }];

describe('buildInitialPrompt', () => {
  const input = {
    file: 'src/a.ts',
    uncoveredLines: [3, 4, 9],
    uncoveredConditions: 2,
    openIssues: issues,
    houseStyle: 'Use describe/it from vitest.',
    testFile: 'tests/a.test.ts',
  };

  it('is deterministic and carries the constraints', () => {
    const prompt = buildInitialPrompt(input);
    expect(buildInitialPrompt(input)).toBe(prompt);
    expect(prompt).toContain('`src/a.ts`');
    expect(prompt).toContain('Uncovered lines: 3 (lines 3, 4, 9)');
    expect(prompt).toContain('Uncovered conditions: 2');
    expect(prompt).toContain('line 12: [typescript:S1234] Remove this unused variable');
    expect(prompt).toContain('Use describe/it from vitest.');
    expect(prompt).toContain('Never edit the source file `src/a.ts`');
    expect(prompt).toContain('Do not commit');
    expect(prompt).toContain('Run the repository\'s Vitest on the test file');
    expect(prompt).toContain('Put the tests in `tests/a.test.ts`.');
  });

  it('handles empty issues, empty line lists and an unspecified test file', () => {
    const prompt = buildInitialPrompt({ ...input, uncoveredLines: [], openIssues: [], testFile: undefined });
    expect(prompt).toContain('Uncovered lines: none');
    expect(prompt).toContain('No open SonarQube issues');
    expect(prompt).toContain('follows the existing test layout');
  });
});

describe('buildRetryPrompt', () => {
  it('lists each surviving mutant concretely', () => {
    const prompt = buildRetryPrompt({
      file: 'src/a.ts',
      survivingMutants: [
        { line: 7, mutator: 'ConditionalExpression', original: 'x > 1', mutated: 'true' },
        { line: 9, mutator: 'StringLiteral', original: '"a"', mutated: '""' },
      ],
    });
    expect(prompt).toContain('line 7, mutator ConditionalExpression: `x > 1` was mutated to `true`');
    expect(prompt).toContain('line 9, mutator StringLiteral: `"a"` was mutated to `""`');
    expect(prompt).toContain('Never edit the source file `src/a.ts`');
    expect(prompt).toContain('Do not commit');
    expect(prompt).toContain('Run the repository\'s Vitest');
  });
});
