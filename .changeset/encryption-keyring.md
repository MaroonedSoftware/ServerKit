---
'@maroonedsoftware/encryption': minor
---

The master key can now be rotated. `EncryptionProvider` accepts an `EncryptionKeyring` (`currentKeyId`, `keys` by ID, optional `legacyKeyId`) in place of a single key. New values are written as `<keyId>:<iv>:<authTag>:<ciphertext>` under the current key, with the key ID bound into the GCM tag so an altered ID fails to decrypt; each value decrypts under the key its ID names, and an untagged `<iv>:<authTag>:<ciphertext>` value written before keyrings decrypts under `legacyKeyId`. In envelope mode the DEK carries the ID. Constructed with a single key, the provider behaves exactly as before.

`reencrypt` moves a value (or an envelope's `encryptedDek`) to the current key, `needsReencrypt` says whether a value is under some other key without decrypting it, and `keyIdOf` reads the key ID a value carries.
