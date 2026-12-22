export function capitalize(text: string): string {
  if (text === '') {
    return text;
  }
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Lower-case, dash-separated, ASCII-only identifier for a title. */
export function slugify(title: string): string {
  const words = title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '');
  return words.join('-');
}

/** Shortens `text` to at most `maxLength` characters, ending in `ellipsis` when it was cut. */
export function truncate(text: string, maxLength: number, ellipsis = '...'): string {
  if (maxLength < 0) {
    throw new RangeError('maxLength must not be negative');
  }
  if (text.length <= maxLength) {
    return text;
  }
  if (maxLength <= ellipsis.length) {
    return ellipsis.slice(0, maxLength);
  }
  return text.slice(0, maxLength - ellipsis.length) + ellipsis;
}

export function isPalindrome(text: string): boolean {
  const letters = text.toLowerCase().replace(/[^a-z0-9]/g, '');
  return letters === [...letters].reverse().join('');
}
