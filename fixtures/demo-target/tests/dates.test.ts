import { describe, expect, it } from 'vitest';
import { daysBetween } from '../src/dates.js';

describe('daysBetween', () => {
  it('counts whole days forwards', () => {
    expect(daysBetween(new Date('2026-01-01T00:00:00Z'), new Date('2026-01-04T00:00:00Z'))).toBe(3);
  });
});
