import { resolve } from 'path';
import { pathToFileURL } from 'url';
import { generateMorningReport } from './morningReport.js';

/** `npm run report`: regenerate runs/morning-report.{md,html} from saved state. An optional argument names the runs dir. */
export async function main(argv: string[]): Promise<number> {
  const runsDir = resolve(argv[0] ?? 'runs');
  try {
    const { mdPath, htmlPath, stats } = await generateMorningReport({ runsDir });
    process.stdout.write(`${stats.opener}\nwrote ${mdPath}\nwrote ${htmlPath}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`morning report failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
