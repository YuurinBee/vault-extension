/**
 * The Vault Key record the extension writes. Android has no golden vectors
 * for backup records, so per AGENTS.md this pins the contract mirrored from
 * `BackupService.buildBackupEvent` and proves our Android-compatible readers
 * accept the result, including the Recover path's ownership check.
 */
import { decodeOpenSSHPem } from 'meltify-ts';
import { verifyEvent, type Event } from 'nostr-tools/pure';
import { afterAll, describe, expect, it } from 'vitest';
import { recoverWithSecretCombinations } from '../../src/backup/nostr-backup-reader.js';
import { keyIdentity, vaultKeyBackupIdentity, vaultKeyBackupMnemonic } from '../../src/backup/identities.js';
import { decrypt, encrypt, getConversationKey } from '../../src/crypto/nip44.js';
import { parseVaultKey } from '../../src/crypto/ssh-key.js';
import { buildVaultKeyEvent, decodeVaultKeyEvent } from '../../src/nostr/backup-records.js';
import { cryptoVectors, ENCRYPTED_FIXTURE_PASSPHRASE } from '../golden/vectors.js';

const goldenPem = cryptoVectors.keys.encryptedEd25519Pem;
const container = decodeOpenSSHPem(goldenPem).b64;
const seed = parseVaultKey(goldenPem, ENCRYPTED_FIXTURE_PASSPHRASE).seed;
const identity = vaultKeyBackupIdentity(seed);
const CREATED_AT = 1_764_504_000;

afterAll(() => {
  seed.fill(0);
  identity.privateKey.fill(0);
});

describe('buildVaultKeyEvent (BackupService contract)', () => {
  const event = buildVaultKeyEvent(container, identity, CREATED_AT);

  it('is a signed kind-37801 event by the vkbckp identity with exactly one d=vaultkey tag', () => {
    expect(verifyEvent(event)).toBe(true);
    expect(event.kind).toBe(37_801);
    expect(event.pubkey).toBe(identity.pubkey);
    expect(event.tags).toEqual([['d', 'vaultkey']]);
    expect(event.created_at).toBe(CREATED_AT);
  });

  it('carries the one-line Base64 container, NIP-44 encrypted to the identity itself', () => {
    const conversationKey = getConversationKey(identity.privateKey, identity.pubkey);
    expect(decrypt(event.content, conversationKey)).toBe(container);
    expect(event.content).not.toContain(container.slice(0, 20));
  });

  it('uses standard NIP-44 v2: with a fixed nonce the content equals a direct encryption', () => {
    const nonce = new Uint8Array(32).fill(7);
    const fixed = buildVaultKeyEvent(container, identity, CREATED_AT, nonce);
    expect(fixed.content).toBe(encrypt(container, getConversationKey(identity.privateKey, identity.pubkey), nonce));
  });

  it('draws a fresh nonce for every event', () => {
    expect(buildVaultKeyEvent(container, identity, CREATED_AT).content).not.toBe(event.content);
  });

  it('is read back by the Android-compatible decoder', () => {
    expect(decodeVaultKeyEvent(JSON.parse(JSON.stringify(event)) as Event, identity)).toBe(container);
  });

  it('is accepted by Recover VaultKey, including the ownership check, from the Secret Combinations alone', async () => {
    const words = vaultKeyBackupMnemonic(seed);
    const result = await recoverWithSecretCombinations(words, ENCRYPTED_FIXTURE_PASSPHRASE, {
      relays: ['wss://relay.test'],
      fetch: async () => [JSON.parse(JSON.stringify(event)) as Event],
    });
    expect(result.vaultKeyBackupPubkey).toBe(identity.pubkey);
    expect(result.recoveredFingerprint).toBe(cryptoVectors.vectors[0]!.sshFingerprint);
  });

  it('is not readable as an associated-key identity record', () => {
    const own = keyIdentity(seed);
    expect(decodeVaultKeyEvent(event, own)).toBeNull();
    own.privateKey.fill(0);
  });
});

describe('buildVaultKeyEvent refuses', () => {
  it.each([
    ['a PEM block instead of the stored one-line form', goldenPem],
    ['Base64 with line breaks', container.replace(/(.{70})/g, '$1\n')],
    ['an unencrypted key', decodeOpenSSHPem(cryptoVectors.keys.unencryptedEd25519Pem).b64],
    ['empty content', ''],
  ])('%s', (_name, text) => {
    expect(() => buildVaultKeyEvent(text, identity, CREATED_AT)).toThrow();
  });

  it.each([0, -1, 1.5, Number.NaN])('created_at %s', (createdAt) => {
    expect(() => buildVaultKeyEvent(container, identity, createdAt)).toThrow(RangeError);
  });

  it('an identity whose public key does not match its private key', () => {
    const other = keyIdentity(seed);
    expect(() => buildVaultKeyEvent(container, { privateKey: identity.privateKey, pubkey: other.pubkey }, CREATED_AT)).toThrow(
      /does not match/,
    );
    other.privateKey.fill(0);
  });
});
