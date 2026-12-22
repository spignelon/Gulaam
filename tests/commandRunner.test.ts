import { describe, expect, it } from 'vitest';
import { createCommandRunner, EXIT_SPAWN_FAILED, EXIT_TIMED_OUT } from '../src/integrations/commandRunner.js';

describe('createCommandRunner', () => {
  const run = createCommandRunner();

  it('captures stdout, stderr and the exit code, with stdin closed and git prompts disabled', async () => {
    const script =
      'process.stdout.write(process.env.GIT_TERMINAL_PROMPT + ":" + process.env.GULAAM_X);' +
      'process.stderr.write("err");process.stdin.on("end",()=>process.exit(3));process.stdin.resume();';
    const result = await run(process.execPath, ['-e', script], { env: { GULAAM_X: 'v' } });
    expect(result).toEqual({ code: 3, stdout: '0:v', stderr: 'err' });
  });

  it('does not interpret shell metacharacters in arguments', async () => {
    const result = await run(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', '$(echo hi); && x']);
    expect(result.stdout).toBe('$(echo hi); && x');
  });

  it('reports a spawn failure without rejecting', async () => {
    const result = await run('gulaam-no-such-program', []);
    expect(result.code).toBe(EXIT_SPAWN_FAILED);
    expect(result.stderr).not.toBe('');
  });

  it('kills a command that exceeds its timeout', async () => {
    const result = await run(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { timeoutMs: 100 });
    expect(result.code).toBe(EXIT_TIMED_OUT);
    expect(result.stderr).toContain('timed out');
  });
});
