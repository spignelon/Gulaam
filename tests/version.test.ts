import { describe, it, expect } from 'vitest';
import { gulaamVersion } from '../src/version.js';

describe('gulaamVersion', () => {
  it('returns the package version string', () => {
    expect(gulaamVersion()).toBe('0.1.0');
  });
});
