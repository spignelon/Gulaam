/**
 * Minimal glob matcher for TARGET_EXCLUDE_GLOBS: `*` (no slash), `?` (one non-slash char),
 * `**` (anything, including slashes; `**` followed by `/` also matches zero directories) and literals.
 * A pattern with no wildcard also matches everything below it, so `src/generated` excludes the directory.
 */

const REGEX_SPECIAL = /[.+^${}()|[\]\\]/g;

function normalisePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '');
}

function starToken(glob: string, index: number): { source: string; advance: number } {
  if (glob[index + 1] !== '*') {
    return { source: '[^/]*', advance: 0 };
  }
  if (glob[index + 2] === '/') {
    return { source: '(?:.*/)?', advance: 2 };
  }
  return { source: '.*', advance: 1 };
}

function tokenFor(glob: string, index: number): { source: string; advance: number } {
  const char = glob.charAt(index);
  if (char === '*') {
    return starToken(glob, index);
  }
  if (char === '?') {
    return { source: '[^/]', advance: 0 };
  }
  return { source: char.replace(REGEX_SPECIAL, '\\$&'), advance: 0 };
}

export function globToRegExp(glob: string): RegExp {
  const pattern = normalisePath(glob);
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const token = tokenFor(pattern, index);
    source += token.source;
    index += token.advance;
  }
  const isLiteral = !/[*?]/.test(pattern);
  return new RegExp(isLiteral ? `^${source}(?:/.*)?$` : `^${source}$`);
}

export function matchesGlob(path: string, glob: string): boolean {
  return globToRegExp(glob).test(normalisePath(path));
}

export function isExcluded(path: string, globs: readonly string[]): boolean {
  return globs.some((glob) => matchesGlob(path, glob));
}

const TEST_DIR = /(^|\/)(tests?|__tests__|__mocks__)\//;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

export function isTestFile(path: string): boolean {
  const normalised = normalisePath(path);
  return TEST_DIR.test(normalised) || TEST_FILE.test(normalised);
}
