/**
 * QR decoding for Login with QR Code: a code drawn the way Android draws it
 * (error correction M, black on white, 4-module quiet zone) around the
 * Vault Key export text decodes back to that text, and the text passes the
 * same check as a paste.
 */
import { decodeOpenSSHPem } from 'meltify-ts';
import { describe, expect, it } from 'vitest';
import { validateImportedVaultKey } from '../../src/onboarding/imported-key.js';
import { decodeQrFrame, decodeSize, MAX_DECODE_SIDE } from '../../src/onboarding/qr-decode.js';
import { cryptoVectors } from '../golden/vectors.js';
import { qrFrame } from './qr-frame.js';

const container = decodeOpenSSHPem(cryptoVectors.keys.encryptedEd25519Pem).b64;
/** Android's `vaultKeyExportText` for the golden key. */
const EXPORT_TEXT = [
  '-----BEGIN OPENSSH PRIVATE KEY-----',
  container,
  '-----END OPENSSH PRIVATE KEY-----',
  'unixTimestamp:1764504000000123',
  'label:VaultKey',
  'createdAt:Nov 30, 2025',
].join('\n');

describe('decodeQrFrame', () => {
  it('reads the Vault Key export text from a code drawn like Android’s', () => {
    const frame = qrFrame(EXPORT_TEXT);
    const text = decodeQrFrame(frame.rgba, frame.width, frame.height);
    expect(text).toBe(EXPORT_TEXT);
    expect(validateImportedVaultKey(text!)).toEqual({ ok: true, container });
  });

  it('reads a code that fills only part of a grey camera-sized frame', () => {
    const frame = qrFrame(EXPORT_TEXT, { pixelsPerModule: 3, frameSide: MAX_DECODE_SIDE, background: 180 });
    expect(decodeQrFrame(frame.rgba, frame.width, frame.height)).toBe(EXPORT_TEXT);
  });

  it('returns null for a frame with no code', () => {
    const blank = new Uint8ClampedArray(320 * 240 * 4).fill(255);
    expect(decodeQrFrame(blank, 320, 240)).toBeNull();
  });

  it('does not try light-on-dark codes, as ZXing does not', () => {
    const frame = qrFrame(EXPORT_TEXT, { invert: true });
    expect(decodeQrFrame(frame.rgba, frame.width, frame.height)).toBeNull();
  });
});

describe('decodeSize', () => {
  it('keeps small frames and scales large ones to the decode limit', () => {
    expect(decodeSize(640, 480)).toEqual({ width: 640, height: 480 });
    expect(decodeSize(1920, 1080)).toEqual({ width: MAX_DECODE_SIDE, height: 540 });
    expect(decodeSize(1080, 1920)).toEqual({ width: 540, height: MAX_DECODE_SIDE });
  });
});
