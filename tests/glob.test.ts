import { describe, expect, it } from 'vitest';
import { isExcluded, isTestFile, matchesGlob } from '../src/integrations/glob.js';

describe('matchesGlob', () => {
  it.each([
    ['src/gen/a.ts', 'src/gen/**', true],
    ['src/gen/deep/a.ts', 'src/gen/**', true],
    ['src/a.ts', 'src/*.ts', true],
    ['src/deep/a.ts', 'src/*.ts', false],
    ['src/deep/a.ts', 'src/**/*.ts', true],
    ['src/a.ts', 'src/**/*.ts', true],
    ['src/a.ts', 'src/?.ts', true],
    ['src/ab.ts', 'src/?.ts', false],
    ['src/api.gen.ts', '**/*.gen.ts', true],
    ['src/generated/x.ts', 'src/generated', true],
    ['src/generated.ts', 'src/generated', false],
    ['./src/a.ts', 'src/a.ts', true],
    ['src/a+b.ts', 'src/a+b.ts', true],
  ])('%s vs %s -> %s', (path, glob, expected) => {
    expect(matchesGlob(path, glob)).toBe(expected);
  });
});

describe('isExcluded / isTestFile', () => {
  it('matches any glob', () => {
    expect(isExcluded('src/gen/a.ts', ['x/**', 'src/gen/**'])).toBe(true);
    expect(isExcluded('src/a.ts', [])).toBe(false);
  });

  it.each([
    ['tests/a.ts', true],
    ['src/__tests__/a.ts', true],
    ['src/a.test.ts', true],
    ['src/a.spec.tsx', true],
    ['src/a.ts', false],
    ['src/latest.ts', false],
  ])('%s -> %s', (path, expected) => {
    expect(isTestFile(path)).toBe(expected);
  });
});
