import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { writeFileSync, unlinkSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppConfigSourceDotenv } from '../../src/sources/app.config.source.dotenv.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('AppConfigSourceDotenv', () => {
  const originalEnv = process.env;
  let testDir: string;
  let testFile: string;

  beforeEach(() => {
    process.env = { ...originalEnv };
    testDir = join(__dirname, `.tmp-dotenv-test-${Date.now()}`);
    testFile = join(testDir, '.env');
    mkdirSync(testDir, { recursive: true });
  });

  afterEach(() => {
    process.env = originalEnv;
    if (testDir && existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true });
    }
  });

  describe('constructor', () => {
    it('should create instance without file path', () => {
      const source = new AppConfigSourceDotenv();
      expect(source).toBeInstanceOf(AppConfigSourceDotenv);
    });

    it('should create instance with file path', () => {
      const source = new AppConfigSourceDotenv('./.env');
      expect(source).toBeInstanceOf(AppConfigSourceDotenv);
    });
  });

  describe('load()', () => {
    it('should load environment variables from .env file', async () => {
      writeFileSync(testFile, 'TEST_KEY1=value1\nTEST_KEY2=value2\n', 'utf8');
      const source = new AppConfigSourceDotenv(testFile);
      const config = await source.load();
      expect(config.TEST_KEY1).toBe('value1');
      expect(config.TEST_KEY2).toBe('value2');
    });

    it('should return an object', async () => {
      writeFileSync(testFile, 'KEY=value\n', 'utf8');
      const source = new AppConfigSourceDotenv(testFile);
      const config = await source.load();
      expect(config).toBeInstanceOf(Object);
    });

    it('should handle empty .env file', async () => {
      writeFileSync(testFile, '', 'utf8');
      const source = new AppConfigSourceDotenv(testFile);
      const config = await source.load();
      expect(config).toEqual({});
    });

    it('should handle numeric string values', async () => {
      writeFileSync(testFile, 'PORT=3000\nTIMEOUT=5000\n', 'utf8');
      const source = new AppConfigSourceDotenv(testFile);
      const config = await source.load();
      expect(config.PORT).toBe('3000');
      expect(config.TIMEOUT).toBe('5000');
    });

    it('should handle boolean string values', async () => {
      writeFileSync(testFile, 'DEBUG=true\nPRODUCTION=false\n', 'utf8');
      const source = new AppConfigSourceDotenv(testFile);
      const config = await source.load();
      expect(config.DEBUG).toBe('true');
      expect(config.PRODUCTION).toBe('false');
    });

    it('should handle special characters in values', async () => {
      // Quote the value to prevent $ from being interpreted as variable reference
      writeFileSync(testFile, 'SPECIAL="value with spaces and !@#$%^&*()"\n', 'utf8');
      const source = new AppConfigSourceDotenv(testFile);
      const config = await source.load();
      expect(config.SPECIAL).toBe('value with spaces and !@#$%^&*()');
    });

    it('should handle quoted values', async () => {
      writeFileSync(testFile, 'QUOTED="quoted value"\nSINGLE=\'single quoted\'\n', 'utf8');
      const source = new AppConfigSourceDotenv(testFile);
      const config = await source.load();
      expect(config.QUOTED).toBe('quoted value');
      expect(config.SINGLE).toBe('single quoted');
    });

    it('should handle multiline values', async () => {
      writeFileSync(testFile, 'MULTILINE="line1\\nline2\\nline3"\n', 'utf8');
      const source = new AppConfigSourceDotenv(testFile);
      const config = await source.load();
      expect(config.MULTILINE).toContain('line1');
    });

    it('should return an empty object for a non-existent file (ignoreMissingFile defaults true)', async () => {
      const source = new AppConfigSourceDotenv(join(testDir, 'nonexistent.env'));
      await expect(source.load()).resolves.toEqual({});
    });

    it('should throw for a non-existent file when ignoreMissingFile is false', async () => {
      const source = new AppConfigSourceDotenv(join(testDir, 'nonexistent.env'), { ignoreMissingFile: false });
      await expect(source.load()).rejects.toThrow();
    });

    it('should mutate process.env (populateProcessEnv defaults true)', async () => {
      writeFileSync(testFile, 'SHOULD_LEAK=1\n', 'utf8');
      const source = new AppConfigSourceDotenv(testFile);
      await source.load();
      expect(process.env.SHOULD_LEAK).toBe('1');
    });

    it('should not mutate process.env (pure source)', async () => {
      writeFileSync(testFile, 'SHOULD_NOT_LEAK=1\n', 'utf8');
      const source = new AppConfigSourceDotenv(testFile, { populateProcessEnv: false });
      await source.load();
      expect(process.env.SHOULD_NOT_LEAK).toBeUndefined();
    });

    it('keeps a variable the process already had', async () => {
      process.env.SHOULD_LEAK = '1';
      writeFileSync(testFile, 'SHOULD_LEAK=2\n', 'utf8');
      await new AppConfigSourceDotenv(testFile).load();
      expect(process.env.SHOULD_LEAK).toBe('1');
      await new AppConfigSourceDotenv(testFile, { overrideProcessEnv: false }).load();
      expect(process.env.SHOULD_LEAK).toBe('1');
    });

    it('replaces a variable the process already had when overrideProcessEnv is set', async () => {
      process.env.SHOULD_LEAK = '1';
      writeFileSync(testFile, 'SHOULD_LEAK=2\n', 'utf8');
      await new AppConfigSourceDotenv(testFile, { overrideProcessEnv: true }).load();
      expect(process.env.SHOULD_LEAK).toBe('2');
    });

    it('updates a value an earlier load wrote, from the same file or a later one', async () => {
      const source = new AppConfigSourceDotenv(testFile);
      writeFileSync(testFile, 'EDITED=1\n', 'utf8');
      await source.load();
      writeFileSync(testFile, 'EDITED=2\n', 'utf8');
      await source.load();
      expect(process.env.EDITED).toBe('2');

      const local = join(testDir, '.env.local');
      writeFileSync(local, 'EDITED=3\n', 'utf8');
      await new AppConfigSourceDotenv(local).load();
      expect(process.env.EDITED).toBe('3');
    });

    it('should return a promise', async () => {
      writeFileSync(testFile, 'KEY=value\n', 'utf8');
      const source = new AppConfigSourceDotenv(testFile);
      const result = source.load();
      expect(result).toBeInstanceOf(Promise);
      await result; // drain before afterEach removes the dir, else the pending readFile rejects with ENOENT
    });
  });

  describe('groupSeparator option', () => {
    it('should group keys by the separator into nested objects', async () => {
      writeFileSync(
        testFile,
        [
          'PAYMENT_PROVIDER_WEBHOOK__secret=blah',
          'PAYMENT_PROVIDER_WEBHOOK__header=X-Signature',
          'PAYMENT_PROVIDER_WEBHOOK__algorithm=sha256',
          'PAYMENT_PROVIDER_WEBHOOK__digest=hex',
        ].join('\n'),
        'utf8',
      );

      const source = new AppConfigSourceDotenv(testFile, { groupSeparator: '__' });
      const config = await source.load();

      expect(config).toEqual({
        PAYMENT_PROVIDER_WEBHOOK: {
          secret: 'blah',
          header: 'X-Signature',
          algorithm: 'sha256',
          digest: 'hex',
        },
      });
    });

    it('should pass ungrouped keys through unchanged', async () => {
      writeFileSync(testFile, 'DATABASE_URL=postgres://localhost/db\nPORT=3000\n', 'utf8');

      const source = new AppConfigSourceDotenv(testFile, { groupSeparator: '__' });
      const config = await source.load();

      expect(config).toEqual({ DATABASE_URL: 'postgres://localhost/db', PORT: '3000' });
    });

    it('should mix grouped and ungrouped keys', async () => {
      writeFileSync(testFile, ['DATABASE_URL=postgres://localhost/db', 'WEBHOOK__secret=abc', 'WEBHOOK__header=X-Sig'].join('\n'), 'utf8');

      const source = new AppConfigSourceDotenv(testFile, { groupSeparator: '__' });
      const config = await source.load();

      expect(config).toEqual({
        DATABASE_URL: 'postgres://localhost/db',
        WEBHOOK: { secret: 'abc', header: 'X-Sig' },
      });
    });

    it('should support deep nesting via repeated separators', async () => {
      writeFileSync(testFile, 'A__B__C=deep\n', 'utf8');

      const source = new AppConfigSourceDotenv(testFile, { groupSeparator: '__' });
      const config = await source.load();

      expect(config).toEqual({ A: { B: { C: 'deep' } } });
    });

    it('should return a flat record when groupSeparator is not set', async () => {
      writeFileSync(testFile, 'WEBHOOK__secret=abc\n', 'utf8');

      const source = new AppConfigSourceDotenv(testFile);
      const config = await source.load();

      // Without the option the raw key name is preserved
      expect(config).toEqual({ WEBHOOK__secret: 'abc' });
    });

    it('should not group when groupSeparator is undefined', async () => {
      writeFileSync(testFile, 'A__B=value\n', 'utf8');

      const source = new AppConfigSourceDotenv(testFile, {});
      const config = await source.load();

      expect(config).toEqual({ A__B: 'value' });
    });
  });
});
