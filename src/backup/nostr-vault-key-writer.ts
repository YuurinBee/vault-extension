/**
 * Makes sure one relay holds the Vault Key record, writing it only when the
 * relay proves it has none.
 *
 * Mirrors `KeyConsolidationEngine.ensureVaultKeyAtSource` and
 * `verifyVaultKeyWrite` in `vault-kotlin`:
 * 1. **Index**: ask the relay for the backup identity's kind-37801 records.
 *    If one carries the `vaultkey` ID, the relay already holds the Vault Key:
 *    nothing is written. Like Android, presence is judged by the record
 *    contract, without decrypting: only the holder of the Vault Key can sign
 *    as its backup identity. This is what keeps a pasted Vault Key from
 *    replacing the copy Android wrote (relays keep only the newest record per
 *    author and `d` tag).
 * 2. **Write**, only when the index succeeded and found nothing. A failed
 *    index never leads to a write: "could not check" is not "absent".
 * 3. **Verify**: read the relay again. Only a record the relay serves back
 *    counts, because a relay that acknowledges writes but never serves them
 *    must not count toward the backup quorum.
 *
 * The caller runs the clock and network check first (`remote-readiness.ts`),
 * because the record is timestamped.
 */
import type { Event } from 'nostr-tools/pure';
import type { NostrIdentity } from './identities.js';
import { buildVaultKeyEvent, canonicalBackupId, VAULT_KEY_BACKUP_KIND, VAULT_KEY_D_TAG } from '../nostr/backup-records.js';
import { fetchEventsFromRelay, type RelayFetchOptions } from '../nostr/relay-fetch.js';
import { publishEventToRelay, type RelayPublishOptions } from '../nostr/relay-publish.js';

export type RelayVaultKeyOutcome =
  /** The relay already held the Vault Key record; nothing was written. */
  | { relay: string; status: 'present' }
  /** The record was written and the relay served it back. */
  | { relay: string; status: 'written' }
  | { relay: string; status: 'failed'; stage: 'index' | 'write' | 'verify'; error: string };

export interface NostrVaultKeyWriterDeps {
  now(): number;
  fetch?: (options: RelayFetchOptions) => Promise<Event[]>;
  publish?: (options: RelayPublishOptions) => Promise<void>;
}

/** Safe to show: error class and message, which never contain key material. */
function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** Whether any of the identity's records carries the Vault Key ID (Android's index). */
function holdsVaultKey(events: Event[], identity: NostrIdentity): boolean {
  return events.some(
    (event) => event.pubkey === identity.pubkey && canonicalBackupId(event, VAULT_KEY_BACKUP_KIND) === VAULT_KEY_D_TAG,
  );
}

/**
 * @param container the stored Vault Key, one line of Base64.
 * @param identity the Vault Key backup (`vkbckp`) identity derived from the
 *   decrypted seed. The caller owns it and wipes its private key afterwards.
 */
export async function ensureVaultKeyOnRelay(
  relay: string,
  container: string,
  identity: NostrIdentity,
  deps: NostrVaultKeyWriterDeps,
): Promise<RelayVaultKeyOutcome> {
  const fetch = deps.fetch ?? fetchEventsFromRelay;
  const publish = deps.publish ?? publishEventToRelay;
  const index = () =>
    fetch({ url: relay, authors: [identity.pubkey], kind: VAULT_KEY_BACKUP_KIND, authPrivateKey: identity.privateKey });

  try {
    if (holdsVaultKey(await index(), identity)) return { relay, status: 'present' };
  } catch (error) {
    return { relay, status: 'failed', stage: 'index', error: describe(error) };
  }

  try {
    const event = buildVaultKeyEvent(container, identity, Math.floor(deps.now() / 1000));
    await publish({ url: relay, event, authPrivateKey: identity.privateKey });
  } catch (error) {
    return { relay, status: 'failed', stage: 'write', error: describe(error) };
  }

  try {
    if (holdsVaultKey(await index(), identity)) return { relay, status: 'written' };
    return { relay, status: 'failed', stage: 'verify', error: 'The relay acknowledged the write but does not serve the record' };
  } catch (error) {
    return { relay, status: 'failed', stage: 'verify', error: describe(error) };
  }
}
