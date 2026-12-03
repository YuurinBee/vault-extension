/**
 * The mirrored Android crypto must itself match Android before it can judge
 * anything: pinned to the values in `PasswordEntityCodecTest.kt` and to
 * brave-sync-ts, which `test/golden/brave-parity.test.ts` already holds to
 * Android's `BraveSyncCryptoParityTest.kt` values.
 */
import { computeKeyName as tsKeyName, deriveNigoriKeysPbkdf2, nigoriEncrypt } from 'brave-sync-ts';
import { describe, expect, it } from 'vitest';
import { clientTagHash, computeKeyName, decrypt, derivePbkdf2Keys, encrypt } from './android-nigori.js';

const mnemonic = `${'abandon '.repeat(23)}art`;

describe('mirrored Android Nigori crypto', () => {
  it('gives the client tag hash pinned in PasswordEntityCodecTest.kt', () => {
    expect(clientTagHash('https://example.com/', 'user@example.com', 'https://example.com/')).toBe('YpNMNAln7pk4+KKjHl9wfzz0jlM=');
  });

  it('derives the same PBKDF2 keys and key name as brave-sync-ts', () => {
    const android = derivePbkdf2Keys(mnemonic);
    const ts = deriveNigoriKeysPbkdf2(mnemonic);
    expect(android.encryptionKey).toEqual(Buffer.from(ts.encryptionKey));
    expect(android.macKey).toEqual(Buffer.from(ts.macKey));
    expect(computeKeyName(android)).toBe(tsKeyName(ts.encryptionKey, ts.macKey));
  });

  it('decrypts what brave-sync-ts encrypts, and the reverse round-trips', () => {
    const keys = derivePbkdf2Keys(mnemonic);
    const plaintext = new TextEncoder().encode('vault payload');
    expect(decrypt(nigoriEncrypt(plaintext, keys.encryptionKey, keys.macKey), keys).toString()).toBe('vault payload');
    expect(decrypt(encrypt(plaintext, keys), keys).toString()).toBe('vault payload');
  });

  it('refuses a tampered MAC', () => {
    const keys = derivePbkdf2Keys(mnemonic);
    const sealed = encrypt(new TextEncoder().encode('x'), keys);
    sealed[sealed.length - 1]! ^= 1;
    expect(() => decrypt(sealed, keys)).toThrow(/MAC/);
  });
});
