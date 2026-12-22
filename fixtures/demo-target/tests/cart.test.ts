import { describe, expect, it } from 'vitest';
import { Cart } from '../src/cart.js';

describe('Cart', () => {
  it('adds up the lines without a discount', () => {
    const cart = new Cart();
    cart.add('apple', 120, 2);
    cart.add('pear', 80);
    expect(cart.totalCents()).toBe(320);
  });
});
