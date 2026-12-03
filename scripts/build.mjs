/**
 * Builds the extension into `dist/extension/`, ready for chrome://extensions →
 * "Load unpacked". With `--zip`, also writes `dist/vault-extension-<version>.zip`
 * for handing to pilot users (sideloading: unzip, then "Load unpacked").
 *
 * The manifest version is taken from package.json so there is one source of truth.
 */
import { build } from 'esbuild';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const staticDir = resolve(root, 'extension');
const out = resolve(root, 'dist/extension');
const { version } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: {
    'service-worker': resolve(root, 'src/background/service-worker.ts'),
    app: resolve(root, 'src/ui/app/main.tsx'),
    popup: resolve(root, 'src/ui/popup/main.tsx'),
    offscreen: resolve(root, 'src/clipboard/offscreen.ts'),
  },
  outdir: out,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome120',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  // MV3 forbids remote code, so every dependency is bundled. Unminified output
  // keeps the shipped code reviewable; source maps are left out of the package.
  minify: false,
  legalComments: 'linked',
  logLevel: 'info',
});

// MV3 service workers reject dynamic import() at runtime, and a dependency's
// Node.js-only fallback (e.g. `import("dns/promises")`) can survive bundling
// as one. Fail the build rather than ship code that cannot run in the worker.
// The pattern needs `import` followed by `(` with no letter before it, so
// words such as "reimport(" in comments do not count.
const workerCode = await readFile(join(out, 'service-worker.js'), 'utf8');
const dynamicImports = workerCode.match(/(?<![\w$.])import\s*\(\s*["'`][^"'`]*["'`]\s*\)/g);
if (dynamicImports) {
  throw new Error(`service-worker.js contains dynamic import(), which MV3 workers reject: ${dynamicImports.join(', ')}`);
}

// Static files, including the bundled fonts in fonts/ (copied with their licences).
await cp(staticDir, out, { recursive: true, filter: (source) => source !== join(staticDir, 'manifest.json') });
const manifest = JSON.parse(await readFile(join(staticDir, 'manifest.json'), 'utf8'));
manifest.version = version;
await writeFile(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Built ${relative(root, out)} (version ${version}). Load it as an unpacked extension.`);

if (process.argv.includes('--zip')) {
  const zipPath = resolve(root, `dist/vault-extension-${version}.zip`);
  await writeFile(zipPath, await zipDirectory(out));
  console.log(`Packaged ${relative(root, zipPath)}.`);
}

async function listFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

/**
 * Minimal ZIP writer (deflate, no ZIP64), enough for a few small files.
 * Timestamps are fixed at 1980-01-01 so the same input gives the same archive.
 */
async function zipDirectory(dir) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const path of await listFiles(dir)) {
    const name = Buffer.from(relative(dir, path).split('\\').join('/'));
    const data = await readFile(path);
    const compressed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); // local file header signature
    header.writeUInt16LE(20, 4); // version needed: 2.0
    header.writeUInt16LE(0x0800, 6); // flags: UTF-8 names
    header.writeUInt16LE(8, 8); // method: deflate
    header.writeUInt16LE(0, 10); // time 00:00
    header.writeUInt16LE(0x21, 12); // date 1980-01-01
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    header.writeUInt16LE(0, 28);
    locals.push(header, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // central directory signature
    central.writeUInt16LE(20, 4); // version made by
    header.copy(central, 6, 4, 30); // same fields as the local header, from "version needed" on
    central.writeUInt16LE(0, 32); // comment length
    central.writeUInt16LE(0, 34); // disk number
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE(0, 38); // external attributes
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += header.length + name.length + compressed.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); // end of central directory signature
  end.writeUInt16LE(centrals.length / 2, 8);
  end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}
