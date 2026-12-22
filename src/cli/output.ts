/**
 * The one place the CLI writes plain text (usage, configuration problems, fatal errors) to the terminal.
 * Everything about the shift itself goes through the shift logger.
 */
export function writeOut(text: string): void {
  process.stdout.write(`${text}\n`);
}

export function writeErr(text: string): void {
  process.stderr.write(`${text}\n`);
}
