/**
 * Test helpers that build backup events the way Android's `BackupService`
 * does: NIP-44 self-encryption of the single-line Base64 key, signed by the
 * owning identity, with a `d` tag and (for associated keys) an optional
 * `label` tag before it.
 *
 * Events are round-tripped through JSON so they look like relay output:
 * nostr-tools caches a "verified" flag on events it signs, which would hide a
 * tampered signature from `verifyEvent`.
 */
import { finalizeEvent, type Event } from 'nostr-tools/pure';
import { encrypt, getConversationKey } from '../../src/crypto/nip44.js';
import type { NostrIdentity } from '../../src/backup/identities.js';

export function androidRecord(
  identity: NostrIdentity,
  kind: number,
  tags: string[][],
  plaintext: string,
  createdAt = 1_764_000_000,
): Event {
  const content = encrypt(plaintext, getConversationKey(identity.privateKey, identity.pubkey));
  const signed = finalizeEvent({ kind, tags, content, created_at: createdAt }, identity.privateKey);
  return JSON.parse(JSON.stringify(signed)) as Event;
}

/** Android's canonical stored form: the PEM body as one line of Base64. */
export function singleLineBase64(pem: string): string {
  return pem
    .split('\n')
    .filter((line) => !line.startsWith('-----'))
    .join('')
    .trim();
}
