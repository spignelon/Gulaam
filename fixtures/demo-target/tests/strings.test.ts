import { describe, expect, it } from 'vitest';
import { slugify } from '../src/strings.js';

describe('slugify', () => {
  it('lower-cases and dashes a simple title', () => {
    expect(slugify('Hello World')).toBe('hello-world');
  });
});
