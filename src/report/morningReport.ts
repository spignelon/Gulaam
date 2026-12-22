import { mkdirSync, renameSync, writeFileSync } from 'fs';
import { join } from 'path';
import { renderHtml } from './html.js';
import { loadReportState } from './load.js';
import { renderMarkdown } from './markdown.js';
import type { GenerateOptions, GenerateResult } from './model.js';
import { computeStats } from './stats.js';

export type { GenerateOptions, GenerateResult, ReportStats } from './model.js';

function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.tmp.${process.pid}`;
  writeFileSync(tmp, text, { encoding: 'utf8' });
  renameSync(tmp, path);
}

function instantOf(now: GenerateOptions['now']): Date {
  if (now === undefined) {
    return new Date();
  }
  return typeof now === 'function' ? now() : now;
}

/**
 * Rebuilds runs/morning-report.{md,html} from saved state alone: zero model calls, and nothing in runs/ other than
 * the two report files is ever written (the log is only read, to hash it).
 */
export async function generateMorningReport(options: GenerateOptions): Promise<GenerateResult> {
  const { runsDir } = options;
  const stats = computeStats(await loadReportState(runsDir), instantOf(options.now));
  mkdirSync(runsDir, { recursive: true });
  const mdPath = join(runsDir, 'morning-report.md');
  const htmlPath = join(runsDir, 'morning-report.html');
  writeAtomic(mdPath, renderMarkdown(stats));
  writeAtomic(htmlPath, renderHtml(stats));
  return { mdPath, htmlPath, stats };
}
