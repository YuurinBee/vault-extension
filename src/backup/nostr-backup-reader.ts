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
import { sshFingerprintSha256 } from 'meltify-ts';
import type { Event } from 'nostr-tools/pure';
import { parseVaultKey } from '../crypto/ssh-key.js';
import {
  ASSOCIATED_KEY_BACKUP_KIND,
  VAULT_KEY_BACKUP_KIND,
  decodeAssociatedKeyEvent,
  decodeVaultKeyEvent,
  type AssociatedKeyRecord,
} from '../nostr/backup-records.js';
import { fetchEventsFromRelay, type RelayFetchOptions } from '../nostr/relay-fetch.js';
import {
  identityFromMnemonic,
  keyIdentity,
  mnemonicFromSecretCombinations,
  vaultKeyBackupIdentity,
  vaultKeyBackupMnemonic,
  type NostrIdentity,
} from './identities.js';

/** Android's default backup relays (`DefaultBackupSources` in `BackupSources.kt`). */
export const DEFAULT_BACKUP_RELAYS = ['wss://kbckp1.zentext.me', 'wss://kbckp2.nostr.box'] as const;

export type RelayFetch = (options: RelayFetchOptions) => Promise<Event[]>;

/** Optional progress callback; messages never contain secrets. */
export type ProgressLog = (message: string) => void;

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

export interface VaultKeyCopy {
  relay: string;
  /** Nostr `created_at` of the record, seconds. */
  eventCreatedAt: number;
  /** The copy opened with the passphrase and its seed equals the local Vault Key's. */
  matches: boolean;
  fingerprint?: string;
  error?: string;
}

export interface AssociatedKeyCopy {
  relay: string;
  createdAt: string;
  label: string | null;
  eventCreatedAt: number;
  /** The key opened with the Vault passphrase inside Android's 128–8192 rounds band. */
  opens: boolean;
  fingerprint?: string;
  rounds?: number;
  error?: string;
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
  /** Fingerprint of the first copy that passed the ownership check, newest first. */
  recoveredFingerprint: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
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

/** Byte equality; timing does not matter here because both seeds are already local. */
function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function fingerprintOf(publicKeyBlob: Uint8Array): string {
  return sshFingerprintSha256(publicKeyBlob);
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
        if (keyText === null) {
          vk.outcome.invalid++;
          continue;
        }
        result.vaultKeyCopies.push(checkVaultKeyCopy(relay, event.created_at, keyText, passphrase, vaultKey.seed, log));
      }

      const ak = await fetchKind(relay, ownIdentity, ASSOCIATED_KEY_BACKUP_KIND, fetch, log);
      report.fetches.push(ak.outcome);
      for (const event of ak.events) {
        const record = decodeAssociatedKeyEvent(event, ownIdentity);
        if (record === null) {
          ak.outcome.invalid++;
          continue;
        }
        result.associatedKeys.push(checkAssociatedKey(relay, record, passphrase, log));
      }
    }
  } finally {
    // Best effort: JavaScript cannot guarantee no other copy exists, but don't
    // leave these lying around longer than needed.
    backupIdentity.privateKey.fill(0);
    ownIdentity.privateKey.fill(0);
    vaultKey.seed.fill(0);
  }
  return result;
}

function checkVaultKeyCopy(
  relay: string,
  eventCreatedAt: number,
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
    log(`${relay}: Vault Key copy ${fingerprint} ${matches ? 'matches' : 'DOES NOT match'} the local key`);
    return { relay, eventCreatedAt, matches, fingerprint };
  } catch (error) {
    log(`${relay}: Vault Key copy failed to open: ${errorMessage(error)}`);
    return { relay, eventCreatedAt, matches: false, error: errorMessage(error) };
  }
}

function checkAssociatedKey(
  relay: string,
  record: AssociatedKeyRecord,
  passphrase: string,
  log: ProgressLog,
): AssociatedKeyCopy {
  const base = { relay, createdAt: record.createdAt, label: record.label, eventCreatedAt: record.eventCreatedAt };
  try {
    const key = parseVaultKey(record.encryptedKey, passphrase);
    const fingerprint = fingerprintOf(key.publicKeyBlob);
    key.seed.fill(0);
    log(`${relay}: associated key ${record.createdAt} (${record.label ?? 'no label'}) opens: ${fingerprint}`);
    return { ...base, opens: true, fingerprint, rounds: key.rounds };
  } catch (error) {
    log(`${relay}: associated key ${record.createdAt} failed to open: ${errorMessage(error)}`);
    return { ...base, opens: false, error: errorMessage(error) };
  }
}

/**
 * Looks for the Vault Key using only the Secret Combinations, then applies
 * Android's ownership check to each copy, newest first.
 */
export async function recoverWithSecretCombinations(
  secretCombinations: string,
  passphrase: string,
  options: ReaderOptions = {},
): Promise<RecoveryResult> {
  const { relays = DEFAULT_BACKUP_RELAYS, fetch = fetchEventsFromRelay, log = () => {} } = options;
  const mnemonic = mnemonicFromSecretCombinations(secretCombinations);
  const identity = identityFromMnemonic(mnemonic);
  const result: RecoveryResult = { vaultKeyBackupPubkey: identity.pubkey, relays: [], copies: [], recoveredFingerprint: null };
  log(`Backup identity from Secret Combinations: ${identity.pubkey}`);

  const candidates: Array<{ relay: string; eventCreatedAt: number; keyText: string }> = [];
  try {
    for (const relay of relays) {
      const fetched = await fetchKind(relay, identity, VAULT_KEY_BACKUP_KIND, fetch, log);
      result.relays.push({ relay, fetches: [fetched.outcome] });
      for (const event of fetched.events) {
        const keyText = decodeVaultKeyEvent(event, identity);
        if (keyText === null) fetched.outcome.invalid++;
        else candidates.push({ relay, eventCreatedAt: event.created_at, keyText });
      }
    }
  } finally {
    identity.privateKey.fill(0);
  }

  candidates.sort((a, b) => b.eventCreatedAt - a.eventCreatedAt);
  for (const candidate of candidates) {
    const copy: VaultKeyCopy = { relay: candidate.relay, eventCreatedAt: candidate.eventCreatedAt, matches: false };
    try {
      const key = parseVaultKey(candidate.keyText, passphrase);
      copy.fingerprint = fingerprintOf(key.publicKeyBlob);
      // Decryption proves the passphrase, not ownership: the copy must
      // re-derive the exact words the user entered.
      copy.matches = vaultKeyBackupMnemonic(key.seed) === mnemonic;
      key.seed.fill(0);
      if (!copy.matches) copy.error = 'Decrypts, but belongs to different Secret Combinations';
    } catch (error) {
      copy.error = errorMessage(error);
    }
    log(`${copy.relay}: copy from ${candidate.eventCreatedAt}: ${copy.matches ? `accepted ${copy.fingerprint}` : copy.error}`);
    result.copies.push(copy);
    if (copy.matches && result.recoveredFingerprint === null) result.recoveredFingerprint = copy.fingerprint ?? null;
  }
  return result;
}
