/**
 * The associated-key record the extension writes. Android has no golden
 * vectors for backup records, so per AGENTS.md this pins the contract mirrored
 * from `BackupService.buildBackupEvent` (kind 37802, label tag before the d
 * tag, NIP-44 self-encryption under the Vault Key's own identity) and proves
 * the Android-compatible reader accepts the result.
 */
import { decodeOpenSSHPem } from 'meltify-ts';
import { verifyEvent, type Event } from 'nostr-tools/pure';
import { afterAll, describe, expect, it } from 'vitest';
import { keyIdentity, vaultKeyBackupIdentity } from '../../src/backup/identities.js';
import { decrypt, encrypt, getConversationKey } from '../../src/crypto/nip44.js';
import { parseVaultKey } from '../../src/crypto/ssh-key.js';
import { buildAssociatedKeyEvent, canonicalBackupId, decodeAssociatedKeyEvent, keyLabelTagValue } from '../../src/nostr/backup-records.js';
import { cryptoVectors, ENCRYPTED_FIXTURE_PASSPHRASE } from '../golden/vectors.js';

const goldenPem = cryptoVectors.keys.encryptedEd25519Pem;
const container = decodeOpenSSHPem(goldenPem).b64;
const seed = parseVaultKey(goldenPem, ENCRYPTED_FIXTURE_PASSPHRASE).seed;
const identity = keyIdentity(seed);
const CREATED_AT = 1_764_504_000;
const KEY_ID = 1_764_504_000_123_456;

afterAll(() => {
  seed.fill(0);
  identity.privateKey.fill(0);
});

const relayCopy = (event: Event) => JSON.parse(JSON.stringify(event)) as Event;

describe('buildAssociatedKeyEvent (BackupService contract)', () => {
  const event = buildAssociatedKeyEvent({ createdAt: KEY_ID, container, keyName: '  Work laptop ' }, identity, CREATED_AT);

  it('is a signed kind-37802 event by the Vault Key identity, label tag first, then the d tag', () => {
    expect(verifyEvent(event)).toBe(true);
    expect(event.kind).toBe(37_802);
    expect(event.pubkey).toBe(identity.pubkey);
    expect(event.tags).toEqual([
      ['label', 'Work laptop'],
      ['d', String(KEY_ID)],
    ]);
    expect(event.created_at).toBe(CREATED_AT);
    expect(canonicalBackupId(event, 37_802)).toBe(String(KEY_ID));
  });

  it('carries the one-line container, NIP-44 encrypted to the identity itself', () => {
    const conversationKey = getConversationKey(identity.privateKey, identity.pubkey);
    expect(decrypt(event.content, conversationKey)).toBe(container);
    const nonce = new Uint8Array(32).fill(9);
    const fixed = buildAssociatedKeyEvent({ createdAt: KEY_ID, container, keyName: null }, identity, CREATED_AT, nonce);
    expect(fixed.content).toBe(encrypt(container, conversationKey, nonce));
  });

  it('has only the d tag when the key has no name or a blank one (Android drops the label tag)', () => {
    for (const keyName of [null, '', '   ']) {
      expect(buildAssociatedKeyEvent({ createdAt: KEY_ID, container, keyName }, identity, CREATED_AT).tags).toEqual([['d', String(KEY_ID)]]);
    }
    expect(keyLabelTagValue(' a b ')).toBe('a b');
  });

  it('is read back by the Android-compatible decoder with its ID and name', () => {
    expect(decodeAssociatedKeyEvent(relayCopy(event), identity)).toEqual({
      createdAt: String(KEY_ID),
      encryptedKey: container,
      label: 'Work laptop',
      eventCreatedAt: CREATED_AT,
    });
  });

  it('is not readable as a record of the Vault Key backup identity', () => {
    const other = vaultKeyBackupIdentity(seed);
    expect(decodeAssociatedKeyEvent(relayCopy(event), other)).toBeNull();
    other.privateKey.fill(0);
  });

  it('refuses a container that is not the stored one-line form, and bad IDs or identities', () => {
    expect(() => buildAssociatedKeyEvent({ createdAt: KEY_ID, container: goldenPem, keyName: null }, identity, CREATED_AT)).toThrow();
    expect(() => buildAssociatedKeyEvent({ createdAt: KEY_ID, container: 'not a key', keyName: null }, identity, CREATED_AT)).toThrow();
    expect(() => buildAssociatedKeyEvent({ createdAt: 1.5, container, keyName: null }, identity, CREATED_AT)).toThrow(RangeError);
    expect(() => buildAssociatedKeyEvent({ createdAt: KEY_ID, container, keyName: null }, identity, 0)).toThrow(RangeError);
    const mismatched = { privateKey: identity.privateKey, pubkey: '00'.repeat(32) };
    expect(() => buildAssociatedKeyEvent({ createdAt: KEY_ID, container, keyName: null }, mismatched, CREATED_AT)).toThrow(/does not match/);
  });
});
