import dotenv from 'dotenv';
import { AppConfigSourceFile, AppConfigSourceFileOptions } from './app.config.source.file.js';
import { nestKeys } from '../helpers.js';

/**
 * The values dotenv sources have put into `process.env`, by variable name. Shared by every
 * instance, so a later file (`.env.local`) or a reload can update what an earlier load wrote,
 * while a variable that came from anywhere else is recognised as not ours. Keyed by the
 * environment object, because the record means nothing for a `process.env` that was replaced.
 */
const populatedByEnvironment = new WeakMap<NodeJS.ProcessEnv, Map<string, string>>();

/** Copies `parsed` into `process.env`, keeping variables that no dotenv source wrote unless `override` is set. */
const populate = (parsed: Record<string, string>, override: boolean): void => {
  const environment = process.env;
  const populated = populatedByEnvironment.get(environment) ?? new Map<string, string>();
  populatedByEnvironment.set(environment, populated);

  for (const [key, value] of Object.entries(parsed)) {
    const current = environment[key];
    if (current === undefined || override || current === populated.get(key)) {
      environment[key] = value;
      populated.set(key, value);
    }
  }
};

/**
 * Options for {@link AppConfigSourceDotenv}.
 *
 * Extends the shared file options ({@link AppConfigSourceFileOptions}) with dotenv-specific
 * grouping.
 */
export interface AppConfigSourceDotenvOptions extends AppConfigSourceFileOptions {
  /**
   * When set, keys containing this separator are split into nested objects.
   *
   * For example, with `groupSeparator: '__'` the key `WEBHOOK__secret` becomes
   * `{ WEBHOOK: { secret: '...' } }`. Supports arbitrary nesting depth.
   *
   * @example
   * ```typescript
   * // .env: WEBHOOK__secret=abc / WEBHOOK__header=X-Sig / DATABASE_URL=postgres://localhost/db
   * const source = new AppConfigSourceDotenv('./.env', { groupSeparator: '__' });
   * await source.load();
   * // → { WEBHOOK: { secret: 'abc', header: 'X-Sig' }, DATABASE_URL: 'postgres://localhost/db' }
   * ```
   */
  groupSeparator?: string;

  /**
   * When set, the parsed environment variables are populated into `process.env`, which is
   * what lets `${env:KEY}` read a key that is only in the file.
   *
   * Defaults to `true`.
   *
   * @example
   * ```typescript
   * const source = new AppConfigSourceDotenv('./.env', { populateProcessEnv: true });
   * await source.load();
   * // → process.env.WEBHOOK_SECRET = 'abc'
   * ```
   */
  populateProcessEnv?: boolean;

  /**
   * When set, the parsed environment variables override `process.env` variables the process
   * already had, such as one passed to the container.
   *
   * Defaults to `false`. A value that a dotenv source wrote earlier is always updated, so
   * editing the file still takes effect on a hot reload.
   *
   * @example
   * ```typescript
   * const source = new AppConfigSourceDotenv('./.env', { overrideProcessEnv: true });
   * await source.load();
   * // → process.env.WEBHOOK_SECRET = 'abc', whatever it was before
   * ```
   */
  overrideProcessEnv?: boolean;
}

/**
 * Configuration source that loads environment variables from a `.env` file.
 *
 * Reads the file and parses it with `dotenv.parse`, returning the variables as a
 * configuration layer. Like `dotenv.config()`, it also copies them into `process.env`, leaving
 * alone any variable the process already had. Pass `populateProcessEnv: false` for a source that
 * contributes only to the merged config. Like the other file sources it ignores a missing file by default and is watchable (see
 * {@link AppConfigSourceFile}); the default path is `.env` in the current working directory.
 *
 * When `groupSeparator` is set, keys containing the separator are collapsed into nested
 * objects (e.g. `WEBHOOK__secret` → `{ WEBHOOK: { secret } }`).
 *
 * @example
 * ```typescript
 * const source1 = new AppConfigSourceDotenv();                              // ./.env
 * const source2 = new AppConfigSourceDotenv('./config/.env.local');         // custom path
 * const source3 = new AppConfigSourceDotenv('./.env', { groupSeparator: '__' });
 * const source4 = new AppConfigSourceDotenv('./.env', { populateProcessEnv: false });
 * const source5 = new AppConfigSourceDotenv('./.env', { overrideProcessEnv: true });
 * ```
 */
export class AppConfigSourceDotenv extends AppConfigSourceFile {
  private readonly groupSeparator?: string;
  private readonly populateProcessEnv: boolean;
  private readonly overrideProcessEnv: boolean;

  /**
   * Creates a new AppConfigSourceDotenv instance.
   *
   * @param filePath - Path to the `.env` file. Defaults to `.env` in the current working directory.
   * @param options - Missing-file/encoding behavior, grouping, and what happens to `process.env`.
   */
  constructor(filePath = '.env', options?: AppConfigSourceDotenvOptions) {
    super(filePath, options);
    this.groupSeparator = options?.groupSeparator;
    this.populateProcessEnv = options?.populateProcessEnv ?? true;
    this.overrideProcessEnv = options?.overrideProcessEnv ?? false;
  }

  /**
   * Parses the file contents with `dotenv.parse`, copies them into `process.env` unless told not
   * to, and optionally nests keys on `groupSeparator`.
   *
   * @param text - The file contents.
   * @returns The parsed (and optionally nested) configuration object.
   */
  protected parse(text: string): Record<string, unknown> {
    const parsed = dotenv.parse(text);
    if (this.populateProcessEnv) {
      populate(parsed, this.overrideProcessEnv);
    }
    return this.groupSeparator ? nestKeys(parsed, this.groupSeparator) : parsed;
  }
}
