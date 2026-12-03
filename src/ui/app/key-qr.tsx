/**
 * Draws a key export as a QR code, as Android's `KeyQrCodeDialog` does:
 * error correction M (some tolerance for glare and moiré when a phone reads a
 * screen), a 4-module quiet zone, black modules on white in every theme
 * (scanners expect dark on light). Drawn as one SVG path so it stays sharp at
 * any zoom; no HTML is injected.
 */
import QRCode from 'qrcode';

/** The QR spec's quiet zone, in modules (`KeyQrCode.QUIET_ZONE_MODULES`). */
const QUIET_ZONE_MODULES = 4;

/** The SVG path of the dark modules, or `null` when the text does not fit in a QR code. */
export function qrPath(text: string): { size: number; path: string } | null {
  let modules;
  try {
    ({ modules } = QRCode.create(text, { errorCorrectionLevel: 'M' }));
  } catch {
    return null;
  }
  let path = '';
  for (let row = 0; row < modules.size; row += 1) {
    for (let col = 0; col < modules.size; col += 1) {
      if (modules.get(row, col)) path += `M${col + QUIET_ZONE_MODULES} ${row + QUIET_ZONE_MODULES}h1v1h-1z`;
    }
  }
  return { size: modules.size + 2 * QUIET_ZONE_MODULES, path };
}

export function KeyQrCode({ text, label }: { text: string; label: string }) {
  const qr = qrPath(text);
  if (qr === null) return <p class="error">This key is too large to show as a QR code.</p>;
  return (
    <svg class="key-qr" role="img" aria-label={label} viewBox={`0 0 ${qr.size} ${qr.size}`} shape-rendering="crispEdges">
      <rect width={qr.size} height={qr.size} fill="#ffffff" />
      <path d={qr.path} fill="#000000" />
    </svg>
  );
}
