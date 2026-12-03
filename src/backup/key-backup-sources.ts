/**
 * Associated-key backups at one source: list what it holds, restore a copy,
 * write a record. Mirrors `NostrBackupSource` and `BraveBackupSource`
 * (`domain/BackupSourceAdapters.kt` in `vault-kotlin`) for associated keys;
 * the Vault Key record has its own writers (`nostr-vault-key-writer.ts`,
 * `brave-vault-key-writer.ts`).
 *
 * Every method throws on failure; the engine (`key-consolidation.ts`) turns
 * failures into statuses. Secrets come from a per-run context derived once
 * from the decrypted Vault Key: the Vault Key's own Nostr identity, which owns
 * associated-key records (kind 37802), and the Brave Sync code.
 *
 * Differences from Android, both deliberate:
 * - A relay is indexed for kind 37802 only. Android also fetches the Vault
 *   Key's kind-37801 records in the same index, but associated-key
 *   consolidation never uses them; skipping that request means a relay whose
 *   37801 query fails is not treated as unreadable for associated keys.
 * - IDs must fit a JavaScript safe integer (2^53 − 1) to be restored, because
 *   stored keys keep `createdAt` as a number. Android's IDs are about 1.8e15,
 *   so only a malformed record is affected; it counts as unrestorable.
 */
import type { Event } from 'nostr-tools/pure';
import type { NostrIdentity } from './identities.js';
import type { BackupSource } from './vault-key-backup.js';
import { pushBravePassword, type BravePasswordWriter } from './brave-vault-key-writer.js';
import { backupIdOf, keyNote, keyUrl, labelOf, VAULT_KEY_ID } from '../brave/backup-records.js';
import { listBravePasswords, type BraveLister } from '../brave/list-passwords.js';
import { parseVaultKey } from '../crypto/ssh-key.js';
import {
  ASSOCIATED_KEY_BACKUP_KIND,
  buildAssociatedKeyEvent,
  canonicalBackupId,
  decodeAssociatedKeyEvent,
} from '../nostr/backup-records.js';
import { fetchEventsFromRelay, type RelayFetchOptions } from '../nostr/relay-fetch.js';
import { publishEventToRelay, type RelayPublishOptions } from '../nostr/relay-publish.js';
import { validateEncryptedKeyText } from '../onboarding/imported-key.js';
import type { AssociatedKeyRecord } from '../storage/associated-keys.js';

/** One remote copy of one key. `order` sorts copies newest first within a source. */
export interface RemoteKeyCandidate {
  id: string;
  order: number;
  /** Turns the copy into a key to store, or throws when it must not be restored. */
  restore(): Promise<AssociatedKeyRecord>;
}

/** Android's `SourceIndex`: the associated-key IDs a source holds, with their copies newest first. */
export interface SourceIndex {
  ids: Set<string>;
  candidates: Map<string, RemoteKeyCandidate[]>;
  /** Records that break the backup contract or failed to decrypt. */
  invalid: number;
}

export interface KeyBackupSource {
  readonly source: BackupSource;
  index(): Promise<SourceIndex>;
  write(key: AssociatedKeyRecord): Promise<void>;
}

/**
 * Secrets for one run, shared by every source. Never stored. The caller
 * derives them from one decryption of the Vault Key and wipes the identity's
 * private key when the run ends.
 */
export interface KeyRunContext {
  /** The unlocked session's passphrase. */
  passphrase: string;
  /** The Vault Key's own identity (`keyIdentity`), owner of kind-37802 records. */
  keyIdentity: NostrIdentity;
  /** The run's Brave Sync code (`braveSyncCode`), fixed for the whole run. */
  syncCode: string;
  now(): number;
  /**
   * Whether a container opens with the session passphrase. Brave Sync writes
   * and restores require it, as Android's `canonicalKey` does; the answer is
   * cached per run so each key costs one bcrypt at most.
   */
  opensWithPassphrase(container: string): boolean;
}

/** Network functions, replaceable in tests. */
export interface SourceTransport {
  fetchRelay?(options: RelayFetchOptions): Promise<Event[]>;
  publishRelay?(options: RelayPublishOptions): Promise<void>;
  listBrave?: BraveLister;
  writeBrave?: BravePasswordWriter;
}

/** The candidates map, each list newest first (Android's `SourceIndexBuilder.build`). */
function buildIndex(candidates: RemoteKeyCandidate[], invalid: number): SourceIndex {
  const byId = new Map<string, RemoteKeyCandidate[]>();
  for (const candidate of candidates) byId.set(candidate.id, [...(byId.get(candidate.id) ?? []), candidate]);
  for (const list of byId.values()) list.sort((a, b) => b.order - a.order);
  return { ids: new Set(byId.keys()), candidates: byId, invalid };
}

/** The ID as a stored key's `createdAt`, or a throw when it cannot be one. */
function storableCreatedAt(id: string): number {
  const createdAt = Number(id);
  if (!Number.isSafeInteger(createdAt) || createdAt <= 0 || String(createdAt) !== id) {
    throw new RangeError('Backup ID does not fit a stored key ID');
  }
  return createdAt;
}

/**
 * Android's `keyFromSshKey`: the container must pass the structural and
 * work-factor checks, and is stored in its one-line form. Checking the rounds
 * here, before any bcrypt, keeps a hostile record from costing much CPU.
 */
function checkedContainer(text: string): string {
  const checked = validateEncryptedKeyText(text);
  if (!checked.ok) throw new Error('Backup record does not hold a supported encrypted key');
  return checked.container;
}

/** One Nostr relay, under the Vault Key's own identity. */
export function nostrKeySource(source: BackupSource, context: KeyRunContext, transport: SourceTransport = {}): KeyBackupSource {
  const fetchRelay = transport.fetchRelay ?? fetchEventsFromRelay;
  const publishRelay = transport.publishRelay ?? publishEventToRelay;
  const identity = context.keyIdentity;
  return {
    source,
    async index() {
      const events = await fetchRelay({
        url: source.endpoint,
        authors: [identity.pubkey],
        kind: ASSOCIATED_KEY_BACKUP_KIND,
        authPrivateKey: identity.privateKey,
      });
      let invalid = 0;
      const candidates: RemoteKeyCandidate[] = [];
      for (const event of events) {
        // The record contract alone decides presence, as on Android; the
        // signature and content are checked when a copy is restored.
        const id = event.pubkey === identity.pubkey ? canonicalBackupId(event, ASSOCIATED_KEY_BACKUP_KIND) : null;
        if (id === null) {
          invalid += 1;
          continue;
        }
        candidates.push({
          id,
          order: event.created_at,
          // `NostrBackupSource.restoreCandidate`: signature, kind and author,
          // then NIP-44 decryption, then the container checks. No passphrase
          // check, as on Android: a restored key keeps the passphrase it was
          // made with, and export asks for that one.
          async restore() {
            const record = decodeAssociatedKeyEvent(event, identity);
            if (record === null) throw new Error('Invalid relay backup record');
            return { version: 1, createdAt: storableCreatedAt(id), container: checkedContainer(record.encryptedKey), keyName: record.label };
          },
        });
      }
      return buildIndex(candidates, invalid);
    },
    async write(key) {
      const event = buildAssociatedKeyEvent(key, identity, Math.floor(context.now() / 1000));
      await publishRelay({ url: source.endpoint, event, authPrivateKey: identity.privateKey });
    },
  };
}

/** One Brave Sync endpoint, on the chain of the run's Sync code. */
export function braveKeySource(source: BackupSource, context: KeyRunContext, transport: SourceTransport = {}): KeyBackupSource {
  const list = transport.listBrave ?? listBravePasswords;
  const write = transport.writeBrave ?? pushBravePassword;
  return {
    source,
    async index() {
      const result = await list(source.endpoint, context.syncCode);
      let invalid = result.decryptionFailures;
      const candidates: RemoteKeyCandidate[] = [];
      for (const entry of result.passwords) {
        const id = backupIdOf(entry);
        if (id === null) {
          invalid += 1;
          continue;
        }
        // The Vault Key record is valid but is not an associated key.
        if (id === VAULT_KEY_ID) continue;
        candidates.push({
          id,
          order: Number(entry.version),
          // `BraveSyncBackupService.decodeAssociatedKey`: the container checks,
          // then the key must open with the session passphrase, then the
          // name from the `label:` note.
          async restore() {
            const createdAt = storableCreatedAt(id);
            const container = checkedContainer(entry.password);
            if (!context.opensWithPassphrase(container)) throw new Error('Brave Sync backup record does not open with the Vault Key passphrase');
            return { version: 1, createdAt, container, keyName: labelOf(entry) };
          },
        });
      }
      return buildIndex(candidates, invalid);
    },
    async write(key) {
      // `BraveSyncBackupService.backupRecord` → `canonicalKey`: only a key in
      // the stored form that opens with the session passphrase is written.
      if (checkedContainer(key.container) !== key.container) throw new Error('Key is not in the stored one-line form');
      if (!context.opensWithPassphrase(key.container)) throw new Error('Key does not open with the Vault Key passphrase');
      const id = String(key.createdAt);
      const note = keyNote(key.keyName);
      await write({
        endpoint: source.endpoint,
        syncCode: context.syncCode,
        url: keyUrl(id),
        username: id,
        password: key.container,
        ...(note === null ? {} : { note }),
      });
    },
  };
}

/** Production `opensWithPassphrase`, with a per-run cache. Decrypts, then wipes the seed. */
export function passphraseChecker(passphrase: string): (container: string) => boolean {
  const cache = new Map<string, boolean>();
  return (container) => {
    const known = cache.get(container);
    if (known !== undefined) return known;
    let opens: boolean;
    try {
      parseVaultKey(container, passphrase).seed.fill(0);
      opens = true;
    } catch {
      opens = false;
    }
    cache.set(container, opens);
    return opens;
  };
}
