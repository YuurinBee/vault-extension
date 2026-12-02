import { decodeOpenSSHPem } from 'meltify-ts';
import { describe, expect, it } from 'vitest';
import { toOpenSshPem } from '../../src/crypto/ssh-key.js';
import {
  isAssociatedKeyExport,
  readContainerRounds,
  validateImportedVaultKey,
} from '../../src/onboarding/imported-key.js';
import { cryptoVectors } from '../golden/vectors.js';

const encodeBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const pem = cryptoVectors.keys.encryptedEd25519Pem;
const { der, b64 } = decodeOpenSSHPem(pem);

/** Byte offset of the uint32 rounds field inside the golden container's KDF options. */
function roundsOffset(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 'openssh-key-v1\0'.length;
  offset += 4 + view.getUint32(offset); // cipher
  offset += 4 + view.getUint32(offset); // kdf
  offset += 4; // KDF options length
  return offset + 4 + view.getUint32(offset); // salt
}

/** The golden container with its declared rounds replaced, as bare Base64. */
function withRounds(rounds: number): string {
  const copy = der.slice();
  new DataView(copy.buffer).setUint32(roundsOffset(copy), rounds);
  return encodeBase64(copy);
}

/** Android's self-describing export text (`LocalKeyBackupShare`). */
function exportText(label: string): string {
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${b64}\n-----END OPENSSH PRIVATE KEY-----\nunixTimestamp:1764504000000123\nlabel:${label}\ncreatedAt:Nov 30, 2025`;
}

describe('validateImportedVaultKey', () => {
  it.each([
    ['a wrapped PEM block', pem],
    ['bare one-line Base64, as in backup records', b64],
    ['a VaultKey export with metadata lines', exportText('VaultKey')],
    ['JSON', JSON.stringify({ 'OPENSSH PRIVATE KEY': b64 })],
  ])('accepts %s and normalizes it to one line of Base64', (_name, text) => {
    expect(validateImportedVaultKey(text)).toEqual({ ok: true, container: b64 });
  });

  it('reads the declared rounds of the golden key without decrypting', () => {
    expect(readContainerRounds(der)).toBe(new DataView(der.buffer, der.byteOffset).getUint32(roundsOffset(der)));
    expect(readContainerRounds(der)).toBe(128);
  });

  it.each(['', '   \n '])('refuses blank text %j', (text) => {
    expect(validateImportedVaultKey(text)).toEqual({ ok: false, error: { code: 'empty-key' } });
  });

  it('refuses an associated-key export before looking at the key', () => {
    expect(validateImportedVaultKey(exportText('GitHub'))).toEqual({ ok: false, error: { code: 'associated-key' } });
  });

  it.each([
    ['an unencrypted key', cryptoVectors.keys.unencryptedEd25519Pem],
    ['text that is not a key', 'hello world'],
    ['bad Base64', '!!!not-base64!!!'],
    ['a truncated container', encodeBase64(der.slice(0, der.length - 16))],
    ['a container with trailing bytes', encodeBase64(new Uint8Array([...der, 0]))],
    ['text over the size limit', 'A'.repeat(16 * 1024 + 1)],
  ])('refuses %s as invalid', (_name, text) => {
    expect(validateImportedVaultKey(text)).toEqual({ ok: false, error: { code: 'invalid-key' } });
  });

  it.each([127, 8193, 0xffffffff])('refuses %i declared rounds before any passphrase', (rounds) => {
    expect(validateImportedVaultKey(withRounds(rounds))).toEqual({
      ok: false,
      error: { code: 'unsupported-rounds', declaredRounds: rounds },
    });
  });

  it.each([128, 8192])('accepts %i declared rounds at the band edges', (rounds) => {
    expect(validateImportedVaultKey(withRounds(rounds)).ok).toBe(true);
  });
});

describe('isAssociatedKeyExport', () => {
  it('is false without a label line and for the VaultKey label', () => {
    expect(isAssociatedKeyExport(b64)).toBe(false);
    expect(isAssociatedKeyExport('label: VaultKey ')).toBe(false);
    expect(isAssociatedKeyExport('label:')).toBe(true);
    expect(isAssociatedKeyExport(exportText('Work laptop'))).toBe(true);
  });
});

describe('toOpenSshPem round trip', () => {
  it('keeps the bytes of the golden key', () => {
    expect(decodeOpenSSHPem(toOpenSshPem(b64)).b64).toBe(b64);
  });
});
