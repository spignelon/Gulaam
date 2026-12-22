import { describe, expect, it } from 'vitest';
import { isEmail } from '../src/validators.js';

describe('isEmail', () => {
  it('accepts an ordinary address', () => {
    expect(isEmail('ada@example.com')).toBe(true);
  });
});
