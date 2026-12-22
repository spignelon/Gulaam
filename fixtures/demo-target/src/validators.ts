export function isEmail(value: string): boolean {
  const trimmed = value.trim();
  const at = trimmed.indexOf('@');
  if (at < 1 || at !== trimmed.lastIndexOf('@')) {
    return false;
  }
  const domain = trimmed.slice(at + 1);
  return domain.includes('.') && !domain.startsWith('.') && !domain.endsWith('.');
}

export interface PasswordReport {
  valid: boolean;
  problems: string[];
}

/** A password needs 8+ characters, a digit, a lower- and an upper-case letter, and no spaces. */
export function validatePassword(password: string): PasswordReport {
  const problems: string[] = [];
  if (password.length < 8) {
    problems.push('must be at least 8 characters');
  }
  if (!/[0-9]/.test(password)) {
    problems.push('must contain a digit');
  }
  if (!/[a-z]/.test(password)) {
    problems.push('must contain a lower-case letter');
  }
  if (!/[A-Z]/.test(password)) {
    problems.push('must contain an upper-case letter');
  }
  if (password.includes(' ')) {
    problems.push('must not contain spaces');
  }
  return { valid: problems.length === 0, problems };
}

export function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}
