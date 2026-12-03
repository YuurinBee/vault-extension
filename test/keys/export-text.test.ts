import { decodeOpenSSHPem } from 'meltify-ts';
import { describe, expect, it } from 'vitest';
import { formatKeyCreatedAt, keyExportText } from '../../src/keys/export-text.js';
import { validateEncryptedKeyText, isAssociatedKeyExport } from '../../src/onboarding/imported-key.js';
import { cryptoVectors } from '../golden/vectors.js';

const goldenPem = cryptoVectors.keys.encryptedEd25519Pem;
const goldenContainer = decodeOpenSSHPem(goldenPem).b64;
// 2026-12-03 20:35:12 UTC, with a 123 µs tail.
const createdAt = Date.UTC(2026, 11, 3, 20, 35, 12) * 1000 + 123;

describe('key export text (Android LocalKeyBackupShare.keyExportText)', () => {
  it("formats the creation time with Android's pattern", () => {
    expect(formatKeyCreatedAt(createdAt, 'en-US', 'UTC')).toBe('Thursday, Dec 3, 2026 8:35 PM');
    expect(formatKeyCreatedAt(Date.UTC(2026, 0, 5, 0, 7) * 1000, 'en-US', 'UTC')).toBe('Monday, Jan 5, 2026 12:07 AM');
  });

  it('writes the PEM block with one unwrapped Base64 line, then the metadata lines', () => {
    const text = keyExportText({ version: 1, createdAt, container: goldenPem, keyName: '  Work key ' }, 'en-US', 'UTC');
    expect(text).toBe(
      [
        '-----BEGIN OPENSSH PRIVATE KEY-----',
        goldenContainer,
        '-----END OPENSSH PRIVATE KEY-----',
        `unixTimestamp:${createdAt}`,
        'label:Work key',
        'createdAt:Thursday, Dec 3, 2026 8:35 PM',
      ].join('\n'),
    );
  });

  it('writes an empty label for a key without a name, which still reads as an associated key', () => {
    const text = keyExportText({ version: 1, createdAt, container: goldenContainer, keyName: null }, 'en-US', 'UTC');
    expect(text.split('\n')[4]).toBe('label:');
    expect(isAssociatedKeyExport(text)).toBe(true);
  });

  it('reads back as the same key', () => {
    const text = keyExportText({ version: 1, createdAt, container: goldenContainer, keyName: 'Work key' });
    expect(validateEncryptedKeyText(text)).toEqual({ ok: true, container: goldenContainer });
  });
});
