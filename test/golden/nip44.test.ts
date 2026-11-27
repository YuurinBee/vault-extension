/**
 * Golden-vector gate for NIP-44 v2 encryption, through the extension's
 * `src/crypto/nip44.ts` wrapper around `nostr-tools`.
 *
 * Vault backups on Nostr relays are NIP-44 encrypted to the vault's own key, so
 * the extension must produce and accept exactly what Android does. The
 * official vectors fix the nonce, which makes the ciphertext deterministic.
 *
 * `get_message_keys` is not asserted directly because nostr-tools does not
 * export that step; the deterministic `encrypt_decrypt` payloads cover it.
 */
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { getPublicKey } from 'nostr-tools/pure';
import * as nip44 from 'nostr-tools/nip44';
import { decrypt, encrypt, getConversationKey } from '../../src/crypto/nip44.js';
import { describe, expect, it } from 'vitest';
import { cryptoVectors, nip44Vectors } from './vectors.js';

const { valid, invalid } = nip44Vectors.v2;

describe('NIP-44 v2 official vectors: valid', () => {
  it.each(valid.get_conversation_key)('conversation key for pub2 $pub2', ({ sec1, pub2, conversation_key }) => {
    expect(bytesToHex(getConversationKey(hexToBytes(sec1), pub2))).toBe(conversation_key);
  });

  it.each(valid.calc_padded_len)('padded length of %i is %i', (len, padded) => {
    expect(nip44.v2.utils.calcPaddedLen(len)).toBe(padded);
  });

  it.each(valid.encrypt_decrypt)('encrypt/decrypt with nonce $nonce', (v) => {
    const key = getConversationKey(hexToBytes(v.sec1), getPublicKey(hexToBytes(v.sec2)));
    expect(bytesToHex(key)).toBe(v.conversation_key);
    expect(encrypt(v.plaintext, key, hexToBytes(v.nonce))).toBe(v.payload);
    expect(decrypt(v.payload, key)).toBe(v.plaintext);
  });

  it.each(valid.encrypt_decrypt_long_msg)('long message of $repeat x "$pattern"', (v) => {
    const plaintext = v.pattern.repeat(v.repeat);
    expect(bytesToHex(sha256(utf8ToBytes(plaintext)))).toBe(v.plaintext_sha256);
    const payload = encrypt(plaintext, hexToBytes(v.conversation_key), hexToBytes(v.nonce));
    expect(bytesToHex(sha256(utf8ToBytes(payload)))).toBe(v.payload_sha256);
    expect(decrypt(payload, hexToBytes(v.conversation_key))).toBe(plaintext);
  });
});

describe('NIP-44 v2 official vectors: invalid', () => {
  it.each(invalid.encrypt_msg_lengths)('refuses to encrypt a %i-byte message', (len) => {
    const key = new Uint8Array(32).fill(1);
    expect(() => encrypt('a'.repeat(len), key)).toThrow(RangeError);
  });

  it('documents why the wrapper exists: raw nostr-tools accepts oversize messages', () => {
    // If this starts failing, nostr-tools dropped its extended format and the
    // wrapper's length check may be redundant (but harmless).
    const key = new Uint8Array(32).fill(1);
    const payload = nip44.v2.encrypt('a'.repeat(65_536), key);
    expect(() => decrypt(payload, key)).toThrow(RangeError);
  });

  it.each(invalid.get_conversation_key)('refuses conversation key: $note', ({ sec1, pub2 }) => {
    expect(() => getConversationKey(hexToBytes(sec1), pub2)).toThrow();
  });

  it.each(invalid.decrypt)('refuses to decrypt: $note', ({ conversation_key, payload }) => {
    expect(() => decrypt(payload, hexToBytes(conversation_key))).toThrow();
  });
});

describe('Vault self-encryption smoke vector (crypto-vectors.json)', () => {
  const { nip44: smoke } = cryptoVectors;

  it('reproduces the sk=1, pub(sk=2) conversation key', () => {
    const sk1 = hexToBytes('0000000000000000000000000000000000000000000000000000000000000001');
    const pub2 = getPublicKey(hexToBytes('0000000000000000000000000000000000000000000000000000000000000002'));
    expect(bytesToHex(getConversationKey(sk1, pub2))).toBe(smoke.conversationKey_sk1_pub2);
  });

  it('reproduces the self conversation key (sender == recipient, as in Vault Key backup)', () => {
    const priv = hexToBytes(smoke.self.privkey);
    expect(getPublicKey(priv)).toBe(smoke.self.pubkey);
    expect(bytesToHex(getConversationKey(priv, smoke.self.pubkey))).toBe(smoke.self.conversationKey);
  });

  it('decrypts the Android sample ciphertext', () => {
    // The sample used a random nonce, so only decryption is deterministic.
    const key = hexToBytes(smoke.self.conversationKey);
    expect(decrypt(smoke.self.sampleCiphertext, key)).toBe(smoke.self.samplePlaintext);
  });
});
