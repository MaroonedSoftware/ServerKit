import { AppConfigResolver } from '../app.config.resolver.js';
import { ObjectVisitorMeta } from '../object.visitor.js';
import { tryParseJson } from '../helpers.js';
import { ServerkitError } from '@maroonedsoftware/errors';

/**
 * Options for {@link AppConfigResolverEnv}.
 */
export interface AppConfigResolverEnvOptions {
  /**
   * What a reference to a variable that is not set becomes.
   *
   * - `'empty'` (the default): an empty string, so a missing secret looks like a blank one.
   * - `'throw'`: an error naming the variable and the config path, so the app does not start
   *   (or, on a reload, keeps its current config).
   *
   * A variable set to an empty string is set, and is used as it is either way.
   */
  missing?: 'empty' | 'throw';
}

/** Parses `text`, unless that would change a number: `1.50`, `007` and long digit runs stay text. */
const parsedValue = (text: string): unknown => {
  const parsed = tryParseJson(text);
  return typeof parsed === 'number' && String(parsed) !== text ? text : parsed;
};

/**
 * Resolver that resolves environment variable references in configuration values.
 *
 * Matches string values against a regex pattern and replaces each match with the
 * corresponding value from `process.env`. The default pattern matches `${env:KEY}` and
 * extracts `KEY`. Unlike the secret resolvers, this one *interpolates within the string*:
 * `${env:HOST}:${env:PORT}` composes into one value, with each reference spliced in. After
 * substitution the result is JSON-parsed where possible (so `${env:PORT}` can yield a number),
 * except a number that would not read back the same, which stays text: a password of `1.50` is not
 * the number 1.5.
 *
 * @example
 * ```typescript
 * // With default pattern /\$\{env:(.+)\}/g
 * // Value: "${env:DATABASE_URL}"  → process.env.DATABASE_URL
 *
 * const config = await new AppConfigBuilder()
 *   .addSource(new AppConfigSourceJson('./config.json'))
 *   .addResolver(new AppConfigResolverEnv())
 *   .buildSnapshot();
 * ```
 */
export class AppConfigResolverEnv implements AppConfigResolver {
  private readonly prefix: RegExp;
  private readonly missing: 'empty' | 'throw';

  /**
   * Creates a new AppConfigResolverEnv instance.
   *
   * @param prefix - A regex pattern or string to match environment variable references.
   *   If a string is provided, it will be converted to a RegExp. The regex must have at
   *   least one capture group that extracts the environment variable key. Defaults to
   *   `/\$\{env:([^}]+)\}/g` which matches `${env:KEY}` patterns. The capture is non-greedy
   *   (`[^}]+`, not `.+`) so composed references like `${env:HOST}:${env:PORT}` match each
   *   reference separately instead of one greedy span with a garbage key. The pattern is
   *   always compiled with the `g` flag (required by `matchAll`).
   * @param options - What to do about a variable that is not set.
   *
   * @example
   * ```typescript
   * const resolver1 = new AppConfigResolverEnv();
   * const resolver2 = new AppConfigResolverEnv(/\$\{([^}]+)\}/g); // ${KEY}
   * const resolver3 = new AppConfigResolverEnv(undefined, { missing: 'throw' });
   * ```
   */
  constructor(prefix: string | RegExp = /\$\{env:([^}]+)\}/g, options: AppConfigResolverEnvOptions = {}) {
    this.missing = options.missing ?? 'empty';
    const regex = typeof prefix === 'string' ? new RegExp(prefix) : prefix;
    // `resolve` uses `matchAll`, which throws on a non-global regex — always ensure `g`.
    this.prefix = regex.global ? regex : new RegExp(regex.source, `${regex.flags}g`);
  }

  /**
   * Checks if this resolver can handle the given value.
   *
   * @param value - The string value to check.
   * @returns `true` if the value matches the resolver's regex pattern.
   */
  canResolve(value: string): boolean {
    this.prefix.lastIndex = 0;
    return this.prefix.test(value);
  }

  /**
   * Replaces environment variable references with their values and writes the result back.
   *
   * @param value - The string value containing environment variable references.
   * @param meta - Metadata about the value's location in the configuration object.
   * @returns A promise that resolves when the transformation is complete.
   * @throws {ServerkitError} When a variable is not set and `missing` is `'throw'`.
   *
   * @example
   * ```typescript
   * // process.env.PORT = "3000"; Value "${env:PORT}" → 3000 (parsed as JSON number)
   * ```
   */
  async resolve(value: string, meta: ObjectVisitorMeta): Promise<void> {
    // Reset first: a prior `canResolve` `.test()` advances `lastIndex` on this shared `/g`
    // regex, and `matchAll` seeds from it — which would skip the match in the pipeline.
    this.prefix.lastIndex = 0;
    const matches = value.matchAll(this.prefix);

    let result = value;
    for (const [found, key] of matches) {
      if (this.missing === 'throw' && process.env[key!] === undefined) {
        throw new ServerkitError(`Environment variable "${key}" is not set, and the config value at "${meta.path}" refers to it`);
      }
      // A function, because a replacement string gives `$&` and `$$` in the value their pattern meaning.
      result = result.replaceAll(found, () => process.env[key!] ?? '');
    }

    if (meta.arrayIndex !== undefined && Array.isArray(meta.owner)) {
      meta.owner[meta.arrayIndex] = parsedValue(result ?? '');
    } else {
      (meta.owner as Record<string, unknown>)[meta.propertyPath] = parsedValue(result ?? '');
    }
  }
}
