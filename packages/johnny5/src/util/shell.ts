import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { constants } from 'node:os';
import { dirname } from 'node:path';
import { execa, type Options as ExecaOptions, type ResultPromise } from 'execa';
import type { CliLogger } from './logger.js';

/** Execa options re-typed to require a string `cwd` at the call site. */
export type ShellOptions = ExecaOptions & {
  cwd?: string;
};

/** Options accepted by `Shell.runDetached`. */
export interface RunDetachedOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /**
   * Absolute path to a log file. Stdout and stderr are appended here.
   * The parent directory is created if missing. When omitted, stdio is ignored.
   */
  logFile?: string;
}

/** Handle returned by `Shell.runDetached` once the child is spawned and detached. */
export interface DetachedHandle {
  pid: number;
  logFile?: string;
}

/** Tiny shell wrapper around execa exposed on `CliContext.shell`. */
export interface Shell {
  /** Run a command, returning the execa result promise. Use this when the caller needs stdout/stderr. */
  run: (command: string, args: string[], options?: ShellOptions) => ResultPromise;
  /**
   * Run a command with inherited stdio, returning the exit code. Failures don't throw — the exit code is returned instead.
   *
   * A command that never produced an exit code gets the one a shell would report, and the reason is logged: `127` when
   * it was not found, `126` when it could not be executed, and `128` plus the signal number when a signal ended it.
   */
  runStreaming: (command: string, args: string[], options?: ShellOptions) => Promise<number>;
  /**
   * Spawn a command detached from the current process, returning its PID immediately.
   * The child is `unref()`-ed so the CLI can exit while the child keeps running.
   * When `logFile` is supplied, stdout/stderr are appended to it; otherwise stdio is ignored.
   *
   * @throws {Error} When the command cannot be spawned.
   */
  runDetached: (command: string, args: string[], options?: RunDetachedOptions) => DetachedHandle;
}

/** The exit code a shell reports for a command that could not be started. */
const spawnFailureExitCode = (code: string | undefined): number => {
  if (code === 'ENOENT') return 127;
  return code === 'EACCES' ? 126 : 1;
};

/** Build a `Shell` bound to `cwd`, logging streaming invocations through `logger.debug`. */
export const createShell = (cwd: string, logger: CliLogger): Shell => ({
  run: (command, args, options) => execa(command, args, { cwd, ...options }),
  runStreaming: async (command, args, options) => {
    logger.debug(`$ ${command} ${args.join(' ')}`);
    const child = execa(command, args, { cwd, stdio: 'inherit', reject: false, ...options });
    const result = await child;
    if (result.exitCode !== undefined) {
      // A command that traps the signal sent on a timeout can exit 0 without having finished.
      return result.failed && result.exitCode === 0 ? 1 : result.exitCode;
    }
    // Only the command name is logged: the arguments may hold a password.
    if (result.signal) {
      logger.error(`${command} was terminated by ${result.signal}`);
      return 128 + constants.signals[result.signal];
    }
    logger.error(`${command} could not be run: ${result.originalMessage ?? 'unknown error'}`);
    return spawnFailureExitCode(result.code);
  },
  runDetached: (command, args, options = {}) => {
    const workingDir = options.cwd ?? cwd;
    let stdio: StdioOptions = 'ignore';
    let logFd: number | undefined;
    if (options.logFile) {
      mkdirSync(dirname(options.logFile), { recursive: true });
      logFd = openSync(options.logFile, 'a');
      stdio = ['ignore', logFd, logFd];
    }
    logger.debug(`$ (detached) ${command} ${args.join(' ')}`);
    let child: ChildProcess;
    try {
      child = spawn(command, args, {
        cwd: workingDir,
        env: options.env ?? process.env,
        detached: true,
        stdio,
      });
    } finally {
      // The child has its own copy.
      if (logFd !== undefined) closeSync(logFd);
    }
    // A failed spawn is thrown below and *also* emitted on the next tick, where it would be an uncaught exception.
    child.on('error', error => logger.debug(`(detached) ${command}: ${error.message}`));
    if (child.pid === undefined) {
      throw new Error(`Failed to spawn detached process: ${command}`);
    }
    child.unref();
    return { pid: child.pid, logFile: options.logFile };
  },
});
