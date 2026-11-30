/**
 * brave-sync-ts against Android's Brave Sync parity values.
 *
 * Android implements Brave Sync itself in Kotlin, so the extension and the
 * phone only share a chain if both derive the same client identity, Nigori
 * keys and record identity. The expected values come from
 * `vault-kotlin/app/src/test/java/app/zenten/vault/bravesync/BraveSyncCryptoParityTest.kt`
 * (and the client tag hash in `PasswordEntityCodecTest.kt`). They live in a
 * Kotlin test rather than the golden JSON folder, so they are mirrored here;
 * keep them in step with that file.
 */
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  computeClientTagHash,
  computeKeyName,
  computePasswordUniqueTag,
  deriveEd25519Keypair,
  deriveNigoriKeysPbkdf2,
  deriveNigoriKeysScrypt,
  escapePath,
  generateAuthToken,
  getClientId,
  nigoriDecrypt,
  nigoriEncrypt,
  seedPhraseToBytes,
} from 'brave-sync-ts';
import { describe, expect, it } from 'vitest';

const mnemonic = `${'abandon '.repeat(23)}art`;

describe('Brave Sync parity with Android (BraveSyncCryptoParityTest.kt)', () => {
  it('derives the same entropy, auth keypair and client ID', async () => {
    const entropy = seedPhraseToBytes(mnemonic);
    expect(bytesToHex(entropy)).toBe('00'.repeat(32));
    // The 25th word is ignored by the derivation.
    expect(seedPhraseToBytes(`${mnemonic} abandon`)).toEqual(entropy);

    const { publicKey, privateKey } = await deriveEd25519Keypair(entropy);
    expect(bytesToHex(privateKey)).toBe('f74ee4b0101e5295cbd9a7eba061c0dc615c0b7c4ccf6521bb9637711dad170a');
    expect(bytesToHex(publicKey)).toBe('1d0e86b00a7c62a534846a0a30730c20b7037ea87d80fe1efb773538726c77e1');
    expect(getClientId(publicKey)).toBe('1d0e86b00a7c62a534846a0a30730c20b7037ea87d80fe1efb773538726c77e1');
  });

  it('rejects an invalid Sync code', () => {
    expect(() => seedPhraseToBytes('one two')).toThrow();
    expect(() => seedPhraseToBytes('abandon '.repeat(24).trim())).toThrow();
  });

  it('derives the same PBKDF2 and scrypt Nigori keys and key name', () => {
    const pbkdf2 = deriveNigoriKeysPbkdf2(mnemonic);
    expect(bytesToHex(pbkdf2.encryptionKey)).toBe('46692dfa158fd470200805d2e0c40ec2');
    expect(bytesToHex(pbkdf2.macKey)).toBe('20b1518638f44a12301dafe413cdb979');
    expect(computeKeyName(pbkdf2.encryptionKey, pbkdf2.macKey)).toBe(
      'Bejhs5OIS89f/bKR2ZfaMHtEglr5tJcE4+eBUJoRi5jlRP3xaLqOCse+QG4qRRmDoXB9/dlLrGmwpzutDJ1DTA==',
    );

    const scrypt = deriveNigoriKeysScrypt(mnemonic, new Uint8Array(32).fill(1));
    expect(bytesToHex(scrypt.encryptionKey)).toBe('b49bd536b43d848641a8c34009387da2');
    expect(bytesToHex(scrypt.macKey)).toBe('e2a22dfaacc028be7de22376269fea74');
  });

  it('round-trips Nigori encryption with those keys', () => {
    const { encryptionKey, macKey } = deriveNigoriKeysPbkdf2(mnemonic);
    const plaintext = new TextEncoder().encode('password protobuf fixture');
    expect(nigoriDecrypt(nigoriEncrypt(plaintext, encryptionKey, macKey), encryptionKey, macKey)).toEqual(plaintext);
  });

  it('computes the same password record identity', () => {
    const tag = computePasswordUniqueTag('https://example.com/', '', 'user@example.com', '', 'https://example.com/');
    expect(tag).toBe('https%3A//example.com/||user@example.com||https%3A//example.com/');
    expect(computeClientTagHash(tag)).toBe('YpNMNAln7pk4+KKjHl9wfzz0jlM=');
    expect(escapePath('hello world#é')).toBe('hello%20world%23%C3%A9');
  });

  it('formats the auth token as Base64(hex(timestamp)|signature|PUBLIC KEY)', async () => {
    const { publicKey, privateKey } = await deriveEd25519Keypair(seedPhraseToBytes(mnemonic));
    const fields = atob(await generateAuthToken(privateKey, publicKey)).split('|');
    expect(fields).toHaveLength(3);
    // The timestamp is hex-encoded ASCII digits of Unix milliseconds.
    expect(fields[0]).toMatch(/^(3[0-9])+$/);
    expect(fields[1]).toHaveLength(128);
    expect(fields[2]).toBe(bytesToHex(publicKey).toUpperCase());
  });
});
