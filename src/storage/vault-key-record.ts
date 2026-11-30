/**
 * The stored Vault Key: its encrypted OpenSSH container plus public metadata.
 *
 * Lives in `chrome.storage.local` under `vaultKey`. Same rule as Android: only
 * the passphrase-encrypted container and public data are stored; never the
 * passphrase, the seed, mnemonics or anything decrypted (see the plan's
 * "Local storage" decision).
 */
import type { StorageArea } from './area.js';

export const VAULT_KEY_STORAGE_KEY = 'vaultKey';

export interface VaultKeyRecord {
  /** Record format version, so later milestones can migrate stored data. */
  version: 1;
  /**
   * The encrypted OpenSSH private key, in any text form `toOpenSshPem` accepts
   * (Android-style bare Base64 or PEM).
   */
  container: string;
  /**
   * `SHA256:` fingerprint of the key's public half. Shown while locked, and
   * compared with the decrypted key on unlock to detect a swapped container.
   */
  fingerprint: string;
}

/** Thrown when the stored record exists but is not a valid `VaultKeyRecord`. */
export class CorruptVaultKeyRecordError extends Error {
  constructor(detail: string) {
    super(`Stored Vault Key record is invalid: ${detail}`);
    this.name = 'CorruptVaultKeyRecordError';
  }
}

/**
 * Checks an untrusted stored value. Storage can hold data from an older or
 * newer build, or be edited from devtools, so it is validated on every read
 * rather than cast.
 */
export function parseVaultKeyRecord(value: unknown): VaultKeyRecord {
  if (typeof value !== 'object' || value === null) throw new CorruptVaultKeyRecordError('not an object');
  const record = value as Record<string, unknown>;
  if (record.version !== 1) throw new CorruptVaultKeyRecordError(`unsupported version ${String(record.version)}`);
  if (typeof record.container !== 'string' || record.container.trim() === '') {
    throw new CorruptVaultKeyRecordError('missing container');
  }
  if (typeof record.fingerprint !== 'string' || !record.fingerprint.startsWith('SHA256:')) {
    throw new CorruptVaultKeyRecordError('missing SHA256 fingerprint');
  }
  return { version: 1, container: record.container, fingerprint: record.fingerprint };
}

/** Returns the stored Vault Key, or `null` when this browser has none yet. */
export async function readVaultKeyRecord(local: StorageArea): Promise<VaultKeyRecord | null> {
  const stored = (await local.get(VAULT_KEY_STORAGE_KEY))[VAULT_KEY_STORAGE_KEY];
  return stored === undefined ? null : parseVaultKeyRecord(stored);
}

export async function writeVaultKeyRecord(local: StorageArea, record: VaultKeyRecord): Promise<void> {
  // Validate before writing so a bad record can never be persisted.
  await local.set({ [VAULT_KEY_STORAGE_KEY]: parseVaultKeyRecord(record) });
}
