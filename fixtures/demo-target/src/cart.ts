export interface CartLine {
  sku: string;
  unitPriceCents: number;
  quantity: number;
}

export const MAX_QUANTITY_PER_LINE = 10;

const DISCOUNT_CODES: Record<string, number> = {
  SAVE10: 10,
  SAVE25: 25,
};

export class Cart {
  private readonly lines = new Map<string, CartLine>();
  private discountCode: string | undefined;

  add(sku: string, unitPriceCents: number, quantity = 1): void {
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new RangeError('quantity must be a positive integer');
    }
    if (unitPriceCents < 0) {
      throw new RangeError('price must not be negative');
    }
    const existing = this.lines.get(sku);
    const nextQuantity = (existing?.quantity ?? 0) + quantity;
    if (nextQuantity > MAX_QUANTITY_PER_LINE) {
      throw new RangeError(`at most ${MAX_QUANTITY_PER_LINE} of one item`);
    }
    this.lines.set(sku, { sku, unitPriceCents, quantity: nextQuantity });
  }

  remove(sku: string): boolean {
    return this.lines.delete(sku);
  }

  applyDiscount(code: string): boolean {
    if (!(code in DISCOUNT_CODES)) {
      return false;
    }
    this.discountCode = code;
    return true;
  }

  subtotalCents(): number {
    let total = 0;
    for (const line of this.lines.values()) {
      total += line.unitPriceCents * line.quantity;
    }
    return total;
  }

  totalCents(): number {
    const subtotal = this.subtotalCents();
    if (this.discountCode === undefined) {
      return subtotal;
    }
    const percent = DISCOUNT_CODES[this.discountCode] ?? 0;
    return subtotal - Math.floor((subtotal * percent) / 100);
  }
}
