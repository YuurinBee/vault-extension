/**
 * Checks Vault Key text that came from outside the extension (a paste now, a
 * QR scan later) before the passphrase is asked for.
 *
 * Mirrors Android's `ImportedKeyValidator` (`ui/onboarding/ImportedKeyValidation.kt`)
 * and `SshKeyCodec.readEncryptedContainer` in `vault-kotlin`, so both apps accept
 * and refuse the same text:
 * - blank text is refused;
 * - an export of an *associated* key (its `label:` line is not `VaultKey`) is
 *   refused, because it is a valid encrypted key and would otherwise be taken
 *   for the Vault Key;
 * - the container must be an encrypted (`aes256-ctr`, `bcrypt`) Ed25519
 *   `openssh-key-v1` key holding one key, with Android's structural checks
 *   (`readContainerRounds`);
 * - its declared bcrypt rounds must be 128–8192 (D12). Checked here, from the
 *   unencrypted header, so an out-of-band key is explained before any
 *   passphrase is typed.
 *
 * Nothing here decrypts. A wrong passphrase, or damage inside the encrypted
 * part, only shows up when the key is parsed with its passphrase.
 */
import { decodeOpenSSHPem, inspectOpenSSHKey } from 'meltify-ts';
import { MAX_BCRYPT_ROUNDS, MIN_BCRYPT_ROUNDS, toOpenSshPem } from '../crypto/ssh-key.js';

/** The `label:` value Android writes on a Vault Key export (`LocalKeyBackupShare.VAULT_KEY_LABEL`). */
export const VAULT_KEY_EXPORT_LABEL = 'VaultKey';

export type ImportedKeyResult =
  /** `container`: the key as one line of standard Base64, the form Android stores. */
  | { ok: true; container: string }
  | { ok: false; error: ImportedKeyError };

export type ImportedKeyError =
  | { code: 'empty-key' }
  | { code: 'associated-key' }
  /** Not an encrypted Ed25519 OpenSSH key Vault supports. */
  | { code: 'invalid-key' }
  | { code: 'unsupported-rounds'; declaredRounds: number };

/**
 * True when the text has a `label:` line naming something other than the
 * Vault Key (`LocalKeyBackupShare.isAssociatedKeyExport`). Text with no
 * `label:` line at all is not an associated-key export.
 */
export function isAssociatedKeyExport(text: string): boolean {
  const labelLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith('label:'));
  if (labelLine === undefined) return false;
  return labelLine.slice('label:'.length).trim() !== VAULT_KEY_EXPORT_LABEL;
}

const MAGIC = new TextEncoder().encode('openssh-key-v1\0');
const AES_BLOCK_BYTES = 16;

/**
 * Walks an `openssh-key-v1` body without decrypting it and returns the
 * declared bcrypt rounds, or `null` when the structure is not one Android
 * accepts (`SshKeyCodec.readEncryptedContainer`).
 *
 * Layout: the magic, then SSH strings (uint32 length + bytes) for the cipher
 * name, KDF name and KDF options, a uint32 key count, the public key and the
 * encrypted private section. The KDF options hold a salt string and a uint32
 * rounds count. Android also requires exactly one key, a non-empty salt, an
 * encrypted section that is non-empty and a whole number of AES blocks (CTR
 * mode cannot decrypt a partial block, and a truncated or spliced container
 * would decrypt to shifted garbage), and no bytes after it. meltify's own
 * reader skips some of these, so they are checked here.
 */
export function readContainerRounds(der: Uint8Array): number | null {
  return readContainerHeader(der)?.rounds ?? null;
}

/** The unencrypted parts of an `openssh-key-v1` container that Vault reads without a passphrase. */
export interface ContainerHeader {
  /** Declared bcrypt rounds (not yet checked against 128–8192). */
  rounds: number;
  /** The SSH wire-format public key blob, as stored (not yet checked to be Ed25519). */
  publicKeyBlob: Uint8Array;
}

/** `readContainerRounds`, also returning the public key blob. Same structural checks. */
export function readContainerHeader(der: Uint8Array): ContainerHeader | null {
  const view = new DataView(der.buffer, der.byteOffset, der.byteLength);
  if (der.length < MAGIC.length || MAGIC.some((byte, i) => der[i] !== byte)) return null;
  let offset = MAGIC.length;
  const readU32 = (): number | null => {
    if (offset + 4 > der.length) return null;
    // getUint32 reads unsigned, so a crafted value above 2^31 stays a large
    // positive number and fails the range check instead of wrapping negative.
    const value = view.getUint32(offset);
    offset += 4;
    return value;
  };
  const readString = (): { start: number; end: number } | null => {
    const length = readU32();
    if (length === null || offset + length > der.length) return null;
    const start = offset;
    offset += length;
    return { start, end: offset };
  };

  if (readString() === null || readString() === null) return null; // cipher, kdf (names checked by meltify)
  const options = readString();
  if (options === null || readU32() !== 1) return null; // exactly one key
  const publicKey = readString();
  if (publicKey === null) return null;
  const encrypted = readString();
  if (encrypted === null || offset !== der.length) return null;
  const encryptedLength = encrypted.end - encrypted.start;
  if (encryptedLength === 0 || encryptedLength % AES_BLOCK_BYTES !== 0) return null;

  // Inside the KDF options: a non-empty salt, then the rounds, then nothing.
  offset = options.start;
  const salt = readString();
  if (salt === null || salt.end === salt.start) return null;
  const rounds = readU32();
  if (rounds === null || offset !== options.end) return null;
  return { rounds, publicKeyBlob: der.slice(publicKey.start, publicKey.end) };
}

export function validateImportedVaultKey(rawText: string): ImportedKeyResult {
  if (rawText.trim() === '') return { ok: false, error: { code: 'empty-key' } };
  if (isAssociatedKeyExport(rawText)) return { ok: false, error: { code: 'associated-key' } };
  return validateEncryptedKeyText(rawText);
}

/**
 * The structural and work-factor checks alone, for any key's text (Android's
 * `SshKeyCodec.validateAndNormalizeEncryptedPrivateKey`): used for the Vault
 * Key after the checks above, and for an associated key's confirm-backup paste.
 */
export function validateEncryptedKeyText(
  rawText: string,
): { ok: true; container: string } | { ok: false; error: Extract<ImportedKeyError, { code: 'invalid-key' | 'unsupported-rounds' }> } {
  let der: Uint8Array;
  let container: string;
  try {
    const pem = toOpenSshPem(rawText);
    // `b64` is the Base64 re-encoded from the decoded bytes, so line breaks
    // and wrapping in the input do not change the stored form.
    ({ der, b64: container } = decodeOpenSSHPem(pem));
    const inspection = inspectOpenSSHKey(pem);
    if (!inspection.protected || inspection.cipher !== 'aes256-ctr' || inspection.kdf !== 'bcrypt') {
      return { ok: false, error: { code: 'invalid-key' } };
    }
    if (inspection.keyType !== 'ssh-ed25519') return { ok: false, error: { code: 'invalid-key' } };
  } catch {
    // Size limit, bad Base64, bad JSON or a malformed container: all are
    // "not a supported key" to the user, as on Android.
    return { ok: false, error: { code: 'invalid-key' } };
  }

  const rounds = readContainerRounds(der);
  if (rounds === null) return { ok: false, error: { code: 'invalid-key' } };
  if (rounds < MIN_BCRYPT_ROUNDS || rounds > MAX_BCRYPT_ROUNDS) {
    return { ok: false, error: { code: 'unsupported-rounds', declaredRounds: rounds } };
  }
  return { ok: true, container };
}
