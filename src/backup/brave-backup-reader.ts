/**
 * Read-only access to the Vault backups on Brave Sync (litesync) servers,
 * used by the M0 spike. The Brave counterpart of `nostr-backup-reader.ts`,
 * with the same two entry points and the same result shapes.
 *
 * One Sync code addresses every endpoint: it is derived once per run from the
 * `vkbckp` words, as `DefaultBackupSourceFactory.createRunContext` does on
 * Android, so its date-derived 25th word cannot change mid-run.
 *
 * Results contain only public data. Nothing is written to any server.
 */
import { parseVaultKey } from '../crypto/ssh-key.js';
import { VAULT_KEY_ID, backupIdOf, labelOf, type BravePasswordEntry } from '../brave/backup-records.js';
import { DEFAULT_BRAVE_ENDPOINTS, listBravePasswords, type BraveLister } from '../brave/list-passwords.js';
import { braveSyncCode, braveSyncCodeFromMnemonic } from '../brave/sync-code.js';
import { mnemonicFromSecretCombinations } from './identities.js';
import {
  checkAssociatedKey,
  checkVaultKeyCopy,
  errorMessage,
  fingerprintOf,
  pickRecoveredCopy,
  type AssociatedKeyCopy,
  type ProgressLog,
  type VaultKeyCopy,
} from './key-copies.js';

export interface BraveReaderOptions {
  endpoints?: readonly string[];
  list?: BraveLister;
  /** Clock for the 25th word; tests pin it. */
  now?: Date;
  log?: ProgressLog;
}

export interface EndpointReport {
  endpoint: string;
  ok: boolean;
  /** False when the server holds no chain for this Sync code at all. */
  chainInitialized?: boolean;
  /** Decrypted password records on the chain. */
  records: number;
  /** Decrypted records that are not Vault backups (wrong URL/username/notes). */
  notVault: number;
  decryptionFailures: number;
  elapsedMs: number;
  error?: string;
}

export interface BraveVaultKeyReadResult {
  vaultKeyFingerprint: string;
  endpoints: EndpointReport[];
  vaultKeyCopies: VaultKeyCopy[];
  associatedKeys: AssociatedKeyCopy[];
}

export interface BraveRecoveryResult {
  endpoints: EndpointReport[];
  copies: VaultKeyCopy[];
  recoveredFingerprint: string | null;
}

/** Lists one endpoint, turning failures into a report instead of throwing. */
async function listEndpoint(
  endpoint: string,
  syncCode: string,
  list: BraveLister,
  log: ProgressLog,
): Promise<{ report: EndpointReport; entries: BravePasswordEntry[] }> {
  const started = Date.now();
  log(`${endpoint}: listing password records…`);
  try {
    const result = await list(endpoint, syncCode);
    const elapsedMs = Date.now() - started;
    log(
      result.chainInitialized
        ? `${endpoint}: ${result.passwords.length} record(s), ${result.decryptionFailures} undecryptable, in ${elapsedMs} ms`
        : `${endpoint}: no chain for this Sync code (no Nigori) in ${elapsedMs} ms`,
    );
    const report: EndpointReport = {
      endpoint,
      ok: true,
      chainInitialized: result.chainInitialized,
      records: result.passwords.length,
      notVault: 0,
      decryptionFailures: result.decryptionFailures,
      elapsedMs,
    };
    return { report, entries: result.passwords };
  } catch (error) {
    const elapsedMs = Date.now() - started;
    log(`${endpoint}: failed after ${elapsedMs} ms: ${errorMessage(error)}`);
    const report: EndpointReport = {
      endpoint,
      ok: false,
      records: 0,
      notVault: 0,
      decryptionFailures: 0,
      elapsedMs,
      error: errorMessage(error),
    };
    return { report, entries: [] };
  }
}

/** Reads the Vault Key and every associated-key record from each endpoint. */
export async function readBraveWithVaultKey(
  vaultKeyText: string,
  passphrase: string,
  options: BraveReaderOptions = {},
): Promise<BraveVaultKeyReadResult> {
  const { endpoints = DEFAULT_BRAVE_ENDPOINTS, list = listBravePasswords, now = new Date(), log = () => {} } = options;
  log('Decrypting the Vault Key (bcrypt)…');
  const vaultKey = parseVaultKey(vaultKeyText, passphrase);
  const syncCode = braveSyncCode(vaultKey.seed, now);
  const result: BraveVaultKeyReadResult = {
    vaultKeyFingerprint: fingerprintOf(vaultKey.publicKeyBlob),
    endpoints: [],
    vaultKeyCopies: [],
    associatedKeys: [],
  };
  try {
    for (const endpoint of endpoints) {
      const { report, entries } = await listEndpoint(endpoint, syncCode, list, log);
      result.endpoints.push(report);
      for (const entry of entries) {
        const id = backupIdOf(entry);
        const version = Number(entry.version);
        if (id === null) report.notVault++;
        else if (id === VAULT_KEY_ID) {
          result.vaultKeyCopies.push(checkVaultKeyCopy(endpoint, version, entry.password, passphrase, vaultKey.seed, log));
        } else {
          result.associatedKeys.push(
            checkAssociatedKey(
              endpoint,
              { createdAt: id, encryptedKey: entry.password, label: labelOf(entry), recordVersion: version },
              passphrase,
              log,
            ),
          );
        }
      }
    }
  } finally {
    vaultKey.seed.fill(0);
  }
  return result;
}

/**
 * Finds the Vault Key from the Secret Combinations alone and applies Android's
 * ownership check (`VaultKeyRecoveryService.lookupBraveSources`).
 */
export async function recoverBraveWithSecretCombinations(
  secretCombinations: string,
  passphrase: string,
  options: BraveReaderOptions = {},
): Promise<BraveRecoveryResult> {
  const { endpoints = DEFAULT_BRAVE_ENDPOINTS, list = listBravePasswords, now = new Date(), log = () => {} } = options;
  const mnemonic = mnemonicFromSecretCombinations(secretCombinations);
  const syncCode = braveSyncCodeFromMnemonic(mnemonic, now);
  const reports: EndpointReport[] = [];
  const candidates: Array<{ source: string; recordVersion: number; keyText: string }> = [];
  for (const endpoint of endpoints) {
    const { report, entries } = await listEndpoint(endpoint, syncCode, list, log);
    reports.push(report);
    for (const entry of entries) {
      // Associated-key records are valid but not needed to recover the Vault Key.
      const id = backupIdOf(entry);
      if (id === VAULT_KEY_ID) {
        candidates.push({ source: endpoint, recordVersion: Number(entry.version), keyText: entry.password });
      } else if (id === null) {
        report.notVault++;
      }
    }
  }
  const { copies, recoveredFingerprint } = pickRecoveredCopy(candidates, passphrase, mnemonic, log);
  return { endpoints: reports, copies, recoveredFingerprint };
}
