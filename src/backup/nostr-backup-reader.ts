/**
 * Read-only access to the Vault backups on Nostr relays, used by the M0 spike.
 *
 * Two entry points match the two ways the extension gets a Vault Key:
 *
 * - `readWithVaultKey`: the user has the Vault Key and passphrase (Paste or
 *   QR login). Reads both record classes from every relay and checks that
 *   each copy opens with the passphrase.
 * - `recoverWithSecretCombinations`: the user has only the 24 Secret
 *   Combinations and passphrase (Recover VaultKey). Finds Vault Key copies
 *   under the identity those words derive, and accepts a copy only when it
 *   decrypts **and** its seed re-derives the same 24 words, as
 *   `VaultKeyRecoveryService` does on Android.
 *
 * Results contain only public data (fingerprints, public keys, counts, labels,
 * error messages), so they are safe to log and display. Nothing is written to
 * any relay.
 */
import type { Event } from 'nostr-tools/pure';
import { parseVaultKey } from '../crypto/ssh-key.js';
import {
  ASSOCIATED_KEY_BACKUP_KIND,
  VAULT_KEY_BACKUP_KIND,
  decodeAssociatedKeyEvent,
  decodeVaultKeyEvent,
} from '../nostr/backup-records.js';
import { fetchEventsFromRelay, type RelayFetchOptions } from '../nostr/relay-fetch.js';
import {
  identityFromMnemonic,
  keyIdentity,
  mnemonicFromSecretCombinations,
  vaultKeyBackupIdentity,
  type NostrIdentity,
} from './identities.js';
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

export type { AssociatedKeyCopy, ProgressLog, VaultKeyCopy } from './key-copies.js';

/** Android's default backup relays (`DefaultBackupSources` in `BackupSources.kt`). */
export const DEFAULT_BACKUP_RELAYS = ['wss://kbckp1.zentext.me', 'wss://kbckp2.nostr.box'] as const;

export type RelayFetch = (options: RelayFetchOptions) => Promise<Event[]>;

export interface ReaderOptions {
  relays?: readonly string[];
  fetch?: RelayFetch;
  log?: ProgressLog;
}

export interface FetchOutcome {
  kind: number;
  ok: boolean;
  /** Valid, signed events the relay returned. */
  events: number;
  /** Events that passed the signature check but broke the record contract or failed to decrypt. */
  invalid: number;
  elapsedMs: number;
  error?: string;
}

export interface RelayReport {
  relay: string;
  fetches: FetchOutcome[];
}

export interface VaultKeyReadResult {
  vaultKeyFingerprint: string;
  vaultKeyBackupPubkey: string;
  keyIdentityPubkey: string;
  relays: RelayReport[];
  vaultKeyCopies: VaultKeyCopy[];
  associatedKeys: AssociatedKeyCopy[];
}

export interface RecoveryResult {
  vaultKeyBackupPubkey: string;
  relays: RelayReport[];
  copies: VaultKeyCopy[];
  /** Fingerprint of the first copy that passed the ownership check, in Android's order. */
  recoveredFingerprint: string | null;
}

/** Fetches one kind under one identity, authenticating with that identity as Android does. */
async function fetchKind(
  relay: string,
  identity: NostrIdentity,
  kind: number,
  fetch: RelayFetch,
  log: ProgressLog,
): Promise<{ outcome: FetchOutcome; events: Event[] }> {
  const started = Date.now();
  log(`${relay}: requesting kind ${kind} for ${identity.pubkey.slice(0, 12)}…`);
  try {
    const events = await fetch({ url: relay, authors: [identity.pubkey], kind, authPrivateKey: identity.privateKey });
    const elapsedMs = Date.now() - started;
    log(`${relay}: kind ${kind} returned ${events.length} event(s) in ${elapsedMs} ms`);
    return { outcome: { kind, ok: true, events: events.length, invalid: 0, elapsedMs }, events };
  } catch (error) {
    const elapsedMs = Date.now() - started;
    log(`${relay}: kind ${kind} failed after ${elapsedMs} ms: ${errorMessage(error)}`);
    return { outcome: { kind, ok: false, events: 0, invalid: 0, elapsedMs, error: errorMessage(error) }, events: [] };
  }
}

/**
 * Reads every Vault Key and associated-key record for a Vault Key the user
 * already holds. Relays are read one after another, like Android's serial
 * consolidation loop.
 */
export async function readWithVaultKey(
  vaultKeyText: string,
  passphrase: string,
  options: ReaderOptions = {},
): Promise<VaultKeyReadResult> {
  const { relays = DEFAULT_BACKUP_RELAYS, fetch = fetchEventsFromRelay, log = () => {} } = options;
  log('Decrypting the Vault Key (bcrypt)…');
  const vaultKey = parseVaultKey(vaultKeyText, passphrase);
  const backupIdentity = vaultKeyBackupIdentity(vaultKey.seed);
  const ownIdentity = keyIdentity(vaultKey.seed);
  const result: VaultKeyReadResult = {
    vaultKeyFingerprint: fingerprintOf(vaultKey.publicKeyBlob),
    vaultKeyBackupPubkey: backupIdentity.pubkey,
    keyIdentityPubkey: ownIdentity.pubkey,
    relays: [],
    vaultKeyCopies: [],
    associatedKeys: [],
  };
  log(`Vault Key ${result.vaultKeyFingerprint}; backup identity ${backupIdentity.pubkey}`);

  try {
    for (const relay of relays) {
      const report: RelayReport = { relay, fetches: [] };
      result.relays.push(report);

      const vk = await fetchKind(relay, backupIdentity, VAULT_KEY_BACKUP_KIND, fetch, log);
      report.fetches.push(vk.outcome);
      for (const event of vk.events) {
        const keyText = decodeVaultKeyEvent(event, backupIdentity);
        if (keyText === null) vk.outcome.invalid++;
        else result.vaultKeyCopies.push(checkVaultKeyCopy(relay, event.created_at, keyText, passphrase, vaultKey.seed, log));
      }

      const ak = await fetchKind(relay, ownIdentity, ASSOCIATED_KEY_BACKUP_KIND, fetch, log);
      report.fetches.push(ak.outcome);
      for (const event of ak.events) {
        const record = decodeAssociatedKeyEvent(event, ownIdentity);
        if (record === null) ak.outcome.invalid++;
        else result.associatedKeys.push(checkAssociatedKey(relay, { ...record, recordVersion: record.eventCreatedAt }, passphrase, log));
      }
    }
  } finally {
    backupIdentity.privateKey.fill(0);
    ownIdentity.privateKey.fill(0);
    vaultKey.seed.fill(0);
  }
  return result;
}

/**
 * Looks for the Vault Key using only the Secret Combinations, then applies
 * Android's ownership check to each copy.
 */
export async function recoverWithSecretCombinations(
  secretCombinations: string,
  passphrase: string,
  options: ReaderOptions = {},
): Promise<RecoveryResult> {
  const { relays = DEFAULT_BACKUP_RELAYS, fetch = fetchEventsFromRelay, log = () => {} } = options;
  const mnemonic = mnemonicFromSecretCombinations(secretCombinations);
  const identity = identityFromMnemonic(mnemonic);
  const reports: RelayReport[] = [];
  log(`Backup identity from Secret Combinations: ${identity.pubkey}`);

  const candidates: Array<{ source: string; recordVersion: number; keyText: string }> = [];
  try {
    for (const relay of relays) {
      const fetched = await fetchKind(relay, identity, VAULT_KEY_BACKUP_KIND, fetch, log);
      reports.push({ relay, fetches: [fetched.outcome] });
      for (const event of fetched.events) {
        const keyText = decodeVaultKeyEvent(event, identity);
        if (keyText === null) fetched.outcome.invalid++;
        else candidates.push({ source: relay, recordVersion: event.created_at, keyText });
      }
    }
  } finally {
    identity.privateKey.fill(0);
  }

  const { copies, recoveredFingerprint } = pickRecoveredCopy(candidates, passphrase, mnemonic, log);
  return { vaultKeyBackupPubkey: identity.pubkey, relays: reports, copies, recoveredFingerprint };
}
