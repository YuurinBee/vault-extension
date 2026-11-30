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

/** Android refuses longer key text before decoding it (`MAX_SERIALIZED_KEY_CHARS`). */
export const MAX_SERIALIZED_KEY_CHARS = 16 * 1024;

const PEM_BEGIN = '-----BEGIN OPENSSH PRIVATE KEY-----';
const PEM_END = '-----END OPENSSH PRIVATE KEY-----';

/**
 * Turns any key text Android accepts into an OpenSSH PEM block for meltify.
 *
 * Android stores and backs up keys as one line of Base64 with no PEM markers,
 * but meltify only reads PEM. This mirrors `SshKeyCodec.decodePem` in
 * `vault-kotlin`, accepting:
 * - a PEM block, ignoring any metadata lines after it (self-describing exports);
 * - bare Base64, the form inside every Nostr and Brave Sync backup record;
 * - `{"OPENSSH PRIVATE KEY":"..."}` JSON.
 *
 * It only reshapes the text; meltify decodes and validates the Base64.
 */
export function toOpenSshPem(input: string): string {
  if (input.length > MAX_SERIALIZED_KEY_CHARS) {
    throw new RangeError('OpenSSH key input exceeds the supported size');
  }
  const trimmed = input.trim();
  let text = trimmed;
  if (trimmed.startsWith('{')) {
    const match = /"OPENSSH PRIVATE KEY"\s*:\s*"([^"]+)"/.exec(trimmed);
    if (!match) throw new Error('Invalid OpenSSH key JSON');
    text = match[1]!;
  }
  // Prefer the text between the markers so trailing export metadata is ignored.
  const marked = /-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]*?)-----END OPENSSH PRIVATE KEY-----/.exec(text);
  const body = (marked ? marked[1]! : text)
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('-----'))
    .join('')
    .replace(/\s+/g, '');
  if (body.length === 0) throw new Error('Empty OpenSSH private key');
  return `${PEM_BEGIN}\n${body.replace(/(.{70})/g, '$1\n').replace(/\n$/, '')}\n${PEM_END}\n`;
}

/**
 * Parses a passphrase-protected Ed25519 OpenSSH key, rejecting work factors
 * outside 128–8192 with meltify's `UnsupportedKdfRoundsError`.
 *
 * Accepts every text form `toOpenSshPem` does, including the bare Base64
 * stored in backup records.
 */
export function parseVaultKey(keyText: string, passphrase: string): ParsedOpenSSHKey {
  return parseEncryptedOpenSSHKey(toOpenSshPem(keyText), passphrase, {
    rounds: { min: MIN_BCRYPT_ROUNDS, max: MAX_BCRYPT_ROUNDS },
  });
}
