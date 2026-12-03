/**
 * Reading Vault backup records from Nostr events, byte-compatible with Android.
 *
 * Source of truth: `BackupService.kt` (record contract),
 * `BackupSourceAdapters.kt` (`NostrBackupSource`) and
 * `VaultKeyRecoveryService.kt` (`decodeVaultKeyEvent`) in `vault-kotlin`.
 *
 * Record contract:
 *
 * | Record        | kind  | author                 | tags                                |
 * | ------------- | ----- | ---------------------- | ----------------------------------- |
 * | Vault Key     | 37801 | Vault Key backup ident | exactly one `["d","vaultkey"]`      |
 * | Associated key| 37802 | Vault Key's own ident  | one `["d","<createdAt>"]`, optional `["label","<name>"]` |
 *
 * Content is NIP-44 v2 encrypted to the author itself (sender == recipient).
 * The plaintext is the passphrase-encrypted OpenSSH key as one line of Base64,
 * so reading a record still needs the Vault passphrase to use the key.
 *
 * Both kinds are parameterized-replaceable (30000–39999), so a relay keeps
 * only the newest event per author, kind and `d` tag.
 *
 * Writing (`buildVaultKeyEvent`, `buildAssociatedKeyEvent`) follows
 * `BackupService.buildBackupEvent`.
 * Android has no golden vectors for these records, so compatibility rests on
 * the rule in `AGENTS.md`: the contract above, mirrored from the Android
 * source; the decoders in this file, which follow Android's reader, reading
 * what the builder writes; and a real Android round trip before user writes.
 */
import { finalizeEvent, getPublicKey, verifyEvent, type Event } from 'nostr-tools/pure';
import { decrypt, encrypt, getConversationKey } from '../crypto/nip44.js';
import { validateEncryptedKeyText, validateImportedVaultKey } from '../onboarding/imported-key.js';
import type { NostrIdentity } from '../backup/identities.js';

export const VAULT_KEY_BACKUP_KIND = 37_801;
export const ASSOCIATED_KEY_BACKUP_KIND = 37_802;
export const VAULT_KEY_D_TAG = 'vaultkey';
/** Plain tag on associated-key events carrying the user's key name. */
export const KEY_LABEL_TAG = 'label';

/** Largest value Kotlin's `String.toLongOrNull` accepts. */
const MAX_LONG = 9_223_372_036_854_775_807n;

/**
 * Parses a backup ID (`BackupKeyId.parse`): `"vaultkey"` or an associated
 * key's decimal `createdAt` that fits a signed 64-bit integer. IDs stay
 * strings because `createdAt` microseconds exceed JavaScript's safe integers.
 */
export function parseBackupKeyId(value: string): string | null {
  if (value === VAULT_KEY_D_TAG) return value;
  // ASCII digits only. Kotlin's `isDigit` also accepts other Unicode digits,
  // but Android never writes them, so refusing them costs nothing.
  if (!/^[0-9]+$/.test(value) || BigInt(value) > MAX_LONG) return null;
  return value;
}

/**
 * Reads the backup ID from the event's single `d` tag, or `null` when the
 * event breaks the contract. A Vault Key ID under the associated-key kind (or
 * the reverse) is rejected, so the two record classes never cross.
 */
export function canonicalBackupId(event: Event, expectedKind: number): string | null {
  if (event.kind !== expectedKind) return null;
  const dTags = event.tags.filter((tag) => tag[0] === 'd');
  if (dTags.length !== 1) return null;
  const value = dTags[0]![1];
  if (value === undefined) return null;
  const id = parseBackupKeyId(value);
  if (id === null) return null;
  const isVaultKey = id === VAULT_KEY_D_TAG;
  return isVaultKey === (expectedKind === VAULT_KEY_BACKUP_KIND) ? id : null;
}

/** Decrypts content NIP-44 encrypted by an identity to itself. */
function decryptSelf(content: string, identity: NostrIdentity): string {
  return decrypt(content, getConversationKey(identity.privateKey, identity.pubkey));
}

/** Checks signature, kind and author before any decryption. */
function isOwnedRecord(event: Event, kind: number, identity: NostrIdentity): boolean {
  return event.kind === kind && event.pubkey === identity.pubkey && verifyEvent(event);
}

/**
 * Returns the encrypted Vault Key text from a Vault Key record, or `null` when
 * the event does not satisfy the contract or fails to decrypt.
 */
export function decodeVaultKeyEvent(event: Event, identity: NostrIdentity): string | null {
  try {
    if (!isOwnedRecord(event, VAULT_KEY_BACKUP_KIND, identity)) return null;
    if (canonicalBackupId(event, VAULT_KEY_BACKUP_KIND) !== VAULT_KEY_D_TAG) return null;
    const keyText = decryptSelf(event.content, identity);
    return keyText.trim().length > 0 ? keyText : null;
  } catch {
    return null;
  }
}

export interface AssociatedKeyRecord {
  /** The key's creation ID from the `d` tag (decimal microseconds, kept as text). */
  createdAt: string;
  /** Passphrase-encrypted OpenSSH key, as single-line Base64. */
  encryptedKey: string;
  /** Key name, or `null` when the record has none (older records). */
  label: string | null;
  /** Nostr `created_at` in seconds; newer copies win. */
  eventCreatedAt: number;
}

/**
 * Reads an associated-key record, or `null` when the event does not satisfy
 * the contract or fails to decrypt. The first `label` tag wins, and a blank
 * label counts as none, matching `NostrBackupSource.keyLabel`.
 */
export function decodeAssociatedKeyEvent(event: Event, identity: NostrIdentity): AssociatedKeyRecord | null {
  try {
    if (!isOwnedRecord(event, ASSOCIATED_KEY_BACKUP_KIND, identity)) return null;
    const createdAt = canonicalBackupId(event, ASSOCIATED_KEY_BACKUP_KIND);
    if (createdAt === null) return null;
    const encryptedKey = decryptSelf(event.content, identity);
    if (encryptedKey.trim().length === 0) return null;
    const label = event.tags.find((tag) => tag[0] === KEY_LABEL_TAG)?.[1]?.trim() || null;
    return { createdAt, encryptedKey, label, eventCreatedAt: event.created_at };
  } catch {
    return null;
  }
}

/**
 * Builds the signed Vault Key record (`BackupService.buildBackupEvent` with
 * kind 37801), exactly as Android writes it:
 * - kind 37801, tags exactly `[["d", "vaultkey"]]` (no label: the Vault Key
 *   record never carries one);
 * - content: the Vault Key container as one line of standard Base64, NIP-44
 *   v2 encrypted by the identity to itself;
 * - `created_at`: the given time in whole seconds;
 * - signed by `identity`, which must be the Vault Key backup (`vkbckp`)
 *   identity so the record is recoverable from the Secret Combinations.
 *
 * `container` must already be in the stored one-line Base64 form, because the
 * NIP-44 plaintext is exactly what Android stores and restores. Other text
 * forms are refused rather than normalized here, so a caller cannot publish
 * something other than the stored key by accident.
 *
 * `nonce` is for tests only: production calls omit it and get a random one.
 */
export function buildVaultKeyEvent(
  container: string,
  identity: NostrIdentity,
  createdAtSeconds: number,
  nonce?: Uint8Array,
): Event {
  const checked = validateImportedVaultKey(container);
  if (!checked.ok || checked.container !== container) {
    throw new Error('Vault Key backup content must be a supported encrypted key as one line of Base64');
  }
  if (!Number.isSafeInteger(createdAtSeconds) || createdAtSeconds <= 0) {
    throw new RangeError('created_at must be a positive whole number of seconds');
  }
  // The content is encrypted to `identity.pubkey` and the event is signed with
  // `identity.privateKey`; a mismatched pair would publish a record nobody can
  // read under an unexpected author, so check before doing either.
  if (getPublicKey(identity.privateKey) !== identity.pubkey) {
    throw new Error('Identity public key does not match its private key');
  }
  const content = encrypt(container, getConversationKey(identity.privateKey, identity.pubkey), nonce);
  return finalizeEvent(
    { kind: VAULT_KEY_BACKUP_KIND, tags: [['d', VAULT_KEY_D_TAG]], content, created_at: createdAtSeconds },
    identity.privateKey,
  );
}

/**
 * The `label` tag value for a key name: trimmed, or `null` for no tag
 * (Android's `keyLabelTag`). A blank name gets no tag rather than an empty one.
 */
export function keyLabelTagValue(keyName: string | null): string | null {
  const trimmed = keyName?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Builds the signed associated-key record (`BackupService.buildBackupEvent`
 * with kind 37802), exactly as Android writes it:
 * - kind 37802;
 * - tags `[["label", <name>], ["d", <createdAt>]]` in that order, or only the
 *   `d` tag when the key has no name (Android puts the label first);
 * - content: the key's container as one line of standard Base64, NIP-44 v2
 *   encrypted by the identity to itself;
 * - `created_at`: the given time in whole seconds;
 * - signed by `identity`, which must be the Vault Key's own identity
 *   (`keyIdentity`), never the `vkbckp` one.
 *
 * Like Android's `requireEncryptedAssociatedKey`, the container must pass the
 * structural and work-factor checks without a passphrase; it must also already
 * be in the stored one-line form, so nothing but the stored key is published.
 *
 * `nonce` is for tests only.
 */
export function buildAssociatedKeyEvent(
  key: { createdAt: number; container: string; keyName: string | null },
  identity: NostrIdentity,
  createdAtSeconds: number,
  nonce?: Uint8Array,
): Event {
  if (!Number.isSafeInteger(key.createdAt) || key.createdAt <= 0) {
    throw new RangeError('Associated key ID must be a positive whole number');
  }
  const checked = validateEncryptedKeyText(key.container);
  if (!checked.ok || checked.container !== key.container) {
    throw new Error('Associated-key backup content must be a supported encrypted key as one line of Base64');
  }
  if (!Number.isSafeInteger(createdAtSeconds) || createdAtSeconds <= 0) {
    throw new RangeError('created_at must be a positive whole number of seconds');
  }
  if (getPublicKey(identity.privateKey) !== identity.pubkey) {
    throw new Error('Identity public key does not match its private key');
  }
  const label = keyLabelTagValue(key.keyName);
  const tags = [...(label === null ? [] : [[KEY_LABEL_TAG, label]]), ['d', String(key.createdAt)]];
  const content = encrypt(key.container, getConversationKey(identity.privateKey, identity.pubkey), nonce);
  return finalizeEvent({ kind: ASSOCIATED_KEY_BACKUP_KIND, tags, content, created_at: createdAtSeconds }, identity.privateKey);
}
