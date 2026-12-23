import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { createShell } from '../src/util/shell.js';
import { createMockLogger } from './helpers.js';

describe('createShell', () => {
  it('runs a real binary with the supplied cwd', async () => {
    const shell = createShell(process.cwd(), createMockLogger());
    const result = await shell.run('node', ['-e', 'process.stdout.write("hi")']);
    expect(result.exitCode).toBe(0);
    expect(String(result.stdout)).toBe('hi');
  });

  it('logs the command to debug and returns the exit code from runStreaming', async () => {
    const logger = createMockLogger();
    const shell = createShell(process.cwd(), logger);
    const exit = await shell.runStreaming('node', ['-e', 'process.exit(0)']);
    expect(exit).toBe(0);
    expect(logger.debug).toHaveBeenCalledWith('$ node -e process.exit(0)');
  });

  it('returns the child exit code rather than throwing on non-zero exit', async () => {
    const shell = createShell(process.cwd(), createMockLogger());
    const exit = await shell.runStreaming('node', ['-e', 'process.exit(7)']);
    expect(exit).toBe(7);
  });

  it('forwards arbitrary options to execa', async () => {
    const shell = createShell(process.cwd(), createMockLogger());
    const result = await shell.run('node', ['-e', 'process.stdout.write(process.env.FOO ?? "")'], { env: { FOO: 'bar' } });
    expect(String(result.stdout)).toBe('bar');
  });

  it('runStreaming returns a numeric exit code even for trivial commands', async () => {
    const logger = createMockLogger();
    const shell = createShell(process.cwd(), logger);
    const exit = await shell.runStreaming('node', ['-e', '']);
    expect(typeof exit).toBe('number');
  });

  it('runStreaming returns 127 and logs when the command does not exist', async () => {
    const logger = createMockLogger();
    const exit = await createShell(process.cwd(), logger).runStreaming('no-such-binary-xyz', ['--password=hunter2']);
    expect(exit).toBe(127);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('no-such-binary-xyz could not be run'));
    expect(logger.error.mock.calls[0]?.[0]).not.toContain('hunter2');
  });

  it('runStreaming returns 126 when the file is not executable', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'johnny5-shell-'));
    try {
      const file = resolve(dir, 'script.sh');
      writeFileSync(file, '#!/bin/sh\n', { mode: 0o644 });
      expect(await createShell(dir, createMockLogger()).runStreaming(file, [])).toBe(126);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['SIGKILL', 137],
    ['SIGTERM', 143],
  ])('runStreaming returns 128 plus the signal number when %s ends the command', async (signal, expected) => {
    const logger = createMockLogger();
    const exit = await createShell(process.cwd(), logger).runStreaming('node', [
      '-e',
      `process.kill(process.pid, '${signal}'); setInterval(() => {}, 1000)`,
    ]);
    expect(exit).toBe(expected);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(`node was terminated by ${signal}`);
  });

  it('runStreaming does not report success for a command that timed out and then exited 0', async () => {
    const script = "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000)";
    const exit = await createShell(process.cwd(), createMockLogger()).runStreaming('node', ['-e', script], { timeout: 1000 });
    expect(exit).toBe(1);
  });

  it('runDetached throws once for a missing command, with no uncaught exception after it', async () => {
    const uncaught = vi.fn();
    // Vitest listens for these itself and would fail the run, so its listeners step aside.
    const others = process.listeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    process.on('uncaughtException', uncaught);
    try {
      expect(() => createShell(process.cwd(), createMockLogger()).runDetached('no-such-binary-xyz', [])).toThrow(/Failed to spawn/);
      await wait(50);
      expect(uncaught).not.toHaveBeenCalled();
    } finally {
      process.removeAllListeners('uncaughtException');
      others.forEach(listener => process.on('uncaughtException', listener));
    }
  });

  it('runDetached spawns the process and returns its pid without blocking', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'johnny5-shell-'));
    try {
      const logFile = resolve(dir, 'out.log');
      const shell = createShell(process.cwd(), createMockLogger());
      const handle = shell.runDetached('node', ['-e', 'console.log("hello"); setTimeout(()=>process.exit(0), 50)'], {
        logFile,
        env: { ...process.env, NODE_OPTIONS: '' },
      });
      expect(typeof handle.pid).toBe('number');
      expect(handle.logFile).toBe(logFile);
      // Give the child a moment to flush stdout to the log file.
      await wait(300);
      expect(existsSync(logFile)).toBe(true);
      expect(readFileSync(logFile, 'utf-8')).toContain('hello');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
