import { httpError } from '@maroonedsoftware/errors';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { hashRaw as argon2HashRaw } from '@node-rs/argon2';
import { Injectable } from 'injectkit';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // 96-bit IV — recommended for GCM
const TAG_LENGTH = 16; // 128-bit auth tag — GCM default
const SEPARATOR = ':';
const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const KEY_LENGTH = 32;

/**
 * Several master keys by ID, so the key can be rotated without re-encrypting
 * everything at once.
 *
 * New values are encrypted under `currentKeyId` and carry that ID in the
 * ciphertext; a value decrypts under whichever key its ID names. Values written
 * before key IDs existed carry none, and decrypt under `legacyKeyId`.
 *
 * @example
 * ```typescript
 * // Rotating: add the new key, make it current, keep the old one to decrypt with.
 * const keyring: EncryptionKeyring = {
 *   currentKeyId: '2026.12',
 *   keys: { '2026.12': newKey, '2026.01': oldKey },
 *   legacyKeyId: '2026.01', // what untagged `iv:tag:ct` values were written with
 * };
 * ```
 */
export interface EncryptionKeyring {
  /** The key every new value is encrypted under. Must be in {@link keys}. */
  readonly currentKeyId: string;
  /**
   * Every key a stored value may name, by ID. Each is 32 bytes. An ID is 1 to
   * 64 characters of letters, digits, `.`, `_` and `-`, and is stored in the
   * clear in every ciphertext, so it must not say anything secret.
   */
  readonly keys: Readonly<Record<string, Buffer>>;
  /**
   * The key a value without a key ID (the `<iv>:<authTag>:<ciphertext>` written
   * before keyrings existed) decrypts under. Must be in {@link keys}. Unset,
   * such a value is refused.
   */
  readonly legacyKeyId?: string;
}

/** Throw the constructor's configuration error. */
const invalidKeyring = (details: Record<string, string>) => httpError(400).withDetails(details);

/** Check a keyring once, at construction, so a bad one fails at boot rather than on first use. */
const validateKeyring = (keyring: EncryptionKeyring): Map<string, Buffer> => {
  const keys = new Map<string, Buffer>();
  for (const [keyId, key] of Object.entries(keyring.keys)) {
    if (!KEY_ID_PATTERN.test(keyId)) {
      throw invalidKeyring({ keys: `key id ${JSON.stringify(keyId)} must be 1 to 64 letters, digits, ".", "_" or "-"` });
    }
    if (!Buffer.isBuffer(key) || key.length !== KEY_LENGTH) {
      throw invalidKeyring({ keys: `key ${keyId} must be 32 bytes` });
    }
    keys.set(keyId, key);
  }
  if (!keys.has(keyring.currentKeyId)) {
    throw invalidKeyring({ currentKeyId: `${JSON.stringify(keyring.currentKeyId)} is not in keys` });
  }
  if (keyring.legacyKeyId !== undefined && !keys.has(keyring.legacyKeyId)) {
    throw invalidKeyring({ legacyKeyId: `${JSON.stringify(keyring.legacyKeyId)} is not in keys` });
  }
  return keys;
};

/**
 * Argon2id parameters following the OWASP Password Storage Cheat Sheet (2024):
 * m=19 MiB, t=2, p=1, 32-byte output. Shared by both
 * {@link EncryptionProvider.createKey} (key derivation) and the
 * `Argon2idPasswordHashProvider` in `@maroonedsoftware/authentication`
 * (password hashing) so the two cannot drift apart.
 *
 * @see https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
 */
export const ARGON2ID_DEFAULTS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

/**
 * Provides AES-256-GCM authenticated encryption and decryption.
 *
 * Two encryption models are supported:
 *
 * **Direct encryption** — `encrypt` / `decrypt`:
 * The master key encrypts data directly. Simple and fast, but all ciphertexts
 * share the same key, which makes bulk key rotation expensive.
 *
 * **Envelope encryption** — `encryptWithNewDek` / `decryptWithDek`:
 * A random 256-bit Data Encryption Key (DEK) encrypts each value; the master
 * key encrypts the DEK. Enables per-record key rotation by re-encrypting only
 * the DEK, and limits the blast radius of any single key compromise.
 *
 * Constructed with a single key, ciphertexts use the format
 * `<iv>:<authTag>:<ciphertext>` (hex-encoded, colon-separated). Constructed
 * with an {@link EncryptionKeyring}, they are `<keyId>:<iv>:<authTag>:<ciphertext>`:
 * the ID of the key that encrypted the value, which is also bound into the
 * GCM tag as additional authenticated data, so a value whose ID was altered
 * fails to decrypt. The random IV ensures identical plaintexts produce
 * different ciphertexts on every call.
 *
 * @example
 * ```typescript
 * const key = crypto.randomBytes(32);
 * const enc = new EncryptionProvider(key);
 *
 * // Direct
 * const token = enc.encrypt('secret');
 * enc.decrypt(token); // → 'secret'
 *
 * // Envelope
 * const { encryptedValue, encryptedDek } = enc.encryptWithNewDek('secret');
 * enc.decryptWithDek(encryptedValue, encryptedDek); // → 'secret'
 * ```
 */
@Injectable()
export class EncryptionProvider {
  /** The single key, when constructed with one. */
  private readonly key?: Buffer;
  /** The keyring's keys by ID, when constructed with one. */
  private readonly keys?: Map<string, Buffer>;
  private readonly currentKeyId?: string;
  private readonly legacyKeyId?: string;

  /**
   * @param key - A 32-byte (256-bit) master encryption key, or an
   *   {@link EncryptionKeyring}. With a single key, values carry no key ID,
   *   exactly as before keyrings existed.
   * @throws HTTP 400 when a key is not exactly 32 bytes, a key ID is malformed,
   *   or the keyring's current or legacy key ID is not one of its keys.
   */
  constructor(key: Buffer | EncryptionKeyring) {
    if (Buffer.isBuffer(key)) {
      if (key.length !== KEY_LENGTH) {
        throw httpError(400).withDetails({ key: 'must be 32 bytes' });
      }
      this.key = key;
      return;
    }
    this.keys = validateKeyring(key);
    this.currentKeyId = key.currentKeyId;
    this.legacyKeyId = key.legacyKeyId;
  }

  /**
   * Derive a 32-byte master key from a passphrase using Argon2id, the
   * OWASP-recommended memory-hard KDF (and the same algorithm
   * `@maroonedsoftware/authentication` uses for password hashing).
   *
   * Use this to bootstrap an `EncryptionProvider` from a passphrase rather
   * than from raw key material. The salt must be persisted on first derivation
   * and passed back in on subsequent runs — without it, previously-encrypted
   * data cannot be recovered. The salt itself is not secret and can be stored
   * next to the ciphertext or in plain config.
   *
   * @param secret - The passphrase to stretch.
   * @param salt   - 16-byte salt. Omit on first derivation to get a fresh
   *   random salt back; pass the previously-persisted salt to re-derive the
   *   same key deterministically.
   * @returns `{ key, salt }` — the 32-byte derived key and the salt that
   *   produced it.
   *
   * @example
   * ```typescript
   * // First boot: derive and persist the salt
   * const { key, salt } = await EncryptionProvider.createKey(process.env.SECRET!);
   * await persistSalt(salt);
   *
   * // Subsequent boots: re-derive with the stored salt
   * const { key } = await EncryptionProvider.createKey(process.env.SECRET!, await loadSalt());
   * const enc = new EncryptionProvider(key);
   * ```
   */
  static async createKey(secret: string, salt: Buffer = randomBytes(16)): Promise<{ key: Buffer; salt: Buffer }> {
    // Argon2id is `@node-rs/argon2`'s default — we omit `algorithm` rather than
    // importing the `const enum` (which trips `isolatedModules` under tsup's dts build).
    const key = await argon2HashRaw(secret, {
      salt,
      ...ARGON2ID_DEFAULTS,
    });
    return { key, salt };
  }

  /**
   * Encrypt a plaintext string with the master key.
   *
   * With a keyring, the value is encrypted under the current key and carries
   * its ID.
   *
   * @param plaintext - The UTF-8 string to encrypt.
   * @returns A `<iv>:<authTag>:<ciphertext>` hex string, prefixed with
   *   `<keyId>:` when constructed with a keyring.
   */
  encrypt(plaintext: string): string {
    return this.encryptWithMaster(plaintext);
  }

  /**
   * Decrypt a ciphertext produced by {@link encrypt}.
   *
   * With a keyring, a value carrying a key ID decrypts under that key, and a
   * value carrying none under the keyring's `legacyKeyId`.
   *
   * @param encoded - The `<iv>:<authTag>:<ciphertext>` hex string, optionally
   *   prefixed with `<keyId>:`.
   * @returns The original plaintext string.
   * @throws When the ciphertext format is invalid (a single-key provider reads
   *   only untagged values), it names a key the keyring does not hold, it carries no
   *   key ID and the keyring has no legacy key, or the auth tag does not match
   *   (corruption, a different key, or an altered key ID).
   */
  decrypt(encoded: string): string {
    return this.decryptWithMaster(encoded);
  }

  /**
   * Encrypt a value using a freshly generated Data Encryption Key (DEK),
   * then encrypt the DEK with the master key (envelope encryption).
   *
   * Store both returned strings together. Pass them to {@link decryptWithDek}
   * to recover the original plaintext. The DEK can be re-encrypted with a new
   * master key to rotate keys without re-encrypting the value.
   *
   * @param plaintext - The UTF-8 string to encrypt.
   * @returns `{ encryptedValue, encryptedDek }` — both as hex strings in the
   *   `<iv>:<authTag>:<ciphertext>` format.
   */
  encryptWithNewDek(plaintext: string): { encryptedValue: string; encryptedDek: string } {
    const dek = randomBytes(32);
    const encryptedValue = this.encryptWithKey(plaintext, dek);
    const encryptedDek = this.encryptWithMaster(dek.toString('hex'));
    return { encryptedValue, encryptedDek };
  }

  /**
   * Decrypt a value that was encrypted with {@link encryptWithNewDek}.
   *
   * The master key first decrypts the DEK, then the DEK decrypts the value.
   *
   * @param encryptedValue - The encrypted value from `encryptWithNewDek`.
   * @param encryptedDek   - The encrypted DEK from `encryptWithNewDek`.
   * @returns The original plaintext string.
   * @throws When either ciphertext is malformed or the auth tags do not match.
   */
  decryptWithDek(encryptedValue: string, encryptedDek: string): string {
    const dek = Buffer.from(this.decryptWithMaster(encryptedDek), 'hex');
    return this.decryptWithKey(encryptedValue, dek);
  }

  /**
   * Move a value to the current key: decrypt it under whichever key it names (or
   * the legacy key, for an untagged value) and encrypt it again under the
   * keyring's current key.
   *
   * For an envelope from {@link encryptWithNewDek}, pass the `encryptedDek`: the
   * DEK is what the master key wraps, and the `encryptedValue` stays as it is.
   * Always returns a fresh ciphertext; use {@link needsReencrypt} to skip values
   * already under the current key.
   *
   * @param encoded - A value from {@link encrypt}, or an `encryptedDek`.
   * @returns The same plaintext encrypted under the current key.
   * @throws Whatever {@link decrypt} throws for the value.
   *
   * @example
   * ```typescript
   * for (const row of rows) {
   *   if (encryption.needsReencrypt(row.secret)) {
   *     await save(row.id, encryption.reencrypt(row.secret));
   *   }
   * }
   * ```
   */
  reencrypt(encoded: string): string {
    return this.encryptWithMaster(this.decryptWithMaster(encoded));
  }

  /**
   * Whether a value is under some key other than the keyring's current one,
   * including an untagged legacy value. Reads only the key ID, so it neither
   * authenticates the value nor needs its key. Always `false` for a
   * single-key provider, which has no other key to move to.
   *
   * @param encoded - A value from {@link encrypt}, or an `encryptedDek`.
   * @throws When the ciphertext format is invalid.
   */
  needsReencrypt(encoded: string): boolean {
    if (this.key) {
      return false;
    }
    return this.keyIdOf(encoded) !== this.currentKeyId;
  }

  /**
   * The key ID a value carries, or `undefined` for an untagged value. Parses
   * only; it does not authenticate the value or check the ID is in the keyring.
   *
   * @param encoded - A value from {@link encrypt}, or an `encryptedDek`.
   * @throws When the ciphertext format is invalid.
   */
  keyIdOf(encoded: string): string | undefined {
    const parts = encoded.split(SEPARATOR);
    if (parts.length === 3) {
      return undefined;
    }
    if (parts.length === 4) {
      return parts[0];
    }
    throw new Error('EncryptionProvider: invalid ciphertext format');
  }

  /** Encrypt under the single key untagged, or under the keyring's current key tagged with its ID. */
  private encryptWithMaster(plaintext: string): string {
    if (this.key) {
      return this.encryptWithKey(plaintext, this.key);
    }
    const keyId = this.currentKeyId as string;
    return `${keyId}${SEPARATOR}${this.encryptWithKey(plaintext, this.keyFor(keyId), keyId)}`;
  }

  /** Decrypt a master-key ciphertext, picking the key by the ID it carries. */
  private decryptWithMaster(encoded: string): string {
    if (this.key) {
      // Exactly as before keyrings: a single key reads only untagged values.
      return this.decryptWithKey(encoded, this.key);
    }
    const parts = encoded.split(SEPARATOR);
    if (parts.length === 3) {
      if (this.legacyKeyId === undefined) {
        throw new Error('EncryptionProvider: ciphertext carries no key id and the keyring has no legacy key');
      }
      return this.decryptWithKey(encoded, this.keyFor(this.legacyKeyId));
    }
    if (parts.length === 4) {
      const [keyId, ...rest] = parts as [string, string, string, string];
      return this.decryptWithKey(rest.join(SEPARATOR), this.keyFor(keyId), keyId);
    }
    throw new Error('EncryptionProvider: invalid ciphertext format');
  }

  private keyFor(keyId: string): Buffer {
    const key = this.keys?.get(keyId);
    if (!key) {
      throw new Error(`EncryptionProvider: unknown key id ${JSON.stringify(keyId)}`);
    }
    return key;
  }

  /**
   * AES-256-GCM under `key`. A `keyId` is bound in as additional authenticated
   * data, so the value only decrypts when presented with the same ID.
   */
  private encryptWithKey(plaintext: string, key: Buffer, keyId?: string): string {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });
    if (keyId !== undefined) {
      cipher.setAAD(Buffer.from(keyId, 'utf8'));
    }
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [iv.toString('hex'), tag.toString('hex'), ciphertext.toString('hex')].join(SEPARATOR);
  }

  private decryptWithKey(encoded: string, key: Buffer, keyId?: string): string {
    const parts = encoded.split(SEPARATOR);
    if (parts.length !== 3) {
      throw new Error('EncryptionProvider: invalid ciphertext format');
    }
    const [ivHex, tagHex, ciphertextHex] = parts as [string, string, string];
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');
    const ciphertext = Buffer.from(ciphertextHex, 'hex');
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });
    if (keyId !== undefined) {
      decipher.setAAD(Buffer.from(keyId, 'utf8'));
    }
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }
}
