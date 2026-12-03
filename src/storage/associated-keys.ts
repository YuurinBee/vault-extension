/**
 * Associated keys, one record per key in `chrome.storage.local` under
 * `keys_<createdAt>` (plan, "Architecture").
 *
 * Mirrors Android's `Key` model (`data/model/Key.kt` in `vault-kotlin`):
 * the creation ID, the passphrase-encrypted container as one line of Base64,
 * and the optional name. Same rule as Android: nothing derived from the seed
 * (public key, fingerprint, Nostr identity) and nothing decrypted is stored.
 *
 * One record per key, rather than one list, so writing a new key never
 * rewrites (and can never lose) the others.
 */
import type { StorageArea } from './area.js';

export const ASSOCIATED_KEY_PREFIX = 'keys_';

/**
 * IDs of keys whose mandatory local backup (export, then paste back) is not
 * confirmed yet: Android's `pendingLocalBackupKeyIds`. Kept beside the key
 * records rather than inside them, as on Android, and outside the `keys_`
 * prefix so it is never read as a key.
 */
export const PENDING_LOCAL_BACKUP_KEY = 'keysPendingLocalBackup';

export interface AssociatedKeyRecord {
  /** Record format version, so later milestones can migrate stored data. */
  version: 1;
  /**
   * The key's canonical ID: creation time in microseconds with a random
   * sub-millisecond tail (`src/keys/key-id.ts`). About 1.8e15 today, well
   * inside JavaScript's exact integer range (9e15).
   */
  createdAt: number;
  /** The encrypted OpenSSH private key as one line of standard Base64. */
  container: string;
  /** The user's name for the key; `null` only for a restored record that had none. */
  keyName: string | null;
}

export function associatedKeyStorageKey(createdAt: number): string {
  return `${ASSOCIATED_KEY_PREFIX}${createdAt}`;
}

/**
 * Checks an untrusted stored value, or returns `null`. Storage can hold data
 * from another build or be edited from devtools, so it is never cast.
 */
export function parseAssociatedKeyRecord(value: unknown): AssociatedKeyRecord | null {
  if (typeof value !== 'object' || value === null) return null;
  const r = value as Record<string, unknown>;
  if (r.version !== 1) return null;
  if (typeof r.createdAt !== 'number' || !Number.isSafeInteger(r.createdAt) || r.createdAt <= 0) return null;
  if (typeof r.container !== 'string' || r.container.trim() === '') return null;
  if (!(r.keyName === null || typeof r.keyName === 'string')) return null;
  return { version: 1, createdAt: r.createdAt, container: r.container, keyName: r.keyName };
}

/**
 * Every valid stored key, oldest first (creation IDs sort by time).
 *
 * A record that does not parse, or whose storage key does not match its own
 * creation ID, is skipped rather than failing the whole list: one damaged
 * entry must not hide the others. `skipped` counts them so the page can say so.
 */
export async function listAssociatedKeys(local: StorageArea): Promise<{ keys: AssociatedKeyRecord[]; skipped: number }> {
  const all = await local.get(null);
  const keys: AssociatedKeyRecord[] = [];
  let skipped = 0;
  for (const [storageKey, value] of Object.entries(all)) {
    if (!storageKey.startsWith(ASSOCIATED_KEY_PREFIX)) continue;
    const record = parseAssociatedKeyRecord(value);
    if (record === null || associatedKeyStorageKey(record.createdAt) !== storageKey) skipped += 1;
    else keys.push(record);
  }
  keys.sort((a, b) => a.createdAt - b.createdAt);
  return { keys, skipped };
}

/** One stored key, or `null` when there is none (or it does not parse). */
export async function readAssociatedKey(local: StorageArea, createdAt: number): Promise<AssociatedKeyRecord | null> {
  const storageKey = associatedKeyStorageKey(createdAt);
  const record = parseAssociatedKeyRecord((await local.get(storageKey))[storageKey]);
  return record !== null && record.createdAt === createdAt ? record : null;
}

/**
 * Stores a key. Refuses to overwrite an existing record with the same ID.
 *
 * With `pendingLocalBackup`, the key's ID joins the pending local-backup list
 * in the same `set` call, so a key is never stored without its backup prompt
 * (one `chrome.storage` call writes all its items or none).
 */
export async function addAssociatedKey(
  local: StorageArea,
  record: AssociatedKeyRecord,
  options: { pendingLocalBackup?: boolean } = {},
): Promise<void> {
  const checked = parseAssociatedKeyRecord(record);
  if (checked === null) throw new TypeError('Invalid associated key record');
  const storageKey = associatedKeyStorageKey(checked.createdAt);
  if ((await local.get(storageKey))[storageKey] !== undefined) {
    throw new Error(`An associated key with ID ${checked.createdAt} is already stored`);
  }
  const items: Record<string, unknown> = { [storageKey]: checked };
  if (options.pendingLocalBackup) {
    const pending = await readPendingLocalBackups(local);
    items[PENDING_LOCAL_BACKUP_KEY] = [...pending.filter((id) => id !== checked.createdAt), checked.createdAt];
  }
  await local.set(items);
}

/** IDs whose local backup is still owed, oldest request first. Invalid entries are dropped. */
export async function readPendingLocalBackups(local: StorageArea): Promise<number[]> {
  const value = (await local.get(PENDING_LOCAL_BACKUP_KEY))[PENDING_LOCAL_BACKUP_KEY];
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0);
}

/** Android's `markKeyLocallyBackedUp`: the key's local backup is confirmed. */
export async function markKeyLocallyBackedUp(local: StorageArea, createdAt: number): Promise<void> {
  const pending = (await readPendingLocalBackups(local)).filter((id) => id !== createdAt);
  if (pending.length === 0) await local.remove(PENDING_LOCAL_BACKUP_KEY);
  else await local.set({ [PENDING_LOCAL_BACKUP_KEY]: pending });
}
