/**
 * Test helpers that draw QR codes the way the Android app shows them
 * (`KeyQrCodeDialog.kt`: error correction M, black modules on white, a
 * 4-module quiet zone), as an RGBA frame for the decoder or as a Y4M video
 * for Chromium's fake camera.
 */
import QRCode from 'qrcode';

/**
 * Renders `text` as an RGBA frame: `pixelsPerModule` pixels per module,
 * a 4-module quiet zone, centered on a `frameSide` square of `background`.
 */
export function qrFrame(
  text: string,
  options: { pixelsPerModule?: number; invert?: boolean; frameSide?: number; background?: number } = {},
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const { pixelsPerModule = 4, invert = false, background = 255 } = options;
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const modules = qr.modules.size;
  const codeSide = (modules + 8) * pixelsPerModule;
  const side = Math.max(options.frameSide ?? codeSide, codeSide);
  const offset = Math.floor((side - codeSide) / 2);
  const rgba = new Uint8ClampedArray(side * side * 4).fill(background);
  for (let y = 0; y < codeSide; y++) {
    for (let x = 0; x < codeSide; x++) {
      const mx = Math.floor(x / pixelsPerModule) - 4;
      const my = Math.floor(y / pixelsPerModule) - 4;
      const dark = mx >= 0 && my >= 0 && mx < modules && my < modules && qr.modules.get(my, mx) === 1;
      const value = dark !== invert ? 0 : 255;
      const i = ((y + offset) * side + (x + offset)) * 4;
      rgba[i] = rgba[i + 1] = rgba[i + 2] = value;
      rgba[i + 3] = 255;
    }
  }
  return { rgba, width: side, height: side };
}

/**
 * A one-frame Y4M video (Chromium loops it) of `text` as a QR code on a grey
 * 640×480 picture, for `--use-file-for-fake-video-capture`. Only luma
 * carries the code; chroma is neutral grey.
 */
export function qrY4m(text: string): Buffer {
  const width = 640;
  const height = 480;
  const code = qrFrame(text, { pixelsPerModule: 4, background: 180 });
  const luma = Buffer.alloc(width * height, 180);
  const left = Math.floor((width - code.width) / 2);
  const top = Math.floor((height - code.height) / 2);
  for (let y = 0; y < code.height; y++) {
    for (let x = 0; x < code.width; x++) luma[(y + top) * width + x + left] = code.rgba[(y * code.width + x) * 4]!;
  }
  const chroma = Buffer.alloc((width / 2) * (height / 2), 128);
  return Buffer.concat([
    Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420jpeg\n`),
    Buffer.from('FRAME\n'),
    luma,
    chroma,
    chroma,
  ]);
}
