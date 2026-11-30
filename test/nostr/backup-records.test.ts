/**
 * Record contract for Vault backups on Nostr (kinds 37801 and 37802), checked
 * against events built the way Android builds them. Mirrors the rules in
 * `NostrBackupSource.canonicalId` and `VaultKeyRecoveryService.decodeVaultKeyEvent`.
 */
import { finalizeEvent, generateSecretKey, getPublicKey, type Event } from 'nostr-tools/pure';
import { encrypt, getConversationKey } from '../../src/crypto/nip44.js';
import { describe, expect, it } from 'vitest';
import type { NostrIdentity } from '../../src/backup/identities.js';
import {
  ASSOCIATED_KEY_BACKUP_KIND,
  VAULT_KEY_BACKUP_KIND,
  canonicalBackupId,
  decodeAssociatedKeyEvent,
  decodeVaultKeyEvent,
  parseBackupKeyId,
} from '../../src/nostr/backup-records.js';
import { androidRecord } from './android-records.js';

function randomIdentity(): NostrIdentity {
  const privateKey = generateSecretKey();
  return { privateKey, pubkey: getPublicKey(privateKey) };
}

const owner = randomIdentity();
const KEY_TEXT = 'b3BlbnNzaC1rZXktdjEAAAAACmFlczI1Ni1jdHI=';

describe('parseBackupKeyId', () => {
  it.each([
    ['vaultkey', 'vaultkey'],
    ['1764000000123456', '1764000000123456'],
    ['9223372036854775807', '9223372036854775807'],
  ])('accepts %s', (input, expected) => expect(parseBackupKeyId(input)).toBe(expected));

  it.each(['', 'VaultKey', '-1', '12a', '9223372036854775808', '١٢٣'])('rejects %j', (input) => {
    expect(parseBackupKeyId(input)).toBeNull();
  });
});

describe('Vault Key records (kind 37801)', () => {
  it('decodes an Android-shaped record to the encrypted key text', () => {
    const event = androidRecord(owner, VAULT_KEY_BACKUP_KIND, [['d', 'vaultkey']], KEY_TEXT);
    expect(decodeVaultKeyEvent(event, owner)).toBe(KEY_TEXT);
  });

  it.each([
    ['no d tag', []],
    ['two d tags', [['d', 'vaultkey'], ['d', 'vaultkey']]],
    ['an associated-key ID', [['d', '1764000000123456']]],
    ['a d tag with no value', [['d']]],
  ])('rejects a record with %s', (_name, tags) => {
    const event = androidRecord(owner, VAULT_KEY_BACKUP_KIND, tags, KEY_TEXT);
    expect(decodeVaultKeyEvent(event, owner)).toBeNull();
  });

  it('rejects the right shape under the associated-key kind', () => {
    const event = androidRecord(owner, ASSOCIATED_KEY_BACKUP_KIND, [['d', 'vaultkey']], KEY_TEXT);
    expect(decodeVaultKeyEvent(event, owner)).toBeNull();
    expect(canonicalBackupId(event, ASSOCIATED_KEY_BACKUP_KIND)).toBeNull();
  });

  it('rejects a record signed by another identity', () => {
    const event = androidRecord(randomIdentity(), VAULT_KEY_BACKUP_KIND, [['d', 'vaultkey']], KEY_TEXT);
    expect(decodeVaultKeyEvent(event, owner)).toBeNull();
  });

  it('rejects a record whose content was altered after signing', () => {
    const event = androidRecord(owner, VAULT_KEY_BACKUP_KIND, [['d', 'vaultkey']], KEY_TEXT);
    const other = androidRecord(owner, VAULT_KEY_BACKUP_KIND, [['d', 'vaultkey']], 'something else');
    expect(decodeVaultKeyEvent({ ...event, content: other.content }, owner)).toBeNull();
  });

  it('rejects a blank payload', () => {
    const event = androidRecord(owner, VAULT_KEY_BACKUP_KIND, [['d', 'vaultkey']], '   ');
    expect(decodeVaultKeyEvent(event, owner)).toBeNull();
  });
});

describe('Associated-key records (kind 37802)', () => {
  const createdAt = '1764000000123456';

  it('decodes key, createdAt and label', () => {
    const event = androidRecord(owner, ASSOCIATED_KEY_BACKUP_KIND, [['label', 'Work laptop'], ['d', createdAt]], KEY_TEXT, 42);
    expect(decodeAssociatedKeyEvent(event, owner)).toEqual({
      createdAt,
      encryptedKey: KEY_TEXT,
      label: 'Work laptop',
      eventCreatedAt: 42,
    });
  });

  it('treats a missing or blank label as none and uses the first label', () => {
    const none = androidRecord(owner, ASSOCIATED_KEY_BACKUP_KIND, [['d', createdAt]], KEY_TEXT);
    const blank = androidRecord(owner, ASSOCIATED_KEY_BACKUP_KIND, [['label', '  '], ['d', createdAt]], KEY_TEXT);
    const two = androidRecord(owner, ASSOCIATED_KEY_BACKUP_KIND, [['label', ' a '], ['label', 'b'], ['d', createdAt]], KEY_TEXT);
    expect(decodeAssociatedKeyEvent(none, owner)?.label).toBeNull();
    expect(decodeAssociatedKeyEvent(blank, owner)?.label).toBeNull();
    expect(decodeAssociatedKeyEvent(two, owner)?.label).toBe('a');
  });

  it('rejects the Vault Key ID under the associated-key kind', () => {
    const event = androidRecord(owner, ASSOCIATED_KEY_BACKUP_KIND, [['d', 'vaultkey']], KEY_TEXT);
    expect(decodeAssociatedKeyEvent(event, owner)).toBeNull();
  });

  it('rejects a validly signed record whose content is encrypted to another identity', () => {
    const stranger = randomIdentity();
    const content = encrypt(KEY_TEXT, getConversationKey(stranger.privateKey, stranger.pubkey));
    const signed = finalizeEvent(
      { kind: ASSOCIATED_KEY_BACKUP_KIND, tags: [['d', createdAt]], content, created_at: 1 },
      owner.privateKey,
    );
    const event = JSON.parse(JSON.stringify(signed)) as Event;
    expect(decodeAssociatedKeyEvent(event, owner)).toBeNull();
  });
});
