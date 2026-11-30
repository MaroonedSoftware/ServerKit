import { describe, it, expect } from 'vitest';
import { randomBytes } from 'crypto';
import { EncryptionProvider, type EncryptionKeyring } from '../src/encryption.provider.js';

const makeKey = () => randomBytes(32);

/** Replace the key ID a tagged ciphertext carries, leaving the rest untouched. */
const retag = (encoded: string, keyId: string) => [keyId, ...encoded.split(':').slice(1)].join(':');

describe('EncryptionProvider with a keyring', () => {
  const oldKey = makeKey();
  const newKey = makeKey();
  const keyring: EncryptionKeyring = { currentKeyId: 'k2', keys: { k1: oldKey, k2: newKey }, legacyKeyId: 'k1' };

  describe('construction', () => {
    it('accepts a valid keyring', () => {
      expect(() => new EncryptionProvider(keyring)).not.toThrow();
    });

    it('refuses a current key id that is not in keys', () => {
      expect(() => new EncryptionProvider({ currentKeyId: 'k3', keys: { k1: oldKey } })).toThrow();
    });

    it('refuses a legacy key id that is not in keys', () => {
      expect(() => new EncryptionProvider({ currentKeyId: 'k1', keys: { k1: oldKey }, legacyKeyId: 'k0' })).toThrow();
    });

    it('refuses a key that is not 32 bytes', () => {
      expect(() => new EncryptionProvider({ currentKeyId: 'k1', keys: { k1: randomBytes(16) } })).toThrow();
    });

    it.each(['', 'has:colon', 'has space', 'x'.repeat(65)])('refuses the key id %j', keyId => {
      expect(() => new EncryptionProvider({ currentKeyId: keyId, keys: { [keyId]: oldKey } })).toThrow();
    });
  });

  describe('new ciphertexts carry a key id', () => {
    it('prefixes the current key id to an iv:tag:ct value', () => {
      const encoded = new EncryptionProvider(keyring).encrypt('secret');
      const parts = encoded.split(':');
      expect(parts).toHaveLength(4);
      expect(parts[0]).toBe('k2');
      parts.slice(1).forEach(part => expect(part).toMatch(/^[0-9a-f]+$/));
    });

    it('tags the DEK of an envelope with the current key id and leaves the value under the DEK untagged', () => {
      const { encryptedValue, encryptedDek } = new EncryptionProvider(keyring).encryptWithNewDek('secret');
      expect(encryptedDek.split(':')[0]).toBe('k2');
      expect(encryptedValue.split(':')).toHaveLength(3);
    });
  });

  describe('decryption picks the key by id', () => {
    it('round-trips under the current key', () => {
      const provider = new EncryptionProvider(keyring);
      expect(provider.decrypt(provider.encrypt('secret'))).toBe('secret');
    });

    it('decrypts a value written under an older key that is still in the keyring', () => {
      const before = new EncryptionProvider({ currentKeyId: 'k1', keys: { k1: oldKey } });
      const encoded = before.encrypt('written before rotation');
      expect(new EncryptionProvider(keyring).decrypt(encoded)).toBe('written before rotation');
    });

    it('decrypts an envelope whose DEK was wrapped under an older key', () => {
      const before = new EncryptionProvider({ currentKeyId: 'k1', keys: { k1: oldKey } });
      const { encryptedValue, encryptedDek } = before.encryptWithNewDek('enveloped');
      expect(new EncryptionProvider(keyring).decryptWithDek(encryptedValue, encryptedDek)).toBe('enveloped');
    });

    it('refuses a key id the keyring does not hold', () => {
      const encoded = new EncryptionProvider(keyring).encrypt('secret');
      const without = new EncryptionProvider({ currentKeyId: 'k1', keys: { k1: oldKey } });
      expect(() => without.decrypt(encoded)).toThrow('unknown key id "k2"');
    });
  });

  describe('an untagged legacy value', () => {
    it('decrypts under the designated legacy key', () => {
      const legacy = new EncryptionProvider(oldKey).encrypt('written before keyrings');
      expect(legacy.split(':')).toHaveLength(3);
      expect(new EncryptionProvider(keyring).decrypt(legacy)).toBe('written before keyrings');
    });

    it('decrypts a legacy envelope', () => {
      const { encryptedValue, encryptedDek } = new EncryptionProvider(oldKey).encryptWithNewDek('legacy envelope');
      expect(new EncryptionProvider(keyring).decryptWithDek(encryptedValue, encryptedDek)).toBe('legacy envelope');
    });

    it('is refused when the keyring designates no legacy key', () => {
      const legacy = new EncryptionProvider(oldKey).encrypt('secret');
      const noLegacy = new EncryptionProvider({ currentKeyId: 'k1', keys: { k1: oldKey } });
      expect(() => noLegacy.decrypt(legacy)).toThrow('no legacy key');
    });

    it('fails under a legacy key that did not write it', () => {
      const legacy = new EncryptionProvider(makeKey()).encrypt('secret');
      expect(() => new EncryptionProvider(keyring).decrypt(legacy)).toThrow();
    });
  });

  describe('a tampered key id', () => {
    it('fails when the id is changed to another key in the keyring', () => {
      const provider = new EncryptionProvider(keyring);
      expect(() => provider.decrypt(retag(provider.encrypt('secret'), 'k1'))).toThrow();
    });

    it('fails when the id is changed to another id for the same key material', () => {
      // The key ID is authenticated, not just used to look the key up.
      const aliased = new EncryptionProvider({ currentKeyId: 'a', keys: { a: newKey, b: newKey } });
      expect(() => aliased.decrypt(retag(aliased.encrypt('secret'), 'b'))).toThrow();
    });

    it('fails when the id is stripped so the value reads as legacy', () => {
      const aliased = new EncryptionProvider({ currentKeyId: 'a', keys: { a: newKey }, legacyKeyId: 'a' });
      const stripped = aliased.encrypt('secret').split(':').slice(1).join(':');
      expect(() => aliased.decrypt(stripped)).toThrow();
    });
  });

  describe('a single-key provider', () => {
    it('still writes untagged values', () => {
      expect(new EncryptionProvider(oldKey).encrypt('secret').split(':')).toHaveLength(3);
    });

    it('refuses a tagged value as an invalid format', () => {
      const tagged = new EncryptionProvider(keyring).encrypt('secret');
      expect(() => new EncryptionProvider(newKey).decrypt(tagged)).toThrow('invalid ciphertext format');
    });
  });

  describe('re-encrypting to the current key', () => {
    const before = new EncryptionProvider({ currentKeyId: 'k1', keys: { k1: oldKey } });
    const provider = new EncryptionProvider(keyring);

    it('moves a value under an older key to the current one', () => {
      const moved = provider.reencrypt(before.encrypt('secret'));
      expect(provider.keyIdOf(moved)).toBe('k2');
      expect(provider.decrypt(moved)).toBe('secret');
      // Readable without the old key once moved.
      expect(new EncryptionProvider({ currentKeyId: 'k2', keys: { k2: newKey } }).decrypt(moved)).toBe('secret');
    });

    it('moves an untagged legacy value to the current one', () => {
      const moved = provider.reencrypt(new EncryptionProvider(oldKey).encrypt('legacy'));
      expect(provider.keyIdOf(moved)).toBe('k2');
      expect(provider.decrypt(moved)).toBe('legacy');
    });

    it('rewraps an envelope DEK without touching the value under it', () => {
      const { encryptedValue, encryptedDek } = new EncryptionProvider(oldKey).encryptWithNewDek('enveloped');
      const rewrapped = provider.reencrypt(encryptedDek);
      expect(provider.keyIdOf(rewrapped)).toBe('k2');
      expect(new EncryptionProvider({ currentKeyId: 'k2', keys: { k2: newKey } }).decryptWithDek(encryptedValue, rewrapped)).toBe('enveloped');
    });

    it('refuses to move a value whose key id was tampered with', () => {
      expect(() => provider.reencrypt(retag(provider.encrypt('secret'), 'k1'))).toThrow();
    });

    it('says which values need moving', () => {
      expect(provider.needsReencrypt(before.encrypt('x'))).toBe(true);
      expect(provider.needsReencrypt(new EncryptionProvider(oldKey).encrypt('x'))).toBe(true);
      expect(provider.needsReencrypt(provider.encrypt('x'))).toBe(false);
      expect(new EncryptionProvider(oldKey).needsReencrypt(new EncryptionProvider(oldKey).encrypt('x'))).toBe(false);
    });

    it('reads the key id without decrypting', () => {
      expect(provider.keyIdOf(provider.encrypt('x'))).toBe('k2');
      expect(provider.keyIdOf(new EncryptionProvider(oldKey).encrypt('x'))).toBeUndefined();
      expect(() => provider.keyIdOf('nope')).toThrow('invalid ciphertext format');
    });
  });
});
