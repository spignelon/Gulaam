import { describe, expect, it } from 'vitest';
import { COMMANDS, parseArgs, UsageError, USAGE } from '../src/cli/args.js';

describe('parseArgs', () => {
  it.each(COMMANDS)('accepts the %s command with no flags', (command) => {
    expect(parseArgs([command])).toEqual({ command, hours: undefined, cycleMinutes: undefined });
  });

  it('reads --hours and --cycle-minutes with a separate value', () => {
    expect(parseArgs(['start', '--hours', '2.5', '--cycle-minutes', '15'])).toEqual({
      command: 'start',
      hours: 2.5,
      cycleMinutes: 15,
    });
  });

  it('reads --flag=value, and flags before the command', () => {
    expect(parseArgs(['--hours=1', 'demo', '--cycle-minutes=2'])).toEqual({ command: 'demo', hours: 1, cycleMinutes: 2 });
  });

  it.each([['--help'], ['-h'], ['start', '--help']])('shows help for %s', (...argv) => {
    expect(parseArgs(argv).command).toBe('help');
  });

  it.each([
    [[], 'missing command'],
    [['launch'], 'unknown command "launch"'],
    [['start', 'once'], 'unexpected argument "once"'],
    [['start', '--minutes', '5'], 'unknown flag "--minutes"'],
    [['start', '--hours'], '--hours needs a value'],
    [['start', '--hours='], '--hours needs a value'],
    [['start', '--hours', 'soon'], '--hours must be a positive number, got "soon"'],
    [['start', '--hours', '0'], '--hours must be a positive number, got "0"'],
    [['start', '--hours', '-3'], '--hours must be a positive number, got "-3"'],
    [['start', '--cycle-minutes', '2.5'], '--cycle-minutes must be a positive integer, got "2.5"'],
    [['start', '--cycle-minutes', 'Infinity'], '--cycle-minutes must be a positive integer, got "Infinity"'],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(UsageError);
    expect(() => parseArgs(argv)).toThrow(message);
  });

  it('documents every command and flag in the usage text', () => {
    for (const command of COMMANDS) {
      expect(USAGE).toContain(command);
    }
    expect(USAGE).toContain('--hours');
    expect(USAGE).toContain('--cycle-minutes');
    expect(USAGE).toContain('stdin');
  });
});
