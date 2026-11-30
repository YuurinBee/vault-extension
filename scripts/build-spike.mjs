/**
 * Builds the throwaway M0 backup spike into `dist/backup-spike/`, ready for
 * chrome://extensions → "Load unpacked". Not the real extension build.
 */
import { build } from 'esbuild';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(root, 'spike/backup');
const out = resolve(root, 'dist/backup-spike');

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: {
    'service-worker': resolve(src, 'service-worker.ts'),
    spike: resolve(src, 'page.ts'),
  },
  outdir: out,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome120',
  // MV3 forbids remote code; everything is bundled. Readable output helps review.
  minify: false,
  sourcemap: 'linked',
  logLevel: 'info',
});
await copyFile(resolve(src, 'manifest.json'), resolve(out, 'manifest.json'));
await copyFile(resolve(src, 'spike.html'), resolve(out, 'spike.html'));
console.log(`Load ${out} as an unpacked extension.`);
