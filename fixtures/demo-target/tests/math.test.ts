import { describe, expect, it } from 'vitest';
import { clamp } from '../src/math.js';

describe('clamp', () => {
  it('returns a value that is already in range', () => {
    expect(clamp(5, 0, 10)).toBe(5);
  });
});
