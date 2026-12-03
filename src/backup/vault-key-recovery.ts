/**
 * Recover VaultKey: finds the Vault Key's remote copies from the 24 Secret
 * Combinations alone and returns the first copy that belongs to them.
 *
 * Mirrors `VaultKeyRecoveryService.recover` in `vault-kotlin`:
 * - The words address both kinds of source without the passphrase: they are
 *   the `vkbckp` mnemonic, whose NIP-06 key owns the relay records, and with
 *   Brave's date word appended they are the Brave Sync code.
 * - Every relay is read, then every Brave Sync server. Within one source,
 *   copies are tried newest first (Nostr `created_at`, Brave entity version);
 *   the two scales are never compared with each other.
 * - A copy is accepted only when the passphrase decrypts it **and** its seed
 *   re-derives the same 24 words. Decryption proves the passphrase, not
 *   ownership. A corrupt or foreign copy never stops the remaining ones.
 * - "Nothing found" is only reported when at least one source answered;
 *   when every source failed, the answer is "unreachable" instead, so an
 *   outage never reads as "you have no backup".
 *
 * No clock check: reading signs nothing that a server timestamps, and the
 * Brave date word does not affect the Sync chain (only the first 24 words
 * do), as on Android.
 */
import { sshFingerprintSha256 } from 'meltify-ts';
import { identityFromMnemonic, vaultKeyBackupMnemonic, type NostrIdentity } from './identities.js';
import { backupIdOf, VAULT_KEY_ID } from '../brave/backup-records.js';
import { DEFAULT_BRAVE_ENDPOINTS, listBravePasswords, type BraveLister } from '../brave/list-passwords.js';
import { braveSyncCodeFromMnemonic } from '../brave/sync-code.js';
import { parseVaultKey } from '../crypto/ssh-key.js';
import { decodeVaultKeyEvent, VAULT_KEY_BACKUP_KIND } from '../nostr/backup-records.js';
import { fetchEventsFromRelay, type RelayFetchOptions } from '../nostr/relay-fetch.js';
import { validateImportedVaultKey } from '../onboarding/imported-key.js';
import type { Event } from 'nostr-tools/pure';
import { DEFAULT_BACKUP_RELAYS } from './nostr-backup-reader.js';

export type RecoveryFailure =
  /** At least one source answered, and none holds a Vault Key copy for these words. */
  | { code: 'backup-not-found' }
  /** Every source failed, so absence is unproven. */
  | { code: 'sources-unreachable' }
  /** A copy opened with the passphrase but belongs to other Secret Combinations. */
  | { code: 'backup-not-owned' }
  /** Copies were found but none opened: most likely the wrong passphrase. */
  | { code: 'no-usable-copy' };

export type RecoveryResult =
  | {
      ok: true;
      /** The recovered key as one line of Base64, the form the extension stores. */
      container: string;
      fingerprint: string;
    }
  | { ok: false; failure: RecoveryFailure };

export interface VaultKeyRecoveryDeps {
  now(): number;
  relays?: readonly string[];
  braveEndpoints?: readonly string[];
  fetchRelay?(options: RelayFetchOptions): Promise<Event[]>;
  listBrave?: BraveLister;
}

/** One source's answer: its copies newest first, or the fact that it failed. */
interface Lookup {
  copies: string[];
  failed: boolean;
}

async function lookUpRelay(
  relay: string,
  identity: NostrIdentity,
  fetchRelay: NonNullable<VaultKeyRecoveryDeps['fetchRelay']>,
): Promise<Lookup> {
  try {
    const events = await fetchRelay({
      url: relay,
      authors: [identity.pubkey],
      kind: VAULT_KEY_BACKUP_KIND,
      authPrivateKey: identity.privateKey,
    });
    const copies = [...events]
      .sort((a, b) => b.created_at - a.created_at)
      // Checks the record contract and the signature, then decrypts; anything
      // else is dropped instead of being handed to the key parser.
      .map((event) => decodeVaultKeyEvent(event, identity))
      .filter((text): text is string => text !== null);
    return { copies, failed: false };
  } catch {
    return { copies: [], failed: true };
  }
}

async function lookUpBrave(endpoint: string, syncCode: string, list: BraveLister): Promise<Lookup> {
  try {
    const { passwords } = await list(endpoint, syncCode);
    const copies = passwords
      .filter((entry) => backupIdOf(entry) === VAULT_KEY_ID)
      .sort((a, b) => (b.version > a.version ? 1 : b.version < a.version ? -1 : 0))
      .map((entry) => entry.password);
    return { copies, failed: false };
  } catch {
    return { copies: [], failed: true };
  }
}

type CopyCheck = { accepted: { container: string; fingerprint: string } } | { rejected: 'not-owned' | 'unusable' };

/** Android's `normalizeAndParse`: canonical form, decrypts, and belongs to these words. */
function checkCopy(keyText: string, passphrase: string, mnemonic: string): CopyCheck {
  // Same structural and work-factor checks as a pasted key, and the one-line
  // form the extension stores.
  const checked = validateImportedVaultKey(keyText);
  if (!checked.ok) return { rejected: 'unusable' };
  let key;
  try {
    key = parseVaultKey(checked.container, passphrase);
  } catch {
    return { rejected: 'unusable' };
  }
  try {
    if (vaultKeyBackupMnemonic(key.seed) !== mnemonic) return { rejected: 'not-owned' };
    return { accepted: { container: checked.container, fingerprint: sshFingerprintSha256(key.publicKeyBlob) } };
  } finally {
    key.seed.fill(0);
  }
}

/**
 * @param mnemonic the 24 words from the Secret Combinations, already checked
 *   (`mnemonicFromSecretCombinations`).
 * @param passphrase already checked against the passphrase policy.
 */
export async function recoverVaultKeyFromBackups(
  mnemonic: string,
  passphrase: string,
  deps: VaultKeyRecoveryDeps,
): Promise<RecoveryResult> {
  const relays = deps.relays ?? DEFAULT_BACKUP_RELAYS;
  const braveEndpoints = deps.braveEndpoints ?? DEFAULT_BRAVE_ENDPOINTS;
  const fetchRelay = deps.fetchRelay ?? fetchEventsFromRelay;
  const listBrave = deps.listBrave ?? listBravePasswords;

  // Relays first: their records need only the 24 words, while Brave also
  // depends on the date word (Android's order).
  const lookups: Lookup[] = [];
  const identity = identityFromMnemonic(mnemonic);
  try {
    for (const relay of relays) lookups.push(await lookUpRelay(relay, identity, fetchRelay));
  } finally {
    identity.privateKey.fill(0);
  }
  const syncCode = braveSyncCodeFromMnemonic(mnemonic, new Date(deps.now()));
  for (const endpoint of braveEndpoints) lookups.push(await lookUpBrave(endpoint, syncCode, listBrave));

  const copies = lookups.flatMap((lookup) => lookup.copies);
  if (copies.length === 0) {
    return { ok: false, failure: { code: lookups.every((l) => l.failed) ? 'sources-unreachable' : 'backup-not-found' } };
  }

  let sawForeignCopy = false;
  for (const copy of copies) {
    const result = checkCopy(copy, passphrase, mnemonic);
    if ('accepted' in result) return { ok: true, ...result.accepted };
    if (result.rejected === 'not-owned') sawForeignCopy = true;
  }
  return { ok: false, failure: { code: sawForeignCopy ? 'backup-not-owned' : 'no-usable-copy' } };
}
