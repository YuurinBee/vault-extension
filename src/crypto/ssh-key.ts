/**
 * Vault's OpenSSH key policy on top of `meltify-ts`.
 *
 * Always parse keys through `parseVaultKey` instead of calling
 * `parseEncryptedOpenSSHKey` directly, so every intake path (paste, QR,
 * recovery, restore, unlock, export) enforces the same bcrypt work-factor band
 * as Android. Source of truth: `MIN_BCRYPT_PBKDF_ROUNDS` and
 * `MAX_BCRYPT_PBKDF_ROUNDS` in
 * `vault-kotlin/app/src/main/java/app/zenten/vault/crypto/SshKeyCodec.kt`
 * (decision D12).
 *
 * - The floor is a strength policy: below 128 rounds an exported container is
 *   cheap to attack offline.
 * - The ceiling is also a denial-of-service guard: the rounds value is
 *   unauthenticated header data, and meltify checks it before bcrypt runs.
 */
import { parseEncryptedOpenSSHKey, type ParsedOpenSSHKey } from 'meltify-ts';

export const MIN_BCRYPT_ROUNDS = 128;
export const MAX_BCRYPT_ROUNDS = 8192;
/** Work factor for keys the extension creates (fixed; no Settings menu in v1). */
export const DEFAULT_BCRYPT_ROUNDS = MIN_BCRYPT_ROUNDS;

/**
 * Parses a passphrase-protected Ed25519 OpenSSH key, rejecting work factors
 * outside 128–8192 with meltify's `UnsupportedKdfRoundsError`.
 */
export function parseVaultKey(pem: string, passphrase: string): ParsedOpenSSHKey {
  return parseEncryptedOpenSSHKey(pem, passphrase, {
    rounds: { min: MIN_BCRYPT_ROUNDS, max: MAX_BCRYPT_ROUNDS },
  });
}
