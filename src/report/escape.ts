const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escapes & < > " ' so any dynamic string is inert as HTML text or as a quoted attribute value. */
export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/** Returns a normalised http(s) URL, or undefined for anything else (javascript:, data:, garbage). */
export function safeHttpUrl(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

const MD_ESCAPES: Record<string, string> = { '<': '&lt;', '>': '&gt;' };

/** Makes a string safe to place inside a Markdown table cell or line: one line, no raw HTML, no pipes. */
export function mdText(value: unknown): string {
  return String(value)
    .replace(/\s+/g, ' ')
    .replace(/[\\|<>`[\]]/g, (char) => MD_ESCAPES[char] ?? `\\${char}`)
    .trim();
}

export function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}
