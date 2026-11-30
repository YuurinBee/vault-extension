/** Key text forms accepted by `parseVaultKey`, mirroring Android's `SshKeyCodec.decodePem`. */
import { describe, expect, it } from 'vitest';
import { MAX_SERIALIZED_KEY_CHARS, parseVaultKey, toOpenSshPem } from '../../src/crypto/ssh-key.js';
import { ENCRYPTED_FIXTURE_PASSPHRASE, cryptoVectors } from '../golden/vectors.js';
import { singleLineBase64 } from '../nostr/android-records.js';

const pem = cryptoVectors.keys.encryptedEd25519Pem;
const body = singleLineBase64(pem);
const expectedSeed = parseVaultKey(pem, ENCRYPTED_FIXTURE_PASSPHRASE).seed;

describe('toOpenSshPem / parseVaultKey key text', () => {
  it.each([
    ['PEM', pem],
    ['single-line Base64 (backup records)', body],
    ['PEM followed by export metadata', `${pem}\nunixTimestamp: 1\nlabel: x\ncreatedAt: 2\n`],
    ['JSON', JSON.stringify({ 'OPENSSH PRIVATE KEY': body })],
    ['Base64 with surrounding whitespace', `\n  ${body}  \n`],
  ])('parses %s to the same seed', (_name, text) => {
    expect(parseVaultKey(text, ENCRYPTED_FIXTURE_PASSPHRASE).seed).toEqual(expectedSeed);
  });

  it('rejects empty and oversize input', () => {
    expect(() => toOpenSshPem('   ')).toThrow(/Empty/);
    expect(() => toOpenSshPem('A'.repeat(MAX_SERIALIZED_KEY_CHARS + 1))).toThrow(RangeError);
    expect(() => toOpenSshPem('{"nope":"x"}')).toThrow(/JSON/);
  });
});
