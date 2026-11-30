/**
 * Checks shared by every backup source (Nostr relays and Brave Sync servers):
 * given the encrypted key text read from one remote record, can it be used?
 *
 * Results hold only public data (fingerprints, labels, error text), so they
 * are safe to log and display. Seeds are zeroed as soon as they are compared;
 * JavaScript cannot guarantee no other copy exists, but nothing here keeps one.
 */
import { sshFingerprintSha256 } from 'meltify-ts';
import { parseVaultKey } from '../crypto/ssh-key.js';
import { vaultKeyBackupMnemonic } from './identities.js';

/** Optional progress callback; messages never contain secrets. */
export type ProgressLog = (message: string) => void;

export interface VaultKeyCopy {
  /** Relay URL or Brave Sync endpoint the copy came from. */
  source: string;
  /** Nostr `created_at` (seconds) or Brave Sync entity version. Higher is newer within one source type. */
  recordVersion: number;
  /** Vault Key path: same seed as the local key. Recover path: re-derives the entered words. */
  matches: boolean;
  fingerprint?: string;
  error?: string;
}

export interface AssociatedKeyCopy {
  source: string;
  /** The key's creation ID (decimal microseconds, kept as text). */
  createdAt: string;
  label: string | null;
  recordVersion: number;
  /** The key opened with the Vault passphrase inside Android's 128–8192 rounds band. */
  opens: boolean;
  fingerprint?: string;
  rounds?: number;
  error?: string;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** Byte equality; timing does not matter here because both seeds are already local. */
function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

export function fingerprintOf(publicKeyBlob: Uint8Array): string {
  return sshFingerprintSha256(publicKeyBlob);
}

/** Vault Key path: does a remote copy open with the passphrase and hold the same seed as the local key? */
export function checkVaultKeyCopy(
  source: string,
  recordVersion: number,
  keyText: string,
  passphrase: string,
  localSeed: Uint8Array,
  log: ProgressLog,
): VaultKeyCopy {
  try {
    const copy = parseVaultKey(keyText, passphrase);
    const matches = equalBytes(copy.seed, localSeed);
    const fingerprint = fingerprintOf(copy.publicKeyBlob);
    copy.seed.fill(0);
    log(`${source}: Vault Key copy ${fingerprint} ${matches ? 'matches' : 'DOES NOT match'} the local key`);
    return { source, recordVersion, matches, fingerprint };
  } catch (error) {
    log(`${source}: Vault Key copy failed to open: ${errorMessage(error)}`);
    return { source, recordVersion, matches: false, error: errorMessage(error) };
  }
}

/**
 * Recover path: the copy must decrypt **and** its `vkbckp` words must equal the
 * entered ones. Decryption alone proves the passphrase, not ownership
 * (`VaultKeyRecoveryService.normalizeAndParse` on Android).
 */
export function checkRecoveredCopy(
  source: string,
  recordVersion: number,
  keyText: string,
  passphrase: string,
  mnemonic: string,
  log: ProgressLog,
): VaultKeyCopy {
  const copy: VaultKeyCopy = { source, recordVersion, matches: false };
  try {
    const key = parseVaultKey(keyText, passphrase);
    copy.fingerprint = fingerprintOf(key.publicKeyBlob);
    copy.matches = vaultKeyBackupMnemonic(key.seed) === mnemonic;
    key.seed.fill(0);
    if (!copy.matches) copy.error = 'Decrypts, but belongs to different Secret Combinations';
  } catch (error) {
    copy.error = errorMessage(error);
  }
  log(`${source}: copy version ${recordVersion}: ${copy.matches ? `accepted ${copy.fingerprint}` : copy.error}`);
  return copy;
}

/** Does an associated key open with the Vault passphrase? Android skips the record otherwise. */
export function checkAssociatedKey(
  source: string,
  record: { createdAt: string; encryptedKey: string; label: string | null; recordVersion: number },
  passphrase: string,
  log: ProgressLog,
): AssociatedKeyCopy {
  const base = { source, createdAt: record.createdAt, label: record.label, recordVersion: record.recordVersion };
  try {
    const key = parseVaultKey(record.encryptedKey, passphrase);
    const fingerprint = fingerprintOf(key.publicKeyBlob);
    key.seed.fill(0);
    log(`${source}: associated key ${record.createdAt} (${record.label ?? 'no label'}) opens: ${fingerprint}`);
    return { ...base, opens: true, fingerprint, rounds: key.rounds };
  } catch (error) {
    log(`${source}: associated key ${record.createdAt} failed to open: ${errorMessage(error)}`);
    return { ...base, opens: false, error: errorMessage(error) };
  }
}

/**
 * Applies the recover check in Android's order and returns the fingerprint of
 * the first accepted copy.
 *
 * Order (`VaultKeyRecoveryService.recover`): sources in the order given
 * (relays before Brave servers), and newest first within each source. Versions
 * are never compared across sources, because a Nostr timestamp and a Brave
 * entity version are different scales.
 *
 * Every candidate is still checked so the spike can report all of them; the
 * real flow can stop at the first accepted copy.
 */
export function pickRecoveredCopy(
  candidates: Array<{ source: string; recordVersion: number; keyText: string }>,
  passphrase: string,
  mnemonic: string,
  log: ProgressLog,
): { copies: VaultKeyCopy[]; recoveredFingerprint: string | null } {
  const sourceOrder = [...new Set(candidates.map((c) => c.source))];
  const copies = [...candidates]
    .sort(
      (a, b) =>
        sourceOrder.indexOf(a.source) - sourceOrder.indexOf(b.source) || b.recordVersion - a.recordVersion,
    )
    .map((c) => checkRecoveredCopy(c.source, c.recordVersion, c.keyText, passphrase, mnemonic, log));
  return { copies, recoveredFingerprint: copies.find((c) => c.matches)?.fingerprint ?? null };
}
