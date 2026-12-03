/**
 * Makes sure one Brave Sync endpoint holds the Vault Key record, writing it
 * only when the endpoint proves it has none.
 *
 * The same three steps as the Nostr writer (`nostr-vault-key-writer.ts`),
 * following `KeyConsolidationEngine.ensureVaultKeyAtSource` and
 * `BraveSyncBackupService` in `vault-kotlin`:
 * 1. **Index**: list the chain's passwords. A record whose URL is
 *    `https://vaultkey.zenten/`, username `vaultkey` and with no note
 *    (`backupIdOf`, Android's `keyId`) means the endpoint already holds the
 *    Vault Key: nothing is written. A chain with no Nigori record has never
 *    been written to, so it holds nothing.
 * 2. **Write**, only when the index succeeded and found nothing: one password
 *    entry with that URL and username, the stored one-line container as the
 *    password, and no note (the Vault Key record never carries one). Android
 *    commits it with `createKnownMissing`; `brave-sync-ts`'s `pushPassword`
 *    does the same commit, and like Android it first creates the chain's
 *    Nigori record (PBKDF2, custom passphrase) when there is none.
 * 3. **Verify**: list again; only a record the endpoint serves back counts.
 *
 * Every step uses the same run's Sync code (the `vkbckp` words plus the 25th
 * word for the run's date), as Android does. The caller runs the clock and
 * network check first, because the 25th word depends on the date.
 */
import { pushPassword } from 'brave-sync-ts';
import { backupIdOf, keyUrl, VAULT_KEY_ID } from '../brave/backup-records.js';
import { listBravePasswords, type BraveLister } from '../brave/list-passwords.js';
import { validateImportedVaultKey } from '../onboarding/imported-key.js';

export type BraveVaultKeyOutcome =
  /** The endpoint already held the Vault Key record; nothing was written. */
  | { endpoint: string; status: 'present' }
  /** The record was written and the endpoint served it back. */
  | { endpoint: string; status: 'written' }
  | { endpoint: string; status: 'failed'; stage: 'index' | 'write' | 'verify'; error: string };

/** Commits one new password entry; throws on any failure. */
export type BravePasswordWriter = (options: {
  endpoint: string;
  syncCode: string;
  url: string;
  username: string;
  password: string;
  /** The single default note (`label:<name>` on associated-key records); omitted for none. */
  note?: string;
}) => Promise<void>;

/**
 * A Brave Sync write failed. `pushPassword` reports every failure (network,
 * HTTP status, a refused commit) as text, so the original error class is lost;
 * `errorCategory` (`error-category.ts`) reads the message instead.
 */
export class BraveWriteError extends Error {
  override name = 'BraveWriteError';
}

/**
 * Production writer: `brave-sync-ts`'s `pushPassword`. A note is the default
 * (unnamed) note, not hidden, which is the Note Android's
 * `PasswordEntityCodec` writes: an empty display name, the value, the date
 * and `hide_by_default` false.
 */
export const pushBravePassword: BravePasswordWriter = async ({ endpoint, syncCode, url, username, password, note }) => {
  const result = await pushPassword({
    seedPhrase: syncCode,
    url,
    username,
    password,
    serverUrl: endpoint,
    ...(note === undefined ? {} : { note: { value: note, hidden: false } }),
  });
  if (!result.success) throw new BraveWriteError(result.error ?? 'Brave Sync rejected the password');
};

export interface BraveVaultKeyWriterDeps {
  list?: BraveLister;
  write?: BravePasswordWriter;
}

/** Safe to show: error class and message, which never contain key material. */
function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

async function holdsVaultKey(list: BraveLister, endpoint: string, syncCode: string): Promise<boolean> {
  const result = await list(endpoint, syncCode);
  return result.passwords.some((entry) => backupIdOf(entry) === VAULT_KEY_ID);
}

/**
 * @param container the stored Vault Key, one line of Base64.
 * @param syncCode this run's Brave Sync code (`braveSyncCode`), derived once
 *   per run from the decrypted seed and dropped afterwards.
 */
export async function ensureVaultKeyOnBrave(
  endpoint: string,
  container: string,
  syncCode: string,
  deps: BraveVaultKeyWriterDeps = {},
): Promise<BraveVaultKeyOutcome> {
  const list = deps.list ?? listBravePasswords;
  const write = deps.write ?? pushBravePassword;

  try {
    if (await holdsVaultKey(list, endpoint, syncCode)) return { endpoint, status: 'present' };
  } catch (error) {
    return { endpoint, status: 'failed', stage: 'index', error: describe(error) };
  }

  try {
    // The password is exactly what Android stores and restores, so refuse any
    // other text form instead of publishing it.
    const checked = validateImportedVaultKey(container);
    if (!checked.ok || checked.container !== container) {
      throw new Error('Vault Key backup content must be a supported encrypted key as one line of Base64');
    }
    await write({ endpoint, syncCode, url: keyUrl(VAULT_KEY_ID), username: VAULT_KEY_ID, password: container });
  } catch (error) {
    return { endpoint, status: 'failed', stage: 'write', error: describe(error) };
  }

  try {
    if (await holdsVaultKey(list, endpoint, syncCode)) return { endpoint, status: 'written' };
    return { endpoint, status: 'failed', stage: 'verify', error: 'The endpoint accepted the write but does not serve the record' };
  } catch (error) {
    return { endpoint, status: 'failed', stage: 'verify', error: describe(error) };
  }
}
