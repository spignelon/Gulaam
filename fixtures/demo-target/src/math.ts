/** Keeps `value` between `min` and `max` (inclusive). */
export function clamp(value: number, min: number, max: number): number {
  if (min > max) {
    throw new RangeError('min must not be greater than max');
  }
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

export function average(values: readonly number[]): number {
  if (values.length === 0) {
    throw new Error('cannot average an empty list');
  }
  const sum = values.reduce((total, value) => total + value, 0);
  return sum / values.length;
}

/** `part` as a percentage of `whole`, rounded to `digits` decimal places. */
export function percentage(part: number, whole: number, digits = 1): number {
  if (whole === 0) {
    return 0;
  }
  const factor = 10 ** digits;
  return Math.round((part / whole) * 100 * factor) / factor;
}
