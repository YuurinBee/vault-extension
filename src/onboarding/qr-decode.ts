/**
 * Reads the text of a QR code from one camera frame, for Login with QR Code.
 *
 * Android scans with ZXing (`QrFrameDecoder` in `ui/onboarding/QrScanner.kt`)
 * and shows the code black on white (`KeyQrCodeDialog.kt`). The extension uses
 * jsQR alone (plan, Decisions): Chrome's `BarcodeDetector` is missing on
 * Windows and Linux desktops, so a single pure-JavaScript decoder behaves the
 * same everywhere and can be tested in Node.
 *
 * Frames are decoded in memory and dropped; nothing is stored or sent.
 */
import jsQRModule from 'jsqr';

// jsQR is CommonJS: its module object is the decode function, which also
// carries itself as `.default`. Under NodeNext, TypeScript types the default
// import as the whole module, so `.default` is the form that type-checks and
// also works at runtime in esbuild's bundle and in Vitest.
const jsQR = jsQRModule.default;

/**
 * Longest side a frame is decoded at. jsQR's time grows with the pixel count;
 * a Vault Key code (about 600 characters, version ~17) still has several
 * pixels per module at this size when it fills a reasonable part of the view.
 */
export const MAX_DECODE_SIDE = 960;

/**
 * Returns the text of the QR code in an RGBA frame, or `null` when none is
 * readable. Only dark-on-light codes are tried, as ZXing does without
 * inversion hints; Android always draws its code that way, and trying the
 * inverted image as well would double the work per frame.
 */
export function decodeQrFrame(rgba: Uint8ClampedArray, width: number, height: number): string | null {
  const result = jsQR(rgba, width, height, { inversionAttempts: 'dontInvert' });
  return result?.data ?? null;
}

/** The frame size to draw a `width × height` video at, keeping its aspect ratio. */
export function decodeSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, MAX_DECODE_SIDE / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
