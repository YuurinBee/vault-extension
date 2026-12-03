/**
 * The QR path drawn for an export decodes back to the exact export text,
 * read with jsQR (the decoder Login with QR Code uses).
 */
import jsQRModule from 'jsqr';

// CommonJS interop, as in src/onboarding/qr-decode.ts.
const jsQR = jsQRModule.default;
import { describe, expect, it } from 'vitest';
import { keyExportText } from '../../src/keys/export-text.js';
import { qrPath } from '../../src/ui/app/key-qr.js';
import { cryptoVectors } from '../golden/vectors.js';

/** Paints the path's `M{x} {y}h1v1h-1z` squares onto a white RGBA image, `scale` pixels per module. */
function rasterize({ size, path }: { size: number; path: string }, scale = 4): { data: Uint8ClampedArray; width: number } {
  const width = size * scale;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const [, x, y] of path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    for (let dy = 0; dy < scale; dy += 1) {
      for (let dx = 0; dx < scale; dx += 1) {
        const offset = ((Number(y) * scale + dy) * width + Number(x) * scale + dx) * 4;
        data[offset] = data[offset + 1] = data[offset + 2] = 0;
      }
    }
  }
  return { data, width };
}

describe('key export QR code', () => {
  it('decodes to the export text, with a 4-module quiet zone', () => {
    const text = keyExportText({
      version: 1,
      createdAt: 1_796_299_200_000_417,
      container: cryptoVectors.keys.encryptedEd25519Pem,
      keyName: 'Work laptop',
    });
    const qr = qrPath(text)!;
    expect(qr.path).not.toMatch(/M[0-3] |M\d+ [0-3]h/); // nothing drawn inside the quiet zone
    const { data, width } = rasterize(qr);
    expect(jsQR(data, width, width)?.data).toBe(text);
  });

  it('returns null for text too large for a QR code', () => {
    expect(qrPath('x'.repeat(8000))).toBeNull();
  });
});
