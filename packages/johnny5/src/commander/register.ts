import { Command, Option } from 'commander';
import type { CliContext, CommandModule, DiscoveredCommand, OptionSpec } from '../types.js';
import { checkEnvironmentGuard, confirmDangerous, needsYesOption } from './safety.js';

const applyOption = (cmd: Command, spec: OptionSpec): void => {
  // Commander checks required options before the action runs, which is too early for the
  // `envVar` fallback, so `applyEnvFallbacks` does the check for an option that has one.
  if (spec.required && !spec.envVar) {
    cmd.requiredOption(spec.flags, spec.description, spec.default as string | undefined);
    return;
  }
  if (spec.default !== undefined) {
    cmd.option(spec.flags, spec.description, spec.default as string | boolean);
  } else {
    cmd.option(spec.flags, spec.description);
  }
};

const findOrCreateGroup = (parent: Command, name: string): Command => {
  const existing = parent.commands.find(c => c.name() === name);
  if (existing) return existing;
  return parent.command(name).description(`${name} commands`);
};

const OFF_VALUES = new Set(['false', '0', 'no', 'off']);

/**
 * Fills options the user did not pass on the command line from their `envVar`, ahead of any
 * `default`, then reports a required one that is still missing. An empty variable counts as not
 * set: that is what `NAME=` in a .env file or an undefined CI secret produces.
 *
 * Commander's own `.env()` is not used because it turns a flag on whenever the variable exists,
 * so `FORCE=false` would enable `--force`.
 */
const applyEnvFallbacks = (cmd: Command, specs: OptionSpec[], opts: Record<string, unknown>): void => {
  for (const spec of specs) {
    if (!spec.envVar) continue;
    const option = new Option(spec.flags);
    const key = option.attributeName();
    const source = cmd.getOptionValueSource(key);
    const value = process.env[spec.envVar];

    if (value && (source === undefined || source === 'default')) {
      const takesValue = option.required || option.optional;
      const on = !OFF_VALUES.has(value.trim().toLowerCase());
      // For `--no-cache`, "on" means the flag was passed, which sets `cache` to false.
      opts[key] = takesValue ? value : on !== option.negate;
    }

    if (spec.required && opts[key] === undefined) {
      cmd.error(`error: required option '${spec.flags}' not specified (or set ${spec.envVar})`, { code: 'commander.missingMandatoryOptionValue' });
    }
  }
};

const attachLeaf = (parent: Command, leafName: string, mod: CommandModule, ctx: CliContext, sourceLabel: string, fullPath: string[]): void => {
  const cmd = parent.command(leafName).description(mod.description);
  const pathLabel = fullPath.join(' ');

  for (const arg of mod.args ?? []) {
    const argName = arg.variadic ? `${arg.name}...` : arg.name;
    if (arg.required) cmd.argument(`<${argName}>`, arg.description);
    else cmd.argument(`[${argName}]`, arg.description);
  }

  for (const opt of mod.options ?? []) {
    applyOption(cmd, opt);
  }

  if (needsYesOption(mod)) cmd.option('-y, --yes', 'Skip confirmation prompt for this destructive command', false);

  if (mod.passthrough) cmd.allowUnknownOption(true).allowExcessArguments(true);

  cmd.action(async (...allArgs: unknown[]) => {
    // Commander passes positional args first, then the parsed options
    // object, then the Command instance. We slice off the last two.
    const commandInstance = allArgs[allArgs.length - 1] as Command;
    const opts = (allArgs[allArgs.length - 2] ?? {}) as Record<string, unknown>;
    const positional = allArgs.slice(0, allArgs.length - 2);

    const positionalStrings: string[] = positional.flatMap(p => (Array.isArray(p) ? p.map(String) : p == null ? [] : [String(p)]));
    const passthroughArgs = mod.passthrough ? commandInstance.args : positionalStrings;

    applyEnvFallbacks(commandInstance, mod.options ?? [], opts);

    if (!checkEnvironmentGuard(mod, ctx, pathLabel)) {
      process.exit(1);
      return;
    }

    if (mod.dangerous) {
      const proceed = await confirmDangerous(mod, ctx, pathLabel, opts['yes'] === true);
      if (!proceed) {
        process.exit(1);
        return;
      }
    }

    let finalOpts = opts;
    if (mod.interactive && ctx.isInteractive()) {
      finalOpts = (await mod.interactive(ctx, opts)) as Record<string, unknown>;
    }

    try {
      const exitCode = await mod.run(finalOpts, ctx, passthroughArgs);
      if (typeof exitCode === 'number' && exitCode !== 0) process.exit(exitCode);
    } catch (err) {
      ctx.logger.error(`[${sourceLabel}] ${(err as Error).message}`);
      if ((err as Error).stack) ctx.logger.debug((err as Error).stack ?? '');
      process.exit(1);
    }
  });
};

/**
 * Attach every discovered command to a commander `Program`, building intermediate
 * group nodes as needed. Core registrations are processed before plugin ones, so
 * a plugin that tries to claim a path already held by core throws with a
 * descriptive error.
 */
export const registerCommands = (program: Command, discovered: DiscoveredCommand[], ctx: CliContext): void => {
  const registeredPaths = new Map<string, { source: 'core' | 'plugin'; sourceName?: string }>();

  // Core first, then plugins — plugins can extend but not override.
  const sorted = [...discovered].sort((a, b) => {
    if (a.source === b.source) return 0;
    return a.source === 'core' ? -1 : 1;
  });

  for (const entry of sorted) {
    const key = entry.path.join(' ');
    const existing = registeredPaths.get(key);
    if (existing) {
      const incoming = entry.source === 'plugin' ? (entry.sourceName ?? 'unknown plugin') : 'core';
      const owner = existing.source === 'plugin' ? (existing.sourceName ?? 'unknown plugin') : 'core';
      throw new Error(`command "${key}" is already registered by ${owner}; ${incoming} cannot override it`);
    }
    registeredPaths.set(key, { source: entry.source, sourceName: entry.sourceName });

    let parent: Command = program;
    for (const segment of entry.path.slice(0, -1)) {
      parent = findOrCreateGroup(parent, segment);
    }
    const leafName = entry.path[entry.path.length - 1];
    if (!leafName) continue;
    const sourceLabel = entry.source === 'plugin' ? (entry.sourceName ?? 'plugin') : 'core';
    attachLeaf(parent, leafName, entry.module, ctx, sourceLabel, entry.path);
  }
};
