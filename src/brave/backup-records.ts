/**
 * Vault backup records stored as Brave Sync password entries, read the way
 * Android reads them (`BraveSyncBackupService.kt` in `vault-kotlin`; record
 * table in `docs/technical/brave-sync-backup-protocol.md`).
 *
 * | Backup         | URL                          | Username      | Password                          | Notes |
 * | -------------- | ---------------------------- | ------------- | --------------------------------- | ----- |
 * | Vault Key      | `https://vaultkey.zenten/`   | `vaultkey`    | encrypted OpenSSH key, one-line Base64 | none |
 * | Associated key | `https://<createdAt>.zenten/`| `<createdAt>` | same                              | zero or one `label:<name>` |
 *
 * A record counts only when URL **and** username match its ID. The note is
 * not part of the identity, so a key's name never changes which record it is.
 */
import { parseBackupKeyId, VAULT_KEY_D_TAG } from '../nostr/backup-records.js';

/** Username and URL host of the Vault Key record. Same value as the Nostr `d` tag. */
export const VAULT_KEY_ID = VAULT_KEY_D_TAG;
/** Prefix of the single note on associated-key records. No space after the colon. */
export const KEY_NOTE_PREFIX = 'label:';

/** The fields of a decrypted brave-sync-ts `PasswordEntry` this module reads. */
export interface BravePasswordEntry {
  /** Brave stores the record URL as `origin` (Android's `Password.url`). */
  origin: string;
  username: string;
  password: string;
  notes: Array<{ value: string }>;
  version: bigint;
}

export function keyUrl(id: string): string {
  return `https://${id}.zenten/`;
}

/**
 * The backup ID a record stands for, or `null` when it is not a Vault backup
 * (`BraveSyncBackupService.keyId`). The Vault Key record must have no note;
 * an associated-key record may have one.
 *
 * Stricter than Android in one place: IDs must be ASCII digits, while
 * Kotlin's `toLongOrNull` also accepts a sign. Android never writes a sign.
 */
export function backupIdOf(entry: BravePasswordEntry): string | null {
  if (entry.username === VAULT_KEY_ID) {
    return entry.origin === keyUrl(VAULT_KEY_ID) && entry.notes.length === 0 ? VAULT_KEY_ID : null;
  }
  const id = parseBackupKeyId(entry.username);
  if (id === null || entry.origin !== keyUrl(id) || entry.notes.length > 1) return null;
  return id;
}

/**
 * The key name carried by an associated-key record's note, or `null`
 * (`notesText` on Android). Only exactly `label:<name>` counts: no space
 * after the colon, no surrounding whitespace, and not blank.
 */
export function labelOf(entry: BravePasswordEntry): string | null {
  if (entry.notes.length !== 1) return null;
  const value = entry.notes[0]!.value;
  if (!value.startsWith(KEY_NOTE_PREFIX)) return null;
  const label = value.slice(KEY_NOTE_PREFIX.length);
  return label.trim().length > 0 && label === label.trim() ? label : null;
}

/**
 * The note an associated-key record carries: `label:<name>` with the name
 * trimmed on the outside only, or `null` for no note when the key has no name
 * (Android's `keyLabel` plus `KEY_NOTE_PREFIX`). The Vault Key record never
 * has a note.
 */
export function keyNote(keyName: string | null): string | null {
  const trimmed = keyName?.trim() ?? '';
  return trimmed.length > 0 ? `${KEY_NOTE_PREFIX}${trimmed}` : null;
}
